/*
 * The Core Gateway API: what PSMBFI's on-prem side exposes for PS-ACCESS (CORE_MODE=http).
 * Paths are relative to CORE_BASE_URL (e.g. https://core-gw.psmbfi.local/core/v1).
 * The simulator (simulator/) implements exactly these routes; its OpenAPI document is
 * openapi/core-gateway.json, the hand-over to PSMBFI's IT team.
 */
const seg = encodeURIComponent;

export const CORE_ROUTES = {
  health: "/health",
  lookup: "/members/lookup",
  member: (id: string) => `/members/${seg(id)}`,
  contributions: (id: string) => `/members/${seg(id)}/contributions`,
  equity: (id: string) => `/members/${seg(id)}/equity`,
  coverage: (id: string) => `/members/${seg(id)}/coverage`,
  loans: (id: string) => `/members/${seg(id)}/loans`,
  claims: (id: string) => `/members/${seg(id)}/claims`,
  payouts: (id: string) => `/members/${seg(id)}/payouts`,
  assist: (id: string) => `/members/${seg(id)}/assist`,
  reference: "/reference",
  submitLoan: "/loans",
  submitClaim: "/claims",
  claimDocument: (claimId: string, docId: string) => `/claims/${seg(claimId)}/documents/${seg(docId)}`,
  submitAssist: "/assist",
  submitCallback: "/callbacks",
  submitEnrolment: "/enrolments",
  /** Simulator only (not part of what PSMBFI implements): play the back office. */
  simAdvanceLoan: (id: string) => `/_sim/loans/${seg(id)}/advance`,
  simAdvanceClaim: (id: string) => `/_sim/claims/${seg(id)}/advance`,
  simReset: "/_sim/reset",
  simOffline: "/_sim/offline",
} as const;
