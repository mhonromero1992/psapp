/* Signed-in member routes: their records, loans, claims, uploads, requests and notifications. */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import type { Ctx } from "../context";
import { memberOf, optionalMember, requireMember } from "../http/auth";
import { fail } from "../http/errors";
import { idempotent } from "../http/idempotency";
import * as S from "../http/schemas";

const bearer = [{ bearerAuth: [] }];
const page = <T>(items: T[]) => ({ items, nextCursor: null });

export const memberRoutes = (ctx: Ctx): FastifyPluginAsyncTypebox => async (app) => {
  const { auth, members, notes, uploads, stores } = ctx;
  const member = requireMember(auth);

  /* ── Me ── */
  {
    const tags = ["My records"];
    app.get("/v1/me/bootstrap", {
      preHandler: member,
      schema: { tags, summary: "Everything the app shows after sign-in", security: bearer, response: { 200: S.MemberSnapshot, ...S.errors(401, 503) } },
    }, async (req, reply) => {
      const snap = await members.snapshot(memberOf(req));
      reply.header("X-Data-As-Of", snap.asOf);
      if (snap.stale) reply.header("X-Data-Stale", "1");
      return snap;
    });

    app.get("/v1/me", { preHandler: member, schema: { tags, summary: "My membership record", security: bearer, response: { 200: S.Member, ...S.errors(401, 503) } } },
      async (req) => (await members.coreSnapshot(memberOf(req))).data.member);

    app.put("/v1/me/pin", {
      preHandler: member,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: { tags, summary: "Change my PIN", security: bearer, body: S.ChangePinRequest, response: { 204: Type.Null(), ...S.errors(401, 422) } },
    }, async (req, reply) => {
      await auth.changePin(memberOf(req), req.body.currentPin, req.body.newPin);
      return reply.code(204).send(null);
    });

    app.patch("/v1/me/contact", { preHandler: member, schema: { tags, summary: "Change my mobile number or email", security: bearer, body: S.ContactUpdate, response: { 200: S.Member, ...S.errors(401, 422, 503) } } },
      async (req) => members.updateContact(memberOf(req), req.body));

    app.put("/v1/me/beneficiaries", { preHandler: member, schema: { tags, summary: "Change my beneficiaries and their shares (must total 100%)", security: bearer, body: S.BeneficiariesUpdate, response: { 200: S.Member, ...S.errors(401, 422, 503) } } },
      async (req) => members.updateBeneficiaries(memberOf(req), req.body.beneficiaries));

    app.put("/v1/me/branch", { preHandler: member, schema: { tags, summary: "Make an office my branch", security: bearer, body: S.BranchUpdate, response: { 200: S.Member, ...S.errors(401, 422, 503) } } },
      async (req) => members.setBranch(memberOf(req), req.body.officeId));

    app.post("/v1/me/payout-accounts", {
      preHandler: member,
      schema: { tags, summary: "Add a bank account or e-wallet in my name (unverified until PSMBFI checks it)", security: bearer, body: S.NewPayoutAccount, response: { 201: S.Member, ...S.errors(401, 409, 422, 503) } },
    }, async (req, reply) => idempotent(stores, req, reply, async () => ({ status: 201, body: await members.addPayoutAccount(memberOf(req), req.body) })));

    app.put("/v1/me/payout-accounts/:id/primary", { preHandler: member, schema: { tags, summary: "Make an account my primary", security: bearer, params: S.IdParam, response: { 200: S.Member, ...S.errors(401, 422, 503) } } },
      async (req) => members.makePrimary(memberOf(req), req.params.id));

    app.get("/v1/me/export", { preHandler: member, schema: { tags, summary: "A copy of my data (Data Privacy Act, right to access)", security: bearer, response: { 200: S.MemberExport, ...S.errors(401, 503) } } },
      async (req) => members.exportData(memberOf(req)));
  }

  /* ── Loans ── */
  {
    const tags = ["Loans"];
    app.get("/v1/loans", { preHandler: member, schema: { tags, summary: "My loans", security: bearer, response: { 200: S.Page(S.Loan), ...S.errors(401, 503) } } },
      async (req) => page((await members.snapshot(memberOf(req))).loans));

    app.get("/v1/loans/:id", { preHandler: member, schema: { tags, summary: "One of my loans", security: bearer, params: S.IdParam, response: { 200: S.Loan, ...S.errors(401, 404, 503) } } },
      async (req) => {
        const loan = (await members.snapshot(memberOf(req))).loans.find((l) => l.id === req.params.id);
        if (!loan) throw fail(404, "not_found");
        return loan;
      });

    app.post("/v1/loans", {
      preHandler: member,
      schema: {
        tags,
        summary: "Apply for a loan (needs a step-up code). 201: PSMBFI has it. 202: saved, waiting for PSMBFI's systems (syncState queued)",
        security: bearer,
        body: S.LoanApplication,
        response: { 201: S.Loan, 202: S.Loan, ...S.errors(400, 401, 422, 503) },
      },
    }, async (req, reply) =>
      idempotent(stores, req, reply, async () => {
        const id = memberOf(req);
        const r = await members.applyLoan(id, req.body, () => auth.consumeStepUp(id, "loan.apply", req.body.stepUp));
        return { status: r.queued ? 202 : 201, body: r.loan };
      }));
  }

  /* ── Claims and uploads ── */
  {
    const tags = ["Claims"];
    app.get("/v1/claims", { preHandler: member, schema: { tags, summary: "My claims", security: bearer, response: { 200: S.Page(S.Claim), ...S.errors(401, 503) } } },
      async (req) => page((await members.snapshot(memberOf(req))).claims));

    app.get("/v1/claims/:id", { preHandler: member, schema: { tags, summary: "One of my claims", security: bearer, params: S.IdParam, response: { 200: S.Claim, ...S.errors(401, 404, 503) } } },
      async (req) => {
        const claim = (await members.snapshot(memberOf(req))).claims.find((c) => c.id === req.params.id);
        if (!claim) throw fail(404, "not_found");
        return claim;
      });

    app.post("/v1/claims", {
      preHandler: member,
      schema: { tags, summary: "File a claim with uploaded documents. 201: PSMBFI has it. 202: saved, waiting", security: bearer, body: S.ClaimFiling, response: { 201: S.Claim, 202: S.Claim, ...S.errors(400, 401, 422, 503) } },
    }, async (req, reply) =>
      idempotent(stores, req, reply, async () => {
        const r = await members.fileClaim(memberOf(req), req.body);
        return { status: r.queued ? 202 : 201, body: r.claim };
      }));

    app.put("/v1/claims/:id/documents/:docId", {
      preHandler: member,
      schema: { tags, summary: "Send a new copy of a returned document", security: bearer, params: Type.Object({ id: Type.String(), docId: Type.String() }), body: S.DocumentReplacement, response: { 200: S.Claim, ...S.errors(401, 404, 422, 503) } },
    }, async (req) => members.replaceDocument(memberOf(req), req.params.id, req.params.docId, req.body.uploadId));

    app.post("/v1/uploads", {
      preHandler: optionalMember(auth),
      config: { rateLimit: { max: 40, timeWindow: "1 minute" } },
      schema: {
        tags,
        summary: "Upload one photo or PDF (multipart field `file`). Signed in: for claims. Signed out: for enrolment",
        consumes: ["multipart/form-data"],
        response: { 201: S.UploadResult, ...S.errors(400, 401, 413, 415) },
      },
    }, async (req, reply) => {
      const file = await req.file();
      if (!file) throw fail(400, "validation_failed", "Attach the photo or PDF in the field `file`.", { field: "file" });
      const rec = await uploads.save(file, req.memberId ?? null);
      return reply.code(201).send({ uploadId: rec.id, name: rec.name, contentType: rec.contentType, size: rec.size });
    });
  }

  /* ── Payouts, assistance, notifications ── */
  {
    app.get("/v1/payouts", { preHandler: member, schema: { tags: ["Payouts"], summary: "Money PSMBFI sent me", security: bearer, response: { 200: S.Page(S.Payout), ...S.errors(401, 503) } } },
      async (req) => page((await members.snapshot(memberOf(req))).payouts));

    app.get("/v1/assist", { preHandler: member, schema: { tags: ["Legal and travel assistance"], summary: "My assistance requests", security: bearer, response: { 200: S.Page(S.AssistRequest), ...S.errors(401, 503) } } },
      async (req) => page((await members.snapshot(memberOf(req))).assist));

    app.post("/v1/assist", {
      preHandler: member,
      schema: { tags: ["Legal and travel assistance"], summary: "Ask for legal or travel help. 201 or 202 (waiting)", security: bearer, body: S.AssistInput, response: { 201: S.AssistRequest, 202: S.AssistRequest, ...S.errors(401, 422) } },
    }, async (req, reply) =>
      idempotent(stores, req, reply, async () => {
        const r = await members.createAssist(memberOf(req), req.body);
        return { status: r.queued ? 202 : 201, body: r.request };
      }));

    const tags = ["Notifications"];
    app.get("/v1/notifications", { preHandler: member, schema: { tags, summary: "My notifications, newest first", security: bearer, response: { 200: S.Page(S.AppNotification), ...S.errors(401) } } },
      async (req) => page(await notes.list(memberOf(req))));

    app.post("/v1/notifications/:id/read", { preHandler: member, schema: { tags, summary: "Mark one as read", security: bearer, params: S.IdParam, response: { 204: Type.Null(), ...S.errors(401, 404) } } },
      async (req, reply) => {
        if (!(await notes.markRead(memberOf(req), req.params.id))) throw fail(404, "not_found");
        return reply.code(204).send(null);
      });

    app.post("/v1/notifications/read-all", { preHandler: member, schema: { tags, summary: "Mark all as read", security: bearer, response: { 204: Type.Null(), ...S.errors(401) } } },
      async (req, reply) => {
        await notes.markAllRead(memberOf(req));
        return reply.code(204).send(null);
      });

    app.post("/v1/devices/push-token", {
      preHandler: member,
      schema: { tags, summary: "Register this device for push notifications (FCM / APNs)", security: bearer, body: S.PushTokenInput, response: { 204: Type.Null(), ...S.errors(401) } },
    }, async (req, reply) => {
      const memberId = memberOf(req);
      await stores.pushTokens.put(`${memberId}::${req.body.deviceId}`, { memberId, ...req.body, updatedAt: new Date().toISOString() });
      return reply.code(204).send(null);
    });
  }
};
