import { useEffect } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { ArrowClockwise, SignOut, WarningOctagon } from "@phosphor-icons/react";
import { BladeMark } from "@/components/brand/BladeMark";
import { Button } from "@/components/ui/Button";
import { errorMessage, memberApi, ApiError } from "@/api";
import { useT } from "@/lib/i18n";
import { useLive } from "@/store/live";
import { DEFAULT_DATA_SOURCE, usePrefs } from "@/store/prefs";
import { DEMO_MEMBER, useSession } from "@/store/session";

/**
 * Guards the Member App. Prototype convenience: ?as=member signs in the sample member
 * directly (for demo links and automated UI tests; sample data only).
 */
export function RequireMember({ children }: { children: React.ReactNode }) {
  const user = useSession((s) => s.user);
  const signIn = useSession((s) => s.signIn);
  const sample = usePrefs((s) => s.dataSource) === "sample";
  const [params] = useSearchParams();
  const location = useLocation();
  const as = sample ? params.get("as") : null;

  useEffect(() => {
    if (as === "member" && !user) {
      const { mobile: _m, pin: _p, ...u } = DEMO_MEMBER;
      signIn(u);
    }
  }, [as, user, signIn]);

  if (user) return <MemberDataGate>{children}</MemberDataGate>;
  if (as === "member") return null;
  return <Navigate to={`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
}

/**
 * Server data source: the member area opens once the member's records have arrived, so no
 * screen ever shows someone else's (or sample) figures while loading. Sample data: no wait.
 */
function MemberDataGate({ children }: { children: React.ReactNode }) {
  const t = useT();
  const server = usePrefs((s) => s.dataSource) === "server";
  const serverUrl = usePrefs((s) => s.serverUrl);
  const hasSnapshot = useLive((s) => !!s.snapshot);
  const status = useLive((s) => s.status);
  const errorCode = useLive((s) => s.errorCode);

  useEffect(() => {
    if (server && !hasSnapshot && status === "idle") void memberApi.sync({ force: true }).catch(() => undefined);
  }, [server, hasSnapshot, status]);

  if (!server || hasSnapshot) return <>{children}</>;

  if (status === "error") {
    const message = errorMessage(new ApiError(0, (errorCode as never) ?? "internal", ""), t);
    return (
      <div className="grid min-h-dvh place-items-center bg-bg px-5">
        <div role="alert" className="w-full max-w-md rounded-xl bg-surface p-6 text-center shadow-e2">
          <span className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-negative-soft text-negative">
            <WarningOctagon size={28} weight="duotone" aria-hidden />
          </span>
          <h1 className="font-display text-[1.45rem] font-extrabold [font-stretch:88%]">{t("We couldn't load your records", "Hindi namin ma-load ang iyong records")}</h1>
          <p className="mt-2 text-[1rem] text-ink-2">{message}</p>
          <p className="mt-2 break-all text-[0.9rem] text-ink-2">{t("Server", "Server")}: {serverUrl}</p>
          <div className="mt-6 flex flex-col gap-2.5">
            <Button size="lg" block icon={<ArrowClockwise size={20} weight="bold" />} onClick={() => void memberApi.sync({ force: true }).catch(() => undefined)}>
              {t("Try again", "Subukan muli")}
            </Button>
            {DEFAULT_DATA_SOURCE === "sample" && (
              <Button variant="quiet" size="lg" block onClick={() => void memberApi.switchDataSource("sample")}>
                {t("Use sample data instead", "Gamitin ang sample data")}
              </Button>
            )}
            <Button variant="ghost" size="lg" block icon={<SignOut size={20} weight="bold" />} onClick={() => void memberApi.signOut()}>
              {t("Sign out", "Mag-sign out")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-bg" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-4">
        <BladeMark size={48} spin rim={false} />
        <p className="text-[1.05rem] font-semibold text-ink-2">{t("Getting your records", "Kinukuha ang iyong records")}</p>
      </div>
    </div>
  );
}
