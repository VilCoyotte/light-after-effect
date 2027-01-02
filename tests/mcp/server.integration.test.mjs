import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, test } from 'node:test';

const token = randomBytes(32).toString('hex');
const port = 18_000 + Math.floor(Math.random() * 1_000);
const origin = 'http://localhost:4200';
let client;
let transport;
let sessionId;

afterEach(async () => {
  if (sessionId) {
    await bridgePost('/bridge/disconnect', { sessionId }).catch(() => undefined);
    sessionId = undefined;
  }
  await client?.close().catch(() => undefined);
  await transport?.close().catch(() => undefined);
  client = undefined;
  transport = undefined;
});

test('real MCP stdio client discovers tools and exercises authenticated LAE bridge', async () => {
  transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/mcp/server.mjs'],
    env: { ...process.env, LAE_MCP_TOKEN: token, LAE_MCP_BRIDGE_PORT: String(port) },
    stderr: 'pipe',
  });
  client = new Client({ name: 'lae-mcp-integration-test', version: '1.0.0' });
  await client.connect(transport);

  const discovered = await client.listTools();
  const names = discovered.tools.map((tool) => tool.name);
  assert.ok(names.includes('lae_get_status'));
  assert.ok(names.includes('lae_create_object'));
  assert.ok(names.includes('lae_save_project'));
  assert.ok(names.includes('lae_save_project_as'));
  assert.ok(names.includes('lae_execute_batch'));
  assert.ok(names.includes('lae_create_clip'));
  assert.ok(names.includes('lae_get_clip'));
  assert.ok(names.includes('lae_update_clip'));
  assert.ok(names.includes('lae_enter_clip'));
  assert.ok(names.includes('lae_exit_clip'));
  assert.ok(names.includes('lae_import_clip'));
  assert.ok(names.includes('lae_export_clip'));
  assert.ok(names.includes('lae_export_composition_clip'));
  assert.ok(names.includes('lae_export_selection_clip'));
  assert.equal(names.length, 64);
  assert.ok(names.includes('lae_list_clip_library'));
  assert.ok(names.includes('lae_library_add_selection'));
  assert.ok(names.includes('lae_library_get_clip'));
  assert.ok(names.includes('lae_library_edit_clip'));
  assert.ok(names.includes('lae_library_open_clip_as_composition'));
  assert.ok(names.includes('lae_library_update_edited_clip'));
  assert.ok(names.includes('lae_library_save_edited_clip_as_new'));
  assert.ok(names.includes('lae_library_duplicate_clip'));
  assert.ok(names.includes('lae_library_move_clip'));
  assert.ok(names.includes('lae_library_create_folder'));

  const disconnectedStatus = await client.callTool({ name: 'lae_get_status', arguments: {} });
  assert.equal(disconnectedStatus.isError, undefined);
  assert.deepEqual(JSON.parse(disconnectedStatus.content[0].text).instances, []);

  const registration = await bridgePost('/bridge/register', {
    instanceId: 'test-instance-a',
    mode: 'read-write',
  });
  sessionId = registration.sessionId;
  assert.equal(typeof sessionId, 'string');

  const projectCall = client.callTool({
    name: 'lae_get_project',
    arguments: { instanceId: 'test-instance-a' },
  });
  const command = await bridgePoll(sessionId);
  assert.equal(command.method, 'project.get');
  assert.deepEqual(command.params, {});
  await bridgePost('/bridge/reply', {
    sessionId,
    requestId: command.id,
    result: {
      projectId: 'fixture-project',
      revision: 4,
      name: 'Bridge test',
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 5,
      dirty: false,
    },
  });
  const projectResult = await projectCall;
  assert.equal(projectResult.isError, undefined);
  assert.equal(JSON.parse(projectResult.content[0].text).name, 'Bridge test');

  const previewCall = client.callTool({
    name: 'lae_render_frame',
    arguments: { instanceId: 'test-instance-a', time: 1 },
  });
  const previewCommand = await bridgePoll(sessionId);
  assert.equal(previewCommand.method, 'render.frame');
  await bridgePost('/bridge/reply', {
    sessionId,
    requestId: previewCommand.id,
    result: { data: 'data:image/png;base64,aGVsbG8=', width: 1, height: 1 },
  });
  const previewResult = await previewCall;
  assert.equal(previewResult.content[0].type, 'image');
  assert.equal(previewResult.content[0].mimeType, 'image/png');

  const deniedOrigin = await fetch(`http://127.0.0.1:${port}/bridge/register`, {
    method: 'POST',
    headers: {
      origin: 'https://untrusted.example',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ instanceId: 'bad-origin', mode: 'read-write' }),
  });
  assert.equal(deniedOrigin.status, 403);
});

test('read-only app sessions reject writes without forwarding a command', async () => {
  transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/mcp/server.mjs'],
    env: { ...process.env, LAE_MCP_TOKEN: token, LAE_MCP_BRIDGE_PORT: String(port + 1) },
    stderr: 'pipe',
  });
  client = new Client({ name: 'lae-mcp-read-only-test', version: '1.0.0' });
  await client.connect(transport);
  const bridgePort = port + 1;
  const response = await fetch(`http://127.0.0.1:${bridgePort}/bridge/register`, {
    method: 'POST',
    headers: { origin, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ instanceId: 'readonly-instance', mode: 'read-only' }),
  });
  assert.equal(response.status, 201);
  sessionId = (await response.json()).sessionId;
  const result = await client.callTool({
    name: 'lae_create_object',
    arguments: { instanceId: 'readonly-instance', kind: 'rect' },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /LAE_READ_ONLY/);
});

async function bridgePost(path, body) {
  const response = await fetch(
    `http://127.0.0.1:${port}${path}${body.sessionId ? `?sessionId=${encodeURIComponent(body.sessionId)}` : ''}`,
    {
      method: 'POST',
      headers: { origin, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(JSON.stringify(data));
  return data;
}

async function bridgePoll(id) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`http://127.0.0.1:${port}/bridge/poll?sessionId=${encodeURIComponent(id)}`, {
      headers: { origin, authorization: `Bearer ${token}` },
    });
    if (response.status === 200) return response.json();
    assert.equal(response.status, 204);
  }
  assert.fail('MCP command did not reach the application bridge.');
}
