/*
 * The hybrid paths over real HTTP:
 *   PS-ACCESS API --(HttpCoreGateway)--> Core Gateway simulator (PSMBFI's side)
 *   simulator --(signed events)--> PS-ACCESS /integration/v1/events
 * plus an outage (stale reads, queued writes, delivery when PSMBFI is back) and relay mode.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { generateAll } from "@/data/generate";
import type { Loan } from "@/data/types";
import { buildSimulator } from "../simulator/app";
import { testConfig } from "../src/config";
import { signBody, type CoreEvent } from "../src/core/events";
import { HttpCoreGateway } from "../src/core/http";
import type { Ctx } from "../src/context";
import { DEMO, makeApp, signIn } from "./helpers";

const SECRET = "test-webhook-secret-123456";
const CORE_TOKEN = "test-core-token";
const port = (app: FastifyInstance) => (app.server.address() as AddressInfo).port;

describe("http mode against the Core Gateway simulator", () => {
  let api: FastifyInstance;
  let ctx: Ctx;
  let sim: Awaited<ReturnType<typeof buildSimulator>>;
  let headers: Record<string, string>;

  beforeAll(async () => {
    // Start PS-ACCESS first (the simulator needs its events URL), pointing at a port we fill in next.
    sim = await buildSimulator({ token: CORE_TOKEN, webhookSecret: SECRET, docs: false });
    await sim.app.listen({ host: "127.0.0.1", port: 0 });
    const coreCfg = { ...testConfig().core, mode: "http" as const, baseUrl: `http://127.0.0.1:${port(sim.app)}/core/v1`, token: CORE_TOKEN, timeoutMs: 2000, simulatorControl: true, cacheTtlSec: 0 };
    ({ app: api, ctx } = await makeApp({ core: coreCfg, integration: { webhookSecret: SECRET, apiKey: "test-integration-key-123456", toleranceSec: 300 } }, { core: new HttpCoreGateway(coreCfg) }));
    await api.listen({ host: "127.0.0.1", port: 0 });
    // Tell the simulator where PS-ACCESS's events endpoint is.
    simWebhook(`http://127.0.0.1:${port(api)}/integration/v1/events`);
    headers = (await signIn(api)).headers;
  });

  // The simulator was built before PS-ACCESS had a port; point its event sender at it now.
  function simWebhook(url: string) {
    sim.core.onEvent(async (event: CoreEvent) => {
      const body = JSON.stringify({ events: [event] });
      await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-PSAccess-Signature": signBody(SECRET, body) }, body });
    });
  }

  afterAll(async () => {
    await api.close();
    await sim.app.close();
  });

  it("signs in and reads the member's records through the Core Gateway", async () => {
    const snap = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(snap.member.id).toBe(DEMO.id);
    expect(snap.loans).toEqual(generateAll().loans.filter((l) => l.memberId === DEMO.id));
    expect(snap.stale).toBe(false);
    const health = (await api.inject({ method: "GET", url: "/health/ready" })).json();
    expect(health.core).toMatchObject({ mode: "http", reachable: true });
  });

  it("presenter tools drive the simulator, whose signed events notify the member", async () => {
    const step = (await api.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const loan = await api.inject({ method: "POST", url: "/v1/loans", headers, payload: { productId: "EML", principal: 15_000, termMonths: 12, purpose: "Typhoon repairs", payoutAccountId: "", channel: "Member App", stepUp: { challengeId: step.challengeId, code: step.devCode } } });
    expect(loan.statusCode).toBe(201);
    const moved = await api.inject({ method: "POST", url: `/v1/dev/loans/${loan.json().id}/advance`, headers });
    expect(moved.json().status).toBe("evaluation");
    const snap = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(snap.notifications[0]).toMatchObject({ title: "Your Emergency Loan is being reviewed", link: `/member/loans/${loan.json().id}` });
  });

  it("refuses unsigned or tampered events and ignores repeats", async () => {
    const event = { id: "EV-test-1", type: "message", occurredAt: new Date().toISOString(), memberId: DEMO.id, message: { title: "Office closed on Monday", body: "Holiday", link: null, tone: "info" } };
    const body = JSON.stringify({ events: [event] });
    const unsigned = await api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json" }, payload: body });
    expect(unsigned.statusCode).toBe(401);
    const tampered = await api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json", "x-psaccess-signature": signBody(SECRET, body) }, payload: body.replace("Holiday", "Paid") });
    expect(tampered.statusCode).toBe(401);
    const old = await api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json", "x-psaccess-signature": signBody(SECRET, body, Math.floor(Date.now() / 1000) - 3600) }, payload: body });
    expect(old.statusCode).toBe(401);
    const ok = await api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json", "x-psaccess-signature": signBody(SECRET, body) }, payload: body });
    expect(ok.json()).toEqual({ applied: 1, duplicates: 0 });
    const again = await api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json", "x-psaccess-signature": signBody(SECRET, body) }, payload: body });
    expect(again.json()).toEqual({ applied: 0, duplicates: 1 });
  });

  it("during an outage: shows the last copy (stale), queues requests, delivers them when PSMBFI is back", async () => {
    // A fresh copy is cached first.
    await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers });
    sim.core.offline = true;

    const stale = await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers });
    expect(stale.statusCode).toBe(200);
    expect(stale.headers["x-data-stale"]).toBe("1");
    expect(stale.json().stale).toBe(true);
    expect((await api.inject({ method: "GET", url: "/health/ready" })).json()).toMatchObject({ status: "degraded", core: { reachable: false } });

    // Sign-in and codes still work (PS-ACCESS's own), so a loan application can be saved for later.
    expect((await signIn(api, "outage-device")).session.user.id).toBe(DEMO.id);
    const step = (await api.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const loan = await api.inject({ method: "POST", url: "/v1/loans", headers, payload: { productId: "EML", principal: 12_000, termMonths: 12, purpose: "Medicine", payoutAccountId: "", channel: "Member App", stepUp: { challengeId: step.challengeId, code: step.devCode } } });
    expect(loan.statusCode).toBe(202);
    expect(loan.json().syncState).toBe("queued");

    const assist = await api.inject({ method: "POST", url: "/v1/assist", headers, payload: { kind: "legal", topic: "Notarial service", details: "Need a notarized affidavit", preferredDate: null } });
    expect(assist.statusCode).toBe(202);
    expect(assist.json().syncState).toBe("queued");
    expect((await api.inject({ method: "GET", url: "/health/ready" })).json().outbox.pending).toBe(2);
    const waiting = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(waiting.assist[0]).toMatchObject({ id: assist.json().id, syncState: "queued" });

    // PSMBFI is back: the outbox delivers, and the request is no longer "waiting".
    sim.core.offline = false;
    for (const item of await ctx.stores.outbox.values()) await ctx.stores.outbox.put(item.id, { ...item, nextAttemptAt: 0 });
    expect(await ctx.outbox.tick()).toBe(2);
    const after = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(after.stale).toBe(false);
    const delivered = after.assist.find((a: { id: string }) => a.id === assist.json().id);
    expect(delivered).toBeTruthy();
    expect(delivered.syncState).toBeUndefined();
    const deliveredLoan = after.loans.find((l: Loan) => l.id === loan.json().id);
    expect(deliveredLoan.syncState).toBeUndefined();
    // The member hears "saved" first and "received" once PSMBFI has it.
    expect(after.notifications.map((n: { title: string }) => n.title)).toEqual(expect.arrayContaining(["Emergency Loan application saved", "Emergency Loan application received"]));
    expect((await api.inject({ method: "GET", url: "/health/ready" })).json().outbox.pending).toBe(0);
  });
});

describe("relay mode (no inbound connection into PSMBFI)", () => {
  let api: FastifyInstance;
  const KEY = "relay-integration-key-123456";
  const post = (events: unknown[]) => {
    const body = JSON.stringify({ events });
    return api.inject({ method: "POST", url: "/integration/v1/events", headers: { "content-type": "application/json", "x-psaccess-signature": signBody(SECRET, body) }, payload: body });
  };

  beforeAll(async () => {
    const base = testConfig();
    ({ app: api } = await makeApp({ core: { ...base.core, mode: "relay" }, integration: { webhookSecret: SECRET, apiKey: KEY, toleranceSec: 300 } }));
  });
  afterAll(async () => {
    await api.close();
  });

  it("serves records the connector pushed, queues requests for it to collect, and applies its answers", async () => {
    const seed = generateAll();
    const member = seed.members.find((m) => m.id === DEMO.id)!;
    const { contributionsFor, coverageFor, equityFor } = await import("@/data/generate");
    const snapshot = {
      member, equity: equityFor(member), contributions: contributionsFor(member), coverage: coverageFor(member),
      loans: seed.loans.filter((l) => l.memberId === DEMO.id), claims: seed.claims.filter((c) => c.memberId === DEMO.id),
      payouts: seed.payouts.filter((p) => p.memberId === DEMO.id), assist: seed.assist.filter((a) => a.memberId === DEMO.id),
    };
    expect((await post([{ id: "SNAP-1", type: "member.snapshot", occurredAt: new Date().toISOString(), memberId: DEMO.id, snapshot }])).json().applied).toBe(1);

    const { headers } = await signIn(api);
    const snap = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(snap.member.id).toBe(DEMO.id);
    expect(snap.stale).toBe(false);

    const step = (await api.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const loan = await api.inject({ method: "POST", url: "/v1/loans", headers, payload: { productId: "EML", principal: 10_000, termMonths: 12, purpose: "School fees", payoutAccountId: "", channel: "Member App", stepUp: { challengeId: step.challengeId, code: step.devCode } } });
    expect(loan.statusCode).toBe(202);
    expect(loan.json().syncState).toBe("queued");

    expect((await api.inject({ method: "GET", url: "/integration/v1/outbox" })).statusCode).toBe(401);
    const outbox = (await api.inject({ method: "GET", url: "/integration/v1/outbox", headers: { authorization: `Bearer ${KEY}` } })).json();
    expect(outbox.items).toHaveLength(1);
    expect(outbox.items[0]).toMatchObject({ type: "loan.submit", ref: loan.json().id, memberId: DEMO.id });

    // PSMBFI's connector created the loan on its side and reports it.
    const created: Loan = { ...loan.json(), syncState: undefined };
    delete created.syncState;
    const ack = await api.inject({ method: "POST", url: `/integration/v1/outbox/${outbox.items[0].id}/ack`, headers: { authorization: `Bearer ${KEY}` }, payload: { status: "accepted", record: created } });
    expect(ack.json().status).toBe("delivered");
    const after = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(after.loans.find((l: Loan) => l.id === created.id).syncState).toBeUndefined();

    // A rejected request reaches the member in plain words.
    const step2 = (await api.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const loan2 = (await api.inject({ method: "POST", url: "/v1/loans", headers, payload: { productId: "KAB", principal: 20_000, termMonths: 12, purpose: "Roof", payoutAccountId: "", channel: "Member App", stepUp: { challengeId: step2.challengeId, code: step2.devCode } } })).json();
    const item = (await api.inject({ method: "GET", url: "/integration/v1/outbox", headers: { authorization: `Bearer ${KEY}` } })).json().items[0];
    await api.inject({ method: "POST", url: `/integration/v1/outbox/${item.id}/ack`, headers: { authorization: `Bearer ${KEY}` }, payload: { status: "rejected", reason: "An existing KAB loan is still unpaid" } });
    const final = (await api.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(final.loans.some((l: Loan) => l.id === loan2.id)).toBe(false);
    expect(final.notifications[0]).toMatchObject({ title: "PSMBFI could not accept your request", tone: "negative" });
  });
});
