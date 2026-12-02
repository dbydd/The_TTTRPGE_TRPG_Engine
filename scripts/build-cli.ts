#!/usr/bin/env bun
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '..');
const serverDir = path.join(repoRoot, 'apps', 'server');
const outFile = path.join(repoRoot, 'dist', 'tttrpge');

fs.mkdirSync(path.dirname(outFile), { recursive: true });

const piEntryAbs = Bun.resolveSync('@earendil-works/pi-coding-agent', serverDir);
const piDistDir = path.dirname(piEntryAbs);
const piPkgDir = path.resolve(piDistDir, '..');
const piConfigAbs = path.join(piDistDir, 'config.js');
if (!fs.existsSync(piConfigAbs)) {
  throw new Error(`Could not locate pi-coding-agent config.js at ${piConfigAbs}`);
}

const quickjsWasmAbs = Bun.resolveSync('quickjs-wasi/quickjs.wasm', piPkgDir);
const codemodeMainAbs = Bun.resolveSync('@earendil-works/pi-codemode', piPkgDir);
const codemodeWorkerAbs = Bun.resolveSync('@earendil-works/pi-codemode/worker', piPkgDir);

// Run Bun.build from `apps/server` so `./src/extensions/codemode/worker.ts` registers under the
// exact relative specifier expected by `@earendil-works/pi-coding-agent`'s `getCodemodeWorkerSpecifier()`.
process.chdir(serverDir);

const result = await Bun.build({
  entrypoints: ['./src/bunCliEntry.ts', './src/extensions/codemode/worker.ts'],
  root: serverDir,
  target: 'bun',
  compile: {
    outfile: outFile,
  },
  plugins: [
    {
      name: 'tttrpge-pi-bun-runtime',
      setup(build) {
        build.onResolve({ filter: /^@tttrpge\/pi-config-internal$/ }, () => ({
          path: piConfigAbs,
        }));
        build.onResolve({ filter: /^quickjs-wasi\/quickjs\.wasm$/ }, () => ({
          path: quickjsWasmAbs,
        }));
        build.onResolve({ filter: /^@earendil-works\/pi-codemode$/ }, () => ({
          path: codemodeMainAbs,
        }));
        build.onResolve({ filter: /^@earendil-works\/pi-codemode\/worker$/ }, () => ({
          path: codemodeWorkerAbs,
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

// Clean any stray Bun temp build files
for (const dir of [repoRoot, serverDir]) {
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.bun-build')) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

console.log(`Compiled native CLI binary: ${outFile}`);
