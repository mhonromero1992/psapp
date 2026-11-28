/*
 * Sending one-time codes by SMS.
 * - console (demo servers): the code goes to the server log and back to the app as `devCode`,
 *   so demos work without a phone. Never allowed in production (config refuses to start).
 * - http: POSTs { to, message, sender } as JSON with a bearer token to SMS_URL. Point it at
 *   PSMBFI's SMS provider or their on-prem SMS gateway; adapt the body here if theirs differs.
 */
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config";
import { maskMobile } from "../domain/rules";

export interface SmsSender {
  /** True when codes may be shown to the app (demo servers only). */
  readonly showsCodes: boolean;
  send(to: string, text: string): Promise<void>;
}

export class ConsoleSms implements SmsSender {
  readonly showsCodes = true;
  constructor(private readonly log: FastifyBaseLogger) {}
  async send(to: string, text: string) {
    this.log.info({ to: maskMobile(to) }, `[SMS] ${text}`);
  }
}

export class HttpSms implements SmsSender {
  readonly showsCodes = false;
  constructor(private readonly cfg: Config["sms"]) {}
  async send(to: string, text: string) {
    if (!this.cfg.url) throw new Error("SMS_URL is not set");
    const res = await fetch(this.cfg.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}` } : {}) },
      body: JSON.stringify({ to, message: text, sender: this.cfg.sender }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`SMS provider answered ${res.status}`);
  }
}
