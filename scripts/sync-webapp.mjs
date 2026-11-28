/**
 * The web version (webapp/), the phone app (src/) and the PS-ACCESS API server (server/) share
 * one data model and one API contract. The web version is the source; this copies the
 * plain-TypeScript files they all read:
 *   npm run sync:webapp
 * Run it whenever webapp/src/data, webapp/src/lib/{format,random}.ts or webapp/src/api/
 * {contract,http,endpoints,messages}.ts change, then run the tests of all three.
 */
import {copyFileSync, existsSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const shared = [
  'data/types.ts',
  'data/reference.ts',
  'data/generate.ts',
  'lib/format.ts',
  'lib/random.ts',
  'api/contract.ts',
  'api/http.ts',
  'api/endpoints.ts',
  'api/messages.ts',
];

// The server only needs the model and the contract (it has its own HTTP stack).
const serverFiles = new Set(['data/types.ts', 'data/reference.ts', 'data/generate.ts', 'lib/format.ts', 'lib/random.ts', 'api/contract.ts']);

const pairs = [
  ...shared.map(f => [`webapp/src/${f}`, `src/${f}`]),
  ...shared.filter(f => serverFiles.has(f)).map(f => [`webapp/src/${f}`, `server/src/shared/${f}`]),
];

for (const [from, to] of pairs) {
  if (!existsSync(root + from)) {
    console.error(`Not found: ${from}`);
    process.exit(1);
  }
  mkdirSync(dirname(root + to), {recursive: true});
  copyFileSync(root + from, root + to);
  console.log(`copied ${from} -> ${to}`);
}
