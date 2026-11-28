/*
 * /integration/v1: the side PSMBFI's systems (or their on-prem connector) call.
 *   POST /events            status changes and member snapshots, HMAC-signed
 *   GET  /outbox            requests waiting for PSMBFI (relay mode), integration key
 *   POST /outbox/:id/ack    the result for one request, integration key
 *   GET  /uploads/:id       a member's uploaded document, integration key
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type, { type TSchema } from "typebox";
import type { Ctx } from "../context";
import { verifySignature, type CoreEvent } from "../core/events";
import { requireIntegrationKey } from "../http/auth";
import { fail } from "../http/errors";
import * as S from "../http/schemas";

const Str = Type.String;
const Opt = Type.Optional;
const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);
const base = { id: Str({ minLength: 1, maxLength: 120, description: "Unique per event; repeats are ignored" }), occurredAt: Str({ description: "ISO 8601" }) };

const Event = Type.Union([
  Type.Object({ ...base, type: Type.Literal("loan.updated"), memberId: Str(), loan: S.Loan, previousStatus: Opt(Nullable(S.LoanStatus)), note: Opt(Str()) }, { title: "LoanUpdated" }),
  Type.Object({ ...base, type: Type.Literal("claim.updated"), memberId: Str(), claim: S.Claim, previousStatus: Opt(Nullable(S.ClaimStatus)), note: Opt(Str()) }, { title: "ClaimUpdated" }),
  Type.Object({ ...base, type: Type.Literal("payout.updated"), memberId: Str(), payout: S.Payout }, { title: "PayoutUpdated" }),
  Type.Object({ ...base, type: Type.Literal("assist.updated"), memberId: Str(), request: S.AssistRequest }, { title: "AssistUpdated" }),
  Type.Object({ ...base, type: Type.Literal("member.updated"), memberId: Str(), member: S.Member }, { title: "MemberUpdated" }),
  Type.Object({ ...base, type: Type.Literal("contribution.posted"), memberId: Str(), contribution: S.Contribution, equity: Opt(S.EquitySummary) }, { title: "ContributionPosted" }),
  Type.Object({ ...base, type: Type.Literal("enrolment.updated"), enrolment: S.Enrolment }, { title: "EnrolmentUpdated" }),
  Type.Object({ ...base, type: Type.Literal("message"), memberId: Str(), message: Type.Object({ title: Str(), titleFil: Opt(Str()), body: Str(), bodyFil: Opt(Str()), link: Nullable(Str()), tone: S.Tone }) }, { title: "StaffMessage" }),
  Type.Object(
    {
      ...base,
      type: Type.Literal("member.snapshot"),
      memberId: Str(),
      snapshot: Type.Object({ member: S.Member, equity: S.EquitySummary, contributions: Type.Array(S.Contribution), coverage: Type.Array(S.CoverageLine), loans: Type.Array(S.Loan), claims: Type.Array(S.Claim), payouts: Type.Array(S.Payout), assist: Type.Array(S.AssistRequest) }),
    },
    { title: "RelayMemberSnapshot" },
  ),
]);

const OutboxItem = Type.Object(
  {
    id: Str(),
    type: S.Lit("loan.submit", "claim.submit", "claim.document", "assist.submit", "callback.submit", "enrolment.submit"),
    ref: Str(),
    memberId: Nullable(Str()),
    payload: Type.Unknown({ description: "The command, as in openapi/core-gateway.json (LoanCommand, ClaimCommand, …)" }),
    status: Type.Union([Type.Literal("pending"), Type.Literal("delivered"), Type.Literal("failed")]),
    attempts: Type.Integer(),
    nextAttemptAt: Type.Number(),
    lastError: Nullable(Str()),
    createdAt: Str(),
    deliveredAt: Nullable(Str()),
  },
  { title: "OutboxItem" },
);

export const integrationRoutes = (ctx: Ctx): FastifyPluginAsyncTypebox => async (app) => {
  const { cfg, events, outbox, uploads } = ctx;
  const tags = ["Integration (PSMBFI systems)"];
  const keyed = requireIntegrationKey(cfg.integration.apiKey, ctx.connectorSeen);
  const keySecurity = [{ integrationKey: [] }];

  // The signature covers the exact bytes sent, so keep the raw body for these routes.
  app.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 20 * 1024 * 1024 }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(fail(400, "validation_failed", "The body is not valid JSON."), undefined);
    }
  });

  app.post("/integration/v1/events", {
    schema: {
      tags,
      summary: "Events from PSMBFI's systems (header X-PSAccess-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>)",
      body: Type.Object({ events: Type.Array(Event, { minItems: 1, maxItems: 500 }) }),
      response: { 200: Type.Object({ applied: Type.Integer(), duplicates: Type.Integer() }), ...S.errors(400, 401) },
    },
  }, async (req) => {
    if (!verifySignature(cfg.integration.webhookSecret, req.headers["x-psaccess-signature"] as string | undefined, req.rawBody ?? "", cfg.integration.toleranceSec)) {
      throw fail(401, "unauthenticated", "Missing or wrong X-PSAccess-Signature.");
    }
    ctx.connectorSeen();
    let applied = 0;
    let duplicates = 0;
    for (const e of req.body.events) {
      if ((await events.apply(e as CoreEvent)) === "applied") applied++;
      else duplicates++;
    }
    return { applied, duplicates };
  });

  app.get("/integration/v1/outbox", {
    preHandler: keyed,
    schema: { tags, summary: "Requests waiting for PSMBFI (relay mode: the connector collects these)", security: keySecurity, querystring: Type.Object({ limit: Opt(Type.Integer({ minimum: 1, maximum: 200 })), status: Opt(Type.Union([Type.Literal("pending"), Type.Literal("failed")])) }), response: { 200: Type.Object({ items: Type.Array(OutboxItem) }), ...S.errors(401) } },
  }, async (req) => ({ items: await outbox.list(req.query.status ?? "pending", req.query.limit ?? 50) }));

  app.post("/integration/v1/outbox/:id/ack", {
    preHandler: keyed,
    schema: {
      tags,
      summary: "Report the result of one request: accepted (with the record PSMBFI created) or rejected (with a reason the member will read)",
      security: keySecurity,
      params: S.IdParam,
      body: Type.Object({ status: Type.Union([Type.Literal("accepted"), Type.Literal("rejected")]), record: Opt(Type.Unknown()), reason: Opt(Str({ maxLength: 300 })) }),
      response: { 200: OutboxItem, ...S.errors(401, 404) },
    },
  }, async (req) => outbox.ack(req.params.id, req.body));

  app.get("/integration/v1/uploads/:id", {
    preHandler: keyed,
    schema: { tags, summary: "Download a document a member uploaded", security: keySecurity, params: S.IdParam },
  }, async (req, reply) => {
    const rec = await uploads.get(req.params.id);
    if (!rec) throw fail(404, "not_found");
    reply.header("Content-Type", rec.contentType).header("Content-Disposition", `attachment; filename="${rec.name.replace(/"/g, "")}"`);
    return reply.send(uploads.stream(rec));
  });
};
