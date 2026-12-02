/**
 * Worker entry for `@earendil-works/pi-codemode` inside compiled Bun binaries.
 * `@earendil-works/pi-coding-agent` resolves `"./src/extensions/codemode/worker.ts"`
 * when `isBunBinary` is true, so `scripts/build-cli.ts` bundles this file as an
 * explicit secondary entrypoint relative to `apps/server/`.
 */
import '@earendil-works/pi-codemode/worker';
