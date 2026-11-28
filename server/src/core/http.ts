/*
 * CORE_MODE=http: PS-ACCESS calls PSMBFI's Core Gateway (routes in ./routes.ts, OpenAPI in
 * openapi/core-gateway.json) over a VPN or private link, optionally with mutual TLS.
 *
 * - Every call has a timeout (CORE_TIMEOUT_MS) and sends a bearer token and a request id.
 * - Network failures, timeouts and 5xx answers become CoreUnavailableError: reads then fall
 *   back to cached records and writes wait in the outbox.
 * - A circuit breaker stops calling for 30 seconds after 5 failures in a row, so members do not
 *   wait for one timeout after another while PSMBFI's network is down.
 * - 4xx answers with an error body become CoreRejectedError and reach the member as-is.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import type { AssistRequest, CallbackRequest, Claim, Contribution, CoverageLine, Enrolment, EquitySummary, Loan, Member, Payout } from "@/data/types";
import type { ApiErrorCode, ReferenceData } from "@/api/contract";
import type { Config } from "../config";
import { VERSION } from "../version";
import {
  CoreNotFoundError, CoreRejectedError, CoreUnavailableError, type AssistCommand, type CallbackCommand, type ClaimCommand, type CoreGateway,
  type DocumentCommand, type EnrolmentCommand, type LoanCommand, type MemberLookup, type MemberPatch,
} from "./gateway";
import { CORE_ROUTES as R } from "./routes";

type Items<T> = { items: T[] };

export class HttpCoreGateway implements CoreGateway {
  readonly mode = "http" as const;
  private readonly base: string;
  private readonly dispatcher?: Dispatcher;
  private failures = 0;
  private openUntil = 0;
  readonly backOffice?: CoreGateway["backOffice"];

  constructor(private readonly cfg: Config["core"]) {
    if (!cfg.baseUrl) throw new Error("CORE_BASE_URL is required for CORE_MODE=http");
    this.base = cfg.baseUrl;
    const { cert, key, ca } = cfg.tls;
    if (cert || key || ca) {
      this.dispatcher = new Agent({
        connect: { cert: cert ? readFileSync(cert) : undefined, key: key ? readFileSync(key) : undefined, ca: ca ? readFileSync(ca) : undefined },
      });
    }
    if (cfg.simulatorControl) {
      this.backOffice = {
        advanceLoan: (id) => this.call<Loan>("POST", R.simAdvanceLoan(id)),
        advanceClaim: (id) => this.call<Claim>("POST", R.simAdvanceClaim(id)),
        reset: () => this.call<void>("POST", R.simReset),
      };
    }
  }

  /** Forget recent failures (after a successful health probe, or by an administrator). */
  resetCircuit() {
    this.failures = 0;
    this.openUntil = 0;
  }

  private async call<T>(method: string, path: string, body?: unknown, opts: { retry?: boolean; notFoundIsNull?: boolean; probe?: boolean } = {}): Promise<T> {
    if (!opts.probe && Date.now() < this.openUntil) throw new CoreUnavailableError("Core Gateway circuit open (recent failures)");
    const attempt = async (): Promise<T> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
      let res: Awaited<ReturnType<typeof undiciFetch>>;
      try {
        res = await undiciFetch(`${this.base}${path}`, {
          method,
          headers: {
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}` } : {}),
            "X-Request-Id": randomUUID(),
            "X-PSAccess-Client": `ps-access-server/${VERSION}`,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          dispatcher: this.dispatcher,
        });
      } catch (e) {
        throw new CoreUnavailableError(controller.signal.aborted ? `Core Gateway timed out after ${this.cfg.timeoutMs} ms` : `Core Gateway unreachable: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
      if (res.status >= 500 || res.status === 429) throw new CoreUnavailableError(`Core Gateway answered ${res.status}`);
      if (res.status === 404 && opts.notFoundIsNull) return null as T;
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      const json = text ? (JSON.parse(text) as unknown) : undefined;
      if (!res.ok) {
        const err = (json as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | undefined)?.error;
        if (res.status === 404 && (!err?.code || err.code === "not_found")) throw new CoreNotFoundError(path);
        throw new CoreRejectedError(res.status, (err?.code as ApiErrorCode) ?? "validation_failed", err?.message ?? `Core Gateway answered ${res.status}`, err?.details);
      }
      return json as T;
    };

    try {
      let result: T;
      try {
        result = await attempt();
      } catch (e) {
        // Reads, and writes keyed by PS-ACCESS's reference, are safe to try once more.
        if (e instanceof CoreUnavailableError && opts.retry !== false) result = await attempt();
        else throw e;
      }
      this.failures = 0;
      return result;
    } catch (e) {
      if (e instanceof CoreUnavailableError && ++this.failures >= 5) {
        this.openUntil = Date.now() + 30_000;
        this.failures = 0;
      }
      throw e;
    }
  }

  /** A probe that ignores the circuit breaker; success closes it, so recovery is noticed at once. */
  async health() {
    const started = Date.now();
    try {
      await this.call("GET", R.health, undefined, { retry: false, probe: true });
      this.resetCircuit();
      return { ok: true, latencyMs: Date.now() - started };
    } catch {
      return { ok: false, latencyMs: null };
    }
  }

  async findMember(q: { memberId?: string; mobile?: string }) {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]).toString();
    return this.call<MemberLookup | null>("GET", `${R.lookup}?${qs}`, undefined, { notFoundIsNull: true });
  }
  getMember = (id: string) => this.call<Member>("GET", R.member(id));
  getContributions = async (id: string) => (await this.call<Items<Contribution>>("GET", R.contributions(id))).items;
  getEquity = (id: string) => this.call<EquitySummary>("GET", R.equity(id));
  getCoverage = async (id: string) => (await this.call<Items<CoverageLine>>("GET", R.coverage(id))).items;
  listLoans = async (id: string) => (await this.call<Items<Loan>>("GET", R.loans(id))).items;
  listClaims = async (id: string) => (await this.call<Items<Claim>>("GET", R.claims(id))).items;
  listPayouts = async (id: string) => (await this.call<Items<Payout>>("GET", R.payouts(id))).items;
  listAssist = async (id: string) => (await this.call<Items<AssistRequest>>("GET", R.assist(id))).items;
  getReference = () => this.call<ReferenceData>("GET", R.reference);

  updateMember = (id: string, patch: MemberPatch) => this.call<Member>("PATCH", R.member(id), patch, { retry: false });
  submitLoan = (cmd: LoanCommand) => this.call<Loan>("POST", R.submitLoan, cmd);
  submitClaim = (cmd: ClaimCommand) => this.call<Claim>("POST", R.submitClaim, cmd);
  replaceClaimDocument = (cmd: DocumentCommand) => this.call<Claim>("PUT", R.claimDocument(cmd.claimId, cmd.docId), { document: cmd.document });
  submitAssist = (cmd: AssistCommand) => this.call<AssistRequest>("POST", R.submitAssist, cmd);
  submitCallback = (cmd: CallbackCommand) => this.call<CallbackRequest>("POST", R.submitCallback, cmd);
  submitEnrolment = (cmd: EnrolmentCommand) => this.call<Enrolment>("POST", R.submitEnrolment, cmd);
}
