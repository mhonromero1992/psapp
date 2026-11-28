/*
 * Presenter tools (DEV_TOOLS=true; refused in production): play PSMBFI's back office so a demo
 * can show a loan or claim moving step by step, with the member's notifications and payouts.
 * The back office answers with the same events PSMBFI's real systems would send.
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { generateNotifications } from "@/data/generate";
import type { Ctx } from "../context";
import { memberOf, requireMember } from "../http/auth";
import { fail } from "../http/errors";
import * as S from "../http/schemas";

export const devRoutes = (ctx: Ctx): FastifyPluginAsyncTypebox => async (app) => {
  const { auth, core, members, stores, notes, cfg } = ctx;
  const member = requireMember(auth);
  const tags = ["Presenter tools (demo servers)"];
  const security = [{ bearerAuth: [] }];

  const backOffice = () => {
    if (!cfg.devTools || !core.backOffice) throw fail(403, "dev_tools_disabled");
    return core.backOffice;
  };

  app.post("/v1/dev/loans/:id/advance", {
    preHandler: member,
    schema: { tags, summary: "Move one of my loans to its next step", security, params: S.IdParam, response: { 200: S.Loan, ...S.errors(401, 403, 404, 409) } },
  }, async (req) => {
    const bo = backOffice();
    const memberId = memberOf(req);
    if (!(await members.snapshot(memberId)).loans.some((l) => l.id === req.params.id && !l.syncState)) throw fail(404, "not_found");
    const loan = await bo.advanceLoan(req.params.id);
    await members.upsertCached(memberId, "loans", loan);
    return loan;
  });

  app.post("/v1/dev/claims/:id/advance", {
    preHandler: member,
    schema: { tags, summary: "Move one of my claims to its next step", security, params: S.IdParam, response: { 200: S.Claim, ...S.errors(401, 403, 404, 409) } },
  }, async (req) => {
    const bo = backOffice();
    const memberId = memberOf(req);
    if (!(await members.snapshot(memberId)).claims.some((c) => c.id === req.params.id && !c.syncState)) throw fail(404, "not_found");
    const claim = await bo.advanceClaim(req.params.id);
    await members.upsertCached(memberId, "claims", claim);
    return claim;
  });

  app.post("/v1/dev/reset", {
    preHandler: member,
    schema: { tags, summary: "Start the demo again: sample records, inbox and outbox (PINs are kept)", security, response: { 204: Type.Null(), ...S.errors(401, 403) } },
  }, async (_req, reply) => {
    const bo = backOffice();
    await bo.reset();
    await Promise.all([stores.snapshots.clear(), stores.provisional.clear(), stores.notifications.clear(), stores.outbox.clear(), stores.idempotency.clear(), stores.processedEvents.clear()]);
    await notes.seed(generateNotifications());
    return reply.code(204).send(null);
  });
};
