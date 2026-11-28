/* Start the PS-ACCESS API server (settings: environment variables, see .env.example). */
import { buildApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const { app } = await buildApp({ config });

await app.listen({ host: config.host, port: config.port });
app.log.info(
  `PS-ACCESS API ${config.publicUrl} · records from: ${config.core.mode}${config.core.mode === "http" ? ` (${config.core.baseUrl})` : ""}` +
    `${config.docs ? ` · docs: ${config.publicUrl}/docs` : ""}${config.devTools ? " · presenter tools ON" : ""}`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info(`${signal}: closing`);
    void app.close().then(() => process.exit(0));
  });
}
