/*
 * JSON Schemas of the Core Gateway API (what PSMBFI's side exposes for CORE_MODE=http).
 * Records reuse the Member API's shapes; commands are what PS-ACCESS sends. The simulator
 * validates against these, and they become openapi/core-gateway.json.
 */
import Type from "typebox";
import * as S from "../http/schemas";

const Str = Type.String;
const Opt = Type.Optional;

export const Items = <T extends Parameters<typeof Type.Array>[0]>(t: T) => Type.Object({ items: Type.Array(t) });

export const MemberLookup = Type.Object(
  { memberId: Str(), mobile: Str(), firstName: Str(), lastName: Str(), status: S.Lit("active", "pending", "lapsed", "retired") },
  { title: "MemberLookup", description: "Enough to sign a member in and send the one-time code" },
);

export const LookupQuery = Type.Object({ memberId: Opt(Str()), mobile: Opt(Str({ description: "Digits; 09… or 639… forms are the same number" })) });

export const MemberPatch = Type.Object(
  {
    mobile: Opt(Str()),
    email: Opt(Str()),
    officeId: Opt(Str()),
    beneficiaries: Opt(Type.Array(S.Beneficiary)),
    addPayoutAccount: Opt(Type.Object({ kind: S.Lit("bank", "ewallet"), provider: Str(), accountName: Str(), accountNo: Str() })),
    primaryPayoutAccountId: Opt(Str()),
  },
  { title: "MemberPatch", description: "Only these fields can change from PS-ACCESS. Answer 422 with an error code if a rule is broken." },
);

const ref = Str({ description: "PS-ACCESS's reference. Idempotent: the same ref twice returns the existing record (200)." });
const submittedAt = Str({ description: "When the member pressed Send (ISO 8601)" });

export const DocumentRef = Type.Object(
  { docId: Str(), name: Str(), kind: Str(), uploadId: Str(), contentType: Str(), size: Type.Integer(), downloadUrl: Str({ description: "GET with the integration key" }) },
  { title: "DocumentRef" },
);

export const LoanCommand = Type.Object(
  { ref, memberId: Str(), productId: S.LoanProductId, principal: Type.Number(), termMonths: Type.Integer(), purpose: Str(), payoutAccountId: Str({ description: "Empty: a cheque at the member's branch" }), channel: S.Lit("Member App", "Member portal", "RSO counter"), submittedAt },
  { title: "LoanCommand" },
);

export const ClaimCommand = Type.Object(
  {
    ref,
    memberId: Str(),
    type: S.ClaimType,
    claimantName: Str(),
    claimantRelation: S.ClaimantRelation,
    incidentDate: Str(),
    description: Str(),
    confinementDays: Opt(Type.Integer()),
    hospital: Opt(Str()),
    amountClaimed: Type.Number(),
    payoutAccountId: Str(),
    documents: Type.Array(DocumentRef),
    submittedAt,
  },
  { title: "ClaimCommand" },
);

export const DocumentBody = Type.Object({ document: DocumentRef }, { title: "DocumentReplacementCommand" });

export const AssistCommand = Type.Object(
  { ref, memberId: Str(), kind: S.Lit("legal", "travel"), topic: Str(), details: Str(), preferredDate: Type.Union([Str(), Type.Null()]), submittedAt },
  { title: "AssistCommand" },
);

export const CallbackCommand = Type.Object(
  { ref, memberId: Type.Union([Str(), Type.Null()]), name: Str(), mobile: Str(), topic: Str(), when: Str(), submittedAt },
  { title: "CallbackCommand" },
);

export const EnrolmentCommand = Type.Object(
  {
    ref,
    firstName: Str(),
    middleInitial: Str(),
    lastName: Str(),
    rank: Str(),
    agency: S.AgencyCode,
    unit: Str(),
    basePay: Type.Number(),
    mobile: Str(),
    email: Str(),
    idType: Str(),
    beneficiaries: Type.Integer(),
    via: S.Lit("Member App", "Agency coordinator", "RSO counter"),
    documents: Type.Array(DocumentRef),
    submittedAt,
  },
  { title: "EnrolmentCommand" },
);
