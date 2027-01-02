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

Reads are available while LAE is open and MCP is enabled. Diagnostics work when LAE is closed. Every state-changing tool checks the user's permission mode and, when provided, the project revision. A project gesture/history transaction already in progress blocks conflicting MCP writes. Atomic batches are limited to 50 object create/update/delete and animation create/update/delete commands, support temporary aliases (including path-target references), and roll back on error. Group operations, file dialogs, and video exports are not part of an atomic batch.

## Paths, text, and animation properties

Call `lae_get_capabilities` for the editable property inventory and the supported path-support kinds. `lae_get_object` returns the object's base and evaluated fields, related animations, and `pathAssociations` summaries with the support ID, name, kind, closed/open state, and evaluated path length.

Follow Path is configured through `lae_update_object` (or `properties` on `lae_create_object`) using `pathTargetId`, `pathProgress`, `pathDirection`, and `pathOrientation`. Valid support kinds are line, arrow, polyline, Bezier, circle, rectangle, triangle, and polygon; a support may be hidden. `pathProgress` is a percentage: closed supports wrap, 100 is one revolution, and values above 100 perform additional revolutions; open supports clamp to 0–100. Direction is `normal` or `reverse`, and orientation is `fixed` or `tangent`. Groups may follow paths. Setting `pathTargetId` to null detaches it. Any existing `move` actions are preserved but remain inactive during the association; creating a new move action while attached is rejected.

Text on Path uses the same support kinds and the fields `textPathTargetId`, `textPathAlignment`, `textPathOffset`, `textPathDistance`, `textPathSpacing`, and `textPathReverse`. Alignment is `start`, `center` (default), or `end`. Offset is a percentage of path length, distance and extra character spacing are composition pixels, and spacing must be nonnegative. `textPathReverse` is a boolean. Text content and text appearance animations remain available; `textPathOffset`, `textPathDistance`, and `textPathSpacing` can each be animated and their keyframes can be read, updated, or deleted with the standard animation/keyframe tools.

## Reusable animated clips

An animated clip is a group with editable internal objects and animations, an independent composition size, and a positive local duration. Its contents are evaluated at project time modulo clip duration, so repetition uses the deterministic evaluator without duplicated keyframes. The outer group can be transformed and animated in the parent composition. Nested clips are not supported. Use `lae_create_clip` on a group, `lae_get_clip` to inspect it, and `lae_update_clip` to rename or change its local duration. `lae_enter_clip` / `lae_exit_clip` switch the editor's active editing context; ordinary object and animation MCP operations then address clip contents. `lae_import_clip` and `lae_export_clip` use the editor's file dialogs for existing standalone clips. `lae_export_composition_clip` exports the complete current composition, and `lae_export_selection_clip` exports explicit object IDs or the current selection, including group descendants and required path supports. These export operations preserve the source composition. Image resources in standalone clip files are embedded as data URLs.

The personal clip library is separate from project data. Use `lae_list_clip_library` to inspect/search stored clips and `lae_library_get_clip` to read a clip’s measured properties. Use `lae_library_add_composition` or `lae_library_add_selection` to copy reusable content, `lae_library_insert_clip` to insert a fresh independent instance, and the rename, duplicate, move, export, delete, and folder tools to manage entries. `lae_library_edit_clip` opens the clip contents as an editable composition with an update context; `lae_library_open_clip_as_composition` opens an independent ordinary composition. `lae_library_update_edited_clip` explicitly updates the active source after revision checking, while `lae_library_save_edited_clip_as_new` creates and attaches a separate variant. Opening tools reject dirty current work rather than bypassing the editor’s save/discard dialog. MCP calls do not simulate GUI dialogs. MCP uses the same library service as the editor and never accepts renderer-supplied filesystem paths. Browser storage uses IndexedDB; Electron stores `.laeclip` files in its user library location.

Z-index keyframes use the existing evaluator's **step interpolation**: the prior integer remains active until the exact time of the next keyframe, when the next integer takes effect. Do not pass an easing setting for `zIndex`; MCP rejects it because easing does not apply. This same evaluator is used by editor playback, scrubbing, and MCP output rendering.

## MCP preview lifecycle

Output previews reuse one isolated Pixi frame session for consecutive requests on the same project and composition size. Each requested time is still evaluated independently; removing or changing project objects is reflected in the next frame, and the session is released when the editor closes, dimensions change, setup/render fails, or its 30-second per-phase MCP frame limit is reached. A failed preview reports a phase-specific error and releases its session. Preview diagnostics are written without auth tokens or project text.

The app sends bridge heartbeats every five seconds while an MCP command is running, so an asynchronous render does not look like a lost desktop connection. The bridge's command timeout remains 120 seconds; it was not increased.

See [mcp-coverage.md](mcp-coverage.md) for the audited feature-by-feature status and known gaps. In particular, do not interpret the tool list as complete coverage of every existing feature: PNG sequence export, font selection catalogs, project demonstration loading, and direct text-canvas editing are currently not exposed as dedicated MCP operations.

## Validation

```bash
npm run build:mcp
npm run test:mcp
npm run test:electron:mcp
npm run test:regression
```

`test:mcp` starts a loopback bridge, the real stdio MCP server, an Angular dev server, and Chromium. Its live-app scenario uses only discovered MCP tools to attach a planet and text to a hidden ellipse, animate path progress, text offset and Z-index, perform the path changes atomically, render successive 640 × 360 frames, check the bridge after each frame, and save/reopen the project through the browser-authorized test destination. It requires a working Chromium executable (`CHROMIUM_PATH` may override `/usr/bin/chromium`) and permission for local loopback listeners.

`test:electron:mcp` repeats the path, animation, preview, connection and save/reopen checks in an actual Electron `BrowserWindow`, using an isolated temporary project and a test-authorized save destination. It also requires local loopback listeners and a graphical session supported by Electron.

After changing the MCP server code, run `npm run build:mcp` and restart the configured Codex MCP server. After changing the Angular editor or Pixi preview code, rebuild/restart LAE Desktop (or reload the development app) so the live editor receives the update. Do not reuse the existing demo project or benchmark for integration tests.
