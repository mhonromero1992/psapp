/*
 * JSON Schemas (TypeBox) for every record and request on the wire. They validate requests,
 * shape responses (fields not listed here are never sent) and become the OpenAPI document.
 * They mirror src/shared/data/types.ts and src/shared/api/contract.ts; test/schemas.test.ts
 * checks that real records pass through them unchanged.
 */
import Type, { type Static, type TSchema } from "typebox";

const S = Type.String;
const N = Type.Number;
const I = Type.Integer;
const B = Type.Boolean;
const Opt = Type.Optional;
const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);
/** A closed set of strings ({ enum: [...] }), typed as their union. */
export const Lit = <const T extends readonly [string, ...string[]]>(...values: T) => Type.Unsafe<T[number]>({ type: "string", enum: [...values] } as unknown as TSchema);
const Obj = Type.Object;
const Arr = Type.Array;

export const SyncState = Lit("queued", "synced");
export const AgencyCode = Lit("PNP", "BFP", "PCG", "BuCor", "BI", "OTS", "MMDA", "LTO", "NAMRIA", "PPSC", "DENR", "NAPOLCOM", "PDEA", "LTFRB", "SBMA", "PNPA");

export const Agency = Obj({ code: AgencyCode, name: S(), uniformed: B(), payrollOffice: S() }, { title: "Agency" });
export const Office = Obj({ id: S(), name: S(), region: S(), city: S(), street: S(), hours: S(), kind: Lit("head", "rso") }, { title: "Office" });

export const Beneficiary = Obj(
  { id: S(), name: S({ minLength: 2 }), relation: Lit("Spouse", "Child", "Parent", "Sibling"), birthDate: S(), share: N({ minimum: 0, maximum: 100 }), dependentCover: B() },
  { title: "Beneficiary" },
);

export const PayoutAccount = Obj(
  { id: S(), kind: Lit("bank", "ewallet"), provider: S(), accountName: S(), accountNo: S(), primary: B(), verified: B() },
  { title: "PayoutAccount" },
);

export const Member = Obj(
  {
    id: S(),
    firstName: S(),
    middleInitial: S(),
    lastName: S(),
    sex: Lit("F", "M"),
    birthDate: S(),
    rank: S(),
    category: Lit("uniformed", "civilian"),
    agency: AgencyCode,
    unit: S(),
    officeId: S(),
    joinedAt: S(),
    status: Lit("active", "pending", "lapsed", "retired"),
    basePay: N(),
    mobile: S(),
    email: S(),
    city: S(),
    province: S(),
    beneficiaries: Arr(Beneficiary),
    payoutAccounts: Arr(PayoutAccount),
    atdOnFile: B(),
    kycVerified: B(),
    dpaConsentAt: Nullable(S()),
    missedMonths: I(),
  },
  { title: "Member" },
);

export const Contribution = Obj({ period: S(), amount: N(), postedAt: S(), source: Lit("ATD", "Over the counter", "Online"), reference: S() }, { title: "Contribution" });

export const EquitySummary = Obj(
  { equityValue: N(), totalContributions: N(), dividends: N(), months: I(), monthly: N(), history: Arr(Obj({ period: S(), equity: N(), contributed: N() })) },
  { title: "EquitySummary" },
);

export const CoverageLine = Obj({ id: S(), label: S(), labelFil: S(), amount: Nullable(N()), detail: S() }, { title: "CoverageLine" });

export const LoanProductId = Lit("SLP", "KAB", "EML", "CAL", "MPL", "POL");
export const LoanProduct = Obj(
  {
    id: LoanProductId,
    name: S(),
    short: S(),
    purpose: S(),
    purposeFil: S(),
    maxAmount: Nullable(N()),
    minAmount: N(),
    rate: N(),
    terms: Arr(I()),
    processingDays: I(),
    eligibility: Arr(S()),
    requirements: Arr(S()),
    ribbon: Arr(S()),
  },
  { title: "LoanProduct" },
);

export const LoanStatus = Lit("submitted", "evaluation", "approved", "for_release", "released", "paid", "returned", "rejected");
export const TimelineEvent = Obj({ at: S(), label: S(), by: Opt(S()), note: Opt(S()) }, { title: "TimelineEvent" });

export const Loan = Obj(
  {
    id: S(),
    memberId: S(),
    productId: LoanProductId,
    principal: N(),
    rate: N(),
    termMonths: I(),
    monthly: N(),
    purpose: S(),
    appliedAt: S(),
    status: LoanStatus,
    channel: Lit("Member App", "Member portal", "RSO counter"),
    officeId: S(),
    payoutAccountId: Nullable(S()),
    payoutLabel: S(),
    releasedAt: Nullable(S()),
    paidInstallments: I(),
    balance: N(),
    timeline: Arr(TimelineEvent),
    makerName: Nullable(S()),
    checkerName: Nullable(S()),
    risk: Lit("low", "medium", "high"),
    syncState: Opt(SyncState),
  },
  { title: "Loan" },
);

export const ClaimType = Lit("AHB", "IHB", "WIA", "KIA", "DEATH", "DISABILITY", "DFI", "MER");
export const BenefitType = Obj(
  { id: ClaimType, name: S(), nameFil: S(), description: S(), schedule: S(), documents: Arr(S()), filer: Lit("member", "beneficiary") },
  { title: "BenefitType" },
);
export const ClaimStatus = Lit("submitted", "docs_review", "evaluation", "approved", "for_payout", "paid", "returned", "denied");
export const ClaimDocument = Obj({ id: S(), name: S(), kind: S(), status: Lit("received", "verified", "reupload"), preview: Opt(S()) }, { title: "ClaimDocument" });
export const ClaimantRelation = Lit("Member", "Spouse", "Child", "Parent", "Sibling");

export const Claim = Obj(
  {
    id: S(),
    memberId: S(),
    type: ClaimType,
    claimantName: S(),
    claimantRelation: ClaimantRelation,
    incidentDate: S(),
    filedAt: S(),
    amountClaimed: N(),
    amountApproved: Nullable(N()),
    status: ClaimStatus,
    documents: Arr(ClaimDocument),
    timeline: Arr(TimelineEvent),
    description: S(),
    confinementDays: Opt(I()),
    hospital: Opt(S()),
    assignee: S(),
    payoutLabel: S(),
    officeId: S(),
    syncState: Opt(SyncState),
  },
  { title: "Claim" },
);

export const Enrolment = Obj(
  {
    id: S(),
    firstName: S(),
    lastName: S(),
    middleInitial: S(),
    rank: S(),
    agency: AgencyCode,
    unit: S(),
    basePay: N(),
    mobile: S(),
    email: S(),
    submittedAt: S(),
    status: Lit("submitted", "id_check", "for_approval", "approved", "returned"),
    via: Lit("Member App", "Agency coordinator", "RSO counter"),
    idType: S(),
    idMatch: N(),
    mafSigned: B(),
    atdSigned: B(),
    beneficiaries: I(),
    note: Opt(S()),
  },
  { title: "Enrolment" },
);

export const Payout = Obj(
  {
    id: S(),
    memberId: S(),
    memberName: S(),
    kind: Lit("Loan proceeds", "Claim benefit", "Refund", "Experience refund"),
    refId: S(),
    amount: N(),
    provider: S(),
    channel: Lit("bank", "ewallet"),
    account: S(),
    status: Lit("queued", "for_approval", "approved", "sent", "settled", "failed"),
    batchId: Nullable(S()),
    createdAt: S(),
    settledAt: Nullable(S()),
    reference: Nullable(S()),
  },
  { title: "Payout" },
);

export const Tone = Lit("info", "positive", "caution", "negative");
export const AppNotification = Obj(
  { id: S(), audience: Type.Literal("member"), targetId: S(), title: S(), titleFil: Opt(S()), body: S(), bodyFil: Opt(S()), at: S(), read: B(), link: Nullable(S()), tone: Tone },
  { title: "AppNotification" },
);

export const AssistRequest = Obj(
  {
    id: S(),
    memberId: S(),
    kind: Lit("legal", "travel"),
    topic: S(),
    details: S(),
    preferredDate: Nullable(S()),
    status: Lit("received", "scheduled", "in_progress", "closed"),
    createdAt: S(),
    handler: Nullable(S()),
    nextStep: Nullable(S()),
    syncState: Opt(SyncState),
  },
  { title: "AssistRequest" },
);

export const CallbackRequest = Obj({ id: S(), memberId: Nullable(S()), name: S(), mobile: S(), topic: S(), when: S(), createdAt: S() }, { title: "CallbackRequest" });

/* ── Contract: requests and responses ──────────────────── */

const Pin = S({ pattern: "^\\d{6}$", description: "6 numbers" });
const Code = S({ pattern: "^\\d{6}$", description: "6-number one-time code" });

export const ErrorBody = Obj(
  { error: Obj({ code: S(), message: S(), messageFil: Opt(S()), details: Opt(Type.Record(S(), Type.Unknown())), requestId: Opt(S()) }) },
  { title: "Error" },
);

export const SessionUser = Obj({ id: S(), name: S(), title: S(), scope: S() }, { title: "SessionUser" });
export const OtpChallenge = Obj(
  { challengeId: S(), maskedMobile: S(), expiresAt: S(), resendAfter: I(), devCode: Opt(S({ description: "Demo servers only (SMS_MODE=console). Never in production." })) },
  { title: "OtpChallenge" },
);
export const AuthTokens = Obj({ accessToken: S(), refreshToken: S(), expiresIn: I(), tokenType: Type.Literal("Bearer") }, { title: "AuthTokens" });
export const AuthSession = Obj(
  { accessToken: S(), refreshToken: S(), expiresIn: I(), tokenType: Type.Literal("Bearer"), user: SessionUser, biometric: B() },
  { title: "AuthSession" },
);

export const SignInRequest = Obj({ account: S({ minLength: 3, maxLength: 40 }), pin: Pin, deviceId: S({ minLength: 4, maxLength: 120 }) });
export const VerifyRequest = Obj({ challengeId: S(), code: Code, deviceId: S({ minLength: 4, maxLength: 120 }) });
export const ResendRequest = Obj({ challengeId: S() });
export const RefreshRequest = Obj({ refreshToken: S({ minLength: 10 }) });
export const SignOutRequest = Obj({ refreshToken: Opt(S()) });
export const BiometricEnrolRequest = Obj({ deviceId: S({ minLength: 4, maxLength: 120 }) });
export const BiometricEnrolResponse = Obj({ deviceId: S(), deviceSecret: S() });
export const BiometricSignInRequest = Obj({ memberId: S(), deviceId: S(), deviceSecret: S() });
export const PinResetStartRequest = Obj({ mobile: S({ minLength: 7, maxLength: 20 }) });
export const PinResetVerifyRequest = Obj({ challengeId: S(), code: Code });
export const PinResetVerifyResponse = Obj({ resetToken: S() });
export const PinResetCompleteRequest = Obj({ resetToken: S(), newPin: Pin });
export const ChangePinRequest = Obj({ currentPin: Pin, newPin: Pin });
export const StepUpPurpose = Lit("loan.apply", "payout.add");
export const StepUpRequest = Obj({ purpose: StepUpPurpose });
export const StepUpProof = Obj({ challengeId: S(), code: Code });

export const MemberSnapshot = Obj(
  {
    member: Member,
    equity: EquitySummary,
    contributions: Arr(Contribution),
    coverage: Arr(CoverageLine),
    loans: Arr(Loan),
    claims: Arr(Claim),
    payouts: Arr(Payout),
    notifications: Arr(AppNotification),
    assist: Arr(AssistRequest),
    asOf: S(),
    stale: B(),
  },
  { title: "MemberSnapshot" },
);
export const MemberExport = Type.Intersect([MemberSnapshot, Obj({ exportedAt: S(), note: S() })], { title: "MemberExport" });

export const ContactUpdate = Obj({ mobile: Opt(S({ pattern: "^[0-9 +()-]{10,20}$" })), email: Opt(S({ maxLength: 120 })) });
export const BeneficiariesUpdate = Obj({ beneficiaries: Arr(Beneficiary, { maxItems: 10 }) });
export const BranchUpdate = Obj({ officeId: S() });
export const NewPayoutAccount = Obj({ kind: Lit("bank", "ewallet"), provider: S({ minLength: 2 }), accountName: S({ minLength: 2, maxLength: 120 }), accountNo: S({ minLength: 6, maxLength: 30 }) });

export const LoanApplication = Obj({
  productId: LoanProductId,
  principal: N({ exclusiveMinimum: 0 }),
  termMonths: I({ minimum: 1 }),
  purpose: S({ minLength: 3, maxLength: 300 }),
  payoutAccountId: S(),
  channel: Lit("Member App", "Member portal", "RSO counter"),
  stepUp: StepUpProof,
});

export const UploadResult = Obj({ uploadId: S(), name: S(), contentType: S(), size: I() }, { title: "UploadResult" });
export const DocumentInput = Obj({ name: S({ minLength: 1, maxLength: 160 }), kind: S({ maxLength: 60 }), uploadId: S() });
export const ClaimFiling = Obj({
  type: ClaimType,
  claimantName: S({ minLength: 2, maxLength: 120 }),
  claimantRelation: ClaimantRelation,
  incidentDate: S(),
  description: S({ maxLength: 2000 }),
  confinementDays: Opt(I({ minimum: 0, maximum: 365 })),
  hospital: Opt(S({ maxLength: 200 })),
  amountClaimed: N({ minimum: 0 }),
  payoutAccountId: S(),
  documents: Arr(DocumentInput, { minItems: 1, maxItems: 30 }),
});
export const DocumentReplacement = Obj({ uploadId: S() });

export const AssistInput = Obj({ kind: Lit("legal", "travel"), topic: S({ minLength: 2, maxLength: 120 }), details: S({ minLength: 3, maxLength: 2000 }), preferredDate: Nullable(S()) });
export const CallbackInput = Obj({ name: S({ minLength: 2, maxLength: 120 }), mobile: S({ minLength: 7, maxLength: 20 }), topic: S({ maxLength: 120 }), when: S({ maxLength: 80 }) });
export const EnrolmentInput = Obj({
  firstName: S({ minLength: 1, maxLength: 80 }),
  middleInitial: S({ maxLength: 2 }),
  lastName: S({ minLength: 1, maxLength: 80 }),
  rank: S({ maxLength: 80 }),
  agency: AgencyCode,
  unit: S({ maxLength: 160 }),
  basePay: N({ minimum: 0 }),
  mobile: S({ minLength: 7, maxLength: 20 }),
  email: S({ maxLength: 120 }),
  idType: S({ maxLength: 80 }),
  beneficiaries: I({ minimum: 0, maximum: 10 }),
  via: Lit("Member App", "Agency coordinator", "RSO counter"),
  documents: Opt(Arr(DocumentInput, { maxItems: 6 })),
});
export const PushTokenInput = Obj({ deviceId: S(), platform: Lit("ios", "android", "web"), token: S({ minLength: 8, maxLength: 4096 }) });

export const Page = <T extends TSchema>(item: T) => Obj({ items: Arr(item), nextCursor: Nullable(S()) });

export const ReferenceData = Obj(
  { agencies: Arr(Agency), offices: Arr(Office), loanProducts: Arr(LoanProduct), benefitTypes: Arr(BenefitType), banks: Arr(S()), ewallets: Arr(S()), mepRate: N() },
  { title: "ReferenceData" },
);

export const HealthReport = Obj(
  {
    status: Lit("ok", "degraded"),
    version: S(),
    core: Obj({ mode: Lit("mock", "http", "relay"), reachable: B(), latencyMs: Nullable(N()) }),
    outbox: Obj({ pending: I(), failed: I() }),
    devTools: B(),
    time: S(),
  },
  { title: "HealthReport" },
);

export const IdParam = Obj({ id: S({ minLength: 1, maxLength: 80 }) });

/** Standard error responses for the OpenAPI document. */
export const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [c, ErrorBody]));

export type TMember = Static<typeof Member>;
