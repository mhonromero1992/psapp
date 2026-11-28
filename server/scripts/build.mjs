/*
 * Production build: one bundled file per program (dist/index.js, dist/simulator.js). npm packages
 * stay external (installed with `npm ci --omit=dev`); our sources and the shared model are bundled.
 */
import { build } from "esbuild";

await build({
  entryPoints: { index: "src/index.ts", simulator: "simulator/index.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  sourcemap: true,
  tsconfig: "tsconfig.json",
  logLevel: "info",
});
