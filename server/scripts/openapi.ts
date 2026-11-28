/*
 * Writes the two API documents to openapi/:
 *   member-api.json    what the phone app and web portal call (this server)
 *   core-gateway.json  what PSMBFI's on-prem side exposes for PS-ACCESS (the simulator implements it)
 * Run after changing routes or schemas:  npm run openapi
 */
import { mkdir, writeFile } from "node:fs/promises";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { buildSimulator } from "../simulator/app";

const config = { ...loadConfig({ NODE_ENV: "test", CORE_MODE: "mock" }), docs: false, publicUrl: "https://api.ps-access.example", seedDemo: false };
const { app } = await buildApp({ config, workers: false });
await app.ready();
const { app: sim } = await buildSimulator({ docs: false });
await sim.ready();

type Doc = { paths: Record<string, unknown>; components?: { schemas?: Record<string, unknown> } };

/**
 * Every schema with a title (Member, Loan, LoanCommand, …) becomes a named component and is
 * referenced by $ref, so code generators on PSMBFI's side (.NET, Java, …) produce named types.
 */
function componentize(source: unknown): Doc {
  const doc = structuredClone(source) as Doc;
  const schemas: Record<string, unknown> = (doc.components ??= {}).schemas ??= {};
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) out[k] = visit(v);
    const isSchema = typeof out.title === "string" && ("type" in out || "anyOf" in out || "allOf" in out || "enum" in out);
    if (!isSchema) return out;
    const name = (out.title as string).replace(/[^A-Za-z0-9]/g, "");
    if (schemas[name] && JSON.stringify(schemas[name]) !== JSON.stringify(out)) throw new Error(`Two different schemas are both titled ${name}`);
    schemas[name] = out;
    return { $ref: `#/components/schemas/${name}` };
  };
  doc.paths = visit(doc.paths) as Doc["paths"];
  return doc;
}

await mkdir("openapi", { recursive: true });
for (const [file, source] of [["openapi/member-api.json", app.swagger()], ["openapi/core-gateway.json", sim.swagger()]] as const) {
  const doc = componentize(source);
  await writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${file}: ${Object.keys(doc.paths).length} paths, ${Object.keys(doc.components?.schemas ?? {}).length} named schemas`);
}
await app.close();
await sim.close();
