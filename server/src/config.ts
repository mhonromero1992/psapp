/*
 * Server settings, all from environment variables (see .env.example). In production the server
 * refuses to start with demo secrets, console SMS or presenter tools left on by accident.
 */
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type CoreMode = "mock" | "http" | "relay";

export interface Config {
  env: "development" | "production" | "test";
  host: string;
  port: number;
  /** This server's own address, as PSMBFI's systems reach it (used in document download links). */
  publicUrl: string;
  /** Web portal origins allowed to call the API from a browser. */
  corsOrigins: string[];
  trustProxy: boolean;
  logLevel: string;
  docs: boolean;

  auth: {
    jwtSecret: Uint8Array;
    accessTtlSec: number;
    refreshTtlSec: number;
    otpTtlSec: number;
    otpResendSec: number;
    maxPinTries: number;
    lockMinutes: number;
    /** Same answer for "no such member" and "wrong PIN" (stops account guessing; less helpful to members). */
    genericSignInErrors: boolean;
  };

  /** Demo servers: the sample member (PSM-2012-004512) gets PIN 123456 and the sample inbox. */
  seedDemo: boolean;

  sms: { mode: "console" | "http"; url?: string; token?: string; sender: string };

  core: {
    mode: CoreMode;
    /** http mode: PSMBFI's Core Gateway, e.g. https://core-gw.psmbfi.local/core/v1 */
    baseUrl?: string;
    token?: string;
    timeoutMs: number;
    /** Optional mutual TLS to the Core Gateway (PEM file paths). */
    tls: { cert?: string; key?: string; ca?: string };
    /** Fresh copies of a member's records are reused for this long. */
    cacheTtlSec: number;
    /** When PSMBFI's systems do not answer, cached records up to this age are served (marked stale). */
    staleTtlSec: number;
    /** http mode against the simulator: presenter tools drive its back office. */
    simulatorControl: boolean;
  };

  integration: {
    /** HMAC secret for events and snapshots PSMBFI's systems push to /integration/v1/events. */
    webhookSecret: string;
    /** Bearer key for the on-prem connector (outbox pull/ack, document download). */
    apiKey: string;
    /** Accepted clock difference for signed events. */
    toleranceSec: number;
  };

  outbox: { intervalMs: number; maxAttempts: number };
  uploads: { dir: string; maxBytes: number };
  devTools: boolean;
}

const bool = (v: string | undefined, fallback: boolean) => (v === undefined || v === "" ? fallback : ["1", "true", "yes", "on"].includes(v.toLowerCase()));
const num = (v: string | undefined, fallback: number) => {
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const list = (v: string | undefined, fallback: string[]) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : fallback);

const DEV_SECRET = "dev-only-secret-change-me-dev-only-secret";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.NODE_ENV === "production" ? "production" : env.NODE_ENV === "test" ? "test" : "development") as Config["env"];
  const prod = mode === "production";
  const coreMode = (env.CORE_MODE ?? "mock") as CoreMode;
  if (!["mock", "http", "relay"].includes(coreMode)) throw new Error(`CORE_MODE must be mock, http or relay (got "${coreMode}")`);
  const port = num(env.PORT, 4000);

  const jwt = env.JWT_SECRET ?? (prod ? "" : DEV_SECRET);
  const config: Config = {
    env: mode,
    host: env.HOST ?? (prod ? "0.0.0.0" : "127.0.0.1"),
    port,
    // On Render the service's own https address is known (RENDER_EXTERNAL_URL) unless set here.
    publicUrl: (env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
    corsOrigins: list(env.CORS_ORIGINS, prod ? [] : ["http://127.0.0.1:5173", "http://localhost:5173", "http://127.0.0.1:4173", "http://localhost:4173"]),
    trustProxy: bool(env.TRUST_PROXY, prod),
    logLevel: env.LOG_LEVEL ?? (mode === "test" ? "silent" : "info"),
    docs: bool(env.DOCS, !prod),
    auth: {
      jwtSecret: new TextEncoder().encode(jwt),
      accessTtlSec: num(env.ACCESS_TTL_SEC, 15 * 60),
      refreshTtlSec: num(env.REFRESH_TTL_SEC, 30 * 24 * 3600),
      otpTtlSec: num(env.OTP_TTL_SEC, 5 * 60),
      otpResendSec: num(env.OTP_RESEND_SEC, 30),
      maxPinTries: num(env.MAX_PIN_TRIES, 5),
      lockMinutes: num(env.LOCK_MINUTES, 15),
      genericSignInErrors: bool(env.GENERIC_SIGNIN_ERRORS, false),
    },
    seedDemo: bool(env.SEED_DEMO, coreMode === "mock" && !prod),
    sms: { mode: (env.SMS_MODE ?? (prod ? "http" : "console")) as "console" | "http", url: env.SMS_URL, token: env.SMS_TOKEN, sender: env.SMS_SENDER ?? "PSMBFI" },
    core: {
      mode: coreMode,
      baseUrl: env.CORE_BASE_URL?.replace(/\/+$/, ""),
      token: env.CORE_TOKEN,
      timeoutMs: num(env.CORE_TIMEOUT_MS, 8000),
      tls: { cert: env.CORE_TLS_CERT, key: env.CORE_TLS_KEY, ca: env.CORE_TLS_CA },
      cacheTtlSec: num(env.CORE_CACHE_TTL_SEC, 30),
      staleTtlSec: num(env.CORE_STALE_TTL_SEC, 24 * 3600),
      simulatorControl: bool(env.CORE_SIMULATOR_CONTROL, false),
    },
    integration: {
      webhookSecret: env.INTEGRATION_WEBHOOK_SECRET ?? (prod ? "" : "dev-webhook-secret"),
      apiKey: env.INTEGRATION_API_KEY ?? (prod ? "" : "dev-integration-key"),
      toleranceSec: num(env.INTEGRATION_TOLERANCE_SEC, 300),
    },
    outbox: { intervalMs: num(env.OUTBOX_INTERVAL_MS, 5000), maxAttempts: num(env.OUTBOX_MAX_ATTEMPTS, 20) },
    uploads: { dir: env.UPLOAD_DIR ?? "./data/uploads", maxBytes: num(env.UPLOAD_MAX_BYTES, 10 * 1024 * 1024) },
    devTools: bool(env.DEV_TOOLS, !prod),
  };

  const problems: string[] = [];
  if (coreMode === "http" && !config.core.baseUrl) problems.push("CORE_MODE=http needs CORE_BASE_URL");
  if (prod) {
    if (jwt.length < 32 || jwt === DEV_SECRET) problems.push("JWT_SECRET must be at least 32 random characters");
    if (config.integration.webhookSecret.length < 24) problems.push("INTEGRATION_WEBHOOK_SECRET must be at least 24 characters");
    if (config.integration.apiKey.length < 24) problems.push("INTEGRATION_API_KEY must be at least 24 characters");
    if (config.sms.mode !== "http" || !config.sms.url) problems.push("production needs SMS_MODE=http and SMS_URL (codes are never shown on screen)");
    if (coreMode === "mock") problems.push("CORE_MODE=mock is for demos; production uses http or relay");
    if (config.devTools) problems.push("DEV_TOOLS must be off in production");
    if (config.seedDemo) problems.push("SEED_DEMO must be off in production");
  }
  if (problems.length) throw new Error(`Configuration problems:\n- ${problems.join("\n- ")}`);
  return config;
}

/** Settings for tests: everything in memory, a random secret, no waiting. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  const base = loadConfig({ NODE_ENV: "test", CORE_MODE: "mock", JWT_SECRET: randomBytes(32).toString("hex"), UPLOAD_DIR: join(tmpdir(), "psaccess-test-uploads", String(process.pid)) });
  return { ...base, ...overrides };
}
