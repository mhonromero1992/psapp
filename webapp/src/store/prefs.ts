import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Lang } from "@/lib/i18n";

export type ThemePref = "light" | "dark" | "system";
/** Root text size. Standard is already larger than the web default because most members are older. */
export type TextSize = "standard" | "large" | "xlarge";
export const TEXT_SIZE_PX: Record<TextSize, number> = { standard: 17, large: 19, xlarge: 21 };

/**
 * Where member records come from.
 * - "sample": generated sample data kept in this browser (demos, no server needed).
 * - "server": the PS-ACCESS API server (server/), which reads PSMBFI's on-prem systems.
 * A build can choose the default with VITE_DATA_SOURCE and VITE_API_URL (see .env.example).
 */
export type DataSource = "sample" | "server";

const env = import.meta.env as Record<string, string | undefined>;
export const DEFAULT_DATA_SOURCE: DataSource = env.VITE_DATA_SOURCE === "server" ? "server" : "sample";
export const DEFAULT_SERVER_URL = (env.VITE_API_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, "");

interface PrefsState {
  theme: ThemePref;
  lang: Lang;
  textSize: TextSize;
  /** Presenter tools: simulate PSMBFI processing during a demo. */
  presenter: boolean;
  dataSource: DataSource;
  serverUrl: string;
  setPresenter: (v: boolean) => void;
  setTheme: (t: ThemePref) => void;
  setLang: (l: Lang) => void;
  setTextSize: (t: TextSize) => void;
  setDataSource: (source: DataSource, serverUrl?: string) => void;
}

export const usePrefs = create<PrefsState>()(
  persist(
    (set) => ({
      theme: "light",
      lang: "en",
      textSize: "standard",
      presenter: false,
      dataSource: DEFAULT_DATA_SOURCE,
      serverUrl: DEFAULT_SERVER_URL,
      setPresenter: (presenter) => set({ presenter }),
      setTheme: (theme) => set({ theme }),
      setLang: (lang) => set({ lang }),
      setTextSize: (textSize) => set({ textSize }),
      setDataSource: (dataSource, serverUrl) => set((s) => ({ dataSource, serverUrl: (serverUrl ?? s.serverUrl).trim().replace(/\/+$/, "") })),
    }),
    {
      name: "psaccess.prefs",
      // 3: data source and server address. Earlier versions keep their choices.
      version: 3,
      migrate: (p, version) => {
        const prev = (p ?? {}) as Partial<PrefsState>;
        return { ...prev, textSize: version < 2 ? "standard" : prev.textSize ?? "standard", dataSource: DEFAULT_DATA_SOURCE, serverUrl: DEFAULT_SERVER_URL } as never;
      },
    },
  ),
);

export function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Read outside React (the API client resolves the address on every call). */
export const dataSource = () => usePrefs.getState().dataSource;
export const serverUrl = () => usePrefs.getState().serverUrl;
