/*
 * Applying events from PSMBFI's systems: refresh the cached copy, retire requests that were
 * waiting in the outbox, and tell the member in plain words (the same words as the sample data).
 */
import type { FastifyBaseLogger } from "fastify";
import { monthLabel, peso } from "@/lib/format";
import type { CoreEvent } from "../core/events";
import { claimStatusNote, loanStatusNote } from "../domain/records";
import type { Stores } from "../stores";
import type { MemberService } from "./members";
import type { Notifications } from "./notifications";

export class EventProcessor {
  constructor(
    private readonly stores: Stores,
    private readonly members: MemberService,
    private readonly notes: Notifications,
    private readonly log: FastifyBaseLogger,
  ) {}

  async apply(e: CoreEvent): Promise<"applied" | "duplicate"> {
    if (await this.stores.processedEvents.get(e.id)) return "duplicate";
    switch (e.type) {
      case "loan.updated": {
        await this.members.dropProvisional(e.memberId, "loans", e.loan.id);
        await this.members.upsertCached(e.memberId, "loans", e.loan);
        const note = e.previousStatus !== e.loan.status ? loanStatusNote(e.loan, e.note) : null;
        if (note) await this.notes.add(e.memberId, note);
        break;
      }
      case "claim.updated": {
        await this.members.dropProvisional(e.memberId, "claims", e.claim.id);
        await this.members.upsertCached(e.memberId, "claims", e.claim);
        const note = e.previousStatus !== e.claim.status ? claimStatusNote(e.claim, e.note) : null;
        if (note) await this.notes.add(e.memberId, note);
        break;
      }
      case "payout.updated":
        await this.members.upsertCached(e.memberId, "payouts", e.payout);
        break;
      case "assist.updated":
        await this.members.dropProvisional(e.memberId, "assist", e.request.id);
        await this.members.upsertCached(e.memberId, "assist", e.request);
        if (e.request.nextStep) {
          await this.notes.add(e.memberId, { title: "Update on your Legal & Travel request", titleFil: "Update sa iyong Legal at Travel request", body: `${e.request.id} · ${e.request.nextStep}`, link: "/member/assist", tone: "info" });
        }
        break;
      case "member.updated":
        await this.members.patchCached(e.memberId, () => ({ member: e.member }));
        break;
      case "contribution.posted":
        await this.members.patchCached(e.memberId, (d) => ({
          contributions: [...d.contributions.filter((c) => c.period !== e.contribution.period), e.contribution].sort((a, b) => a.period.localeCompare(b.period)),
          ...(e.equity ? { equity: e.equity } : {}),
        }));
        await this.notes.add(e.memberId, {
          title: `${monthLabel(e.contribution.period)} contribution posted`,
          titleFil: `Naitala ang kontribusyon para sa ${monthLabel(e.contribution.period)}`,
          body: `${peso(e.contribution.amount)} · ${e.contribution.source}`,
          link: "/member/equity",
          tone: "positive",
        });
        break;
      case "message":
        await this.notes.add(e.memberId, e.message);
        break;
      case "member.snapshot": {
        await this.stores.snapshots.put(e.memberId, { memberId: e.memberId, data: e.snapshot, fetchedAt: Date.parse(e.occurredAt) || Date.now() });
        for (const l of e.snapshot.loans) await this.members.dropProvisional(e.memberId, "loans", l.id);
        for (const c of e.snapshot.claims) await this.members.dropProvisional(e.memberId, "claims", c.id);
        for (const a of e.snapshot.assist) await this.members.dropProvisional(e.memberId, "assist", a.id);
        break;
      }
      case "enrolment.updated":
        this.log.info({ enrolment: e.enrolment.id, status: e.enrolment.status }, "enrolment updated");
        break;
    }
    await this.stores.processedEvents.put(e.id, Date.now());
    return "applied";
  }
}
