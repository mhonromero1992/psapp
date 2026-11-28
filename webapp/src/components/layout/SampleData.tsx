import { Flask, HardDrives } from "@phosphor-icons/react";
import { cn } from "@/lib/cn";
import { useT } from "@/lib/i18n";
import { usePrefs } from "@/store/prefs";
import { Tooltip } from "@/components/ui/Menu";

/** Honest marker (anti-slop R-38) of where the records on screen come from: sample data, or a PS-ACCESS server. */
export function SampleDataBadge({ className }: { className?: string }) {
  const t = useT();
  const server = usePrefs((s) => s.dataSource) === "server";
  const serverUrl = usePrefs((s) => s.serverUrl);
  if (server) {
    return (
      <Tooltip content={t(`Records from the PS-ACCESS server at ${serverUrl}`, `Records mula sa PS-ACCESS server sa ${serverUrl}`)}>
        <span tabIndex={0} className={cn("inline-flex h-8 items-center gap-1.5 rounded-xs bg-primary-soft px-2.5 text-[0.82rem] font-bold text-primary outline-none", className)}>
          <HardDrives size={13} weight="bold" aria-hidden />
          Server data
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content="This prototype runs on generated sample data. No real member records are used.">
      <span tabIndex={0} className={cn("inline-flex h-8 items-center gap-1.5 rounded-xs bg-caution-soft px-2.5 text-[0.82rem] font-bold text-caution outline-none", className)}>
        <Flask size={13} weight="bold" aria-hidden />
        Sample data
      </span>
    </Tooltip>
  );
}
