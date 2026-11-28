/*
 * Builds the PS-ACCESS API server: plugins, services, the Core Gateway (mock, http or relay)
 * and every route. index.ts starts it; tests build it in memory with fastify.inject().
 */
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { generateNotifications } from "@/data/generate";
import type { Config } from "./config";
import type { Ctx } from "./context";
import type { CoreGateway } from "./core/gateway";
import { HttpCoreGateway } from "./core/http";
import { MockCoreGateway } from "./core/mock";
import { RelayCoreGateway } from "./core/relay";
import { registerErrorHandling } from "./http/errors";
import { authRoutes } from "./routes/auth";
import { devRoutes } from "./routes/dev";
import { integrationRoutes } from "./routes/integration";
import { memberRoutes } from "./routes/member";
import { publicRoutes } from "./routes/public";
import { AuthService } from "./services/auth";
import { EventProcessor } from "./services/events";
import { MemberService } from "./services/members";
import { Notifications } from "./services/notifications";
import { Outbox } from "./services/outbox";
import { ConsoleSms, HttpSms, type SmsSender } from "./services/sms";
import { Uploads } from "./services/uploads";
import { memoryStores, type Stores } from "./stores";
import { VERSION } from "./version";

export interface BuildOptions {
  config: Config;
  /** Inject a gateway (tests); otherwise CORE_MODE decides. */
  core?: CoreGateway;
  stores?: Stores;
  sms?: SmsSender;
  /** Start the outbox worker (off in tests, which call outbox.tick() themselves). */
  workers?: boolean;
}

export async function buildApp(opts: BuildOptions) {
  const cfg = opts.config;
  const pretty = cfg.env === "development" && process.stdout.isTTY;
  const app = Fastify({
    logger:
      cfg.logLevel === "silent"
        ? false
        : { level: cfg.logLevel, redact: ["req.headers.authorization", 'req.headers["x-psaccess-signature"]'], ...(pretty ? { transport: { target: "pino-pretty", options: { translateTime: "HH:MM:ss", ignore: "pid,hostname" } } } : {}) },
    trustProxy: cfg.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    genReqId: (req) => {
      const given = req.headers["x-request-id"];
      return typeof given === "string" && /^[\w.-]{6,100}$/.test(given) ? given : randomUUID();
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  /* Where member records come from */
  const stores = opts.stores ?? memoryStores();
  let relay: RelayCoreGateway | null = null;
  const core: CoreGateway =
    opts.core ?? (cfg.core.mode === "http" ? new HttpCoreGateway(cfg.core) : cfg.core.mode === "relay" ? (relay = new RelayCoreGateway(stores)) : new MockCoreGateway());

  /* Services */
  const sms = opts.sms ?? (cfg.sms.mode === "http" ? new HttpSms(cfg.sms) : new ConsoleSms(app.log));
  const notes = new Notifications(stores);
  const uploads = new Uploads(cfg, stores);
  const members = new MemberService(cfg, stores, core, notes, uploads);
  const outbox = new Outbox(cfg, stores, core, members, notes, app.log);
  members.outbox = outbox;
  const auth = new AuthService(cfg, stores, core, sms);
  const events = new EventProcessor(stores, members, notes, app.log);
  // The mock core plays PSMBFI's back office in-process: its events go straight to the processor.
  if (core instanceof MockCoreGateway) core.onEvent(async (e) => void (await events.apply(e)));
  if (cfg.seedDemo) {
    await auth.seedDemo();
    await notes.seed(generateNotifications());
  }
  const ctx: Ctx = { cfg, stores, core, auth, members, notes, uploads, outbox, events, connectorSeen: () => relay?.touch() };

  /* Plugins */
  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } });
  await app.register(cors, {
    // A browser may call from the listed web portal origins; "*" accepts any origin, which is safe
    // for this API (bearer tokens, no cookies, so another site cannot act as the member). Without
    // CORS_ORIGINS, development allows the local portal and production none. Phones skip CORS.
    origin: cfg.corsOrigins.includes("*") ? true : cfg.corsOrigins.length ? cfg.corsOrigins : cfg.env !== "production",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type", "Accept", "Accept-Language", "Idempotency-Key", "X-Device-Id", "X-Client", "X-Request-Id"],
    exposedHeaders: ["X-Request-Id", "X-Data-As-Of", "X-Data-Stale", "Idempotent-Replayed", "Retry-After"],
    maxAge: 600,
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    // PSMBFI's systems (signed or keyed) and health probes are not throttled: a batch of postings can be large.
    allowList: (req) => req.url.startsWith("/integration/") || req.url.startsWith("/health/"),
  });
  await app.register(multipart, { limits: { fileSize: cfg.uploads.maxBytes, files: 1, fields: 10 } });
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "PS-ACCESS Member API",
        version: VERSION,
        description:
          "The API the PS-ACCESS Member App (phone and web) uses. Member records come from PSMBFI's on-prem systems through the Core Gateway " +
          "(see openapi/core-gateway.json and docs/INTEGRATION.md). Errors: { error: { code, message, messageFil, details, requestId } }.",
      },
      servers: [{ url: cfg.publicUrl }],
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Access token from /v1/auth/verify (15 minutes)" },
          integrationKey: { type: "http", scheme: "bearer", description: "INTEGRATION_API_KEY, for PSMBFI's on-prem connector" },
        },
      },
    },
  });
  if (cfg.docs) await app.register(swaggerUi, { routePrefix: "/docs" });

  registerErrorHandling(app);
  app.addHook("onSend", async (req, reply) => {
    reply.header("X-Request-Id", req.id);
  });

  /* Routes */
  await app.register(authRoutes(ctx));
  await app.register(memberRoutes(ctx));
  await app.register(publicRoutes(ctx));
  await app.register(integrationRoutes(ctx));
  await app.register(devRoutes(ctx));

  if (opts.workers !== false) outbox.start();
  app.addHook("onClose", async () => outbox.stop());

  return { app, ctx };
}
