/*
 * Run the Core Gateway simulator (PSMBFI's side, played on sample data):
 *   SIM_PORT=4010 CORE_TOKEN=dev-core-token PSACCESS_EVENTS_URL=http://127.0.0.1:4000/integration/v1/events \
 *   INTEGRATION_WEBHOOK_SECRET=dev-webhook-secret npm run dev:simulator
 * Then start PS-ACCESS with CORE_MODE=http CORE_BASE_URL=http://127.0.0.1:4010/core/v1 CORE_TOKEN=dev-core-token
 * CORE_SIMULATOR_CONTROL=true SEED_DEMO=true (see README).
 */
import { buildSimulator } from "./app";

const port = Number(process.env.SIM_PORT ?? 4010);
const host = process.env.SIM_HOST ?? "127.0.0.1";
const { app } = await buildSimulator({
  token: process.env.CORE_TOKEN ?? "dev-core-token",
  webhookUrl: process.env.PSACCESS_EVENTS_URL ?? "http://127.0.0.1:4000/integration/v1/events",
  webhookSecret: process.env.INTEGRATION_WEBHOOK_SECRET ?? "dev-webhook-secret",
  logLevel: process.env.LOG_LEVEL ?? "info",
});
await app.listen({ host, port });
app.log.info(`Core Gateway simulator on http://${host}:${port}/core/v1 · docs: http://${host}:${port}/docs`);

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close().then(() => process.exit(0)));
