/*
 * The hosted demos: AWS (scripts/deploy-aws.sh with deploy/aws-demo.env) and Render (render.yaml
 * at the repository root). Their settings must load as a demo server the host can reach, with
 * the secrets supplied by the host, and browsers on the web portal's address must be allowed to call.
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

/** deploy/aws-demo.env plus the secrets the deploy script keeps in SSM (values made up here). */
function awsEnv() {
  const script = readFileSync(new URL("../scripts/deploy-aws.sh", import.meta.url), "utf8");
  const secrets = /^SECRETS=\(([^)]*)\)/m.exec(script)?.[1].trim().split(/\s+/) ?? [];
  const env: Record<string, string> = {};
  for (const line of readFileSync(new URL("../deploy/aws-demo.env", import.meta.url), "utf8").split("\n")) {
    const t = line.trim();
    if (t && !t.startsWith("#")) env[t.slice(0, t.indexOf("="))] = t.slice(t.indexOf("=") + 1);
  }
  for (const name of secrets) env[name] = randomBytes(32).toString("base64");
  return { env, secrets };
}

const preflight = (origin: string) => ({
  method: "OPTIONS" as const,
  url: "/v1/auth/sign-in",
  headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-device-id" },
});

describe("hosted demos", () => {
  it("AWS: deploy/aws-demo.env loads as a demo server the load balancer can reach, secrets from SSM", () => {
    const { env, secrets } = awsEnv();
    // The demo defaults for these are public in this repository; the script must supply its own.
    expect(secrets).toEqual(expect.arrayContaining(["JWT_SECRET", "INTEGRATION_WEBHOOK_SECRET", "INTEGRATION_API_KEY"]));
    const cfg = loadConfig({ ...env, PUBLIC_URL: "https://psaccess-api.ecs.ap-southeast-1.on.aws" });
    expect(cfg).toMatchObject({ env: "development", host: "0.0.0.0", port: 4000, seedDemo: true, devTools: true, trustProxy: true, corsOrigins: ["*"] });
    expect(cfg.core.mode).toBe("mock");
    expect(cfg.integration.apiKey).toBe(env.INTEGRATION_API_KEY);
    expect(cfg.publicUrl).toBe("https://psaccess-api.ecs.ap-southeast-1.on.aws");
  });

  it("Render: render.yaml's settings load as a demo server Render can reach", () => {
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
