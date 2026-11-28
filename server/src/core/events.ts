/*
 * Events: how PSMBFI's systems tell PS-ACCESS that something changed (a loan moved to its next
 * step, a payout was sent, a contribution was posted). They arrive at POST /integration/v1/events,
 * signed with HMAC-SHA256 (see verifySignature), or in-process from the mock core.
 *
 * Every event has a unique `id`; PS-ACCESS ignores an id it has already processed, so PSMBFI's
 * side can safely resend after a timeout. Order is not guaranteed: each event carries the whole
 * record as it is now, not a difference.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppNotification, AssistRequest, Claim, ClaimStatus, Contribution, CoverageLine, Enrolment, EquitySummary, Loan, LoanStatus, Member, Payout } from "@/data/types";

/** All of one member's records, as PSMBFI's systems hold them (relay mode pushes these). */
export interface CoreSnapshot {
  member: Member;
  equity: EquitySummary;
  contributions: Contribution[];
  coverage: CoverageLine[];
  loans: Loan[];
  claims: Claim[];
  payouts: Payout[];
  assist: AssistRequest[];
}

interface Base {
  /** Unique per event (PSMBFI's side generates it, e.g. a UUID). */
  id: string;
  occurredAt: string;
}

export type CoreEvent =
  | (Base & { type: "loan.updated"; memberId: string; loan: Loan; previousStatus?: LoanStatus | null; note?: string })
  | (Base & { type: "claim.updated"; memberId: string; claim: Claim; previousStatus?: ClaimStatus | null; note?: string })
  | (Base & { type: "payout.updated"; memberId: string; payout: Payout })
  | (Base & { type: "assist.updated"; memberId: string; request: AssistRequest })
  | (Base & { type: "member.updated"; memberId: string; member: Member })
  | (Base & { type: "contribution.posted"; memberId: string; contribution: Contribution; equity?: EquitySummary })
  | (Base & { type: "enrolment.updated"; enrolment: Enrolment })
  /** A message from PSMBFI staff to one member's notifications. */
  | (Base & { type: "message"; memberId: string; message: Pick<AppNotification, "title" | "titleFil" | "body" | "bodyFil" | "link" | "tone"> })
  /** Relay mode: the full current records of one member. */
  | (Base & { type: "member.snapshot"; memberId: string; snapshot: CoreSnapshot });

export type CoreEventType = CoreEvent["type"];

/**
 * Signature header: `X-PSAccess-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * The timestamp stops replays of old requests; compare in constant time.
 */
export function signBody(secret: string, rawBody: string, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

export function verifySignature(secret: string, header: string | undefined, rawBody: string, toleranceSec: number, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  let given: Buffer;
  try {
    given = Buffer.from(parts.v1, "hex");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
