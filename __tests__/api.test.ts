/**
 * The member service (src/api): with the sample data on the phone, and with the PS-ACCESS server
 * (a fetch that answers the way the server does).
 */
import {memberApi} from '../src/api';
import type {MemberSnapshot} from '../src/api/contract';
import {contributionsFor, coverageFor, equityFor} from '../src/data/generate';
import {useDB} from '../src/store/db';
import {useLive} from '../src/store/live';
import {DEMO_MEMBER, SAMPLE_OTP, useSession} from '../src/store/session';
import {useUi} from '../src/store/ui';

jest.useFakeTimers();

const ME = DEMO_MEMBER.id;
const db = () => useDB.getState();

/** Runs a call past the sample data's short simulated delay. */
async function settle<T>(p: Promise<T>): Promise<T> {
  await jest.advanceTimersByTimeAsync(1500);
  return p;
}

// Every test starts signed out, on sample data.
beforeEach(async () => {
  await memberApi.switchDataSource('sample');
});

describe('sample data', () => {
  beforeEach(() => {
    db().resetDemo();
    useSession.getState().setPin('123456');
  });

  test('a member ID or mobile number that is not on record is not found', async () => {
    await expect(memberApi.startSignIn('PSM-1999-000001', '123456')).rejects.toMatchObject({code: 'account_not_found'});
    await expect(memberApi.startSignIn('0918 000 0000', '123456')).rejects.toMatchObject({code: 'account_not_found'});
  });

  test('a wrong PIN says how many tries are left; the right one sends the code', async () => {
    await expect(memberApi.startSignIn(ME, '000000')).rejects.toMatchObject({code: 'invalid_credentials', details: {triesLeft: 4}});
    const ch = await settle(memberApi.startSignIn('0917 482 1196', '123456'));
    expect(ch).toMatchObject({maskedMobile: '0917 ••• 1196', resendAfter: 30, devCode: SAMPLE_OTP});
    expect(memberApi.pendingChallenge()).toEqual(ch);
  });

  test('five wrong PINs pause sign-in until the PIN is reset', async () => {
    for (const left of [4, 3, 2, 1, 0]) {
      await expect(memberApi.startSignIn(ME, '000000')).rejects.toMatchObject({code: 'invalid_credentials', details: {triesLeft: left}});
    }
    await expect(memberApi.startSignIn(ME, '123456')).rejects.toMatchObject({code: 'account_locked'});

    await memberApi.startPinReset('0917 482 1196');
    await expect(memberApi.verifyPinReset('000000')).rejects.toMatchObject({code: 'otp_invalid'});
    await memberApi.verifyPinReset(SAMPLE_OTP);
    await memberApi.completePinReset('482019');
    await expect(settle(memberApi.startSignIn(ME, '482019'))).resolves.toMatchObject({devCode: SAMPLE_OTP});
  });

  test('the sample code signs the member in', async () => {
    await settle(memberApi.startSignIn(ME, '123456'));
    await expect(memberApi.verifySignIn('000000')).rejects.toMatchObject({code: 'otp_invalid'});
    expect(useSession.getState().user).toBeNull();

    const user = await settle(memberApi.verifySignIn(SAMPLE_OTP));
    expect(user.scope).toBe(ME);
    expect(useSession.getState().user?.scope).toBe(ME);
  });

  test('a loan application is added to the sample data, and the member is told', async () => {
    const me = db().members.find(m => m.id === ME)!;
    const before = {loans: db().loans.length, notes: db().notifications.length};
    // Sample data asks for no one-time code: any 6 numbers work.
    expect(await memberApi.requestStepUp('loan.apply')).toBeNull();

    const loan = await settle(memberApi.applyLoan({memberId: ME, productId: 'SLP', principal: 50000, termMonths: 12, purpose: 'School fees', payoutAccountId: me.payoutAccounts[0].id, channel: 'Member App'}, null));
    expect(loan).toMatchObject({memberId: ME, productId: 'SLP', principal: 50000, status: 'submitted'});
    expect(db().loans).toHaveLength(before.loans + 1);
    expect(db().loans[0].id).toBe(loan.id);
    expect(db().notifications).toHaveLength(before.notes + 1);
  });

  test('changing the PIN needs the current PIN', async () => {
    await expect(memberApi.changePin('999999', '482019')).rejects.toMatchObject({code: 'pin_incorrect'});
    expect(useSession.getState().pin).toBe('123456');

    await memberApi.changePin('123456', '482019');
    expect(useSession.getState().pin).toBe('482019');
  });

  test('a copy of my data is the member record and their Equity Value', async () => {
    const me = db().members.find(m => m.id === ME)!;
    const equity = equityFor(me);
    const data = await memberApi.exportMyData(me);
    expect(Object.keys(data)).toEqual(['member', 'equity', 'exportedAt', 'note']);
    expect(data).toMatchObject({member: me, equity: {equityValue: equity.equityValue, totalContributions: equity.totalContributions, months: equity.months}, note: 'Sample data from the PS-ACCESS prototype.'});
  });
});

describe('PS-ACCESS server', () => {
  const SERVER = 'http://ps-access.test:4000';

  interface Call {
    method: string;
    path: string;
    auth: string | null;
    client: string | null;
    body: Record<string, unknown> | undefined;
  }
  interface Reply {
    status?: number;
    body?: unknown;
  }
  let calls: Call[] = [];

  /** Puts a fake server behind fetch: each request is recorded and answered by `handler`. */
  function serve(handler: (call: Call) => Reply) {
    calls = [];
    const fake = jest.fn(async (input: unknown, init?: {method?: string; headers?: Record<string, string>; body?: unknown}) => {
      const headers = init?.headers ?? {};
      const call: Call = {
        method: init?.method ?? 'GET',
        path: String(input).replace(SERVER, ''),
        auth: headers.Authorization ?? null,
        client: headers['X-Client'] ?? null,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const {status = 200, body} = handler(call);
      return {ok: status >= 200 && status < 300, status, headers: {get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null)}, json: async () => body, text: async () => JSON.stringify(body)};
    });
    (globalThis as unknown as {fetch: unknown}).fetch = fake;
  }
  const routes = () => calls.map(c => `${c.method} ${c.path}`);

  const error = (status: number, code: string) => ({status, body: {error: {code, message: code}}});
  const tokens = (n: number) => ({accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresIn: 900, tokenType: 'Bearer'});
  const challenge = {challengeId: 'ch-1', maskedMobile: '0917 ••• 1196', expiresAt: '2026-11-23T01:35:00.000Z', resendAfter: 30, devCode: '271828'};
  /** The member's records as the server sends them (first name changed, to tell them from the sample data). */
  function snapshot(firstName: string): MemberSnapshot {
    const member = {...db().members.find(m => m.id === ME)!, firstName};
    return {member, equity: equityFor(member), contributions: contributionsFor(member), coverage: coverageFor(member), loans: [], claims: [], payouts: [], notifications: [], assist: [], asOf: '2026-11-23T01:30:00.000Z', stale: false};
  }

  /** Signs in through the server: member ID and PIN, the code, then the records. */
  async function signIn() {
    serve(({path}) => {
      if (path === '/v1/auth/sign-in') {return {body: challenge};}
      if (path === '/v1/auth/verify') {return {body: {...tokens(1), user: {id: ME, name: DEMO_MEMBER.name, title: DEMO_MEMBER.title, scope: ME}, biometric: false}};}
      if (path === '/v1/me/bootstrap') {return {body: snapshot('Server')};}
      return error(404, 'not_found');
    });
    const ch = await memberApi.startSignIn(ME, '123456');
    const user = await memberApi.verifySignIn(ch.devCode ?? '');
    return {ch, user};
  }

  beforeEach(async () => {
    db().resetDemo();
    await memberApi.switchDataSource('server', `${SERVER}/`);
  });
  afterAll(async () => {
    await memberApi.switchDataSource('sample');
  });

  test('signing in keeps the tokens, signs the member in and loads their records', async () => {
    expect(memberApi.mode()).toBe('server');
    const {ch, user} = await signIn();

    expect(ch).toEqual(challenge);
    expect(user.scope).toBe(ME);
    expect(routes()).toEqual(['POST /v1/auth/sign-in', 'POST /v1/auth/verify', 'GET /v1/me/bootstrap']);
    expect(calls[0].body).toEqual({account: ME, pin: '123456', deviceId: expect.stringMatching(/^app-/)});
    expect(calls[0].client).toMatch(/^member-app\/0\.1\.0 \((ios|android)\)$/);
    expect(calls[1].body).toMatchObject({challengeId: 'ch-1', code: '271828'});
    expect(calls[2].auth).toBe('Bearer access-1');

    expect(useSession.getState().user?.scope).toBe(ME);
    expect(useSession.getState().refreshToken).toBe('refresh-1');
    expect(useLive.getState().status).toBe('ready');
    expect(useLive.getState().snapshot?.member.firstName).toBe('Server');
    // The sample data on the phone is untouched.
    expect(db().members.find(m => m.id === ME)?.firstName).toBe('Rowena');
  });

  test('an expired access token is refreshed once, then the call is made again', async () => {
    await signIn();
    serve(({path, auth}) => {
      if (path === '/v1/auth/refresh') {return {body: tokens(2)};}
      if (path === '/v1/me/bootstrap') {return auth === 'Bearer access-2' ? {body: snapshot('Refreshed')} : error(401, 'token_expired');}
      return error(404, 'not_found');
    });

    await memberApi.sync({force: true});
    expect(routes()).toEqual(['GET /v1/me/bootstrap', 'POST /v1/auth/refresh', 'GET /v1/me/bootstrap']);
    expect(calls[1].body).toEqual({refreshToken: 'refresh-1'});
    expect(useSession.getState().refreshToken).toBe('refresh-2');
    expect(useSession.getState().user?.scope).toBe(ME);
    expect(useLive.getState().snapshot?.member.firstName).toBe('Refreshed');
  });

  test('with no session nothing is loaded, and a leftover sign-in without tokens is ended without a call', async () => {
    serve(() => ({body: {}}));
    await expect(memberApi.sync({force: true})).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);

    useSession.getState().signIn({id: ME, name: DEMO_MEMBER.name, title: DEMO_MEMBER.title, scope: ME});
    await expect(memberApi.sync({force: true})).rejects.toMatchObject({code: 'unauthenticated'});
    expect(calls).toHaveLength(0);
    expect(useSession.getState().user).toBeNull();
    expect(useUi.getState().toasts.map(x => x.title)).toContain('Please sign in again');
  });

  test('records that arrive after the member signed out are dropped', async () => {
    await signIn();
    let release: () => void = () => undefined;
    const held = new Promise<void>(r => (release = r));
    // The server answers slowly; the member signs out before the answer arrives.
    (globalThis as unknown as {fetch: unknown}).fetch = jest.fn(async () => {
      await held;
      const body = snapshot('Late');
      return {ok: true, status: 200, headers: {get: (n: string) => (n.toLowerCase() === 'content-type' ? 'application/json' : null)}, json: async () => body, text: async () => JSON.stringify(body)};
    });
    const late = memberApi.sync({force: true});
    await memberApi.signOut();
    release();
    await late;
    expect(useSession.getState().user).toBeNull();
    expect(useLive.getState().snapshot).toBeNull();
  });

  test('when the refresh fails too, the member is signed out and told why', async () => {
    await signIn();
    serve(({path}) => (path === '/v1/auth/refresh' ? error(401, 'refresh_invalid') : error(401, 'token_expired')));

    await expect(memberApi.sync({force: true})).rejects.toMatchObject({code: 'token_expired'});
    expect(routes()).toEqual(['GET /v1/me/bootstrap', 'POST /v1/auth/refresh']);
    expect(useSession.getState().user).toBeNull();
    expect(useSession.getState().refreshToken).toBeNull();
    expect(useLive.getState().snapshot).toBeNull();
    expect(useUi.getState().toasts.map(x => x.title)).toContain('Please sign in again');
  });
});
