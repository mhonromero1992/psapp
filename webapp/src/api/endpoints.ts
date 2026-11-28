/*
 * Typed calls for every PS-ACCESS Member API route (see ./contract). Shared by the web version and
 * the phone app; copied by `npm run sync:webapp`. Screens never call these directly: they go
 * through the app's member service (api/index.ts), which also runs the sample-data mode.
 */
import type {
  AssistInput, AuthSession, AuthTokens, BeneficiariesUpdate, BiometricEnrolResponse, BiometricSignInRequest, BranchUpdate,
  CallbackInput, CallbackRequest, ChangePinRequest, ClaimFiling, ContactUpdate, DocumentReplacement, EnrolmentInput, HealthReport,
  LoanApplication, MemberExport, MemberSnapshot, NewPayoutAccount, OtpChallenge, Page, PinResetVerifyResponse, PushTokenInput,
  ReferenceData, SignInRequest, StepUpPurpose, UploadResult, VerifyRequest,
} from "./contract";
import { ROUTES } from "./contract";
import type { Http } from "./http";
import type { AppNotification, AssistRequest, Claim, Enrolment, Loan, Member, Payout } from "@/data/types";

export function createEndpoints(http: Http) {
  const anon = { anonymous: true } as const;
  const once = (key?: string) => ({ idempotencyKey: key ?? (true as const) });

  return {
    auth: {
      signIn: (body: SignInRequest) => http.post<OtpChallenge>(ROUTES.signIn, body, anon),
      verify: (body: VerifyRequest) => http.post<AuthSession>(ROUTES.verify, body, anon),
      resend: (challengeId: string) => http.post<OtpChallenge>(ROUTES.resend, { challengeId }, anon),
      refresh: (refreshToken: string) => http.post<AuthTokens>(ROUTES.refresh, { refreshToken }, anon),
      /** Needs only the refresh token, so it works after the access token has expired. */
      signOut: (refreshToken?: string) => http.post<void>(ROUTES.signOut, { refreshToken }, anon),
      biometricEnrol: (deviceId: string) => http.post<BiometricEnrolResponse>(ROUTES.biometricEnrol, { deviceId }),
      biometricRemove: (deviceId: string) => http.del<void>(ROUTES.biometricRemove(deviceId)),
      biometricSignIn: (body: BiometricSignInRequest) => http.post<AuthSession>(ROUTES.biometricSignIn, body, anon),
      pinResetStart: (mobile: string) => http.post<OtpChallenge>(ROUTES.pinResetStart, { mobile }, anon),
      pinResetVerify: (challengeId: string, code: string) => http.post<PinResetVerifyResponse>(ROUTES.pinResetVerify, { challengeId, code }, anon),
      pinResetComplete: (resetToken: string, newPin: string) => http.post<void>(ROUTES.pinResetComplete, { resetToken, newPin }, anon),
      stepUp: (purpose: StepUpPurpose) => http.post<OtpChallenge>(ROUTES.stepUp, { purpose }),
    },
    me: {
      bootstrap: () => http.request<MemberSnapshot>("GET", ROUTES.bootstrap),
      get: () => http.get<Member>(ROUTES.me),
      changePin: (body: ChangePinRequest) => http.put<void>(ROUTES.pin, body),
      contact: (body: ContactUpdate) => http.patch<Member>(ROUTES.contact, body),
      beneficiaries: (body: BeneficiariesUpdate) => http.put<Member>(ROUTES.beneficiaries, body),
      branch: (body: BranchUpdate) => http.put<Member>(ROUTES.branch, body),
      addPayoutAccount: (body: NewPayoutAccount, key?: string) => http.post<Member>(ROUTES.payoutAccounts, body, once(key)),
      makePrimary: (accountId: string) => http.put<Member>(ROUTES.payoutAccountPrimary(accountId)),
      exportData: () => http.get<MemberExport>(ROUTES.exportData),
    },
    loans: {
      list: () => http.get<Page<Loan>>(ROUTES.loans),
      get: (id: string) => http.get<Loan>(ROUTES.loan(id)),
      apply: (body: LoanApplication, key?: string) => http.post<Loan>(ROUTES.loans, body, once(key)),
    },
    claims: {
      list: () => http.get<Page<Claim>>(ROUTES.claims),
      get: (id: string) => http.get<Claim>(ROUTES.claim(id)),
      file: (body: ClaimFiling, key?: string) => http.post<Claim>(ROUTES.claims, body, once(key)),
      replaceDocument: (claimId: string, docId: string, body: DocumentReplacement) => http.put<Claim>(ROUTES.claimDocument(claimId, docId), body),
    },
    uploads: {
      /** Signed-in members and enrolling applicants can upload; enrolment uploads go without a token. */
      send: (form: FormData, anonymous = false) => http.upload<UploadResult>(ROUTES.uploads, form, { anonymous }),
    },
    payouts: {
      list: () => http.get<Page<Payout>>(ROUTES.payouts),
    },
    assist: {
      list: () => http.get<Page<AssistRequest>>(ROUTES.assist),
      create: (body: AssistInput, key?: string) => http.post<AssistRequest>(ROUTES.assist, body, once(key)),
    },
    notifications: {
      list: () => http.get<Page<AppNotification>>(ROUTES.notifications),
      read: (id: string) => http.post<void>(ROUTES.notificationRead(id)),
      readAll: () => http.post<void>(ROUTES.notificationsReadAll),
      pushToken: (body: PushTokenInput) => http.post<void>(ROUTES.pushToken, body),
    },
    callbacks: {
      /** Works signed in (the member is attached) or signed out (name and mobile only). */
      request: (body: CallbackInput, signedIn: boolean, key?: string) => http.post<CallbackRequest>(ROUTES.callbacks, body, { ...once(key), anonymous: !signedIn }),
    },
    enrolments: {
      submit: (body: EnrolmentInput, key?: string) => http.post<Enrolment>(ROUTES.enrolments, body, { ...once(key), anonymous: true }),
    },
    reference: {
      get: () => http.get<ReferenceData>(ROUTES.reference, anon),
    },
    health: {
      get: () => http.get<HealthReport>(ROUTES.health, { anonymous: true, timeoutMs: 6_000 }),
    },
    dev: {
      advanceLoan: (id: string) => http.post<Loan>(ROUTES.devAdvanceLoan(id)),
      advanceClaim: (id: string) => http.post<Claim>(ROUTES.devAdvanceClaim(id)),
      reset: () => http.post<void>(ROUTES.devReset),
    },
  };
}

export type Endpoints = ReturnType<typeof createEndpoints>;
