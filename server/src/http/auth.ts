/* Request hooks: who is calling (member token, or PSMBFI's integration key). */
import { timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthService } from "../services/auth";
import { fail } from "./errors";

declare module "fastify" {
  interface FastifyRequest {
    memberId?: string;
    sessionId?: string;
    rawBody?: string;
  }
}

/** Signed-in members only. */
export const requireMember = (auth: AuthService) => async (req: FastifyRequest) => {
  const who = await auth.authenticate(req.headers.authorization);
  req.memberId = who.memberId;
  req.sessionId = who.sessionId;
};

/** Signed in if a token is sent (callbacks work for members and visitors alike). */
export const optionalMember = (auth: AuthService) => async (req: FastifyRequest) => {
  if (!req.headers.authorization) return;
  const who = await auth.authenticate(req.headers.authorization);
  req.memberId = who.memberId;
  req.sessionId = who.sessionId;
};

/** PSMBFI's on-prem connector: `Authorization: Bearer <INTEGRATION_API_KEY>`. */
export const requireIntegrationKey = (apiKey: string, onSeen?: () => void) => async (req: FastifyRequest, _reply: FastifyReply) => {
  const given = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : "";
  const a = Buffer.from(given);
  const b = Buffer.from(apiKey);
  if (!apiKey || a.length !== b.length || !timingSafeEqual(a, b)) throw fail(401, "unauthenticated", "Integration key required.");
  onSeen?.();
};

export const memberOf = (req: FastifyRequest) => {
  if (!req.memberId) throw fail(401, "unauthenticated");
  return req.memberId;
};
