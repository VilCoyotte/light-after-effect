const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, dialog } = require('electron');
const { registerDesktopIpc } = require('../../electron/services/register-desktop-ipc.cjs');

app.commandLine.appendSwitch('disable-gpu');
const token = randomBytes(32).toString('hex');
const bridgePort = 40_000 + Math.floor(Math.random() * 10_000);
const appPort = 42_000 + Math.floor(Math.random() * 1_000);
const appOrigin = `http://127.0.0.1:${appPort}`;
const root = path.resolve(__dirname, '../..');
const tempDirectory = path.join(os.tmpdir(), `lae-electron-mcp-${randomBytes(8).toString('hex')}`);
const projectPath = path.join(tempDirectory, 'mcp-path-roundtrip.json');
let window;
let appServer;
let client;
let mcpTransport;

async function main() {
  await fs.mkdir(tempDirectory, { recursive: true });
  const originalSaveDialog = dialog.showSaveDialog;
  const originalOpenDialog = dialog.showOpenDialog;
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: projectPath });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projectPath] });

  try {
    appServer = spawn(
      process.execPath,
      ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
      { cwd: root, stdio: 'ignore' },
    );
    await waitFor(async () => {
      const response = await fetch(`${appOrigin}/`).catch(() => undefined);
      return response?.ok === true;
    }, 'Angular dev server');

    await app.whenReady();
    const { Client } = await import('@modelcontextprotocol/client');
    const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
    window = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: {
        preload: path.join(__dirname, 'mcp-test-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [`--lae-test-token=${token}`, `--lae-test-bridge-port=${bridgePort}`],
      },
    });
    registerDesktopIpc(window, {
      translate: (key) => key,
      getSystemLanguages: () => ['en'],
      setLanguagePreference: () => undefined,
    });
    await window.loadURL(appOrigin);

    mcpTransport = new StdioClientTransport({
      command: 'node',
      args: [path.join(root, 'dist/mcp/server.mjs')],
      env: {
        ...process.env,
        LAE_MCP_TOKEN: token,
        LAE_MCP_BRIDGE_PORT: String(bridgePort),
        LAE_MCP_ALLOWED_ORIGINS: appOrigin,
      },
      stderr: 'pipe',
    });
    mcpTransport.stderr?.on('data', (chunk) => process.stderr.write(chunk));
    client = new Client({ name: 'lae-electron-path-integration', version: '1.0.0' });
    await client.connect(mcpTransport);

    const connected = await waitForMcpInstance();
    const project = await toolJson('lae_create_project', {
      expectedRevision: connected.revision,
      name: 'MCP Electron Path Verification',
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 30,
      backgroundColor: '#080f20',
    });
    assert.equal(project.width, 1920);

    const batch = await toolJson('lae_execute_batch', {
      expectedRevision: project.revision,
      commands: [
        {
          type: 'create_object',
          alias: 'desktop-orbit',
          kind: 'circle',
          name: 'Ellipse de test',
          properties: {
            x: 960,
            y: 540,
            width: 540,
            height: 320,
            fillEnabled: false,
            strokeEnabled: true,
            strokeColor: '#385a83',
            visible: false,
            zIndex: 0,
          },
        },
        {
          type: 'create_object',
          alias: 'desktop-star',
          kind: 'circle',
          name: 'Étoile de test',
          properties: { x: 960, y: 540, width: 80, height: 80, fillColor: '#ffc76b', zIndex: 1 },
        },
        {
          type: 'create_object',
          alias: 'desktop-planet',
          kind: 'circle',
          name: 'Planète de test',
          properties: { x: 1230, y: 540, width: 44, height: 44, fillColor: '#668ee5', zIndex: 0 },
        },
        {
          type: 'update_object',
          object: 'desktop-planet',
          changes: {
            pathTargetId: 'desktop-orbit',
            pathProgress: 0,
            pathDirection: 'normal',
            pathOrientation: 'tangent',
          },
        },
        {
          type: 'create_object',
          alias: 'desktop-label',
          kind: 'text',
          name: 'Texte sur trajectoire',
          properties: { text: 'ORBITAL STUDY' },
        },
        {
          type: 'update_object',
          object: 'desktop-label',
          changes: {
            textPathTargetId: 'desktop-orbit',
            textPathAlignment: 'center',
            textPathOffset: 0,
            textPathDistance: -28,
            textPathSpacing: 1,
            textPathReverse: false,
          },
        },
        {
          type: 'create_animation',
          alias: 'desktop-orbit-progress',
          object: 'desktop-planet',
          kind: 'pathProgress',
          start: 0,
          duration: 10,
          ease: 'linear',
          keyframes: [
            { time: 0, value: [0] },
            { time: 10, value: [200] },
          ],
        },
        {
          type: 'create_animation',
          alias: 'desktop-planet-depth',
          object: 'desktop-planet',
          kind: 'zIndex',
          start: 0,
          duration: 8,
          keyframes: [
            { time: 0, value: [0] },
            { time: 4, value: [2] },
            { time: 8, value: [0] },
          ],
        },
        {
          type: 'create_animation',
          alias: 'desktop-text-scroll',
          object: 'desktop-label',
          kind: 'textPathOffset',
          start: 0,
          duration: 5,
          ease: 'linear',
          keyframes: [
            { time: 0, value: [0] },
            { time: 5, value: [100] },
          ],
        },
      ],
    });
    const planetId = batch.created.find((item) => item.alias === 'desktop-planet').id;
    const starId = batch.created.find((item) => item.alias === 'desktop-star').id;
    const labelId = batch.created.find((item) => item.alias === 'desktop-label').id;
    const orbitStart = await toolJson('lae_get_object', { objectId: planetId, time: 0 });
    const orbitHalf = await toolJson('lae_get_object', { objectId: planetId, time: 2.5 });
    const orbitFull = await toolJson('lae_get_object', { objectId: planetId, time: 5 });
    assert.ok(
      Math.hypot(
        orbitStart.evaluated.x - orbitHalf.evaluated.x,
        orbitStart.evaluated.y - orbitHalf.evaluated.y,
      ) > 400,
    );
    assert.ok(
      Math.hypot(
        orbitStart.evaluated.x - orbitFull.evaluated.x,
        orbitStart.evaluated.y - orbitFull.evaluated.y,
      ) < 1,
    );
    assert.equal(
      (await toolJson('lae_get_object', { objectId: labelId, time: 2.5 })).evaluated.textPathOffset,
      50,
    );
    const before = await toolJson('lae_get_scene', { time: 3.999 });
    const atStep = await toolJson('lae_get_scene', { time: 4 });
    assert.equal(before.objects.find((item) => item.id === planetId).zIndex, 0);
    assert.equal(atStep.objects.find((item) => item.id === planetId).zIndex, 2);
    assert.ok(
      before.objects.findIndex((item) => item.id === planetId) <
        before.objects.findIndex((item) => item.id === starId),
    );
    assert.ok(
      atStep.objects.findIndex((item) => item.id === planetId) >
        atStep.objects.findIndex((item) => item.id === starId),
    );

    for (const time of [0, 2.5, 5, 7.5]) {
      const preview = await client.callTool({
        name: 'lae_render_frame',
        arguments: { time, maxWidth: 640, maxHeight: 360 },
      });
      assert.equal(
        preview.isError,
        undefined,
        preview.content?.[0]?.text ?? `Electron preview at ${time}s failed`,
      );
      assert.equal(preview.content[0].type, 'image');
      assert.deepEqual(JSON.parse(preview.content[1].text), { width: 640, height: 360, time });
      const status = parseText(await client.callTool({ name: 'lae_get_status', arguments: {} }));
      assert.ok(
        status.instances.some((instance) => instance.instanceId),
        `Electron MCP disconnected after ${time}s preview`,
      );
    }

    window.webContents.send('menu:action', 'saveAs');
    await waitFor(async () => {
      const saved = await toolJson('lae_get_project', {});
      return (
        saved.dirty === false &&
        (await fs
          .stat(projectPath)
          .then(() => true)
          .catch(() => false))
      );
    }, 'Electron Save As authorization');
    await toolJson('lae_update_object', { objectId: planetId, changes: { name: 'Planète persistée' } });
    assert.equal((await toolJson('lae_save_project', {})).status, 'saved');
    const reopened = await toolJson('lae_open_project', {});
    assert.equal(reopened.status, 'opened');
    const persistedPlanet = await toolJson('lae_get_object', { objectId: planetId, time: 5 });
    assert.equal(persistedPlanet.base.name, 'Planète persistée');
    assert.equal(
      persistedPlanet.base.pathTargetId,
      batch.created.find((item) => item.alias === 'desktop-orbit').id,
    );
    assert.equal(
      persistedPlanet.animations.some((action) => action.kind === 'pathProgress'),
      true,
    );
    assert.equal(
      (await toolJson('lae_get_object', { objectId: labelId })).base.textPathTargetId,
      batch.created.find((item) => item.alias === 'desktop-orbit').id,
    );

    console.log(
      'Electron MCP integration passed: path tools, exact Z steps, repeated frames/heartbeats, and save/reopen round-trip.',
    );
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    dialog.showSaveDialog = originalSaveDialog;
    dialog.showOpenDialog = originalOpenDialog;
    await client?.close().catch(() => undefined);
    await mcpTransport?.close().catch(() => undefined);
    await stopChild(appServer);
    await fs.rm(tempDirectory, { recursive: true, force: true });
    app.quit();
  }
}

async function toolJson(name, args) {
  const response = await client.callTool({ name, arguments: args });
  assert.notEqual(response.isError, true, response.content?.[0]?.text ?? `${name} failed`);
  return parseText(response);
}

function parseText(response) {
  return JSON.parse(response.content[0].text);
}

async function waitForMcpInstance() {
  let latest;
  await waitFor(async () => {
    latest = await toolJson('lae_get_status', {});
    return latest.instances.length > 0;
  }, 'LAE Desktop MCP connection');
  return toolJson('lae_get_project', { instanceId: latest.instances[0].instanceId });
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if (await predicate()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
