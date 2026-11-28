/*
 * PS-ACCESS Member API, version 1: the wire contract between the Member App (phone and web)
 * and the PS-ACCESS API server (server/). Types and route names only, no runtime logic.
 *
 * Source of truth: webapp/src/api/contract.ts. `npm run sync:webapp` (repository root) copies it
 * to the phone app (src/api) and the server (server/src/shared/api). The server validates every
 * request and response against the same shapes and publishes them as OpenAPI at /docs.
 *
 * Conventions
 * - JSON over HTTPS. Dates are ISO 8601 strings; money is a number in pesos (2 decimals).
 * - Errors: HTTP status + { error: { code, message, messageFil?, details? } }. Apps show their own
 *   bilingual words per `code`; `message` is a fallback for codes an older app does not know.
 * - Signed-in calls send `Authorization: Bearer <accessToken>`. Access tokens are short-lived;
 *   the app refreshes them with the refresh token (POST /v1/auth/refresh).
 * - Requests that create something send `Idempotency-Key` (a random id per user action). The
 *   server replays the first answer for a repeated key, so a retry never files a loan twice.
 * - Every request sends `X-Device-Id` (random per install), `X-Client` (app and version) and
 *   `Accept-Language` (en or fil).
 * - Responses carry `X-Request-Id`; member data responses also carry `X-Data-As-Of` and
 *   `X-Data-Stale: 1` when PSMBFI's on-prem systems did not answer and cached records were served.
 */
import type {
  Agency, AppNotification, AssistRequest, BenefitType, Beneficiary, CallbackRequest, Claim, ClaimType, Contribution,
  CoverageLine, Enrolment, EquitySummary, Loan, LoanProduct, LoanProductId, Member, Office, Payout, PayoutAccount,
} from "@/data/types";

export const API_VERSION = "v1";

/* ── Errors ────────────────────────────────────────────── */

/** Machine-readable error codes. Apps map each to plain English and Filipino. */
export type ApiErrorCode =
  | "validation_failed"
  | "unauthenticated"
  | "token_expired"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "account_not_found"
  | "invalid_credentials"
  | "account_locked"
  | "challenge_not_found"
  | "otp_invalid"
  | "otp_expired"
  | "resend_too_soon"
  | "refresh_invalid"
  | "device_not_trusted"
  | "pin_too_simple"
  | "pin_incorrect"
  | "not_eligible"
  | "amount_out_of_range"
  | "term_not_allowed"
  | "account_not_yours"
  | "shares_must_total_100"
  | "duplicate_account"
  | "document_not_found"
  | "idempotency_conflict"
  | "rate_limited"
  | "core_unavailable"
  | "dev_tools_disabled"
  | "internal";

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    messageFil?: string;
    /** For example { triesLeft: 3 }, { retryAfter: 30 }, { reasons: ["..."] }, { field: "pin" }. */
    details?: Record<string, unknown>;
    requestId?: string;
  };
}

/* ── Sign-in and security ──────────────────────────────── */

/** The member as the app's session knows them. */
export interface SessionUser {
  id: string;
  name: string;
  title: string;
  /** The member ID. */
  scope: string;
}

export interface SignInRequest {
  /** Member ID ("PSM-2012-004512") or registered mobile number, in any spacing. */
  account: string;
  pin: string;
  deviceId: string;
}

/** A one-time code was sent by SMS. `devCode` is only present on demo servers (never in production). */
export interface OtpChallenge {
  challengeId: string;
  maskedMobile: string;
  expiresAt: string;
  /** Seconds before a new code can be requested. */
  resendAfter: number;
  devCode?: string;
}

export interface VerifyRequest {
  challengeId: string;
  code: string;
  deviceId: string;
}

export interface ResendRequest {
  challengeId: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  tokenType: "Bearer";
}

export interface AuthSession extends AuthTokens {
  user: SessionUser;
  /** Fingerprint sign-in is turned on for this member on this device. */
  biometric: boolean;
}

export interface RefreshRequest {
  refreshToken: string;
}

export interface SignOutRequest {
  refreshToken?: string;
}

/**
 * Fingerprint sign-in. Turning it on registers the device and returns a secret that the app keeps
 * behind the phone's fingerprint prompt. (Production: a key pair in the Secure Enclave / Android
 * Keystore that signs a server challenge; the request shape stays the same.)
 */
export interface BiometricEnrolRequest {
  deviceId: string;
}
export interface BiometricEnrolResponse {
  deviceId: string;
  deviceSecret: string;
}
export interface BiometricSignInRequest {
  memberId: string;
  deviceId: string;
  deviceSecret: string;
}

/** "I forgot my PIN" (also first-time activation): registered mobile, one-time code, new PIN. */
export interface PinResetStartRequest {
  mobile: string;
}
export interface PinResetVerifyRequest {
  challengeId: string;
  code: string;
}
export interface PinResetVerifyResponse {
  resetToken: string;
}
export interface PinResetCompleteRequest {
  resetToken: string;
  newPin: string;
}

export interface ChangePinRequest {
  currentPin: string;
  newPin: string;
}

/** Money actions ask for a fresh one-time code ("step-up") before they go through. */
export type StepUpPurpose = "loan.apply" | "payout.add";
export interface StepUpRequest {
  purpose: StepUpPurpose;
}
export interface StepUpProof {
  challengeId: string;
  code: string;
}

/* ── The member's records ──────────────────────────────── */

/** Everything the app shows after sign-in, in one call. */
export interface MemberSnapshot {
  member: Member;
  equity: EquitySummary;
  contributions: Contribution[];
  coverage: CoverageLine[];
  loans: Loan[];
  claims: Claim[];
  payouts: Payout[];
  notifications: AppNotification[];
  assist: AssistRequest[];
  /** When PSMBFI's systems last confirmed these records. */
  asOf: string;
  /** True when PSMBFI's systems did not answer and the server returned its last copy. */
  stale: boolean;
}

export interface ContactUpdate {
  mobile?: string;
  email?: string;
}

export interface BeneficiariesUpdate {
  beneficiaries: Beneficiary[];
}

export interface BranchUpdate {
  officeId: string;
}

export interface NewPayoutAccount {
  kind: PayoutAccount["kind"];
  provider: string;
  accountName: string;
  accountNo: string;
}

/** "A copy of my data" (Data Privacy Act, right to access). */
export interface MemberExport extends MemberSnapshot {
  exportedAt: string;
  note: string;
}

/* ── Loans ─────────────────────────────────────────────── */

export interface LoanApplication {
  productId: LoanProductId;
  principal: number;
  termMonths: number;
  purpose: string;
  payoutAccountId: string;
  channel: Loan["channel"];
  /** The one-time code the member typed in the confirm dialog. */
  stepUp: StepUpProof;
}

/* ── Claims and uploads ────────────────────────────────── */

/** POST /v1/uploads (multipart: `file`, `kind`). Photos are kept until a claim or enrolment uses them. */
export interface UploadResult {
  uploadId: string;
  name: string;
  contentType: string;
  size: number;
}

export interface DocumentInput {
  /** What the paper is, in the member's words ("Medical certificate, page 2"). */
  name: string;
  kind: string;
  uploadId: string;
}

export interface ClaimFiling {
  type: ClaimType;
  claimantName: string;
  claimantRelation: Claim["claimantRelation"];
  incidentDate: string;
  description: string;
  confinementDays?: number;
  hospital?: string;
  amountClaimed: number;
  payoutAccountId: string;
  documents: DocumentInput[];
}

export interface DocumentReplacement {
  uploadId: string;
}

/* ── Other requests ────────────────────────────────────── */

export interface AssistInput {
  kind: AssistRequest["kind"];
  topic: string;
  details: string;
  preferredDate: string | null;
}

export interface CallbackInput {
  name: string;
  mobile: string;
  topic: string;
  /** In the member's words: "Tomorrow morning". */
  when: string;
}

/** Digital enrolment (no sign-in). Photos of the ID and selfie are uploaded first. */
export interface EnrolmentInput {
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
  documents?: DocumentInput[];
}

export interface PushTokenInput {
  deviceId: string;
  platform: "ios" | "android" | "web";
  token: string;
}

/* ── Lists, reference data, health ─────────────────────── */

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ReferenceData {
  agencies: Agency[];
  offices: Office[];
  loanProducts: LoanProduct[];
  benefitTypes: BenefitType[];
  banks: string[];
  ewallets: string[];
  mepRate: number;
}

export interface HealthReport {
  status: "ok" | "degraded";
  version: string;
  /**
   * Where member records come from. "mock": sample data inside the server (demos). "http": the
   * server calls PSMBFI's on-prem Core Gateway. "relay": PSMBFI's on-prem connector pushes records
   * to the server and collects requests from it (no inbound connection into PSMBFI's network).
   */
  core: { mode: "mock" | "http" | "relay"; reachable: boolean; latencyMs: number | null };
  outbox: { pending: number; failed: number };
  /** Presenter tools (POST /v1/dev/...) are on. Always off in production. */
  devTools: boolean;
  time: string;
}

/* ── Routes ────────────────────────────────────────────── */

const seg = encodeURIComponent;

/** Every path the apps call, in one place. */
export const ROUTES = {
  signIn: "/v1/auth/sign-in",
  verify: "/v1/auth/verify",
  resend: "/v1/auth/resend",
  refresh: "/v1/auth/refresh",
  signOut: "/v1/auth/sign-out",
  biometricEnrol: "/v1/auth/biometric/enrol",
  biometricSignIn: "/v1/auth/biometric",
  biometricRemove: (deviceId: string) => `/v1/auth/biometric/${seg(deviceId)}`,
  pinResetStart: "/v1/auth/pin-reset/start",
  pinResetVerify: "/v1/auth/pin-reset/verify",
  pinResetComplete: "/v1/auth/pin-reset/complete",
  stepUp: "/v1/auth/step-up",

  bootstrap: "/v1/me/bootstrap",
  me: "/v1/me",
  pin: "/v1/me/pin",
  contact: "/v1/me/contact",
  beneficiaries: "/v1/me/beneficiaries",
  branch: "/v1/me/branch",
  payoutAccounts: "/v1/me/payout-accounts",
  payoutAccountPrimary: (id: string) => `/v1/me/payout-accounts/${seg(id)}/primary`,
  exportData: "/v1/me/export",

  loans: "/v1/loans",
  loan: (id: string) => `/v1/loans/${seg(id)}`,
  claims: "/v1/claims",
  claim: (id: string) => `/v1/claims/${seg(id)}`,
  claimDocument: (id: string, docId: string) => `/v1/claims/${seg(id)}/documents/${seg(docId)}`,
  uploads: "/v1/uploads",
  payouts: "/v1/payouts",
  assist: "/v1/assist",
  notifications: "/v1/notifications",
  notificationRead: (id: string) => `/v1/notifications/${seg(id)}/read`,
  notificationsReadAll: "/v1/notifications/read-all",
  pushToken: "/v1/devices/push-token",

  callbacks: "/v1/callbacks",
  enrolments: "/v1/enrolments",
  reference: "/v1/reference",
  health: "/health/ready",

  /** Presenter tools: play PSMBFI's part in a demo. Only on servers started with DEV_TOOLS=true. */
  devAdvanceLoan: (id: string) => `/v1/dev/loans/${seg(id)}/advance`,
  devAdvanceClaim: (id: string) => `/v1/dev/claims/${seg(id)}/advance`,
  devReset: "/v1/dev/reset",
} as const;

export type { CallbackRequest };
