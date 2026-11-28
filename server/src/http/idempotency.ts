/*
 * Idempotency-Key: a request that creates something can be sent again safely. The first answer
 * is kept for 24 hours and replayed for the same key (header `Idempotent-Replayed: true`).
 * The same key with a different body is refused (idempotency_conflict).
 */
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Stores } from "../stores";
import { fail } from "./errors";

const TTL_MS = 24 * 3600 * 1000;

export async function idempotent<T>(stores: Stores, req: FastifyRequest, reply: FastifyReply, run: () => Promise<{ status: number; body: T }>): Promise<T> {
  const header = req.headers["idempotency-key"];
  const key = typeof header === "string" && header.length >= 8 && header.length <= 120 ? header : null;
  if (!key) {
    const r = await run();
    reply.code(r.status);
    return r.body;
  }
  const scope = `${req.memberId ?? "anon"}:${req.routeOptions.url}:${key}`;
  const fingerprint = createHash("sha256").update(JSON.stringify(req.body ?? null)).digest("hex");
  const prior = await stores.idempotency.get(scope);
  if (prior && Date.now() - prior.createdAt < TTL_MS) {
    if (prior.fingerprint !== fingerprint) throw fail(422, "idempotency_conflict");
    if (prior.state === "in_progress") throw fail(409, "conflict", "The same request is still being processed.");
    reply.code(prior.status).header("Idempotent-Replayed", "true");
    return prior.body as T;
  }
  await stores.idempotency.put(scope, { key: scope, fingerprint, state: "in_progress", status: 0, body: null, createdAt: Date.now() });
  try {
    const r = await run();
    await stores.idempotency.put(scope, { key: scope, fingerprint, state: "done", status: r.status, body: r.body, createdAt: Date.now() });
    reply.code(r.status);
    return r.body;
  } catch (e) {
    // A failed attempt may be retried with the same key.
    await stores.idempotency.delete(scope);
    throw e;
  }
}
