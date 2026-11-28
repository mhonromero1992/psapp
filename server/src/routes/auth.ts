/* /v1/auth: sign-in with PIN and one-time code, fingerprint, PIN reset, sessions, step-up codes. */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import type { Ctx } from "../context";
import { requireMember, memberOf } from "../http/auth";
import * as S from "../http/schemas";

const strict = (max: number) => ({ rateLimit: { max, timeWindow: "1 minute" } });
const bearer = [{ bearerAuth: [] }];

export const authRoutes = (ctx: Ctx): FastifyPluginAsyncTypebox => async (app) => {
  const { auth } = ctx;
  const member = requireMember(auth);
  const tags = ["Sign-in and security"];

  app.post("/v1/auth/sign-in", {
    config: strict(10),
    schema: { tags, summary: "Member ID or mobile + PIN; sends a one-time code by SMS", body: S.SignInRequest, response: { 200: S.OtpChallenge, ...S.errors(400, 401, 404, 423, 429, 503) } },
  }, async (req) => auth.startSignIn(req.body.account, req.body.pin, req.body.deviceId));

  app.post("/v1/auth/verify", {
    config: strict(10),
    schema: { tags, summary: "Check the one-time code; opens a session", body: S.VerifyRequest, response: { 200: S.AuthSession, ...S.errors(400, 429, 503) } },
  }, async (req) => auth.verifySignIn(req.body.challengeId, req.body.code, req.body.deviceId));

  app.post("/v1/auth/resend", {
    config: strict(5),
    schema: { tags, summary: "Send a new one-time code", body: S.ResendRequest, response: { 200: S.OtpChallenge, ...S.errors(400, 429) } },
  }, async (req) => auth.resend(req.body.challengeId));

  app.post("/v1/auth/refresh", {
    config: strict(30),
    schema: { tags, summary: "New access token (the refresh token rotates)", body: S.RefreshRequest, response: { 200: S.AuthTokens, ...S.errors(401) } },
  }, async (req) => auth.refresh(req.body.refreshToken));

  app.post("/v1/auth/sign-out", {
    schema: { tags, summary: "End the session (needs only the refresh token)", body: S.SignOutRequest, response: { 204: Type.Null() } },
  }, async (req, reply) => {
    await auth.signOut(req.body.refreshToken);
    if (req.headers.authorization) {
      const who = await auth.authenticate(req.headers.authorization).catch(() => null);
      if (who) await auth.signOut(undefined, who.sessionId);
    }
    return reply.code(204).send(null);
  });

  app.post("/v1/auth/biometric/enrol", {
    preHandler: member,
    schema: { tags, summary: "Turn on fingerprint sign-in for this device", security: bearer, body: S.BiometricEnrolRequest, response: { 200: S.BiometricEnrolResponse, ...S.errors(401) } },
  }, async (req) => auth.enrolDevice(memberOf(req), req.body.deviceId));

  app.delete("/v1/auth/biometric/:deviceId", {
    preHandler: member,
    schema: { tags, summary: "Turn off fingerprint sign-in for a device", security: bearer, params: Type.Object({ deviceId: Type.String() }), response: { 204: Type.Null(), ...S.errors(401) } },
  }, async (req, reply) => {
    await auth.removeDevice(memberOf(req), req.params.deviceId);
    return reply.code(204).send(null);
  });

  app.post("/v1/auth/biometric", {
    config: strict(10),
    schema: { tags, summary: "Sign in with the fingerprint-protected device secret", body: S.BiometricSignInRequest, response: { 200: S.AuthSession, ...S.errors(401, 423, 503) } },
  }, async (req) => auth.biometricSignIn(req.body.memberId, req.body.deviceId, req.body.deviceSecret));

  app.post("/v1/auth/pin-reset/start", {
    config: strict(5),
    schema: { tags, summary: '"I forgot my PIN" (also first-time activation): code to the registered mobile', body: S.PinResetStartRequest, response: { 200: S.OtpChallenge, ...S.errors(400, 404, 429, 503) } },
  }, async (req) => auth.startPinReset(req.body.mobile));

  app.post("/v1/auth/pin-reset/verify", {
    config: strict(10),
    schema: { tags, summary: "Check the code; returns a 10-minute reset token", body: S.PinResetVerifyRequest, response: { 200: S.PinResetVerifyResponse, ...S.errors(400, 429) } },
  }, async (req) => auth.verifyPinReset(req.body.challengeId, req.body.code));

  app.post("/v1/auth/pin-reset/complete", {
    config: strict(10),
    schema: { tags, summary: "Set the new PIN; ends every session of the member", body: S.PinResetCompleteRequest, response: { 204: Type.Null(), ...S.errors(400, 422) } },
  }, async (req, reply) => {
    await auth.completePinReset(req.body.resetToken, req.body.newPin);
    return reply.code(204).send(null);
  });

  app.post("/v1/auth/step-up", {
    preHandler: member,
    config: strict(10),
    schema: { tags, summary: "A fresh one-time code before a money action", security: bearer, body: S.StepUpRequest, response: { 200: S.OtpChallenge, ...S.errors(401, 429, 503) } },
  }, async (req) => auth.startStepUp(memberOf(req), req.body.purpose));
};
