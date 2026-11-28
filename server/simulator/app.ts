/*
 * The Core Gateway simulator: a stand-in for PSMBFI's on-prem side, for local hybrid testing
 * and as the reference implementation of openapi/core-gateway.json.
 *
 * It serves the Core Gateway API on sample data (the mock core) and, like PSMBFI's real systems
 * would, sends signed events to PS-ACCESS's /integration/v1/events when its back office moves a
 * loan or claim. /_sim routes (not part of the contract) drive that back office and can switch
 * the simulator "offline" to show PS-ACCESS's outbox and stale-copy behaviour.
 */
import { timingSafeEqual } from "node:crypto";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { signBody, type CoreEvent } from "../src/core/events";
import { CoreNotFoundError, CoreRejectedError, CoreUnavailableError } from "../src/core/gateway";
import { MockCoreGateway } from "../src/core/mock";
import * as C from "../src/core/schemas";
import * as S from "../src/http/schemas";
import { VERSION } from "../src/version";

export interface SimulatorOptions {
  /** Bearer token PS-ACCESS must send (CORE_TOKEN). Empty: no check. */
  token?: string;
  /** PS-ACCESS's events endpoint, e.g. http://127.0.0.1:4000/integration/v1/events */
  webhookUrl?: string;
  webhookSecret?: string;
  logLevel?: string;
  docs?: boolean;
}

export async function buildSimulator(opts: SimulatorOptions = {}) {
  const app = Fastify({ logger: opts.logLevel && opts.logLevel !== "silent" ? { level: opts.logLevel } : false }).withTypeProvider<TypeBoxTypeProvider>();
  const core = new MockCoreGateway();
  const delivered: CoreEvent[] = [];

  core.onEvent(async (event) => {
    delivered.push(event);
    if (!opts.webhookUrl || !opts.webhookSecret) return;
    const body = JSON.stringify({ events: [event] });
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(opts.webhookUrl, { method: "POST", headers: { "Content-Type": "application/json", "X-PSAccess-Signature": signBody(opts.webhookSecret, body) }, body, signal: AbortSignal.timeout(5000) });
        if (res.ok) return;
        app.log.warn({ status: res.status, event: event.id }, "PS-ACCESS refused the event");
        if (res.status < 500) return;
      } catch (e) {
        app.log.warn({ err: (e as Error).message, attempt }, "could not deliver event to PS-ACCESS");
      }
    }
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "PSMBFI Core Gateway API (for PS-ACCESS)",
        version: VERSION,
        description:
          "What PSMBFI's on-prem side exposes so PS-ACCESS can read members' records and pass on their requests (CORE_MODE=http). " +
          "Records use PS-ACCESS's shapes; map PSMBFI's tables to them on this side. Writes are idempotent on `ref`. " +
          "Errors: 4xx with { error: { code, message, details } } (codes as in the Member API) are shown to the member; " +
          "5xx, 429 and timeouts make PS-ACCESS serve cached records and queue requests. " +
          "Status changes go back to PS-ACCESS as signed events (see the Member API's /integration/v1/events).",
      },
      components: { securitySchemes: { coreToken: { type: "http", scheme: "bearer", description: "CORE_TOKEN shared with PS-ACCESS (plus mutual TLS in production)" } } },
      security: [{ coreToken: [] }],
    },
  });
  if (opts.docs !== false) await app.register(swaggerUi, { routePrefix: "/docs" });

  app.addHook("onRequest", async (req, reply) => {
    if (!opts.token || req.url.startsWith("/docs") || req.url === "/core/v1/health") return;
    const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
    const want = Buffer.from(opts.token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return reply.code(401).send({ error: { code: "unauthenticated", message: "Core token required" } });
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CoreUnavailableError) return reply.code(503).send({ error: { code: "core_unavailable", message: err.message } });
    if (err instanceof CoreNotFoundError) return reply.code(404).send({ error: { code: "not_found", message: err.message } });
    if (err instanceof CoreRejectedError) return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    const fe = err as { validation?: unknown; statusCode?: number; message: string };
    if (fe.validation) return reply.code(400).send({ error: { code: "validation_failed", message: fe.message } });
    app.log.error(err);
    return reply.code(500).send({ error: { code: "internal", message: "Simulator error" } });
  });

  const tags = ["Core Gateway"];
  const P = Type.Object({ id: Type.String() });
  const base = "/core/v1";

  app.get(`${base}/health`, { schema: { tags, summary: "Is PSMBFI's side answering?", security: [], response: { 200: Type.Object({ status: Type.Literal("ok") }) } } }, async () => {
    if (core.offline) throw new CoreUnavailableError("Simulator is offline");
    return { status: "ok" as const };
  });

  app.get(`${base}/members/lookup`, { schema: { tags, summary: "Find a member by member ID or registered mobile (404 if none)", querystring: C.LookupQuery, response: { 200: C.MemberLookup, 404: S.ErrorBody } } }, async (req, reply) => {
    const found = await core.findMember(req.query);
    if (!found) return reply.code(404).send({ error: { code: "not_found", message: "No such member" } });
    return found;
  });

  app.get(`${base}/members/:id`, { schema: { tags, summary: "A member's record", params: P, response: { 200: S.Member } } }, async (req) => core.getMember(req.params.id));
  app.get(`${base}/members/:id/contributions`, { schema: { tags, summary: "Contributions (ATD postings and payments)", params: P, response: { 200: C.Items(S.Contribution) } } }, async (req) => ({ items: await core.getContributions(req.params.id) }));
  app.get(`${base}/members/:id/equity`, { schema: { tags, summary: "Equity Value (computed by PSMBFI's MEP rules)", params: P, response: { 200: S.EquitySummary } } }, async (req) => core.getEquity(req.params.id));
  app.get(`${base}/members/:id/coverage`, { schema: { tags, summary: "Insurance cover lines", params: P, response: { 200: C.Items(S.CoverageLine) } } }, async (req) => ({ items: await core.getCoverage(req.params.id) }));
  app.get(`${base}/members/:id/loans`, { schema: { tags, summary: "Loans", params: P, response: { 200: C.Items(S.Loan) } } }, async (req) => ({ items: await core.listLoans(req.params.id) }));
  app.get(`${base}/members/:id/claims`, { schema: { tags, summary: "Claims", params: P, response: { 200: C.Items(S.Claim) } } }, async (req) => ({ items: await core.listClaims(req.params.id) }));
  app.get(`${base}/members/:id/payouts`, { schema: { tags, summary: "Payouts", params: P, response: { 200: C.Items(S.Payout) } } }, async (req) => ({ items: await core.listPayouts(req.params.id) }));
  app.get(`${base}/members/:id/assist`, { schema: { tags, summary: "Legal and travel assistance requests", params: P, response: { 200: C.Items(S.AssistRequest) } } }, async (req) => ({ items: await core.listAssist(req.params.id) }));
  app.get(`${base}/reference`, { schema: { tags, summary: "Agencies, offices, loan products, benefits", response: { 200: S.ReferenceData } } }, async () => core.getReference());

  app.patch(`${base}/members/:id`, { schema: { tags, summary: "Change a member's details (contact, branch, beneficiaries, payout accounts)", params: P, body: C.MemberPatch, response: { 200: S.Member } } }, async (req) => core.updateMember(req.params.id, req.body));
  app.post(`${base}/loans`, { schema: { tags, summary: "A loan application", body: C.LoanCommand, response: { 200: S.Loan, 201: S.Loan } } }, async (req, reply) => {
    const exists = (await core.listLoans(req.body.memberId)).some((l) => l.id === req.body.ref);
    return reply.code(exists ? 200 : 201).send(await core.submitLoan(req.body));
  });
  app.post(`${base}/claims`, { schema: { tags, summary: "A claim with document references", body: C.ClaimCommand, response: { 200: S.Claim, 201: S.Claim } } }, async (req, reply) => {
    const exists = (await core.listClaims(req.body.memberId)).some((c) => c.id === req.body.ref);
    return reply.code(exists ? 200 : 201).send(await core.submitClaim(req.body));
  });
  app.put(`${base}/claims/:id/documents/:docId`, { schema: { tags, summary: "A new copy of a returned document", params: Type.Object({ id: Type.String(), docId: Type.String() }), body: C.DocumentBody, response: { 200: S.Claim } } }, async (req) =>
    core.replaceClaimDocument({ claimId: req.params.id, docId: req.params.docId, document: req.body.document }));
  app.post(`${base}/assist`, { schema: { tags, summary: "A legal or travel assistance request", body: C.AssistCommand, response: { 201: S.AssistRequest } } }, async (req, reply) => reply.code(201).send(await core.submitAssist(req.body)));
  app.post(`${base}/callbacks`, { schema: { tags, summary: "A call-back request", body: C.CallbackCommand, response: { 201: S.CallbackRequest } } }, async (req, reply) => reply.code(201).send(await core.submitCallback(req.body)));
  app.post(`${base}/enrolments`, { schema: { tags, summary: "A digital enrolment", body: C.EnrolmentCommand, response: { 201: S.Enrolment } } }, async (req, reply) => reply.code(201).send(await core.submitEnrolment(req.body)));

  /* Simulator controls (not part of what PSMBFI implements) */
  const sim = { tags: ["Simulator controls"], hide: true };
  app.post(`${base}/_sim/loans/:id/advance`, { schema: { ...sim, params: P, response: { 200: S.Loan } } }, async (req) => core.backOffice.advanceLoan(req.params.id));
  app.post(`${base}/_sim/claims/:id/advance`, { schema: { ...sim, params: P, response: { 200: S.Claim } } }, async (req) => core.backOffice.advanceClaim(req.params.id));
  app.post(`${base}/_sim/reset`, { schema: sim }, async (_req, reply) => {
    await core.backOffice.reset();
    return reply.code(204).send();
  });
  app.post(`${base}/_sim/offline`, { schema: { ...sim, body: Type.Object({ offline: Type.Boolean() }) } }, async (req) => {
    core.offline = req.body.offline;
    return { offline: core.offline };
  });

  return { app, core, delivered };
}
