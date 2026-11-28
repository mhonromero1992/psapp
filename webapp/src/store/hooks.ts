import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDB } from "./db";
import { useLive } from "./live";
import { usePrefs } from "./prefs";
import { useSession } from "./session";
import { coverageFor, contributionsFor, equityFor } from "@/data/generate";
import type { AppNotification, Member } from "@/data/types";
import { memberApi } from "@/api";

/*
 * Selector hooks. Each selects a stable slice, then derives with useMemo.
 * With the "server" data source they read the records the PS-ACCESS server sent (./live);
 * with "sample" they read the sample data in this browser (./db). Screens never need to know.
 */

const DEMO_ID = "PSM-2012-004512";

export function useIsServer() {
  return usePrefs((s) => s.dataSource) === "server";
}

export function useMember(id: string | undefined): Member | undefined {
  const members = useDB((s) => s.members);
  const live = useLive((s) => s.snapshot?.member);
  const server = useIsServer();
  return useMemo(() => (server ? (live && live.id === id ? live : undefined) : members.find((m) => m.id === id)), [server, live, members, id]);
}

/** The signed-in member (falls back to the demo member so previews never crash). */
export function useCurrentMember(): Member {
  const user = useSession((s) => s.user);
  const members = useDB((s) => s.members);
  const live = useLive((s) => s.snapshot?.member);
  const server = useIsServer();
  return useMemo(() => {
    if (server && live) return live;
    return members.find((m) => m.id === (user?.scope ?? DEMO_ID)) ?? members.find((m) => m.id === DEMO_ID)!;
  }, [server, live, members, user]);
}

export function useLoansFor(memberId: string) {
  const loans = useDB((s) => s.loans);
  const live = useLive((s) => s.snapshot?.loans);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : loans.filter((l) => l.memberId === memberId)), [server, live, loans, memberId]);
}

export function useLoan(id: string | undefined) {
  const loans = useDB((s) => s.loans);
  const live = useLive((s) => s.snapshot?.loans);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : loans).find((l) => l.id === id), [server, live, loans, id]);
}

export function useClaimsFor(memberId: string) {
  const claims = useDB((s) => s.claims);
  const live = useLive((s) => s.snapshot?.claims);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : claims.filter((c) => c.memberId === memberId)), [server, live, claims, memberId]);
}

export function useClaim(id: string | undefined) {
  const claims = useDB((s) => s.claims);
  const live = useLive((s) => s.snapshot?.claims);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : claims).find((c) => c.id === id), [server, live, claims, id]);
}

export function usePayoutsFor(memberId: string) {
  const payouts = useDB((s) => s.payouts);
  const live = useLive((s) => s.snapshot?.payouts);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : payouts.filter((p) => p.memberId === memberId)), [server, live, payouts, memberId]);
}

export function useAssistFor(memberId: string) {
  const assist = useDB((s) => s.assist);
  const live = useLive((s) => s.snapshot?.assist);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : assist.filter((a) => a.memberId === memberId)), [server, live, assist, memberId]);
}

export function useNotificationsFor(audience: AppNotification["audience"], targetId: string) {
  const notifications = useDB((s) => s.notifications);
  const live = useLive((s) => s.snapshot?.notifications);
  const server = useIsServer();
  return useMemo(
    () => (server ? live ?? [] : notifications.filter((n) => n.audience === audience && n.targetId === targetId)),
    [server, live, notifications, audience, targetId],
  );
}

export function useEquity(member: Member | undefined) {
  const live = useLive((s) => s.snapshot?.equity);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? null : member ? equityFor(member) : null), [server, live, member]);
}
export function useContributions(member: Member | undefined) {
  const live = useLive((s) => s.snapshot?.contributions);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : member ? contributionsFor(member) : []), [server, live, member]);
}
export function useCoverage(member: Member | undefined) {
  const live = useLive((s) => s.snapshot?.coverage);
  const server = useIsServer();
  return useMemo(() => (server ? live ?? [] : member ? coverageFor(member) : []), [server, live, member]);
}

/** Is fingerprint sign-in on for this member on this device? (Profile switch.) */
export function useBiometric(memberId: string) {
  const server = useIsServer();
  const sample = useSession((s) => !!s.biometric[memberId]);
  const device = useSession((s) => s.device);
  return server ? device?.memberId === memberId : sample;
}

/** Whose fingerprint sign-in is set up on this device, for the sign-in screen (null: nobody's). */
export function useFingerprintAccount(): { memberId: string; firstName: string } | null {
  const server = useIsServer();
  const sample = useSession((s) => !!s.biometric[DEMO_ID]);
  const device = useSession((s) => s.device);
  return useMemo(() => {
    if (server) return device ? { memberId: device.memberId, firstName: device.firstName } : null;
    return sample ? { memberId: DEMO_ID, firstName: "Rowena" } : null;
  }, [server, sample, device]);
}

/** Records older than this are refreshed in the background when a screen opens. */
const FRESH_MS = 30_000;

/**
 * Loading, error and retry for a data screen.
 * - Sample data: a short simulated load, so every view shows its loading state, and its error
 *   state when the URL carries ?demo=error (R-27).
 * - Server: the records are already here (the member area waits for the first sync), so the
 *   screen shows them at once and refreshes quietly when they are older than 30 seconds.
 *   Retry (or pull to refresh) fetches again and shows the error state if that fails.
 */
export function useLoad(ms = 450) {
  const server = useIsServer();
  const hasSnapshot = useLive((s) => !!s.snapshot);
  const [state, setState] = useState<"loading" | "ready" | "error">(server && hasSnapshot ? "ready" : "loading");
  const [nonce, setNonce] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (server) {
      const forced = nonce > 0;
      const stale = Date.now() - useLive.getState().syncedAt > FRESH_MS;
      if (!forced && !stale && useLive.getState().snapshot) {
        setState("ready");
        return;
      }
      if (forced || !useLive.getState().snapshot) setState("loading");
      memberApi
        .sync({ force: forced })
        .then(() => alive.current && setState("ready"))
        .catch(() => alive.current && setState(forced || !useLive.getState().snapshot ? "error" : "ready"));
      return;
    }
    setState("loading");
    const wantsError = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("demo") === "error" && nonce === 0;
    const t = window.setTimeout(() => setState(wantsError ? "error" : "ready"), ms);
    return () => window.clearTimeout(t);
  }, [ms, nonce, server]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { loading: state === "loading", error: state === "error", ready: state === "ready", retry };
}

/** @deprecated Kept for older screens: the same as useLoad. */
export const useSimulatedLoad = useLoad;
