/*
 * THE SEAM TO PSMBFI'S ON-PREM SYSTEMS.
 *
 * Every read and write PS-ACCESS needs from PSMBFI's systems of record (membership, contributions
 * and the MEP, loans, claims, treasury) goes through this one interface. Three implementations:
 *
 *   mock   (core/mock.ts)   generated sample data in memory, for demos and tests
 *   http   (core/http.ts)   calls PSMBFI's Core Gateway API (openapi/core-gateway.json) over a
 *                           VPN / private link, with optional mutual TLS
 *   relay  (core/relay.ts)  PSMBFI's on-prem connector pushes member records to PS-ACCESS and
 *                           collects queued requests from it: no inbound connection into PSMBFI
 *
 * Records cross this seam in PS-ACCESS's own shapes (src/shared/data/types.ts). Mapping PSMBFI's
 * tables and codes to these shapes happens on PSMBFI's side of the Core Gateway (or in the
 * relay connector); see docs/INTEGRATION.md for the field mapping worksheet.
 *
 * Writes carry PS-ACCESS's own reference (`ref`, e.g. LN-2026-002041) and must be idempotent on
 * it: if PS-ACCESS sends the same ref twice (a retry after a timeout), PSMBFI's side returns the
 * record it already created instead of creating a second one.
 */
import type {
  AssistRequest, Beneficiary, CallbackRequest, Claim, ClaimType, Contribution, CoverageLine, Enrolment, EquitySummary, Loan,
  LoanProductId, Member, Payout, PayoutAccount,
} from "@/data/types";
import type { ApiErrorCode, ReferenceData } from "@/api/contract";

export type CoreMode = "mock" | "http" | "relay";

/** Enough to sign a member in: who they are and where to send the one-time code. */
export interface MemberLookup {
  memberId: string;
  mobile: string;
  firstName: string;
  lastName: string;
  status: Member["status"];
}

/** Changes a member asks for in the app. Only the listed fields can change from PS-ACCESS. */
export interface MemberPatch {
  mobile?: string;
  email?: string;
  officeId?: string;
  beneficiaries?: Beneficiary[];
  /** Add a payout account (unverified until PSMBFI checks it). */
  addPayoutAccount?: Omit<PayoutAccount, "id" | "primary" | "verified">;
  /** Make one of the member's accounts the primary. */
  primaryPayoutAccountId?: string;
}

export interface LoanCommand {
  ref: string;
  memberId: string;
  productId: LoanProductId;
  principal: number;
  termMonths: number;
  purpose: string;
  payoutAccountId: string;
  channel: Loan["channel"];
  submittedAt: string;
}

/** A document the member uploaded to PS-ACCESS. PSMBFI downloads it from `downloadUrl` with the integration key. */
export interface DocumentRef {
  docId: string;
  name: string;
  kind: string;
  uploadId: string;
  contentType: string;
  size: number;
  downloadUrl: string;
}

export interface ClaimCommand {
  ref: string;
  memberId: string;
  type: ClaimType;
  claimantName: string;
  claimantRelation: Claim["claimantRelation"];
  incidentDate: string;
  description: string;
  confinementDays?: number;
  hospital?: string;
  amountClaimed: number;
  payoutAccountId: string;
  documents: DocumentRef[];
  submittedAt: string;
}

export interface DocumentCommand {
  claimId: string;
  docId: string;
  document: DocumentRef;
}

export interface AssistCommand {
  ref: string;
  memberId: string;
  kind: AssistRequest["kind"];
  topic: string;
  details: string;
  preferredDate: string | null;
  submittedAt: string;
}

export interface CallbackCommand {
  ref: string;
  memberId: string | null;
  name: string;
  mobile: string;
  topic: string;
  when: string;
  submittedAt: string;
}

export interface EnrolmentCommand {
  ref: string;
  firstName: string;
  middleInitial: string;
  lastName: string;
  rank: string;
  agency: Enrolment["agency"];
  unit: string;
  basePay: number;
  mobile: string;
  email: string;
  idType: string;
  beneficiaries: number;
  via: Enrolment["via"];
  documents: DocumentRef[];
  submittedAt: string;
}

export interface CoreGateway {
  readonly mode: CoreMode;

  /** Is PSMBFI's side answering? */
  health(): Promise<{ ok: boolean; latencyMs: number | null }>;

  /* Reads */
  findMember(query: { memberId?: string; mobile?: string }): Promise<MemberLookup | null>;
  getMember(memberId: string): Promise<Member>;
  getContributions(memberId: string): Promise<Contribution[]>;
  getEquity(memberId: string): Promise<EquitySummary>;
  getCoverage(memberId: string): Promise<CoverageLine[]>;
  listLoans(memberId: string): Promise<Loan[]>;
  listClaims(memberId: string): Promise<Claim[]>;
  listPayouts(memberId: string): Promise<Payout[]>;
  listAssist(memberId: string): Promise<AssistRequest[]>;
  getReference(): Promise<ReferenceData>;

  /* Writes (idempotent on `ref`) */
  updateMember(memberId: string, patch: MemberPatch): Promise<Member>;
  submitLoan(cmd: LoanCommand): Promise<Loan>;
  submitClaim(cmd: ClaimCommand): Promise<Claim>;
  replaceClaimDocument(cmd: DocumentCommand): Promise<Claim>;
  submitAssist(cmd: AssistCommand): Promise<AssistRequest>;
  submitCallback(cmd: CallbackCommand): Promise<CallbackRequest>;
  submitEnrolment(cmd: EnrolmentCommand): Promise<Enrolment>;

  /**
   * Demo servers only: play PSMBFI's back office (presenter tools). Present on the mock gateway,
   * and on the http gateway when it points at the simulator with CORE_SIMULATOR_CONTROL=true.
   */
  readonly backOffice?: {
    advanceLoan(loanId: string): Promise<Loan>;
    advanceClaim(claimId: string): Promise<Claim>;
    reset(): Promise<void>;
  };
}

/** PSMBFI's side did not answer (network down, timeout, 5xx). Reads fall back to cache; writes queue. */
export class CoreUnavailableError extends Error {
  constructor(message = "PSMBFI's systems did not answer") {
    super(message);
    this.name = "CoreUnavailableError";
  }
}

/** PSMBFI's side answered "no" (a business rule). Passed to the member as-is; never retried. */
export class CoreRejectedError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CoreRejectedError";
  }
}

/** The record a command refers to does not exist on PSMBFI's side. */
export class CoreNotFoundError extends CoreRejectedError {
  constructor(what: string) {
    super(404, "not_found", `${what} not found`);
    this.name = "CoreNotFoundError";
  }
}
