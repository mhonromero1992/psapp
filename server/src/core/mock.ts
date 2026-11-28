/*
 * The mock core: PSMBFI's side of the seam, played with the apps' generated sample data. Used by
 * demo servers (CORE_MODE=mock), by the Core Gateway simulator (simulator/), and by tests.
 * It also plays PSMBFI's back office for presenter tools, emitting the same events PSMBFI's
 * systems would send.
 */
import { contributionsFor, coverageFor, equityFor, generateAll, memberName } from "@/data/generate";
import { AGENCIES, BANKS, BENEFIT_TYPES, EWALLETS, LOAN_PRODUCTS, MEP_RATE, OFFICES } from "@/data/reference";
import type { AssistRequest, CallbackRequest, Claim, Enrolment, Loan, Member, Payout } from "@/data/types";
import { pad } from "@/lib/random";
import type { ReferenceData } from "@/api/contract";
import { buildAssist, buildCallback, buildClaim, buildEnrolment, buildLoan, CLAIM_LABEL, CLAIM_NEXT, LOAN_LABEL, LOAN_NEXT, nowIso } from "../domain/records";
import { digits, sameMobile } from "../domain/rules";
import type { CoreEvent } from "./events";
import {
  CoreNotFoundError, CoreRejectedError, CoreUnavailableError, type AssistCommand, type CallbackCommand, type ClaimCommand, type CoreGateway,
  type DocumentCommand, type EnrolmentCommand, type LoanCommand, type MemberLookup, type MemberPatch,
} from "./gateway";

type Emit = (event: CoreEvent) => void | Promise<void>;

let seq = Date.now() % 100000;
const eventId = () => `EV-${Date.now().toString(36)}-${(++seq).toString(36)}`;
const clone = <T>(v: T): T => structuredClone(v);

export class MockCoreGateway implements CoreGateway {
  readonly mode = "mock" as const;
  /** Simulate an outage: every call fails as if PSMBFI's network were down. */
  offline = false;
  private emit: Emit = () => undefined;

  private members!: Member[];
  private loans!: Loan[];
  private claims!: Claim[];
  private payouts!: Payout[];
  private assist!: AssistRequest[];
  private callbacks: CallbackRequest[] = [];
  private enrolments: Enrolment[] = [];

  constructor() {
    this.load();
  }

  /** Where back-office events go (in-process handler, or the simulator's webhook sender). */
  onEvent(emit: Emit) {
    this.emit = emit;
  }

  private load() {
    const seed = generateAll();
    this.members = seed.members;
    this.loans = seed.loans;
    this.claims = seed.claims;
    this.payouts = seed.payouts;
    this.assist = seed.assist;
    this.callbacks = [];
    this.enrolments = [];
  }

  private up() {
    if (this.offline) throw new CoreUnavailableError("Mock core is offline");
  }

  private member(id: string) {
    const m = this.members.find((x) => x.id === id);
    if (!m) throw new CoreNotFoundError(`Member ${id}`);
    return m;
  }

  async health() {
    return this.offline ? { ok: false, latencyMs: null } : { ok: true, latencyMs: 0 };
  }

  /* ── Reads ── */

  async findMember(q: { memberId?: string; mobile?: string }): Promise<MemberLookup | null> {
    this.up();
    const id = q.memberId?.trim().toUpperCase().replace(/\s/g, "");
    const m = this.members.find((x) => (id && x.id === id) || (q.mobile && digits(q.mobile).length >= 10 && sameMobile(x.mobile, q.mobile)));
    return m ? { memberId: m.id, mobile: m.mobile, firstName: m.firstName, lastName: m.lastName, status: m.status } : null;
  }

  async getMember(memberId: string) {
    this.up();
    return clone(this.member(memberId));
  }
  async getContributions(memberId: string) {
    this.up();
    return contributionsFor(this.member(memberId));
  }
  async getEquity(memberId: string) {
    this.up();
    return equityFor(this.member(memberId));
  }
  async getCoverage(memberId: string) {
    this.up();
    return coverageFor(this.member(memberId));
  }
  async listLoans(memberId: string) {
    this.up();
    return clone(this.loans.filter((l) => l.memberId === memberId));
  }
  async listClaims(memberId: string) {
    this.up();
    return clone(this.claims.filter((c) => c.memberId === memberId));
  }
  async listPayouts(memberId: string) {
    this.up();
    return clone(this.payouts.filter((p) => p.memberId === memberId));
  }
  async listAssist(memberId: string) {
    this.up();
    return clone(this.assist.filter((a) => a.memberId === memberId));
  }
  async getReference(): Promise<ReferenceData> {
    this.up();
    return clone({ agencies: AGENCIES, offices: OFFICES, loanProducts: LOAN_PRODUCTS, benefitTypes: BENEFIT_TYPES, banks: [...BANKS], ewallets: [...EWALLETS], mepRate: MEP_RATE });
  }

  /* ── Writes ── */

  async updateMember(memberId: string, patch: MemberPatch) {
    this.up();
    const m = this.member(memberId);
    if (patch.beneficiaries) {
      const total = patch.beneficiaries.reduce((s, b) => s + b.share, 0);
      if (Math.round(total) !== 100) throw new CoreRejectedError(422, "shares_must_total_100", "Shares must add up to 100%", { total });
      m.beneficiaries = clone(patch.beneficiaries);
    }
    if (patch.mobile !== undefined) m.mobile = patch.mobile;
    if (patch.email !== undefined) m.email = patch.email;
    if (patch.officeId !== undefined) {
      if (!OFFICES.some((o) => o.id === patch.officeId)) throw new CoreRejectedError(422, "validation_failed", "Unknown branch", { field: "officeId" });
      m.officeId = patch.officeId;
    }
    if (patch.addPayoutAccount) {
      const a = patch.addPayoutAccount;
      if (m.payoutAccounts.some((x) => x.provider === a.provider && digits(x.accountNo) === digits(a.accountNo))) throw new CoreRejectedError(409, "duplicate_account", "Account already on file");
      m.payoutAccounts = [...m.payoutAccounts, { ...a, id: `ACC-${Date.now().toString(36).toUpperCase()}${(++seq % 100).toString(36)}`, primary: m.payoutAccounts.length === 0, verified: false }];
    }
    if (patch.primaryPayoutAccountId) {
      if (!m.payoutAccounts.some((x) => x.id === patch.primaryPayoutAccountId)) throw new CoreRejectedError(422, "account_not_yours", "Not one of the member's accounts");
      m.payoutAccounts = m.payoutAccounts.map((x) => ({ ...x, primary: x.id === patch.primaryPayoutAccountId }));
    }
    return clone(m);
  }

  async submitLoan(cmd: LoanCommand) {
    this.up();
    const existing = this.loans.find((l) => l.id === cmd.ref);
    if (existing) return clone(existing);
    const loan = buildLoan(cmd, this.member(cmd.memberId));
    this.loans.unshift(loan);
    return clone(loan);
  }

  async submitClaim(cmd: ClaimCommand) {
    this.up();
    const existing = this.claims.find((c) => c.id === cmd.ref);
    if (existing) return clone(existing);
    const claim = buildClaim(cmd, this.member(cmd.memberId));
    this.claims.unshift(claim);
    return clone(claim);
  }

  async replaceClaimDocument(cmd: DocumentCommand) {
    this.up();
    const claim = this.claims.find((c) => c.id === cmd.claimId);
    if (!claim) throw new CoreNotFoundError(`Claim ${cmd.claimId}`);
    if (!claim.documents.some((d) => d.id === cmd.docId)) throw new CoreRejectedError(404, "document_not_found", "Document not on this claim");
    claim.documents = claim.documents.map((d) => (d.id === cmd.docId ? { ...d, status: "received" as const } : d));
    return clone(claim);
  }

  async submitAssist(cmd: AssistCommand) {
    this.up();
    const existing = this.assist.find((a) => a.id === cmd.ref);
    if (existing) return clone(existing);
    const req = buildAssist(cmd);
    this.assist.unshift(req);
    return clone(req);
  }

  async submitCallback(cmd: CallbackCommand) {
    this.up();
    const existing = this.callbacks.find((c) => c.id === cmd.ref);
    if (existing) return clone(existing);
    const cb = buildCallback(cmd);
    this.callbacks.unshift(cb);
    return clone(cb);
  }

  async submitEnrolment(cmd: EnrolmentCommand) {
    this.up();
    const existing = this.enrolments.find((e) => e.id === cmd.ref);
    if (existing) return clone(existing);
    const e = buildEnrolment(cmd);
    this.enrolments.unshift(e);
    return clone(e);
  }

  /* ── Back office (presenter tools) ── */

  readonly backOffice = {
    advanceLoan: async (loanId: string): Promise<Loan> => {
      this.up();
      const loan = this.loans.find((l) => l.id === loanId);
      if (!loan) throw new CoreNotFoundError(`Loan ${loanId}`);
      const next = LOAN_NEXT[loan.status];
      if (!next) throw new CoreRejectedError(409, "conflict", "This loan has no next step");
      const previousStatus = loan.status;
      const at = nowIso();
      loan.status = next;
      if (next === "released") loan.releasedAt = at;
      loan.timeline = [...loan.timeline, { at, label: LOAN_LABEL[next], by: "PSMBFI Loans" }];
      await this.emit({ id: eventId(), type: "loan.updated", occurredAt: at, memberId: loan.memberId, loan: clone(loan), previousStatus });
      if (next === "released") {
        const m = this.member(loan.memberId);
        const acct = m.payoutAccounts.find((a) => a.id === loan.payoutAccountId) ?? m.payoutAccounts[0];
        await this.addPayout(m, { kind: "Loan proceeds", refId: loan.id, amount: loan.principal, acct });
      }
      return clone(loan);
    },

    advanceClaim: async (claimId: string): Promise<Claim> => {
      this.up();
      const claim = this.claims.find((c) => c.id === claimId);
      if (!claim) throw new CoreNotFoundError(`Claim ${claimId}`);
      const next = CLAIM_NEXT[claim.status];
      if (!next) throw new CoreRejectedError(409, "conflict", "This claim has no next step");
      const previousStatus = claim.status;
      const at = nowIso();
      claim.status = next;
      if (["approved", "for_payout", "paid"].includes(next)) claim.amountApproved = claim.amountApproved ?? claim.amountClaimed;
      claim.timeline = [...claim.timeline, { at, label: CLAIM_LABEL[next], by: "PSMBFI Claims" }];
      await this.emit({ id: eventId(), type: "claim.updated", occurredAt: at, memberId: claim.memberId, claim: clone(claim), previousStatus });
      if (next === "paid") {
        const m = this.member(claim.memberId);
        const acct = m.payoutAccounts.find((a) => a.primary) ?? m.payoutAccounts[0];
        await this.addPayout(m, { kind: "Claim benefit", refId: claim.id, amount: claim.amountApproved ?? claim.amountClaimed, acct });
      }
      return clone(claim);
    },

    /** PSMBFI asks for a new copy of one document (e.g. a blurry photo). */
    returnDocument: async (claimId: string, docId: string, note: string): Promise<Claim> => {
      this.up();
      const claim = this.claims.find((c) => c.id === claimId);
      if (!claim) throw new CoreNotFoundError(`Claim ${claimId}`);
      if (!claim.documents.some((d) => d.id === docId)) throw new CoreRejectedError(404, "document_not_found", "Document not on this claim");
      const previousStatus = claim.status;
      const at = nowIso();
      claim.status = "returned";
      claim.documents = claim.documents.map((d) => (d.id === docId ? { ...d, status: "reupload" as const } : d));
      claim.timeline = [...claim.timeline, { at, label: CLAIM_LABEL.returned, by: "PSMBFI Claims", note }];
      await this.emit({ id: eventId(), type: "claim.updated", occurredAt: at, memberId: claim.memberId, claim: clone(claim), previousStatus, note });
      return clone(claim);
    },

    reset: async () => {
      this.load();
    },
  };

  private async addPayout(m: Member, p: { kind: Payout["kind"]; refId: string; amount: number; acct: Member["payoutAccounts"][number] | undefined }) {
    const at = nowIso();
    const po: Payout = {
      id: `PO-${pad(++seq % 1_000_000, 6)}`,
      memberId: m.id,
      memberName: memberName(m),
      kind: p.kind,
      refId: p.refId,
      amount: p.amount,
      provider: p.acct?.provider ?? "LANDBANK",
      channel: p.acct?.kind ?? "bank",
      account: p.acct?.accountNo ?? "",
      status: "sent",
      batchId: null,
      createdAt: at,
      settledAt: null,
      reference: `TRX${String(Date.now()).slice(-8)}`,
    };
    this.payouts.unshift(po);
    await this.emit({ id: eventId(), type: "payout.updated", occurredAt: at, memberId: m.id, payout: clone(po) });
  }
}
