/**
 * Compiled Bun single-binary entrypoint for `tttrpge`.
 * Registers the embedded `quickjs-wasi/quickjs.wasm` asset with `@earendil-works/pi-coding-agent`
 * BEFORE starting the server so `codemode` & MCP sandboxes work seamlessly inside `/$bunfs`.
 */
const relayFlagIdx = Bun.argv.indexOf('--acp-mcp-relay');
if (relayFlagIdx >= 0) {
  const targetUrl = Bun.argv[relayFlagIdx + 1] || '';
  const { runStdioMcpRelay } = await import('./acp/stdioMcpRelay');
  await runStdioMcpRelay(targetUrl);
  process.exit(0);
}

import fs from 'node:fs';
import path from 'node:path';
import { CodemodeSandbox, loadQuickJSWasm } from '@earendil-works/pi-codemode';
import embeddedQuickJSWasmPath from 'quickjs-wasi/quickjs.wasm' with { type: 'file' };
import {
  getCodemodeWorkerSpecifier,
  getQuickJSWasmPath,
  setEmbeddedQuickJSWasmPath,
} from '@tttrpge/pi-config-internal';

function resolveReadableQuickJSWasm(): string {
  if (embeddedQuickJSWasmPath && fs.existsSync(embeddedQuickJSWasmPath)) {
    return embeddedQuickJSWasmPath;
  }
  try {
    const execReal = fs.realpathSync(process.execPath);
    const sibling = path.join(path.dirname(execReal), 'quickjs.wasm');
    if (fs.existsSync(sibling)) return sibling;
  } catch {
    // ignore
  }
  return embeddedQuickJSWasmPath;
}

const resolvedQuickJSWasm = resolveReadableQuickJSWasm();
if (resolvedQuickJSWasm) {
  setEmbeddedQuickJSWasmPath(resolvedQuickJSWasm);
}

// Built-in self-test command: `tttrpge --self-test-codemode`
// Proves both embedded quickjs.wasm AND the codemode worker thread run cleanly in the compiled binary!
if (Bun.argv.includes('--self-test-codemode')) {
  const wasmPath = getQuickJSWasmPath();
  const workerUrl = getCodemodeWorkerSpecifier();
  const sandbox = new CodemodeSandbox({
    tools: [
      {
        name: 'echo',
        description: 'Return ping value',
        parameters: {
          type: 'object',
          properties: { value: { type: 'number' } },
          required: ['value'],
        },
        execute: async (input) => ({
          ok: true,
          doubled: Number((input as { value: number }).value) * 2,
        }),
      },
    ],
    wasm: loadQuickJSWasm(wasmPath),
    workerUrl,
  });
  try {
    const res = await sandbox.execute('const r = await tools.echo({ value: 21 }); text(JSON.stringify(r));');
    if (res.error) {
      console.error('Codemode self-test FAILED:', res.error);
      process.exit(1);
    }
    const output = res.output
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('');
    console.log(JSON.stringify({ ok: true, wasmPath, workerUrl: String(workerUrl ?? ''), output }));
    process.exit(0);
  } finally {
    await sandbox.dispose();
  }
}

await import('./index');
