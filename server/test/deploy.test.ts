/*
 * The hosted demo on Render (render.yaml at the repository root): its settings must load as a
 * demo server Render can reach, and browsers on the web portal's address must be allowed to call.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { makeApp } from "./helpers";

/** render.yaml's envVars as Render sets them (generated secrets made up here). */
function renderEnv() {
  const yaml = readFileSync(new URL("../../render.yaml", import.meta.url), "utf8");
  const env: Record<string, string> = {};
  for (const m of yaml.matchAll(/- key: (\w+)\n\s+(?:value: (?:"([^"]*)"|([^\s#]+))|generateValue: true)/g)) {
    env[m[1]] = m[2] ?? m[3] ?? randomBytes(32).toString("base64");
  }
  return env;
}

const preflight = (origin: string) => ({
  method: "OPTIONS" as const,
  url: "/v1/auth/sign-in",
  headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-device-id" },
});

describe("hosted demo on Render", () => {
  it("render.yaml's settings load as a demo server Render can reach", () => {
    const env = renderEnv();
    expect(Object.keys(env)).toEqual(expect.arrayContaining(["NODE_ENV", "HOST", "PORT", "CORS_ORIGINS", "JWT_SECRET", "INTEGRATION_API_KEY"]));
    const cfg = loadConfig({ ...env, RENDER_EXTERNAL_URL: "https://psaccess-api.onrender.com" });
    expect(cfg).toMatchObject({ env: "development", host: "0.0.0.0", port: 10000, seedDemo: true, devTools: true, trustProxy: true, corsOrigins: ["*"] });
    expect(cfg.core.mode).toBe("mock");
    expect(cfg.integration.apiKey).toBe(env.INTEGRATION_API_KEY);
    // Document links point at the service's public address, not 127.0.0.1.
    expect(cfg.publicUrl).toBe("https://psaccess-api.onrender.com");
  });

  it("PUBLIC_URL still wins over Render's address", () => {
    expect(loadConfig({ PUBLIC_URL: "https://api.example.ph/", RENDER_EXTERNAL_URL: "https://psaccess-api.onrender.com" }).publicUrl).toBe("https://api.example.ph");
  });

  it('CORS_ORIGINS "*" lets a browser on any web portal address call', async () => {
    const { app } = await makeApp({ corsOrigins: ["*"] });
    const res = await app.inject(preflight("https://psmbfi-portal.vercel.app"));
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("https://psmbfi-portal.vercel.app");
    await app.close();
  });

  it("with a list, only the listed origins may call", async () => {
    const { app } = await makeApp({ corsOrigins: ["https://portal.example.ph"] });
    expect((await app.inject(preflight("https://portal.example.ph"))).headers["access-control-allow-origin"]).toBe("https://portal.example.ph");
    expect((await app.inject(preflight("https://elsewhere.example"))).headers["access-control-allow-origin"]).toBeUndefined();
    await app.close();
  });
});
