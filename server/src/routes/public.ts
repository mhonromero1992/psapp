/* No sign-in needed: call-back requests, digital enrolment, reference data, health. */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { AGENCIES, BANKS, BENEFIT_TYPES, EWALLETS, LOAN_PRODUCTS, MEP_RATE, OFFICES } from "@/data/reference";
import type { HealthReport } from "@/api/contract";
import type { Ctx } from "../context";
import { CoreUnavailableError } from "../core/gateway";
import { optionalMember } from "../http/auth";
import { idempotent } from "../http/idempotency";
import * as S from "../http/schemas";
import { VERSION } from "../version";

export const publicRoutes = (ctx: Ctx): FastifyPluginAsyncTypebox => async (app) => {
  const { auth, members, stores, core, outbox, cfg } = ctx;

  app.post("/v1/callbacks", {
    preHandler: optionalMember(auth),
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    schema: { tags: ["Help"], summary: '"Ask us to call you" (signed in or not). 201, or 202 while PSMBFI is offline', body: S.CallbackInput, response: { 201: S.CallbackRequest, 202: S.CallbackRequest, ...S.errors(400, 429) } },
  }, async (req, reply) =>
    idempotent(stores, req, reply, async () => {
      const r = await members.requestCallback(req.memberId ?? null, req.body);
      return { status: r.queued ? 202 : 201, body: r.callback };
    }));

  app.post("/v1/enrolments", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    schema: { tags: ["Enrolment"], summary: "Digital enrolment (MAF, ATD, ID check, beneficiaries). Upload the ID and selfie first", body: S.EnrolmentInput, response: { 201: S.Enrolment, 202: S.Enrolment, ...S.errors(400, 422, 429) } },
  }, async (req, reply) =>
    idempotent(stores, req, reply, async () => {
      const r = await members.submitEnrolment(req.body);
      return { status: r.queued ? 202 : 201, body: r.enrolment };
    }));

  app.get("/v1/reference", {
    schema: { tags: ["Reference"], summary: "Agencies, offices, loan products, benefits (cache for an hour)", response: { 200: S.ReferenceData } },
  }, async (_req, reply) => {
    reply.header("Cache-Control", "public, max-age=3600");
    try {
      return await core.getReference();
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      return { agencies: AGENCIES, offices: OFFICES, loanProducts: LOAN_PRODUCTS, benefitTypes: BENEFIT_TYPES, banks: [...BANKS], ewallets: [...EWALLETS], mepRate: MEP_RATE };
    }
  });

  app.get("/health/live", { schema: { tags: ["Health"], summary: "The process is up", response: { 200: Type.Object({ status: Type.Literal("ok") }) } } }, async () => ({ status: "ok" as const }));

  app.get("/health/ready", {
    schema: { tags: ["Health"], summary: "Ready to serve; whether PSMBFI's systems answer; outbox size", response: { 200: S.HealthReport } },
  }, async (): Promise<HealthReport> => {
    const [h, counts] = await Promise.all([core.health(), outbox.counts()]);
    return { status: h.ok ? "ok" : "degraded", version: VERSION, core: { mode: core.mode, reachable: h.ok, latencyMs: h.latencyMs }, outbox: counts, devTools: cfg.devTools, time: new Date().toISOString() };
  });
};
