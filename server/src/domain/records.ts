/*
 * Building records from members' requests, and the words of their notifications. Used by the
 * mock core (as PSMBFI's side would) and by PS-ACCESS itself for requests that wait in the
 * outbox while PSMBFI's systems are offline. Mirrors the apps' sample logic (store/db.ts) so
 * the server and the sample data behave the same.
 */
import { BENEFIT_BY_ID, LOAN_PRODUCT_BY_ID } from "@/data/reference";
import { amortization, maskAccount, TODAY } from "@/lib/format";
import type { AppNotification, AssistRequest, CallbackRequest, Claim, ClaimStatus, Enrolment, Loan, LoanStatus, Member } from "@/data/types";
import type { AssistCommand, CallbackCommand, ClaimCommand, EnrolmentCommand, LoanCommand } from "../core/gateway";

/** The prototype clock: never earlier than the sample data's "today" (2026-11-23). */
export const nowIso = () => new Date(Math.max(Date.now(), TODAY.getTime())).toISOString();
const round2 = (n: number) => Math.round(n * 100) / 100;

export const LOAN_LABEL: Record<LoanStatus, string> = {
  submitted: "Application submitted",
  evaluation: "Credit evaluation started",
  approved: "Approved by loans officer",
  for_release: "Sent to treasury for release",
  released: "Proceeds released",
  paid: "Fully paid",
  returned: "Returned to member for correction",
  rejected: "Application declined",
};

export const CLAIM_LABEL: Record<ClaimStatus, string> = {
  submitted: "Claim filed",
  docs_review: "Documents under review",
  evaluation: "Benefit evaluation",
  approved: "Benefit approved",
  for_payout: "Queued for payout",
  paid: "Paid to account",
  returned: "Returned for missing documents",
  denied: "Claim denied",
};

/** The next step PSMBFI's back office takes (presenter tools). */
export const LOAN_NEXT: Partial<Record<LoanStatus, LoanStatus>> = { submitted: "evaluation", evaluation: "approved", approved: "for_release", for_release: "released" };
export const CLAIM_NEXT: Partial<Record<ClaimStatus, ClaimStatus>> = { submitted: "docs_review", docs_review: "evaluation", evaluation: "approved", approved: "for_payout", for_payout: "paid" };

export function accountLabel(m: Member | undefined, accountId: string | null) {
  const acct = m?.payoutAccounts.find((a) => a.id === accountId) ?? m?.payoutAccounts.find((a) => a.primary);
  return acct ? `${acct.provider} ${maskAccount(acct.accountNo)}` : "Cheque at your RSO";
}

export function buildLoan(cmd: LoanCommand, member: Member | undefined): Loan {
  const p = LOAN_PRODUCT_BY_ID[cmd.productId];
  return {
    id: cmd.ref,
    memberId: cmd.memberId,
    productId: cmd.productId,
    principal: cmd.principal,
    rate: p.rate,
    termMonths: cmd.termMonths,
    monthly: round2(amortization(cmd.principal, p.rate, cmd.termMonths)),
    purpose: cmd.purpose,
    appliedAt: cmd.submittedAt,
    status: "submitted",
    channel: cmd.channel,
    officeId: member?.officeId ?? "HO",
    payoutAccountId: cmd.payoutAccountId,
    payoutLabel: accountLabel(member, cmd.payoutAccountId),
    releasedAt: null,
    paidInstallments: 0,
    balance: cmd.principal,
    timeline: [{ at: cmd.submittedAt, label: LOAN_LABEL.submitted, note: `Filed through the ${cmd.channel}` }],
    makerName: null,
    checkerName: null,
    risk: "low",
  };
}

export function buildClaim(cmd: ClaimCommand, member: Member | undefined, assignee = "Kristine A. Domingo"): Claim {
  const n = cmd.documents.length;
  return {
    id: cmd.ref,
    memberId: cmd.memberId,
    type: cmd.type,
    claimantName: cmd.claimantName,
    claimantRelation: cmd.claimantRelation,
    incidentDate: cmd.incidentDate,
    filedAt: cmd.submittedAt,
    amountClaimed: cmd.amountClaimed,
    amountApproved: null,
    status: "submitted",
    documents: cmd.documents.map((d) => ({ id: d.docId, name: d.name, kind: d.kind, status: "received" as const })),
    timeline: [{ at: cmd.submittedAt, label: CLAIM_LABEL.submitted, note: `${n} document${n === 1 ? "" : "s"} attached in the Member App` }],
    description: cmd.description,
    confinementDays: cmd.confinementDays,
    hospital: cmd.hospital,
    assignee,
    payoutLabel: accountLabel(member, cmd.payoutAccountId),
    officeId: member?.officeId ?? "HO",
  };
}

export function buildAssist(cmd: AssistCommand): AssistRequest {
  return {
    id: cmd.ref,
    memberId: cmd.memberId,
    kind: cmd.kind,
    topic: cmd.topic,
    details: cmd.details,
    preferredDate: cmd.preferredDate,
    status: "received",
    createdAt: cmd.submittedAt,
    handler: null,
    nextStep: "The Legal & Travel Desk will call you within one working day.",
  };
}

export function buildCallback(cmd: CallbackCommand): CallbackRequest {
  return { id: cmd.ref, memberId: cmd.memberId, name: cmd.name, mobile: cmd.mobile, topic: cmd.topic, when: cmd.when, createdAt: cmd.submittedAt };
}

export function buildEnrolment(cmd: EnrolmentCommand): Enrolment {
  return {
    id: cmd.ref,
    firstName: cmd.firstName,
    lastName: cmd.lastName,
    middleInitial: cmd.middleInitial,
    rank: cmd.rank,
    agency: cmd.agency,
    unit: cmd.unit,
    basePay: cmd.basePay,
    mobile: cmd.mobile,
    email: cmd.email,
    submittedAt: cmd.submittedAt,
    status: "submitted",
    via: cmd.via,
    idType: cmd.idType,
    idMatch: 0.94,
    mafSigned: true,
    atdSigned: true,
    beneficiaries: cmd.beneficiaries,
  };
}

/* ── Notification words (the same as the apps' sample data) ── */

export type NoteInput = Omit<AppNotification, "id" | "at" | "read" | "audience" | "targetId">;

export function loanReceivedNote(loan: Loan, queued: boolean): NoteInput {
  const p = LOAN_PRODUCT_BY_ID[loan.productId];
  if (queued) {
    return {
      title: `${p.name} application saved`,
      titleFil: `Na-save ang iyong ${p.name} application`,
      body: `${loan.id} · PSMBFI's office systems are offline. We will send it automatically when they are back.`,
      bodyFil: `${loan.id} · Offline ang sistema ng PSMBFI. Kusa namin itong ipapadala pagbalik nila.`,
      link: `/member/loans/${loan.id}`,
      tone: "caution",
    };
  }
  return {
    title: `${p.name} application received`,
    titleFil: `Natanggap ang iyong ${p.name} application`,
    body: `${loan.id} · We'll review it within ${p.processingDays} working days.`,
    bodyFil: `${loan.id} · Susuriin namin ito sa loob ng ${p.processingDays} araw ng trabaho.`,
    link: `/member/loans/${loan.id}`,
    tone: "info",
  };
}

export function loanStatusNote(loan: Loan, note?: string): NoteInput | null {
  const p = LOAN_PRODUCT_BY_ID[loan.productId];
  const msg: Partial<Record<LoanStatus, [string, string, AppNotification["tone"]]>> = {
    evaluation: [`Your ${p.name} is being reviewed`, `Sinusuri na ang iyong ${p.name}`, "info"],
    approved: [`Your ${p.name} is approved`, `Aprubado na ang iyong ${p.name}`, "positive"],
    released: [`${p.name}: money sent to your account`, `${p.name}: naipadala na ang pera sa iyong account`, "positive"],
    returned: [`Your ${p.name} needs a correction`, `May kailangang ayusin sa iyong ${p.name}`, "caution"],
    rejected: [`Your ${p.name} was not approved`, `Hindi naaprubahan ang iyong ${p.name}`, "negative"],
  };
  const m = msg[loan.status];
  return m ? { title: m[0], titleFil: m[1], body: note ? `${loan.id} · ${note}` : loan.id, link: `/member/loans/${loan.id}`, tone: m[2] } : null;
}

export function claimReceivedNote(claim: Claim, queued: boolean): NoteInput {
  const b = BENEFIT_BY_ID[claim.type];
  if (queued) {
    return {
      title: `${b.name} claim saved`,
      titleFil: `Na-save ang iyong claim: ${b.nameFil}`,
      body: `${claim.id} · PSMBFI's office systems are offline. We will send it automatically when they are back.`,
      bodyFil: `${claim.id} · Offline ang sistema ng PSMBFI. Kusa namin itong ipapadala pagbalik nila.`,
      link: `/member/claims/${claim.id}`,
      tone: "caution",
    };
  }
  return {
    title: `${b.name} claim received`,
    titleFil: `Natanggap ang iyong claim: ${b.nameFil}`,
    body: `${claim.id} · We'll check your documents within 2 working days.`,
    bodyFil: `${claim.id} · Susuriin namin ang mga dokumento sa loob ng 2 araw ng trabaho.`,
    link: `/member/claims/${claim.id}`,
    tone: "info",
  };
}

export function claimStatusNote(claim: Claim, note?: string): NoteInput | null {
  const msg: Partial<Record<ClaimStatus, [string, string, AppNotification["tone"]]>> = {
    docs_review: ["We're checking your claim documents", "Sinusuri na namin ang iyong mga dokumento", "info"],
    evaluation: ["Your claim is being evaluated", "Sinusuri na ang iyong claim", "info"],
    approved: ["Your claim is approved", "Aprubado na ang iyong claim", "positive"],
    paid: ["Your claim was paid to your account", "Naipadala na ang bayad sa iyong claim", "positive"],
    returned: ["Your claim needs another document", "May kulang na dokumento sa iyong claim", "caution"],
    denied: ["Your claim was not approved", "Hindi naaprubahan ang iyong claim", "negative"],
  };
  const m = msg[claim.status];
  return m ? { title: m[0], titleFil: m[1], body: note ? `${claim.id} · ${note}` : claim.id, link: `/member/claims/${claim.id}`, tone: m[2] } : null;
}

export function assistReceivedNote(req: AssistRequest): NoteInput {
  return { title: "Assistance request received", titleFil: "Natanggap ang iyong request", body: `${req.id} · ${req.topic}`, link: "/member/assist", tone: req.syncState === "queued" ? "caution" : "info" };
}

export function callbackNote(cb: CallbackRequest): NoteInput {
  return {
    title: "We'll call you back",
    titleFil: "Tatawagan ka namin",
    body: `${cb.when} · about ${cb.topic.toLowerCase()}`,
    bodyFil: `${cb.when} · tungkol sa ${cb.topic.toLowerCase()}`,
    link: null,
    tone: "info",
  };
}
