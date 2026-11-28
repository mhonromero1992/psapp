/*
 * Business rules PS-ACCESS checks before a request reaches PSMBFI (PSMBFI's systems check again;
 * theirs is the final word). Ported from the apps (features/member/parts/loans.ts) so the server
 * refuses exactly what the screens already explain. SAMPLE rules: confirm with PSMBFI.
 */
import type { Loan, LoanProduct, LoanStatus, Member } from "@/data/types";

export const PENDING_LOAN: LoanStatus[] = ["submitted", "evaluation", "approved", "for_release", "returned"];

/** Ceiling for a product. Policy Loan: 90% of Equity Value, rounded down to ₱100. */
export function maxFor(p: LoanProduct, equityValue: number) {
  return p.maxAmount ?? Math.max(p.minAmount, Math.floor((equityValue * 0.9) / 100) * 100);
}

/** Why a member cannot apply for a product yet (empty: they can). */
export function eligibilityProblems(p: LoanProduct, m: Member, months: number, loans: Loan[]): string[] {
  if (m.status !== "active") return ["For active members only."];
  const active = loans.find((l) => l.productId === p.id && l.status === "released");
  if (p.id === "POL") {
    if (months < 12) return [`Needs 12 months of contributions. You have ${months}.`];
    if (active) return ["Pay off your current Policy Loan first."];
  }
  if (p.id === "CAL") return [];
  const needsAtd = p.id === "SLP" || p.id === "MPL";
  const need = p.id === "SLP" || p.id === "MPL" || p.id === "POL" ? 12 : 6;
  if (needsAtd && !m.atdOnFile) return ["Needs an ATD on file with your agency."];
  if (months < need) return [`Needs ${need} monthly contributions. You have ${months}.`];
  return [];
}

/** The same PIN rules the screens explain: 6 numbers, not repeated, not counting. */
export function pinIsTooSimple(pin: string) {
  return !/^\d{6}$/.test(pin) || /^(\d)\1{5}$/.test(pin) || pin === "123456" || pin === "654321";
}

export const digits = (v: string) => v.replace(/\D/g, "");

/** "0917 482 1196" → "0917 ••• 1196" */
export function maskMobile(mobile: string) {
  const d = digits(mobile);
  return d.length >= 8 ? `${d.slice(0, 4)} ••• ${d.slice(-4)}` : "your registered number";
}

/** Same number in local (09…) or international (639…) form. */
export function sameMobile(a: string, b: string) {
  const norm = (v: string) => {
    const d = digits(v);
    return d.startsWith("63") ? `0${d.slice(2)}` : d;
  };
  return norm(a) === norm(b) && norm(a).length >= 10;
}
