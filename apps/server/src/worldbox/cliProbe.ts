/**
 * Zero-write read-only live probe for WorldBox MCP (0.6.0).
 * Calls ONLY: worldbox_health, worldbox_capabilities, worldbox_get_ui_state, worldbox_get_world_state.
 * Never touches generate_world, load_world, save_world, resume, paint_tile, spawn, or invoke_power.
 */
import { resolveDefaultLaunchConfig } from './blueprint';
import { StdioWorldBoxMcpClient } from './stdioMcpClient';

async function main() {
  const cfg = resolveDefaultLaunchConfig();
  const client = new StdioWorldBoxMcpClient(cfg);
  try {
    const init = await client.connect();
    const health = await client.callTool('worldbox_health');
    const capabilities = await client.callTool('worldbox_capabilities');
    const uiState = await client.callTool('worldbox_get_ui_state');
    const worldState = await client.callTool('worldbox_get_world_state');
    console.log(
      JSON.stringify(
        {
          ok: true,
          command: cfg.command,
          args: cfg.args,
          worldboxDir: cfg.worldboxDir,
          savesDir: cfg.savesDir ?? null,
          serverName: init.serverName ?? null,
          toolCount: init.tools.length,
          health: health.data,
          capabilities: capabilities.data,
          uiState: uiState.data,
          worldState: worldState.data,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
  process.exit(1);
});
