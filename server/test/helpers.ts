import type { FastifyInstance } from "fastify";
import { buildApp, type BuildOptions } from "../src/app";
import { testConfig, type Config } from "../src/config";

export const DEMO = { id: "PSM-2012-004512", mobile: "0917 482 1196", pin: "123456" };
export const DEVICE = "test-device-0001";

export async function makeApp(overrides: Partial<Config> = {}, opts: Omit<BuildOptions, "config"> = {}) {
  const config = testConfig({ seedDemo: true, ...overrides });
  const built = await buildApp({ config, workers: false, ...opts });
  await built.app.ready();
  return built;
}

type Inject = FastifyInstance["inject"];

export async function startSignIn(inject: Inject, account = DEMO.id, pin = DEMO.pin) {
  return inject({ method: "POST", url: "/v1/auth/sign-in", payload: { account, pin, deviceId: DEVICE } });
}

/** Sign the demo member in; returns tokens and an auth header. */
export async function signIn(app: FastifyInstance, deviceId = DEVICE) {
  const ch = (await app.inject({ method: "POST", url: "/v1/auth/sign-in", payload: { account: DEMO.id, pin: DEMO.pin, deviceId } })).json();
  const res = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { challengeId: ch.challengeId, code: ch.devCode, deviceId } });
  if (res.statusCode !== 200) throw new Error(`verify failed: ${res.body}`);
  const session = res.json();
  return { session, headers: { authorization: `Bearer ${session.accessToken}` } };
}

/** A one-file multipart body for /v1/uploads. */
export function multipart(name: string, contentType: string, bytes: Buffer) {
  const boundary = `----psaccess${Math.random().toString(16).slice(2)}`;
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\ndocument\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${contentType}\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

/** A tiny valid JPEG header + filler (content is not inspected). */
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 7), Buffer.from([0xff, 0xd9])]);
