import { useState } from "react";
import { CheckCircle, ClockCounterClockwise, CloudArrowUp, PlugsConnected, WarningCircle } from "@phosphor-icons/react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { dateTime } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { errorMessage, isApiError, memberApi } from "@/api";
import type { HealthReport } from "@/api/contract";
import type { SyncState } from "@/data/types";
import { Button } from "@/components/ui/Button";
import { RadioCards } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Field";
import { useBladeNavigate } from "@/components/motion/BladeWipe";
import { useLive } from "@/store/live";
import { DEFAULT_SERVER_URL, usePrefs, type DataSource } from "@/store/prefs";
import { CardNote, MField } from "./Form";
import { WRAP_BTN } from "./Page";

/* Where member records come from, and how fresh they are (PS-ACCESS server data). */

const NOTE = "flex items-start gap-2.5 rounded-md bg-caution-soft px-4 py-3 text-[1rem] leading-snug text-ink";

/**
 * Server data only: PSMBFI's office systems did not answer, so the server sent its last copy.
 * Shown at the top of the member area until fresh records arrive.
 */
export function StaleBanner({ className }: { className?: string }) {
  const t = useT();
  const server = usePrefs((s) => s.dataSource) === "server";
  const stale = useLive((s) => s.snapshot?.stale);
  const asOf = useLive((s) => s.snapshot?.asOf);
  if (!server || !stale) return null;
  const at = asOf ? new Date(asOf) : null;
  const when = at && !Number.isNaN(at.getTime()) ? dateTime(at) : t("earlier", "kanina");
  return (
    <p role="status" className={cn(NOTE, className)}>
      <ClockCounterClockwise size="1.3rem" weight="bold" className="mt-0.5 shrink-0 text-caution" aria-hidden />
      <span>
        {t(
          `Showing your records from ${when}. PSMBFI's office systems did not answer; this updates when they are back.`,
          `Ipinapakita ang iyong records mula ${when}. Hindi sumagot ang office systems ng PSMBFI; mag-a-update ito kapag bumalik na sila.`,
        )}
      </span>
    </p>
  );
}

/** Server data only: a loan, claim or request waits to reach PSMBFI's office systems and goes out on its own. */
export function QueuedNote({ state, className }: { state?: SyncState; className?: string }) {
  const t = useT();
  if (state !== "queued") return null;
  return (
    <p role="status" className={cn(NOTE, className)}>
      <CloudArrowUp size="1.3rem" weight="bold" className="mt-0.5 shrink-0 text-caution" aria-hidden />
      <span>{t("Waiting to reach PSMBFI's office systems. We will send it automatically.", "Hinihintay pang maabot ang office systems ng PSMBFI. Kusa namin itong ipapadala.")}</span>
    </p>
  );
}

const isHttpUrl = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Data source (More, under Presenter tools): sample data in this browser, or a PS-ACCESS server.
 * The address can be checked first. Using a different source signs the member out, so records
 * from one source never mix with the other.
 */
export function DataSourceCard({ className }: { className?: string }) {
  const t = useT();
  const wipe = useBladeNavigate();
  const current = usePrefs((s) => s.dataSource);
  const savedUrl = usePrefs((s) => s.serverUrl);
  const [source, setSource] = useState<DataSource>(current);
  const [url, setUrl] = useState(savedUrl);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState<HealthReport | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const address = url.trim().replace(/\/+$/, "");
  const changed = source !== current || (source === "server" && address !== savedUrl);

  const addressOk = () => {
    if (isHttpUrl(address)) return true;
    setUrlError(t("Enter the full address, starting with http:// or https://", "Ilagay ang buong address, na nagsisimula sa http:// o https://"));
    return false;
  };

  const check = async () => {
    if (checking) return;
    setReport(null);
    setCheckError(null);
    if (!addressOk()) return;
    setChecking(true);
    const notServer = t("That address answered, but not as a PS-ACCESS server. Check the address and try again.", "Sumagot ang address na iyan, pero hindi bilang PS-ACCESS server. Tingnan ang address at subukan muli.");
    try {
      const r = await memberApi.checkServer(address);
      // A web page at that address answers too, but not with a health report.
      if (r && typeof r === "object" && r.core && typeof r.version === "string") setReport(r);
      else setCheckError(notServer);
    } catch (e) {
      // Another web server answers "not found" (or refuses) instead of a health report.
      const other = isApiError(e) && (e.code === "not_found" || e.code === "validation_failed" || e.code === "unauthenticated" || e.code === "forbidden");
      setCheckError(other ? notServer : errorMessage(e, t));
    } finally {
      setChecking(false);
    }
  };

  const apply = async () => {
    if (switching || !changed) return;
    if (source === "server" && !addressOk()) return;
    setSwitching(true);
    try {
      await memberApi.switchDataSource(source, source === "server" ? address : undefined);
      wipe("/sign-in");
    } catch (e) {
      toast.error(errorMessage(e, t));
      setSwitching(false);
    }
  };

  return (
    <section aria-labelledby="data-source-title" className={cn("rounded-lg bg-surface p-4 shadow-e1", className)}>
      <h2 id="data-source-title" className="text-[1.125rem] font-bold">{t("Data source", "Pinagkukunan ng data")}</h2>
      <p className="mt-1 text-[1rem] text-ink-2 [overflow-wrap:anywhere]">
        {current === "server" ? t(`Now using the PS-ACCESS server at ${savedUrl}.`, `Gamit ngayon ang PS-ACCESS server sa ${savedUrl}.`) : t("Now using sample data in this browser.", "Sample data sa browser na ito ang gamit ngayon.")}
      </p>

      <RadioCards
        className="mt-4"
        ariaLabel={t("Data source", "Pinagkukunan ng data")}
        value={source}
        onValueChange={(v) => {
          setSource(v);
          setUrlError(null);
        }}
        options={[
          {
            value: "sample",
            label: <span className="text-[1.0625rem]">{t("Sample data in this browser", "Sample data sa browser na ito")}</span>,
            description: <CardNote>{t("Generated records for demos. Nothing leaves this browser.", "Mga ginawang record para sa demo. Walang lumalabas sa browser na ito.")}</CardNote>,
          },
          {
            value: "server",
            label: <span className="text-[1.0625rem]">{t("PS-ACCESS server", "PS-ACCESS server")}</span>,
            description: <CardNote>{t("Records from a PS-ACCESS server, which reads PSMBFI's systems.", "Records mula sa isang PS-ACCESS server, na kumukuha sa systems ng PSMBFI.")}</CardNote>,
          },
        ]}
      />

      {source === "server" && (
        <div className="mt-5 space-y-3">
          <MField label={t("Server address", "Address ng server")} hint={t(`For example ${DEFAULT_SERVER_URL}`, `Halimbawa: ${DEFAULT_SERVER_URL}`)} error={urlError}>
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                type="url"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setUrlError(null);
                  setReport(null);
                  setCheckError(null);
                }}
                aria-describedby={describedBy}
                invalid={invalid}
                className="text-[1.0625rem]"
              />
            )}
          </MField>
          <Button variant="tonal" size="lg" block className={WRAP_BTN} loading={checking} loadingLabel={t("Checking", "Sinusuri")} icon={<PlugsConnected size="1.25rem" weight="bold" />} onClick={check}>
            {t("Check connection", "Subukan ang koneksyon")}
          </Button>
          {report && (
            <div role="status" className="rounded-md bg-positive-soft px-4 py-3 text-[1rem] leading-snug text-ink">
              <p className="flex items-center gap-2 font-bold">
                <CheckCircle size="1.3rem" weight="fill" className="shrink-0 text-positive" aria-hidden />
                {t("Connected", "Nakakonekta")}
              </p>
              <p className="mt-1.5">
                {report.core.mode === "mock"
                  ? t("Records come from the demo server's sample records.", "Galing ang records sa sample records ng demo server.")
                  : t("Records come from PSMBFI's systems.", "Galing ang records sa systems ng PSMBFI.")}
              </p>
              {report.core.mode === "http" && (
                <p className="mt-1">{report.core.reachable ? t("PSMBFI's systems answered.", "Sumagot ang systems ng PSMBFI.") : t("PSMBFI's systems did not answer just now.", "Hindi sumagot ang systems ng PSMBFI ngayon.")}</p>
              )}
              <p className="mt-1 text-ink-2">{t(`Server version ${report.version}`, `Bersyon ng server: ${report.version}`)}</p>
            </div>
          )}
          {checkError && (
            <p role="alert" className="flex items-start gap-2 rounded-md bg-negative-soft px-4 py-3 text-[1rem] font-semibold leading-snug text-ink">
              <WarningCircle size="1.25rem" weight="fill" className="mt-px shrink-0 text-negative" aria-hidden />
              <span>{checkError}</span>
            </p>
          )}
        </div>
      )}

      <p className="mt-5 text-[1rem] text-ink-2">{t("Using a different data source signs you out first.", "Masa-sign out ka muna kapag gumamit ng ibang data source.")}</p>
      <Button size="lg" block className={cn("mt-3", WRAP_BTN)} disabled={!changed} loading={switching} loadingLabel={t("Switching", "Lumilipat")} onClick={apply}>
        {t("Use this data source", "Gamitin ang data source na ito")}
      </Button>
    </section>
  );
}
