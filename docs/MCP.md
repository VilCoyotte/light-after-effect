# Light After Effect MCP

LAE provides a local MCP stdio server backed by the live Angular or Electron editor. The TypeScript SDK is `@modelcontextprotocol/server` 2.6.0. The stdio process relays typed commands over an authenticated HTTP bridge bound to `127.0.0.1`; it does not expose a network MCP endpoint.

## Build and configure Codex

1. Start LAE (`npm start` for the browser development app or `npm run desktop` for Electron).
2. In **Help → MCP**, enable access, select read-only or read/write, and copy the generated token. Write access is opt-in.
3. Build the server with `npm run build:mcp`.
4. Configure Codex with the same token. From a terminal, run:

```bash
codex mcp add light-after-effect \
  --env LAE_MCP_TOKEN=PASTE_THE_TOKEN_HERE \
  -- node "/home/xxx/light After Effect/dist/mcp/server.mjs"
```

Alternatively add this to `~/.codex/config.toml`:

```toml
[mcp_servers.light-after-effect]
command = "node"
args = ["/home/xxx/Light After Effect/dist/mcp/server.mjs"]
env = { LAE_MCP_TOKEN = "PASTE_THE_TOKEN_HERE" }
startup_timeout_sec = 10
tool_timeout_sec = 180
```

Restart Codex after changing its MCP configuration. The LAE browser/Electron process must also be running with MCP enabled. Rebuild after source changes. The default local bridge port is 18765; `LAE_MCP_BRIDGE_PORT` can change the server-side port, but the Angular client currently uses the default port. The origin allowlist defaults to development origins and Electron's `null` file origin; `LAE_MCP_ALLOWED_ORIGINS` can override it for development.

The MCP token is stored in the application's local storage and in the MCP client's environment. Treat it as a local credential. Disabling MCP in LAE disconnects the bridge. Read-only mode rejects project mutations. Each write may include `expectedRevision`; stale revisions fail instead of silently overwriting intervening edits.

Project destinations are kept outside the project JSON. In Electron, opening or saving a project authorizes an opaque destination held by the main process; later `lae_save_project` calls write there without reopening the picker. In browsers with the File System Access API, LAE retains the user-granted file handle and reuses it. Firefox and browsers without a compatible API use downloads; LAE reports `download-requested` and keeps the project marked as modified because the browser does not confirm the write. When MCP has no authorized destination, `lae_save_project` returns `destination-required` immediately. `lae_save_project_as` returns `new-destination-required`; the user must choose **Save As** in LAE, then MCP can save to that destination. MCP never accepts a filesystem path.

## Transport and operation model

The MCP SDK handles protocol initialization, discovery, schema validation, tool calls, image content, and resource registration over stdio. Stdout is protocol-only; the server's startup diagnostic goes to stderr. MCP commands are serialized through a per-session request/reply queue. The app supplies the authoritative current project, current timeline time, history state, and revision; there is no second project model or evaluator.

Reads are available while LAE is open and MCP is enabled. Diagnostics work when LAE is closed. Every state-changing tool checks the user's permission mode and, when provided, the project revision. A project gesture/history transaction already in progress blocks conflicting MCP writes. Atomic batches are limited to 50 object create/update/delete and animation create/update/delete commands, support temporary aliases, and roll back on error. Group operations, file dialogs, and video exports are not part of an atomic batch.

See [mcp-coverage.md](mcp-coverage.md) for the audited feature-by-feature status and known gaps. In particular, do not interpret the tool list as complete coverage of every existing feature: PNG sequence export, font selection catalogs, project demonstration loading, and direct text-canvas editing are currently not exposed as dedicated MCP operations.

## Validation

```bash
npm run build:mcp
npm run test:mcp
npm run test:regression
```

`test:mcp` starts a loopback bridge, the real stdio MCP server, an Angular dev server, and Chromium. It requires a working Chromium executable (`CHROMIUM_PATH` may override `/usr/bin/chromium`) and permission for local loopback listeners.
