import { create } from "zustand";
import type { MemberSnapshot } from "@/api/contract";
import type { AppNotification, AssistRequest, Claim, Loan, Member, Payout } from "@/data/types";

/*
 * Member records from the PS-ACCESS server (data source "server"). Kept in memory only: real
 * member records are never written to browser storage. Cleared on sign-out. The sample-data
 * store (./db) is untouched while this one is in use.
 *
 * RULE (same as ./db): never return a new array/object from a selector.
 */

type Status = "idle" | "loading" | "ready" | "error";

interface LiveState {
  snapshot: MemberSnapshot | null;
  status: Status;
  /** The last sync error, in the API's terms (code), for the error screen. */
  errorCode: string | null;
  /** Date.now() of the last successful sync. */
  syncedAt: number;

  setStatus: (status: Status, errorCode?: string | null) => void;
  hydrate: (snapshot: MemberSnapshot) => void;
  setMember: (member: Member) => void;
  upsertLoan: (loan: Loan) => void;
  upsertClaim: (claim: Claim) => void;
  upsertAssist: (req: AssistRequest) => void;
  upsertPayout: (payout: Payout) => void;
  prependNotification: (n: AppNotification) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  clear: () => void;
}

const upsert = <T extends { id: string }>(list: T[], item: T) => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [item, ...list]);

export const useLive = create<LiveState>()((set) => {
  const patch = (fn: (s: MemberSnapshot) => Partial<MemberSnapshot>) => set((st) => (st.snapshot ? { snapshot: { ...st.snapshot, ...fn(st.snapshot) } } : {}));
  return {
    snapshot: null,
    status: "idle",
    errorCode: null,
    syncedAt: 0,
    setStatus: (status, errorCode = null) => set({ status, errorCode }),
    hydrate: (snapshot) => set({ snapshot, status: "ready", errorCode: null, syncedAt: Date.now() }),
    setMember: (member) => patch(() => ({ member })),
    upsertLoan: (loan) => patch((s) => ({ loans: upsert(s.loans, loan) })),
    upsertClaim: (claim) => patch((s) => ({ claims: upsert(s.claims, claim) })),
    upsertAssist: (req) => patch((s) => ({ assist: upsert(s.assist, req) })),
    upsertPayout: (payout) => patch((s) => ({ payouts: upsert(s.payouts, payout) })),
    prependNotification: (n) => patch((s) => ({ notifications: upsert(s.notifications, n) })),
    markRead: (id) => patch((s) => ({ notifications: s.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)) })),
    markAllRead: () => patch((s) => ({ notifications: s.notifications.map((n) => (n.read ? n : { ...n, read: true })) })),
    clear: () => set({ snapshot: null, status: "idle", errorCode: null, syncedAt: 0 }),
  };
});
