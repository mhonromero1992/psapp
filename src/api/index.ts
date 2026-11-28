/*
 * The member service: the one door screens use to read and change member records.
 *
 * Two data sources, same promises and the same error codes:
 * - "sample": the generated sample data on this phone (store/db), with the short delays the
 *   prototype always had. Nothing leaves the phone.
 * - "server": the PS-ACCESS API server (server/), which talks to PSMBFI's on-prem systems.
 *   Records live in memory (store/live) and are never stored on the phone.
 *
 * Screens call memberApi.x(...), await it, and on failure show errorMessage(e, t) (./messages)
 * or handle a specific ApiError code next to the field it belongs to.
 *
 * Ported from the web version (webapp/src/api/index.ts): same methods, names and error codes.
 */
import {Platform} from 'react-native';
import type {AuthSession, DocumentInput, HealthReport, MemberExport, OtpChallenge, StepUpProof, StepUpPurpose} from './contract';
import {createEndpoints} from './endpoints';
import {ApiError, createHttp, isApiError, randomId, type TokenStore} from './http';
import {equityFor} from '@/data/generate';
import type {AssistRequest, CallbackRequest, Claim, ClaimStatus, Enrolment, Loan, LoanStatus, Member, PayoutAccount} from '@/data/types';
import {useDB, type NewClaimInput, type NewEnrolmentInput, type NewLoanInput} from '@/store/db';
import {useLive} from '@/store/live';
import {usePrefs, type DataSource} from '@/store/prefs';
import {DEMO_MEMBER, SAMPLE_OTP, demoUser, useSession, type SessionUser} from '@/store/session';
import {toast} from '@/store/ui';

export {ApiError, isApiError} from './http';
export {errorMessage} from './messages';

const VERSION = '0.1.0';

/**
 * A photo or document the member picked (react-native-image-picker): the original file on the
 * phone, uploaded full size from its uri.
 */
export interface Attachment {
  name: string;
  uri: string;
  /** The mime type, for example "image/jpeg". */
  type?: string;
}

/* ── Plumbing ──────────────────────────────────────────── */

const mode = (): DataSource => usePrefs.getState().dataSource;
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const digits = (v: string) => v.replace(/\D/g, '');
const tr = (en: string, fil: string) => (usePrefs.getState().lang === 'fil' ? fil : en);

/** Random per install, kept in the session store. Lets the server tie fingerprint sign-in to this phone. */
function deviceId() {
  const s = useSession.getState();
  if (s.deviceId) {return s.deviceId;}
  const id = randomId('app-');
  s.setDeviceId(id);
  return id;
}

/*
 * The access token stays in memory. The refresh token is kept in the session store (AsyncStorage,
 * which App.tsx reads before anything renders), so the member stays signed in after closing the
 * app. Before go-live it moves to the Keychain / Android Keystore (react-native-keychain).
 */
let accessToken: string | null = null;
const tokens: TokenStore = {
  access: () => accessToken,
  refresh: () => useSession.getState().refreshToken,
  set: t => {
    accessToken = t.accessToken;
    useSession.getState().setRefreshToken(t.refreshToken);
  },
  clear: () => {
    accessToken = null;
    useSession.getState().setRefreshToken(null);
  },
};

const clientName = `member-app/${VERSION} (${Platform.OS})`;
const http = createHttp({
  baseUrl: () => usePrefs.getState().serverUrl,
  tokens,
  deviceId,
  client: clientName,
  lang: () => usePrefs.getState().lang,
  onAuthLost: () => sessionLost(),
});

/** The server session is gone (expired or revoked): sign out and say why. */
function sessionLost() {
  if (!useSession.getState().user) {return;}
  endLocalSession();
  toast(tr('Please sign in again', 'Mag-sign in muli'), 'info', tr('For your safety, your session ended.', 'Para sa iyong kaligtasan, natapos ang iyong session.'));
}
const api = createEndpoints(http);

/** Sign-in and PIN-reset codes in progress (server mode). */
let pending: {kind: 'sign-in' | 'pin-reset'; challenge: OtpChallenge} | null = null;
let resetToken: string | null = null;
/** Sample data: PIN tries left before sign-in pauses (like the server's lockout). */
let sampleTries = 5;
let inflight: Promise<void> | null = null;
/** Changes at every sign-in and sign-out, so an answer that arrives late for an ended session is dropped. */
let epoch = 0;

function sampleChallenge(): OtpChallenge {
  return {challengeId: 'sample', maskedMobile: '0917 ••• 1196', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), resendAfter: 30, devCode: SAMPLE_OTP};
}

/** Accepts the member ID or the registered mobile number, in any spacing (sample data). */
function matchesDemo(v: string) {
  const id = v.trim().toUpperCase().replace(/\s/g, '');
  const d = digits(v);
  const mob = digits(DEMO_MEMBER.mobile);
  return id === DEMO_MEMBER.id || d === mob || d === '63' + mob.slice(1);
}

function endLocalSession() {
  epoch++;
  inflight = null;
  tokens.clear();
  pending = null;
  resetToken = null;
  useLive.getState().clear();
  useSession.getState().signOut();
}

/** Server sign-in finished: keep the tokens, load the member's records, then open the member area. */
async function startSession(s: AuthSession): Promise<SessionUser> {
  epoch++;
  inflight = null;
  tokens.set(s);
  useLive.getState().clear();
  const user: SessionUser = {id: s.user.id, name: s.user.name, title: s.user.title, scope: s.user.scope};
  // Load first so the member area opens with records; if this fails, the area shows Try again.
  await sync({force: true}).catch(() => undefined);
  useSession.getState().signIn(user);
  return user;
}

const MIME: Record<string, string> = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', webp: 'image/webp', pdf: 'application/pdf'};

async function upload(a: Attachment, anonymous = false) {
  if (!a.uri) {throw new ApiError(400, 'validation_failed', 'A document has no photo.');}
  const ext = /\.([a-z0-9]{2,4})$/i.exec(a.name)?.[1].toLowerCase();
  const type = a.type ?? (ext ? MIME[ext] : undefined) ?? 'image/jpeg';
  const name = ext ? a.name : `${a.name}.${type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : 'jpg'}`;
  const form = new FormData();
  form.append('kind', 'document');
  // React Native's FormData sends the file straight from its uri: { uri, name, type }.
  form.append('file', {uri: a.uri, name, type});
  return api.uploads.send(form, anonymous);
}

/** Refresh the member's records from the server (one call at a time). Sample data: nothing to do. */
async function sync(opts: {force?: boolean} = {}): Promise<void> {
  if (mode() !== 'server') {return;}
  if (!tokens.access() && !tokens.refresh()) {
    // No server session at all: nobody signed in (nothing to load), or a leftover sign-in whose
    // tokens are gone (sign out, without a call that can only come back 401).
    if (!useSession.getState().user) {return;}
    sessionLost();
    throw new ApiError(401, 'unauthenticated', 'No session with the server.');
  }
  if (inflight) {return inflight;}
  const live = useLive.getState();
  if (!opts.force && live.snapshot && Date.now() - live.syncedAt < 5_000) {return;}
  if (!live.snapshot) {live.setStatus('loading');}
  const started = epoch;
  inflight = (async () => {
    try {
      const {data, meta} = await api.me.bootstrap();
      // Signed out (or in as someone else) while this was loading: these records are not theirs.
      if (started !== epoch) {return;}
      useLive.getState().hydrate({...data, stale: data.stale || meta.stale});
    } catch (e) {
      // Still a failure for the caller, but an ended session's status is not ours to change.
      if (started !== epoch) {throw e;}
      useLive.getState().setStatus(useLive.getState().snapshot ? 'ready' : 'error', isApiError(e) ? e.code : 'internal');
      throw e;
    } finally {
      // Within one session this is the only call in flight; after a sign-out the slot is already free.
      if (started === epoch) {inflight = null;}
    }
  })();
  return inflight;
}

/** After a change on the server, fetch notifications and payouts it may have created. */
const refreshSoon = () => {
  sync({force: true}).catch(() => undefined);
};

/* ── The service ───────────────────────────────────────── */

export const memberApi = {
  mode,
  sync,

  /* Signing in */

  async startSignIn(account: string, pin: string): Promise<OtpChallenge> {
    if (mode() === 'sample') {
      if (!matchesDemo(account)) {throw new ApiError(404, 'account_not_found', 'Member not found.');}
      if (sampleTries <= 0) {throw new ApiError(423, 'account_locked', 'Sign-in paused.');}
      if (pin !== useSession.getState().pin) {
        sampleTries -= 1;
        throw new ApiError(401, 'invalid_credentials', 'PIN does not match.', {details: {triesLeft: sampleTries}});
      }
      sampleTries = 5;
      await wait(650);
      pending = {kind: 'sign-in', challenge: sampleChallenge()};
      return pending.challenge;
    }
    const challenge = await api.auth.signIn({account, pin, deviceId: deviceId()});
    pending = {kind: 'sign-in', challenge};
    return challenge;
  },

  /** The code in progress (to show where it was sent). */
  pendingChallenge: (): OtpChallenge | null => pending?.challenge ?? null,

  async resendCode(): Promise<OtpChallenge> {
    if (mode() === 'sample') {return sampleChallenge();}
    if (!pending) {throw new ApiError(400, 'challenge_not_found', 'No code in progress.');}
    const challenge = await api.auth.resend(pending.challenge.challengeId);
    pending = {...pending, challenge};
    return challenge;
  },

  async verifySignIn(code: string): Promise<SessionUser> {
    if (mode() === 'sample') {
      if (code !== SAMPLE_OTP) {throw new ApiError(400, 'otp_invalid', 'Wrong code.');}
      await wait(450);
      pending = null;
      const user = demoUser();
      useSession.getState().signIn(user);
      return user;
    }
    if (!pending || pending.kind !== 'sign-in') {throw new ApiError(400, 'challenge_not_found', 'No code in progress.');}
    const session = await api.auth.verify({challengeId: pending.challenge.challengeId, code, deviceId: deviceId()});
    pending = null;
    return startSession(session);
  },

  /** Signs in with the fingerprint registered on this phone (read whose it is with useFingerprintAccount). */
  async biometricSignIn(): Promise<SessionUser> {
    if (mode() === 'sample') {
      const user = demoUser();
      useSession.getState().signIn(user);
      return user;
    }
    const d = useSession.getState().device;
    if (!d) {throw new ApiError(401, 'device_not_trusted', 'Fingerprint sign-in is not set up.');}
    try {
      return await startSession(await api.auth.biometricSignIn({memberId: d.memberId, deviceId: deviceId(), deviceSecret: d.secret}));
    } catch (e) {
      if (isApiError(e) && e.code === 'device_not_trusted') {useSession.getState().setDevice(null);}
      throw e;
    }
  },

  async setBiometric(member: Pick<Member, 'id' | 'firstName'>, on: boolean): Promise<void> {
    if (mode() === 'sample') {return useSession.getState().setBiometric(member.id, on);}
    if (on) {
      const r = await api.auth.biometricEnrol(deviceId());
      useSession.getState().setDevice({memberId: member.id, firstName: member.firstName, secret: r.deviceSecret});
    } else {
      await api.auth.biometricRemove(deviceId()).catch(() => undefined);
      useSession.getState().setDevice(null);
    }
  },

  async startPinReset(mobile: string): Promise<OtpChallenge> {
    if (mode() === 'sample') {
      if (digits(mobile) !== digits(DEMO_MEMBER.mobile)) {throw new ApiError(404, 'account_not_found', 'Mobile not on record.');}
      pending = {kind: 'pin-reset', challenge: sampleChallenge()};
      return pending.challenge;
    }
    const challenge = await api.auth.pinResetStart(mobile);
    pending = {kind: 'pin-reset', challenge};
    return challenge;
  },

  async verifyPinReset(code: string): Promise<void> {
    if (mode() === 'sample') {
      if (code !== SAMPLE_OTP) {throw new ApiError(400, 'otp_invalid', 'Wrong code.');}
      return;
    }
    if (!pending || pending.kind !== 'pin-reset') {throw new ApiError(400, 'challenge_not_found', 'No code in progress.');}
    resetToken = (await api.auth.pinResetVerify(pending.challenge.challengeId, code)).resetToken;
    pending = null;
  },

  async completePinReset(newPin: string): Promise<void> {
    if (mode() === 'sample') {
      // A new PIN also lifts a sign-in pause (as "Reset your PIN" promises).
      sampleTries = 5;
      return useSession.getState().setPin(newPin);
    }
    if (!resetToken) {throw new ApiError(400, 'challenge_not_found', 'Start the PIN reset again.');}
    await api.auth.pinResetComplete(resetToken, newPin);
    resetToken = null;
  },

  async changePin(currentPin: string, newPin: string): Promise<void> {
    if (mode() === 'sample') {
      if (currentPin !== useSession.getState().pin) {throw new ApiError(422, 'pin_incorrect', 'Current PIN is not right.');}
      return useSession.getState().setPin(newPin);
    }
    await api.me.changePin({currentPin, newPin});
  },

  async signOut(): Promise<void> {
    const refreshToken = tokens.refresh();
    if (mode() === 'server' && refreshToken) {api.auth.signOut(refreshToken).catch(() => undefined);}
    endLocalSession();
  },

  /* The member's details */

  async updateContact(memberId: string, patch: {mobile?: string; email?: string}): Promise<void> {
    if (mode() === 'sample') {return useDB.getState().updateMember(memberId, patch);}
    useLive.getState().setMember(await api.me.contact(patch));
  },

  async updateBeneficiaries(memberId: string, beneficiaries: Member['beneficiaries']): Promise<void> {
    if (mode() === 'sample') {return useDB.getState().updateMember(memberId, {beneficiaries});}
    useLive.getState().setMember(await api.me.beneficiaries({beneficiaries}));
  },

  async setBranch(memberId: string, officeId: string): Promise<void> {
    if (mode() === 'sample') {return useDB.getState().updateMember(memberId, {officeId});}
    useLive.getState().setMember(await api.me.branch({officeId}));
  },

  async setPrimaryPayoutAccount(member: Member, accountId: string): Promise<void> {
    if (mode() === 'sample') {return useDB.getState().updateMember(member.id, {payoutAccounts: member.payoutAccounts.map(a => ({...a, primary: a.id === accountId}))});}
    useLive.getState().setMember(await api.me.makePrimary(accountId));
  },

  async addPayoutAccount(member: Member, input: Pick<PayoutAccount, 'kind' | 'provider' | 'accountName' | 'accountNo'>): Promise<PayoutAccount> {
    if (mode() === 'sample') {
      await wait(700);
      const acct: PayoutAccount = {id: `ACC-${Date.now().toString(36).toUpperCase()}`, ...input, primary: member.payoutAccounts.length === 0, verified: false};
      useDB.getState().updateMember(member.id, {payoutAccounts: [...member.payoutAccounts, acct]});
      return acct;
    }
    const m = await api.me.addPayoutAccount(input);
    useLive.getState().setMember(m);
    return m.payoutAccounts.find(a => a.provider === input.provider && digits(a.accountNo) === digits(input.accountNo)) ?? m.payoutAccounts[m.payoutAccounts.length - 1];
  },

  /* Loans */

  /** Money actions: a fresh one-time code. Sample data: null (any 6 numbers work). */
  async requestStepUp(purpose: StepUpPurpose): Promise<OtpChallenge | null> {
    if (mode() === 'sample') {return null;}
    return api.auth.stepUp(purpose);
  },

  async applyLoan(input: NewLoanInput, stepUp: StepUpProof | null): Promise<Loan> {
    if (mode() === 'sample') {
      await wait(900);
      return useDB.getState().applyLoan(input);
    }
    if (!stepUp) {throw new ApiError(400, 'challenge_not_found', 'Ask for a code first.');}
    const {productId, principal, termMonths, purpose, payoutAccountId, channel} = input;
    const loan = await api.loans.apply({productId, principal, termMonths, purpose, payoutAccountId, channel, stepUp});
    useLive.getState().upsertLoan(loan);
    refreshSoon();
    return loan;
  },

  /* Claims */

  /** `files` holds the original photo for each document id in input.documents. */
  async fileClaim(input: NewClaimInput, files: Record<string, Attachment> = {}): Promise<Claim> {
    if (mode() === 'sample') {
      await wait(900);
      return useDB.getState().fileClaim(input);
    }
    const documents: DocumentInput[] = [];
    for (const d of input.documents) {
      const up = await upload(files[d.id] ?? {name: d.name, uri: d.preview ?? ''});
      documents.push({name: d.name, kind: d.kind, uploadId: up.uploadId});
    }
    const {type, claimantName, claimantRelation, incidentDate, description, confinementDays, hospital, amountClaimed, payoutAccountId} = input;
    const claim = await api.claims.file({type, claimantName, claimantRelation, incidentDate, description, confinementDays, hospital, amountClaimed, payoutAccountId, documents});
    useLive.getState().upsertClaim(claim);
    refreshSoon();
    return claim;
  },

  async replaceClaimDocument(claimId: string, docId: string, file: Attachment): Promise<void> {
    if (mode() === 'sample') {
      await wait(700);
      return useDB.getState().setClaimDocument(claimId, docId, 'received', undefined, file.uri);
    }
    const up = await upload(file);
    useLive.getState().upsertClaim(await api.claims.replaceDocument(claimId, docId, {uploadId: up.uploadId}));
  },

  /* Other requests */

  async createAssist(input: Omit<AssistRequest, 'id' | 'status' | 'createdAt' | 'handler' | 'nextStep'>): Promise<AssistRequest> {
    if (mode() === 'sample') {
      await wait(800);
      return useDB.getState().createAssist(input);
    }
    const {kind, topic, details, preferredDate} = input;
    const req = await api.assist.create({kind, topic, details, preferredDate});
    useLive.getState().upsertAssist(req);
    refreshSoon();
    return req;
  },

  async requestCallback(input: Omit<CallbackRequest, 'id' | 'createdAt'>): Promise<CallbackRequest> {
    if (mode() === 'sample') {
      await wait(700);
      return useDB.getState().requestCallback(input);
    }
    const signedIn = !!useSession.getState().user && !!accessToken;
    const {name, mobile, topic, when} = input;
    const r = await api.callbacks.request({name, mobile, topic, when}, signedIn);
    if (signedIn) {refreshSoon();}
    return r;
  },

  /** Digital enrolment (signed out). `photos`: the ID and the selfie. */
  async submitEnrolment(input: NewEnrolmentInput, photos: (Attachment & {kind: string})[] = []): Promise<Enrolment> {
    if (mode() === 'sample') {
      await wait(900);
      return useDB.getState().submitEnrolment(input);
    }
    const documents: DocumentInput[] = [];
    for (const p of photos) {
      if (!p.uri) {continue;}
      const up = await upload(p, true);
      documents.push({name: p.name, kind: p.kind, uploadId: up.uploadId});
    }
    return api.enrolments.submit({...input, documents});
  },

  /* Notifications (marked at once on screen; the server is told in the background) */

  markNotificationRead(id: string) {
    if (mode() === 'sample') {return useDB.getState().markNotificationRead(id);}
    useLive.getState().markRead(id);
    api.notifications.read(id).catch(() => undefined);
  },

  markAllRead(memberId: string) {
    if (mode() === 'sample') {return useDB.getState().markAllRead('member', memberId);}
    useLive.getState().markAllRead();
    api.notifications.readAll().catch(() => undefined);
  },

  /* Privacy and demo tools */

  async exportMyData(member: Member): Promise<MemberExport | Record<string, unknown>> {
    if (mode() === 'sample') {
      const equity = equityFor(member);
      return {member, equity: {equityValue: equity.equityValue, totalContributions: equity.totalContributions, months: equity.months}, exportedAt: new Date().toISOString(), note: 'Sample data from the PS-ACCESS prototype.'};
    }
    return api.me.exportData();
  },

  /** Sample data: back to the original sample records. Server: asks a demo server to reset. */
  async resetData(): Promise<void> {
    if (mode() === 'sample') {return useDB.getState().resetDemo();}
    await api.dev.reset();
    await sync({force: true});
  },

  /** Presenter tools: play PSMBFI's part (sample data here, or the demo server's back office). */
  presenter: {
    async advanceLoan(loan: Loan, next: LoanStatus): Promise<void> {
      if (mode() === 'sample') {return useDB.getState().setLoanStatus(loan.id, next, {name: 'PSMBFI Loans (demo)', role: 'Presenter'});}
      useLive.getState().upsertLoan(await api.dev.advanceLoan(loan.id));
      await sync({force: true}).catch(() => undefined);
    },
    async advanceClaim(claim: Claim, next: ClaimStatus): Promise<void> {
      if (mode() === 'sample') {return useDB.getState().setClaimStatus(claim.id, next, {name: 'PSMBFI Claims (demo)', role: 'Presenter'});}
      useLive.getState().upsertClaim(await api.dev.advanceClaim(claim.id));
      await sync({force: true}).catch(() => undefined);
    },
  },

  /* Data source (More → For demos) */

  /** Ask a server whether it is up, without changing anything. */
  async checkServer(url: string): Promise<HealthReport> {
    const none: TokenStore = {access: () => null, refresh: () => null, set: () => undefined, clear: () => undefined};
    const probe = createEndpoints(createHttp({baseUrl: () => url.trim(), tokens: none, deviceId, client: clientName, lang: () => usePrefs.getState().lang, onAuthLost: () => undefined}));
    return probe.health.get();
  },

  /** Switching always signs out: records from one source never mix with the other. */
  async switchDataSource(source: DataSource, url?: string): Promise<void> {
    if (useSession.getState().user) {await memberApi.signOut();}
    else {endLocalSession();}
    usePrefs.getState().setDataSource(source, url);
  },
};

export type MemberApi = typeof memberApi;
