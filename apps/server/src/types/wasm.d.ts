declare module 'quickjs-wasi/quickjs.wasm' {
  const wasmPath: string;
  export default wasmPath;
}

declare module '@tttrpge/pi-config-internal' {
  export function setEmbeddedQuickJSWasmPath(path: string): void;
  export function getQuickJSWasmPath(): string;
  export function getCodemodeWorkerSpecifier(): string | URL | undefined;
}

declare module '@earendil-works/pi-codemode' {
  export function loadQuickJSWasm(path?: string): Promise<object>;
  export class CodemodeSandbox {
    constructor(options: {
      tools: Array<{
        name: string;
        description: string;
        parameters: Record<string, unknown>;
        execute: (input: unknown) => Promise<unknown>;
      }>;
      wasm?: object | Promise<object>;
      workerUrl?: string | URL;
    });
    execute(code: string): Promise<{
      output: Array<{ type: string; text?: string }>;
      error?: unknown;
    }>;
    dispose(): Promise<void>;
  }
}

declare module '@earendil-works/pi-codemode/worker' {}
