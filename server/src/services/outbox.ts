/*
 * The outbox: members' requests waiting to reach PSMBFI's systems.
 *
 * http/mock modes  A worker retries every OUTBOX_INTERVAL_MS with growing waits (5 s, 10 s,
 *                  20 s … up to 10 minutes). After OUTBOX_MAX_ATTEMPTS the item is marked failed
 *                  for an administrator (it is never dropped silently).
 * relay mode       PSMBFI's on-prem connector collects pending items (GET /integration/v1/outbox)
 *                  and reports each result (POST /integration/v1/outbox/:id/ack).
 *
 * Delivery is safe to repeat: every command carries PS-ACCESS's reference and PSMBFI's side
 * returns the existing record for a reference it has seen.
 */
import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { AssistRequest, Claim, Loan } from "@/data/types";
import type { Config } from "../config";
import { CoreRejectedError, CoreUnavailableError, type AssistCommand, type CallbackCommand, type ClaimCommand, type CoreGateway, type DocumentCommand, type EnrolmentCommand, type LoanCommand } from "../core/gateway";
import { claimReceivedNote, loanReceivedNote, nowIso } from "../domain/records";
import { fail } from "../http/errors";
import type { OutboxItem, OutboxType, Stores } from "../stores";
import type { MemberService } from "./members";
import type { Notifications } from "./notifications";

const backoff = (attempts: number) => Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 10 * 60_000);

export class Outbox {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly cfg: Config,
    private readonly stores: Stores,
    private readonly core: CoreGateway,
    private readonly members: MemberService,
    private readonly notes: Notifications,
    private readonly log: FastifyBaseLogger,
  ) {}

  async enqueue(type: OutboxType, ref: string, memberId: string | null, payload: unknown): Promise<OutboxItem> {
    const item: OutboxItem = {
      id: `OB-${randomBytes(10).toString("hex")}`,
      type,
      ref,
      memberId,
      payload,
      status: "pending",
      attempts: 0,
      nextAttemptAt: Date.now() + 2_000,
      lastError: null,
      createdAt: new Date().toISOString(),
      deliveredAt: null,
    };
    await this.stores.outbox.put(item.id, item);
    this.log.warn({ outbox: item.id, type, ref }, "PSMBFI unavailable: request queued");
    return item;
  }

  async counts() {
    const all = await this.stores.outbox.values();
    return { pending: all.filter((i) => i.status === "pending").length, failed: all.filter((i) => i.status === "failed").length };
  }

  async list(status: OutboxItem["status"] = "pending", limit = 50) {
    return (await this.stores.outbox.values()).filter((i) => i.status === status).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, limit);
  }

  /** Send one item to PSMBFI's systems (http/mock modes). */
  private async send(item: OutboxItem): Promise<unknown> {
    switch (item.type) {
      case "loan.submit":
        return this.core.submitLoan(item.payload as LoanCommand);
      case "claim.submit":
        return this.core.submitClaim(item.payload as ClaimCommand);
      case "claim.document":
        return this.core.replaceClaimDocument(item.payload as DocumentCommand);
      case "assist.submit":
        return this.core.submitAssist(item.payload as AssistCommand);
      case "callback.submit":
        return this.core.submitCallback(item.payload as CallbackCommand);
      case "enrolment.submit":
        return this.core.submitEnrolment(item.payload as EnrolmentCommand);
    }
  }

  /** One pass over items that are due. Returns how many were delivered. */
  async tick(): Promise<number> {
    if (this.running || this.core.mode === "relay") return 0;
    this.running = true;
    let delivered = 0;
    try {
      const due = (await this.list("pending", 100)).filter((i) => i.nextAttemptAt <= Date.now());
      // One cheap probe first: no point sending while PSMBFI is still down (it also closes the breaker).
      if (due.length && !(await this.core.health()).ok) return 0;
      for (const item of due) {
        try {
          const record = await this.send(item);
          await this.accepted(item, record);
          delivered++;
        } catch (e) {
          if (e instanceof CoreRejectedError) {
            await this.rejected(item, e.message);
            continue;
          }
          const attempts = item.attempts + 1;
          const failed = attempts >= this.cfg.outbox.maxAttempts;
          await this.stores.outbox.put(item.id, { ...item, attempts, status: failed ? "failed" : "pending", nextAttemptAt: Date.now() + backoff(attempts), lastError: (e as Error).message });
          if (failed) this.log.error({ outbox: item.id, ref: item.ref }, "outbox item failed after all attempts: needs an administrator");
          // PSMBFI is still down: no point trying the rest of this pass.
          if (e instanceof CoreUnavailableError) break;
        }
      }
    } finally {
      this.running = false;
    }
    return delivered;
  }

  start() {
    if (this.timer || this.core.mode === "relay") return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error({ err: e }, "outbox tick failed")), this.cfg.outbox.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Relay connector: report the result for one item. */
  async ack(id: string, result: { status: "accepted" | "rejected"; record?: unknown; reason?: string }) {
    const item = await this.stores.outbox.get(id);
    if (!item) throw fail(404, "not_found");
    if (item.status === "delivered") return item;
    if (result.status === "accepted") await this.accepted(item, result.record);
    else await this.rejected(item, result.reason ?? "Not accepted by PSMBFI");
    return (await this.stores.outbox.get(id))!;
  }

  private async accepted(item: OutboxItem, record: unknown) {
    await this.stores.outbox.put(item.id, { ...item, status: "delivered", deliveredAt: nowIso(), lastError: null });
    const m = item.memberId;
    if (!m) return;
    const announce = this.core.mode !== "relay";
    if (item.type === "loan.submit") {
      await this.members.dropProvisional(m, "loans", item.ref);
      if (record) await this.members.upsertCached(m, "loans", record as Loan);
      if (announce && record) await this.notes.add(m, loanReceivedNote(record as Loan, false));
    } else if (item.type === "claim.submit") {
      await this.members.dropProvisional(m, "claims", item.ref);
      if (record) await this.members.upsertCached(m, "claims", record as Claim);
      if (announce && record) await this.notes.add(m, claimReceivedNote(record as Claim, false));
    } else if (item.type === "claim.document") {
      if (record) await this.members.upsertCached(m, "claims", record as Claim);
    } else if (item.type === "assist.submit") {
      await this.members.dropProvisional(m, "assist", item.ref);
      if (record) await this.members.upsertCached(m, "assist", record as AssistRequest);
    }
  }

  private async rejected(item: OutboxItem, reason: string) {
    await this.stores.outbox.put(item.id, { ...item, status: "failed", lastError: `Rejected: ${reason}` });
    const m = item.memberId;
    if (!m) return;
    const kind = item.type === "loan.submit" ? "loans" : item.type === "claim.submit" ? "claims" : item.type === "assist.submit" ? "assist" : null;
    if (kind) await this.members.dropProvisional(m, kind, item.ref);
    await this.notes.add(m, {
      title: "PSMBFI could not accept your request",
      titleFil: "Hindi natanggap ng PSMBFI ang iyong request",
      body: `${item.ref} · ${reason}. Please call your branch or ask us to call you.`,
      bodyFil: `${item.ref} · ${reason}. Tumawag sa iyong sangay o hilinging tawagan ka namin.`,
      link: null,
      tone: "negative",
    });
  }
}
