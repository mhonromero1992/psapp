/*
 * The member's records and requests, the hybrid way:
 *
 * Reads   PSMBFI's systems are asked (all of a member's records at once) and the answer is kept
 *         for CORE_CACHE_TTL_SEC. If they do not answer, the last copy (up to CORE_STALE_TTL_SEC
 *         old) is served and marked stale, so members can still see their records.
 * Writes  Checked here first (the same rules the screens explain), then sent with PS-ACCESS's
 *         own reference. If PSMBFI's systems do not answer, the request is saved in the outbox,
 *         shown to the member as "waiting to be sent", and delivered when they are back.
 *         Changes to the member's own details (contact, beneficiaries, accounts) are not
 *         queued: the member is asked to try again, so nobody sees a change PSMBFI never got.
 */
import { LOAN_PRODUCT_BY_ID, OFFICES } from "@/data/reference";
import type { AssistRequest, Beneficiary, CallbackRequest, Claim, Enrolment, Loan, Member, PayoutAccount } from "@/data/types";
import type { AssistInput, CallbackInput, ClaimFiling, EnrolmentInput, LoanApplication, MemberExport, MemberSnapshot } from "@/api/contract";
import { pad } from "@/lib/random";
import type { Config } from "../config";
import type { CoreSnapshot } from "../core/events";
import { CoreUnavailableError, type CoreGateway, type MemberPatch } from "../core/gateway";
import {
  assistReceivedNote, buildAssist, buildCallback, buildClaim, buildEnrolment, buildLoan, callbackNote, claimReceivedNote, loanReceivedNote, nowIso,
} from "../domain/records";
import { digits, eligibilityProblems, maxFor } from "../domain/rules";
import { fail } from "../http/errors";
import type { Provisional, Stores } from "../stores";
import type { Notifications } from "./notifications";
import type { Outbox } from "./outbox";
import type { Uploads } from "./uploads";

type ListKind = "loans" | "claims" | "assist" | "payouts";
type WithId = { id: string };

let counter = Math.floor(Date.now() / 1000) % 1_000_000;
const year = () => new Date(nowIso()).getFullYear();
/** Readable references members can read out on the phone: LN-2026-104233. Production: a database sequence. */
export const nextRef = (prefix: "LN" | "CL" | "LT" | "CB" | "EN") => `${prefix}-${year()}-${pad(++counter % 1_000_000, 6)}`;

const upsert = <T extends WithId>(list: T[], item: T) => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [item, ...list]);
const mergeAhead = <T extends WithId>(core: T[], extra: T[] | undefined) => [...(extra ?? []).filter((p) => !core.some((c) => c.id === p.id)), ...core];

export interface SnapshotResult {
  data: CoreSnapshot;
  asOf: string;
  stale: boolean;
}

export class MemberService {
  outbox!: Outbox;

  constructor(
    private readonly cfg: Config,
    private readonly stores: Stores,
    private readonly core: CoreGateway,
    private readonly notes: Notifications,
    private readonly uploads: Uploads,
  ) {}

  /* ── Reading ── */

  async coreSnapshot(memberId: string, opts: { fresh?: boolean } = {}): Promise<SnapshotResult> {
    const cached = await this.stores.snapshots.get(memberId);
    const now = Date.now();
    if (this.core.mode === "relay") {
      // Relay: the on-prem connector pushes records here; they are as fresh as its last push.
      if (!cached) throw new CoreUnavailableError("The on-prem connector has not sent this member's records yet");
      const { ok } = await this.core.health();
      return { data: cached.data, asOf: new Date(cached.fetchedAt).toISOString(), stale: !ok };
    }
    if (cached && !opts.fresh && now - cached.fetchedAt < this.cfg.core.cacheTtlSec * 1000) {
      return { data: cached.data, asOf: new Date(cached.fetchedAt).toISOString(), stale: false };
    }
    try {
      const c = this.core;
      const [member, equity, contributions, coverage, loans, claims, payouts, assist] = await Promise.all([
        c.getMember(memberId), c.getEquity(memberId), c.getContributions(memberId), c.getCoverage(memberId),
        c.listLoans(memberId), c.listClaims(memberId), c.listPayouts(memberId), c.listAssist(memberId),
      ]);
      const data: CoreSnapshot = { member, equity, contributions, coverage, loans, claims, payouts, assist };
      await this.stores.snapshots.put(memberId, { memberId, data, fetchedAt: now });
      return { data, asOf: new Date(now).toISOString(), stale: false };
    } catch (e) {
      if (e instanceof CoreUnavailableError && cached && now - cached.fetchedAt < this.cfg.core.staleTtlSec * 1000) {
        return { data: cached.data, asOf: new Date(cached.fetchedAt).toISOString(), stale: true };
      }
      throw e;
    }
  }

  /** Everything the app shows after sign-in: PSMBFI's records + requests still waiting + the inbox. */
  async snapshot(memberId: string): Promise<MemberSnapshot> {
    const { data, asOf, stale } = await this.coreSnapshot(memberId);
    const prov = await this.stores.provisional.get(memberId);
    return {
      ...data,
      loans: mergeAhead(data.loans, prov?.loans),
      claims: mergeAhead(data.claims, prov?.claims),
      assist: mergeAhead(data.assist, prov?.assist),
      notifications: await this.notes.list(memberId),
      asOf,
      stale,
    };
  }

  async exportData(memberId: string): Promise<MemberExport> {
    const snap = await this.snapshot(memberId);
    return { ...snap, exportedAt: new Date().toISOString(), note: `A copy of your records held by PS-ACCESS and PSMBFI, as of ${snap.asOf}. Keep it private.` };
  }

  /* ── The cached copy and requests waiting (also used by events and the outbox) ── */

  async upsertCached(memberId: string, kind: ListKind, record: WithId) {
    const cached = await this.stores.snapshots.get(memberId);
    if (!cached) return;
    const data = { ...cached.data, [kind]: upsert(cached.data[kind] as WithId[], record) };
    await this.stores.snapshots.put(memberId, { ...cached, data: data as CoreSnapshot });
  }

  async patchCached(memberId: string, fn: (d: CoreSnapshot) => Partial<CoreSnapshot>) {
    const cached = await this.stores.snapshots.get(memberId);
    if (cached) await this.stores.snapshots.put(memberId, { ...cached, data: { ...cached.data, ...fn(cached.data) } });
  }

  async addProvisional(memberId: string, kind: "loans" | "claims" | "assist", record: Loan | Claim | AssistRequest) {
    const prov: Provisional = (await this.stores.provisional.get(memberId)) ?? { memberId, loans: [], claims: [], assist: [] };
    (prov[kind] as WithId[]) = upsert(prov[kind] as WithId[], record);
    await this.stores.provisional.put(memberId, prov);
  }

  async dropProvisional(memberId: string, kind: "loans" | "claims" | "assist", id: string) {
    const prov = await this.stores.provisional.get(memberId);
    if (!prov || !(prov[kind] as WithId[]).some((x) => x.id === id)) return;
    (prov[kind] as WithId[]) = (prov[kind] as WithId[]).filter((x) => x.id !== id);
    await this.stores.provisional.put(memberId, prov);
  }

  /** Relay mode treats "queued" as the normal path (the connector collects within seconds). */
  private get relay() {
    return this.core.mode === "relay";
  }

  /* ── Loans ── */

  async applyLoan(memberId: string, input: LoanApplication, confirmCode: () => Promise<void>): Promise<{ loan: Loan; queued: boolean }> {
    const product = LOAN_PRODUCT_BY_ID[input.productId];
    if (!product) throw fail(422, "validation_failed", "Unknown loan product.", { field: "productId" });
    if (!product.terms.includes(input.termMonths)) throw fail(422, "term_not_allowed", undefined, { terms: product.terms });
    const snap = await this.snapshot(memberId);
    const max = maxFor(product, snap.equity.equityValue);
    if (input.principal < product.minAmount || input.principal > max) throw fail(422, "amount_out_of_range", undefined, { min: product.minAmount, max });
    // An empty payoutAccountId means "a cheque at my branch" (members with no verified account).
    if (input.payoutAccountId && !snap.member.payoutAccounts.some((a) => a.id === input.payoutAccountId)) throw fail(422, "account_not_yours");
    const problems = eligibilityProblems(product, snap.member, snap.equity.months, snap.loans);
    if (problems.length) throw fail(422, "not_eligible", undefined, { reasons: problems });
    await confirmCode();

    const cmd = { ref: nextRef("LN"), memberId, productId: input.productId, principal: input.principal, termMonths: input.termMonths, purpose: input.purpose.trim(), payoutAccountId: input.payoutAccountId, channel: input.channel, submittedAt: nowIso() };
    try {
      const loan = await this.core.submitLoan(cmd);
      await this.upsertCached(memberId, "loans", loan);
      await this.notes.add(memberId, loanReceivedNote(loan, false));
      return { loan, queued: false };
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      const loan: Loan = { ...buildLoan(cmd, snap.member), syncState: "queued" };
      await this.outbox.enqueue("loan.submit", cmd.ref, memberId, cmd);
      await this.addProvisional(memberId, "loans", loan);
      await this.notes.add(memberId, loanReceivedNote(loan, !this.relay));
      return { loan, queued: true };
    }
  }

  /* ── Claims ── */

  async fileClaim(memberId: string, input: ClaimFiling): Promise<{ claim: Claim; queued: boolean }> {
    const snap = await this.snapshot(memberId);
    if (input.payoutAccountId && !snap.member.payoutAccounts.some((a) => a.id === input.payoutAccountId)) throw fail(422, "account_not_yours");
    const documents = [];
    for (const [i, d] of input.documents.entries()) documents.push(this.uploads.ref(await this.uploads.owned(d.uploadId, memberId), `D${i + 1}`, d.name, d.kind));
    const cmd = {
      ref: nextRef("CL"), memberId, type: input.type, claimantName: input.claimantName.trim(), claimantRelation: input.claimantRelation, incidentDate: input.incidentDate,
      description: input.description.trim(), confinementDays: input.confinementDays, hospital: input.hospital?.trim(), amountClaimed: input.amountClaimed,
      payoutAccountId: input.payoutAccountId, documents, submittedAt: nowIso(),
    };
    try {
      const claim = await this.core.submitClaim(cmd);
      await this.upsertCached(memberId, "claims", claim);
      await this.notes.add(memberId, claimReceivedNote(claim, false));
      return { claim, queued: false };
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      const claim: Claim = { ...buildClaim(cmd, snap.member, "PSMBFI Claims"), syncState: "queued" };
      await this.outbox.enqueue("claim.submit", cmd.ref, memberId, cmd);
      await this.addProvisional(memberId, "claims", claim);
      await this.notes.add(memberId, claimReceivedNote(claim, !this.relay));
      return { claim, queued: true };
    }
  }

  async replaceDocument(memberId: string, claimId: string, docId: string, uploadId: string): Promise<Claim> {
    const snap = await this.snapshot(memberId);
    const claim = snap.claims.find((c) => c.id === claimId);
    if (!claim) throw fail(404, "not_found");
    const doc = claim.documents.find((d) => d.id === docId);
    if (!doc) throw fail(404, "document_not_found");
    const cmd = { claimId, docId, document: this.uploads.ref(await this.uploads.owned(uploadId, memberId), docId, doc.name, doc.kind) };
    try {
      const updated = await this.core.replaceClaimDocument(cmd);
      await this.upsertCached(memberId, "claims", updated);
      return updated;
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      await this.outbox.enqueue("claim.document", claimId, memberId, cmd);
      const updated: Claim = { ...claim, documents: claim.documents.map((d) => (d.id === docId ? { ...d, status: "received" as const } : d)), syncState: "queued" };
      if (claim.syncState === "queued") await this.addProvisional(memberId, "claims", updated);
      else await this.upsertCached(memberId, "claims", updated);
      return updated;
    }
  }

  /* ── Other requests ── */

  async createAssist(memberId: string, input: AssistInput): Promise<{ request: AssistRequest; queued: boolean }> {
    const cmd = { ref: nextRef("LT"), memberId, kind: input.kind, topic: input.topic.trim(), details: input.details.trim(), preferredDate: input.preferredDate, submittedAt: nowIso() };
    try {
      const request = await this.core.submitAssist(cmd);
      await this.upsertCached(memberId, "assist", request);
      await this.notes.add(memberId, assistReceivedNote(request));
      return { request, queued: false };
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      const request: AssistRequest = { ...buildAssist(cmd), syncState: "queued" };
      await this.outbox.enqueue("assist.submit", cmd.ref, memberId, cmd);
      await this.addProvisional(memberId, "assist", request);
      await this.notes.add(memberId, assistReceivedNote(request));
      return { request, queued: true };
    }
  }

  async requestCallback(memberId: string | null, input: CallbackInput): Promise<{ callback: CallbackRequest; queued: boolean }> {
    const name = memberId ? await this.memberName(memberId, input.name) : input.name.trim();
    const cmd = { ref: nextRef("CB"), memberId, name, mobile: input.mobile.trim(), topic: input.topic.trim(), when: input.when.trim(), submittedAt: nowIso() };
    let result: { callback: CallbackRequest; queued: boolean };
    try {
      result = { callback: await this.core.submitCallback(cmd), queued: false };
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      await this.outbox.enqueue("callback.submit", cmd.ref, memberId, cmd);
      result = { callback: buildCallback(cmd), queued: true };
    }
    if (memberId) await this.notes.add(memberId, callbackNote(result.callback));
    return result;
  }

  private async memberName(memberId: string, fallback: string) {
    const cached = await this.stores.snapshots.get(memberId);
    return cached ? `${cached.data.member.firstName} ${cached.data.member.lastName}` : fallback.trim();
  }

  async submitEnrolment(input: EnrolmentInput): Promise<{ enrolment: Enrolment; queued: boolean }> {
    const documents = [];
    for (const [i, d] of (input.documents ?? []).entries()) documents.push(this.uploads.ref(await this.uploads.owned(d.uploadId, null), `E${i + 1}`, d.name, d.kind));
    const cmd = {
      ref: nextRef("EN"), firstName: input.firstName.trim(), middleInitial: input.middleInitial.trim().slice(0, 1).toUpperCase(), lastName: input.lastName.trim(),
      rank: input.rank, agency: input.agency, unit: input.unit.trim(), basePay: input.basePay, mobile: input.mobile, email: input.email, idType: input.idType,
      beneficiaries: input.beneficiaries, via: input.via, documents, submittedAt: nowIso(),
    };
    try {
      return { enrolment: await this.core.submitEnrolment(cmd), queued: false };
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      await this.outbox.enqueue("enrolment.submit", cmd.ref, null, cmd);
      return { enrolment: buildEnrolment(cmd), queued: true };
    }
  }

  /* ── The member's own details (never queued) ── */

  private async update(memberId: string, patch: MemberPatch): Promise<Member> {
    const member = await this.core.updateMember(memberId, patch);
    await this.patchCached(memberId, () => ({ member }));
    return member;
  }

  updateContact(memberId: string, patch: { mobile?: string; email?: string }) {
    if (patch.mobile !== undefined && digits(patch.mobile).length !== 11) throw fail(422, "validation_failed", "Enter an 11-digit mobile number.", { field: "mobile" });
    if (patch.email !== undefined && patch.email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email)) throw fail(422, "validation_failed", "Enter a valid email address.", { field: "email" });
    return this.update(memberId, patch);
  }

  updateBeneficiaries(memberId: string, beneficiaries: Beneficiary[]) {
    const total = beneficiaries.reduce((s, b) => s + b.share, 0);
    if (beneficiaries.length && Math.round(total) !== 100) throw fail(422, "shares_must_total_100", undefined, { total });
    return this.update(memberId, { beneficiaries });
  }

  setBranch(memberId: string, officeId: string) {
    if (!OFFICES.some((o) => o.id === officeId)) throw fail(422, "validation_failed", "Unknown branch.", { field: "officeId" });
    return this.update(memberId, { officeId });
  }

  async addPayoutAccount(memberId: string, input: Omit<PayoutAccount, "id" | "primary" | "verified">) {
    const { data } = await this.coreSnapshot(memberId);
    if (!input.accountName.toLowerCase().includes(data.member.lastName.toLowerCase())) throw fail(422, "validation_failed", "The account must be in the member's own name.", { field: "accountName" });
    if (data.member.payoutAccounts.some((a) => a.provider === input.provider && digits(a.accountNo) === digits(input.accountNo))) throw fail(409, "duplicate_account");
    return this.update(memberId, { addPayoutAccount: input });
  }

  makePrimary(memberId: string, accountId: string) {
    return this.update(memberId, { primaryPayoutAccountId: accountId });
  }
}
