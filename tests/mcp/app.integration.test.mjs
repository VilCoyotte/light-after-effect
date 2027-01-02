import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { WebSocket } from 'undici';
import { after, test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const chromium = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const token = randomBytes(32).toString('hex');
const profile = await mkdtemp(join(tmpdir(), 'lae-mcp-e2e-'));
const appPort = await unusedPort();
const debugPort = await unusedPort();
const bridgePort = await unusedPort();
const appOrigin = `http://127.0.0.1:${appPort}`;
const app = spawn(
  process.execPath,
  ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
  { cwd: root, stdio: 'ignore' },
);
const mcpTransport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/mcp/server.mjs'],
  env: {
    ...process.env,
    LAE_MCP_TOKEN: token,
    LAE_MCP_BRIDGE_PORT: String(bridgePort),
    LAE_MCP_ALLOWED_ORIGINS: appOrigin,
  },
  stderr: 'pipe',
});
mcpTransport.stderr?.on('data', (chunk) => process.stderr.write(chunk));
const mcp = new Client({ name: 'lae-live-app-test', version: '1.0.0' });
let browser;
let page;

after(async () => {
  await mcp.close().catch(() => undefined);
  await mcpTransport.close().catch(() => undefined);
  const children = [browser, app].filter(Boolean);
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.all(
    children.map((child) => (child.exitCode !== null ? Promise.resolve() : once(child, 'exit'))),
  );
  await rm(profile, { recursive: true, force: true });
});

test('MCP writes and output previews synchronize with the running Angular application', async () => {
  await waitFor(`${appOrigin}/`, app);
  await mcp.connect(mcpTransport);
  const debugUrl = `http://127.0.0.1:${debugPort}`;
  browser = spawn(
    chromium,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=1280,900',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const targets = await (await waitFor(`${debugUrl}/json/list`, browser)).json();
  const target = targets.find((item) => item.type === 'page');
  assert.ok(target?.webSocketDebuggerUrl);
  page = await DevToolsPage.connect(target.webSocketDebuggerUrl);
  await page.command('Page.enable');
  await page.command('Runtime.enable');
  await page.command('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { const nativeFetch = window.fetch.bind(window); const originalBridge = 'http://127.0.0.1:18765'; const testBridge = 'http://127.0.0.1:${bridgePort}'; window.fetch = (input, init) => { const inputUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input; if (typeof inputUrl !== 'string' || !inputUrl.startsWith(originalBridge)) return nativeFetch(input, init); const updatedUrl = inputUrl.replace(originalBridge, testBridge); return nativeFetch(input instanceof Request ? new Request(updatedUrl, input) : updatedUrl, init); }; localStorage.setItem('lae.mcp.token', ${JSON.stringify(token)}); localStorage.setItem('lae.mcp.enabled', 'true'); localStorage.setItem('lae.mcp.mode', 'read-write'); localStorage.setItem('lae.startupScreen.enabled', 'false'); })();`,
  });
  await page.command('Page.navigate', { url: appOrigin });
  await waitForPage(() => page.evaluate("document.querySelector('[data-help-menu-button]') !== null"));
  await page.evaluate("document.querySelector('[data-help-menu-button]').click()");
  await waitForPage(() => page.evaluate("document.querySelector('.mcp-connection.connected') !== null"));

  const initial = await toolJson('lae_get_project', {});
  assert.equal(initial.width, 1920);
  const created = await toolJson('lae_create_object', {
    expectedRevision: initial.revision,
    kind: 'circle',
    name: 'MCP Moon',
    properties: { x: 760, y: 460, width: 180, height: 180, fillColor: '#62b8ff' },
  });
  assert.ok(created.id);
  assert.equal(created.name, 'MCP Moon');
  await waitForPage(() =>
    page.evaluate(
      "[...document.querySelectorAll('.layer-name')].some((element) => element.textContent.trim() === 'MCP Moon')",
    ),
  );

  const current = await toolJson('lae_get_project', {});
  await toolJson('lae_update_object', {
    expectedRevision: current.revision,
    objectId: created.id,
    changes: { x: 820, y: 420, opacity: 0.65 },
  });
  const object = await toolJson('lae_get_object', { objectId: created.id, time: 0 });
  assert.equal(object.base.x, 820);
  assert.equal(object.base.opacity, 0.65);
  let historyProject = await toolJson('lae_get_project', {});
  await toolJson('lae_history', { operation: 'undo', expectedRevision: historyProject.revision });
  assert.equal((await toolJson('lae_get_object', { objectId: created.id })).base.x, 760);
  historyProject = await toolJson('lae_get_project', {});
  await toolJson('lae_history', { operation: 'redo', expectedRevision: historyProject.revision });
  assert.equal((await toolJson('lae_get_object', { objectId: created.id })).base.x, 820);

  const animationProject = await toolJson('lae_get_project', {});
  const animation = await toolJson('lae_create_animation', {
    expectedRevision: animationProject.revision,
    objectId: created.id,
    kind: 'rotate',
    start: 0,
    duration: 2,
    keyframes: [
      { time: 0, value: [0] },
      { time: 2, value: [180] },
    ],
  });
  assert.ok(animation.id);
  const animatedObject = await toolJson('lae_get_object', { objectId: created.id });
  const finalKeyframe = animatedObject.animations[0].keyframes.at(-1);
  let projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_update_keyframe', {
    expectedRevision: projectRevision.revision,
    actionId: animation.id,
    keyframeId: finalKeyframe.id,
    value: [270],
  });
  const sceneAtOne = await toolJson('lae_get_scene', { time: 1 });
  assert.equal(sceneAtOne.objects.find((item) => item.id === created.id).rotation, 135);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_update_animation', {
    expectedRevision: projectRevision.revision,
    actionId: animation.id,
    changes: { ease: 'linear' },
  });

  const libraryBefore = await toolJson('lae_list_clip_library', {});
  projectRevision = await toolJson('lae_get_project', {});
  const libraryFolder = await toolJson('lae_library_create_folder', {
    expectedRevision: projectRevision.revision,
    name: 'E2E library folder',
  });
  assert.ok(libraryFolder.id);
  assert.ok(
    (await toolJson('lae_list_clip_library', { folderId: libraryFolder.id })).folders.some(
      (folder) => folder.id === libraryFolder.id,
    ),
  );
  assert.equal((await toolJson('lae_list_clip_library', { query: 'not-present' })).clips.length, 0);
  projectRevision = await toolJson('lae_get_project', {});
  const libraryCopy = await toolJson('lae_library_add_selection', {
    expectedRevision: projectRevision.revision,
    objectIds: [created.id],
  });
  assert.ok(libraryCopy.id);
  projectRevision = await toolJson('lae_get_project', {});
  const libraryProperties = await toolJson('lae_library_get_clip', { clipId: libraryCopy.id, expectedRevision: projectRevision.revision });
  assert.equal(libraryProperties.objectCount, 1);
  assert.ok(libraryProperties.sizeBytes > 0);
  let libraryAfter = await toolJson('lae_list_clip_library', {});
  assert.ok(libraryAfter.clips.some((clip) => clip.id === libraryCopy.id));
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_rename_clip', {
    expectedRevision: projectRevision.revision,
    clipId: libraryCopy.id,
    name: 'MCP Library Moon',
  });
  projectRevision = await toolJson('lae_get_project', {});
  const duplicateClip = await toolJson('lae_library_duplicate_clip', {
    expectedRevision: projectRevision.revision,
    clipId: libraryCopy.id,
  });
  assert.notEqual(duplicateClip.id, libraryCopy.id);
  libraryAfter = await toolJson('lae_list_clip_library', {});
  assert.match(libraryAfter.clips.find((clip) => clip.id === duplicateClip.id).name, /^MCP Library Moon — /);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_move_clip', {
    expectedRevision: projectRevision.revision,
    clipId: duplicateClip.id,
    folderId: libraryFolder.id,
  });
  libraryAfter = await toolJson('lae_list_clip_library', {});
  assert.equal(libraryAfter.clips.find((clip) => clip.id === duplicateClip.id).folderId, libraryFolder.id);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_delete_clip', { expectedRevision: projectRevision.revision, clipId: duplicateClip.id });
  await toolJson('lae_library_move_folder', {
    expectedRevision: projectRevision.revision,
    folderId: libraryFolder.id,
    parentId: null,
  });
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_insert_clip', {
    expectedRevision: projectRevision.revision,
    clipId: libraryCopy.id,
  });
  const insertedScene = await toolJson('lae_get_scene', {});
  const insertedInstance = insertedScene.objects.find((object) => object.name === 'MCP Library Moon');
  assert.ok(insertedInstance);
  assert.ok(
    (await toolJson('lae_get_clip', { clipId: insertedInstance.id })).actions.some(
      (action) => action.kind === 'rotate',
    ),
  );
  libraryAfter = await toolJson('lae_list_clip_library', {});
  assert.equal(libraryAfter.clips.length, libraryBefore.clips.length + 1);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_delete_clip', {
    expectedRevision: projectRevision.revision,
    clipId: libraryCopy.id,
  });
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_library_delete_folder', {
    expectedRevision: projectRevision.revision,
    folderId: libraryFolder.id,
  });

  projectRevision = await toolJson('lae_get_project', {});
  const path = await toolJson('lae_create_object', {
    expectedRevision: projectRevision.revision,
    kind: 'polyline',
    name: 'Animated path',
    properties: {
      geometryPoints: [
        { id: 'mcp-point-a', x: -100, y: 0 },
        { id: 'mcp-point-b', x: 100, y: 0 },
      ],
    },
  });
  projectRevision = await toolJson('lae_get_project', {});
  const pointAction = await toolJson('lae_create_point_animation', {
    expectedRevision: projectRevision.revision,
    objectId: path.id,
    pointId: 'mcp-point-a',
    property: 'position',
    start: 0,
    duration: 1,
    keyframes: [
      { time: 0, value: [-100, 0] },
      { time: 1, value: [100, 0] },
    ],
  });
  assert.equal(pointAction.kind, 'point');
  const middlePath = await toolJson('lae_get_object', { objectId: path.id, time: 0.5 });
  assert.equal(middlePath.evaluated.geometryPoints[0].x, 0);
  const pathDescription = await toolJson('lae_describe_geometry', { objectId: path.id, time: 0 });
  assert.equal(pathDescription.length, 200);
  assert.equal(pathDescription.points.length, 2);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_edit_geometry', {
    expectedRevision: projectRevision.revision,
    operation: 'set-point',
    objectId: path.id,
    pointId: 'mcp-point-a',
    x: 150,
    y: 0,
  });
  assert.equal(
    (await toolJson('lae_get_object', { objectId: path.id, time: 0 })).evaluated.geometryPoints[0].x,
    150,
  );
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_edit_geometry', {
    expectedRevision: projectRevision.revision,
    operation: 'insert-point',
    objectId: path.id,
    startPointId: 'mcp-point-a',
    endPointId: 'mcp-point-b',
    progress: 0.5,
  });
  assert.equal((await toolJson('lae_get_object', { objectId: path.id })).base.geometryPoints.length, 3);

  const frame = await mcp.callTool({
    name: 'lae_render_frame',
    arguments: { time: 1, maxWidth: 640, maxHeight: 360 },
  });
  assert.equal(frame.content[0].type, 'image');
  assert.equal(frame.content[0].mimeType, 'image/png');
  const contact = await mcp.callTool({
    name: 'lae_render_contact_sheet',
    arguments: { times: [0, 1, 2], maxWidth: 960, maxHeight: 540 },
  });
  assert.equal(contact.content[0].type, 'image');

  const batchStart = await toolJson('lae_get_project', {});
  const successfulBatch = await toolJson('lae_execute_batch', {
    expectedRevision: batchStart.revision,
    commands: [
      { type: 'create_object', alias: 'batch-orbit', kind: 'circle', name: 'Batch orbit' },
      {
        type: 'create_animation',
        alias: 'batch-rotation',
        object: 'batch-orbit',
        kind: 'rotate',
        start: 0,
        duration: 2,
        keyframes: [
          { time: 0, value: [0] },
          { time: 2, value: [720] },
        ],
      },
    ],
  });
  assert.equal(successfulBatch.created.length, 2);
  let batchProject = await toolJson('lae_get_project', {});
  assert.equal(batchProject.objectCount, batchStart.objectCount + 1);
  assert.equal(batchProject.animationCount, batchStart.animationCount + 1);
  await toolJson('lae_history', { operation: 'undo', expectedRevision: batchProject.revision });
  batchProject = await toolJson('lae_get_project', {});
  assert.equal(batchProject.objectCount, batchStart.objectCount);
  assert.equal(batchProject.animationCount, batchStart.animationCount);
  await toolJson('lae_history', { operation: 'redo', expectedRevision: batchProject.revision });
  batchProject = await toolJson('lae_get_project', {});
  assert.equal(batchProject.objectCount, batchStart.objectCount + 1);
  assert.equal(batchProject.animationCount, batchStart.animationCount + 1);

  const failedBatch = await mcp.callTool({
    name: 'lae_execute_batch',
    arguments: {
      expectedRevision: batchProject.revision,
      commands: [
        { type: 'create_object', alias: 'temporary', kind: 'rect' },
        { type: 'update_object', object: 'temporary', changes: { invalidProperty: 1 } },
      ],
    },
  });
  assert.equal(failedBatch.isError, true);
  const afterRollback = await toolJson('lae_get_project', {});
  assert.equal(afterRollback.objectCount, batchStart.objectCount + 1);
  assert.equal(afterRollback.animationCount, batchStart.animationCount + 1);

  projectRevision = await toolJson('lae_get_project', {});
  const pathBatch = await toolJson('lae_execute_batch', {
    expectedRevision: projectRevision.revision,
    commands: [
      {
        type: 'create_object',
        alias: 'orbit-support',
        kind: 'circle',
        name: 'MCP test orbit',
        properties: {
          x: 960,
          y: 540,
          width: 420,
          height: 260,
          fillEnabled: false,
          strokeEnabled: true,
          strokeColor: '#62cbbd',
          visible: false,
          zIndex: 0,
        },
      },
      {
        type: 'create_object',
        alias: 'orbit-star',
        kind: 'circle',
        name: 'MCP test star',
        properties: { x: 960, y: 540, width: 70, height: 70, fillColor: '#ffc76b', zIndex: 1 },
      },
      {
        type: 'create_object',
        alias: 'orbit-planet',
        kind: 'circle',
        name: 'MCP test planet',
        properties: { x: 1170, y: 540, width: 38, height: 38, fillColor: '#668ee5', zIndex: 0 },
      },
      { type: 'create_object', alias: 'orbit-group', kind: 'group', name: 'MCP test group' },
      {
        type: 'update_object',
        object: 'orbit-planet',
        changes: {
          pathTargetId: 'orbit-support',
          pathProgress: 0,
          pathDirection: 'normal',
          pathOrientation: 'tangent',
        },
      },
      {
        type: 'update_object',
        object: 'orbit-group',
        changes: {
          pathTargetId: 'orbit-support',
          pathProgress: 25,
          pathDirection: 'reverse',
          pathOrientation: 'fixed',
        },
      },
      {
        type: 'create_object',
        alias: 'orbit-label',
        kind: 'text',
        name: 'MCP test label',
        properties: { text: 'ORBITAL STUDY' },
      },
      {
        type: 'update_object',
        object: 'orbit-label',
        changes: {
          textPathTargetId: 'orbit-support',
          textPathAlignment: 'center',
          textPathOffset: 0,
          textPathDistance: -24,
          textPathSpacing: 1,
          textPathReverse: false,
        },
      },
      {
        type: 'create_animation',
        alias: 'orbit-progress',
        object: 'orbit-planet',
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
        alias: 'orbit-depth',
        object: 'orbit-planet',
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
        alias: 'orbit-text-scroll',
        object: 'orbit-label',
        kind: 'textPathOffset',
        start: 0,
        duration: 5,
        ease: 'linear',
        keyframes: [
          { time: 0, value: [0] },
          { time: 5, value: [100] },
        ],
      },
      {
        type: 'create_animation',
        alias: 'orbit-text-reveal',
        object: 'orbit-label',
        kind: 'textProgress',
        start: 0,
        duration: 1,
        from: [0],
        to: [100],
      },
    ],
  });
  assert.equal(pathBatch.created.length, 9);
  const orbitPlanetId = pathBatch.created.find((item) => item.alias === 'orbit-planet').id;
  const orbitStarId = pathBatch.created.find((item) => item.alias === 'orbit-star').id;
  const orbitLabelId = pathBatch.created.find((item) => item.alias === 'orbit-label').id;
  const orbitGroupId = pathBatch.created.find((item) => item.alias === 'orbit-group').id;
  const orbitRead = await toolJson('lae_get_object', { objectId: orbitPlanetId, time: 0 });
  assert.equal(
    orbitRead.base.pathTargetId,
    pathBatch.created.find((item) => item.alias === 'orbit-support').id,
  );
  assert.equal(orbitRead.pathAssociations.followPath.closed, true);
  const orbitStart = orbitRead.evaluated;
  const orbitHalf = await toolJson('lae_get_object', { objectId: orbitPlanetId, time: 2.5 });
  const orbitFull = await toolJson('lae_get_object', { objectId: orbitPlanetId, time: 5 });
  assert.ok(Math.hypot(orbitStart.x - orbitHalf.evaluated.x, orbitStart.y - orbitHalf.evaluated.y) > 300);
  assert.ok(Math.hypot(orbitStart.x - orbitFull.evaluated.x, orbitStart.y - orbitFull.evaluated.y) < 1);
  assert.equal(
    (await toolJson('lae_get_object', { objectId: orbitLabelId, time: 2.5 })).evaluated.textPathOffset,
    50,
  );
  assert.equal(
    (await toolJson('lae_get_object', { objectId: orbitLabelId, time: 0.5 })).evaluated.textProgress,
    50,
  );
  assert.equal(
    (await toolJson('lae_get_object', { objectId: orbitGroupId, time: 0 })).base.pathDirection,
    'reverse',
  );
  assert.ok(
    Number.isFinite((await toolJson('lae_get_object', { objectId: orbitGroupId, time: 0 })).evaluated.x),
  );
  assert.equal(
    (await toolJson('lae_get_scene', { time: 3.999 })).objects.find((item) => item.id === orbitPlanetId)
      .zIndex,
    0,
  );
  assert.equal(
    (await toolJson('lae_get_scene', { time: 4 })).objects.find((item) => item.id === orbitPlanetId).zIndex,
    2,
  );
  assert.equal(
    (await toolJson('lae_get_scene', { time: 8 })).objects.find((item) => item.id === orbitPlanetId).zIndex,
    0,
  );
  const belowStar = await toolJson('lae_get_scene', { time: 3.999 });
  const aboveStar = await toolJson('lae_get_scene', { time: 4 });
  assert.ok(
    belowStar.objects.findIndex((item) => item.id === orbitPlanetId) <
      belowStar.objects.findIndex((item) => item.id === orbitStarId),
  );
  assert.ok(
    aboveStar.objects.findIndex((item) => item.id === orbitPlanetId) >
      aboveStar.objects.findIndex((item) => item.id === orbitStarId),
  );
  const rejectedZEase = await mcp.callTool({
    name: 'lae_create_animation',
    arguments: { objectId: orbitPlanetId, kind: 'zIndex', start: 10, duration: 1, ease: 'easeIn' },
  });
  assert.equal(rejectedZEase.isError, true);
  assert.match(rejectedZEase.content[0].text, /step interpolation/);
  const rejectedMove = await mcp.callTool({
    name: 'lae_create_animation',
    arguments: { objectId: orbitPlanetId, kind: 'move', start: 10, duration: 1 },
  });
  assert.equal(rejectedMove.isError, true);
  assert.match(rejectedMove.content[0].text, /while Follow Path or Text on Path is attached/);

  for (const time of [0, 2.5, 5, 7.5, 10]) {
    const preview = await mcp.callTool({
      name: 'lae_render_frame',
      arguments: { time, maxWidth: 640, maxHeight: 360 },
    });
    assert.equal(preview.isError, undefined, preview.content?.[0]?.text ?? `Preview at ${time}s failed`);
    assert.equal(preview.content[0].type, 'image');
    const status = await toolJson('lae_get_status', {});
    assert.ok(
      status.instances.some((instance) => instance.instanceId),
      `LAE disconnected after preview at ${time}s`,
    );
  }

  await toolJson('lae_set_time', { time: 1 });
  const updatedTime = await toolJson('lae_get_project', {});
  assert.equal(updatedTime.time, 1);

  projectRevision = await toolJson('lae_get_project', {});
  const image = await toolJson('lae_import_image', {
    expectedRevision: projectRevision.revision,
    name: 'MCP asset.svg',
    data: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="12"><rect width="20" height="12" fill="#ff9900"/></svg>').toString('base64')}`,
  });
  assert.equal(image.kind, 'image');
  assert.equal(
    (await toolJson('lae_list_resources', {})).some((resource) => resource.id === image.id),
    true,
  );

  projectRevision = await toolJson('lae_get_project', {});
  const firstShape = await toolJson('lae_create_object', {
    expectedRevision: projectRevision.revision,
    kind: 'rect',
    name: 'MCP group A',
  });
  projectRevision = await toolJson('lae_get_project', {});
  const secondShape = await toolJson('lae_create_object', {
    expectedRevision: projectRevision.revision,
    kind: 'rect',
    name: 'MCP group B',
  });
  projectRevision = await toolJson('lae_get_project', {});
  const grouped = await toolJson('lae_scene_operation', {
    expectedRevision: projectRevision.revision,
    operation: 'group',
    groupOperation: 'create',
    objectIds: [firstShape.id, secondShape.id],
  });
  assert.equal(grouped.selectedObjectIds.length, 1);
  assert.equal(
    (await toolJson('lae_get_object', { objectId: firstShape.id })).base.parentId,
    grouped.selectedObjectIds[0],
  );

  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_create_animation', {
    expectedRevision: projectRevision.revision,
    objectId: firstShape.id,
    kind: 'rotate',
    start: 0,
    duration: 2,
    keyframes: [
      { time: 0, value: [0] },
      { time: 2, value: [90] },
    ],
  });
  projectRevision = await toolJson('lae_get_project', {});
  const clip = await toolJson('lae_create_clip', {
    expectedRevision: projectRevision.revision,
    groupId: grouped.selectedObjectIds[0],
  });
  assert.equal(clip.objectCount, 2);
  assert.equal(clip.animationCount, 1);
  const clipContents = await toolJson('lae_get_clip', { clipId: clip.clipId });
  assert.equal(clipContents.duration, 2);
  assert.equal(clipContents.actions.length, 1);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_update_clip', {
    expectedRevision: projectRevision.revision,
    clipId: clip.clipId,
    duration: 3,
  });
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_create_animation', {
    expectedRevision: projectRevision.revision,
    objectId: clip.clipId,
    kind: 'move',
    start: 0,
    duration: 1,
    keyframes: [
      { time: 0, value: [0, 0] },
      { time: 1, value: [25, 0] },
    ],
  });
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_enter_clip', { expectedRevision: projectRevision.revision, clipId: clip.clipId });
  const internalObject = await toolJson('lae_get_object', { objectId: firstShape.id, time: 1 });
  assert.equal(internalObject.evaluated.rotation, 45);
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_update_object', {
    expectedRevision: projectRevision.revision,
    objectId: firstShape.id,
    changes: { x: 42 },
  });
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_exit_clip', { expectedRevision: projectRevision.revision });
  assert.equal((await toolJson('lae_get_clip', { clipId: clip.clipId })).objects[0].x, 42);
  assert.equal((await toolJson('lae_get_object', { objectId: clip.clipId })).animations.length, 1);

  assert.equal((await toolJson('lae_set_playback', { state: 'play' })).playing, true);
  await waitForPage(() =>
    page.evaluate("document.querySelector('lae-timeline-panel .play')?.textContent.trim() === 'Ⅱ'"),
  );
  assert.equal((await toolJson('lae_set_playback', { state: 'pause' })).playing, false);

  const noDestinationSave = await toolJson('lae_save_project', {});
  assert.equal(noDestinationSave.status, 'destination-required');
  const saveAsRequest = await toolJson('lae_save_project_as', {});
  assert.equal(saveAsRequest.status, 'new-destination-required');
  await page.evaluate(`(() => {
    let fileText = '';
    let pendingText = '';
    window.__mcpSaveTest = { fileText, pickerCalls: 0, writeCount: 0 };
    window.__mcpProjectHandle = {
      name: 'mcp-authorized-project.json',
      getFile: async () => {
        const content = window.__mcpSaveTest.fileText;
        return { text: async () => content, arrayBuffer: async () => new TextEncoder().encode(content).buffer };
      },
      createWritable: async () => ({
        write: async (blob) => { pendingText = await blob.text(); },
        close: async () => { window.__mcpSaveTest.fileText = pendingText; window.__mcpSaveTest.writeCount += 1; },
        abort: async () => {},
      }),
    };
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => { window.__mcpSaveTest.pickerCalls += 1; return window.__mcpProjectHandle; } });
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async () => [window.__mcpProjectHandle] });
  })()`);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).saveAs()"),
    true,
  );
  assert.equal(await page.evaluate('window.__mcpSaveTest.pickerCalls'), 1);
  const authorizedFile = JSON.parse(await page.evaluate('window.__mcpSaveTest.fileText'));
  assert.ok(authorizedFile.objects.some((object) => object.id === created.id));
  projectRevision = await toolJson('lae_get_project', {});
  await toolJson('lae_update_object', {
    expectedRevision: projectRevision.revision,
    objectId: created.id,
    changes: { x: 915 },
  });
  const savedByMcp = await toolJson('lae_save_project', {});
  assert.equal(savedByMcp.status, 'saved');
  assert.equal(savedByMcp.dirty, false);
  assert.equal(await page.evaluate('window.__mcpSaveTest.pickerCalls'), 1);
  const savedObjectId = JSON.stringify(created.id);
  assert.equal(
    await page.evaluate(
      `JSON.parse(window.__mcpSaveTest.fileText).objects.find((item) => item.id === ${savedObjectId}).x`,
    ),
    915,
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).open()"),
    true,
  );
  assert.equal(
    await page.evaluate(
      `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find((item) => item.id === ${savedObjectId}).x`,
    ),
    915,
    'reopening the browser-authorized project keeps the MCP change',
  );
  const reopenedOrbit = await toolJson('lae_get_object', { objectId: orbitPlanetId, time: 5 });
  assert.equal(
    reopenedOrbit.base.pathTargetId,
    pathBatch.created.find((item) => item.alias === 'orbit-support').id,
  );
  assert.equal(
    reopenedOrbit.animations.some((action) => action.kind === 'pathProgress'),
    true,
  );
  assert.equal(
    (await toolJson('lae_get_object', { objectId: orbitLabelId, time: 5 })).base.textPathTargetId,
    pathBatch.created.find((item) => item.alias === 'orbit-support').id,
  );
  const clipForEditing = await toolJson('lae_library_add_selection', {
    expectedRevision: (await toolJson('lae_get_project', {})).revision,
    objectIds: [created.id],
  });
  assert.ok(clipForEditing.id);
  const reopenedClip = await toolJson('lae_get_clip', { clipId: clip.clipId });
  assert.equal(reopenedClip.duration, 3);
  assert.equal(reopenedClip.objects[0].x, 42);
  assert.equal(
    (await toolJson('lae_get_object', { objectId: clip.clipId })).animations.some(
      (action) => action.kind === 'move',
    ),
    true,
  );
  const openedForEditing = await toolJson('lae_library_edit_clip', {
    expectedRevision: (await toolJson('lae_get_project', {})).revision,
    clipId: clipForEditing.id,
  });
  assert.equal(openedForEditing.mode, 'edit-library-clip');
  assert.equal(openedForEditing.objectCount, 1);
  const clipEditState = await toolJson('lae_get_project', {});
  assert.equal(clipEditState.width, 1920);
  const editObjectId = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).project.objects[0].id",
  );
  await toolJson('lae_update_object', {
    expectedRevision: clipEditState.revision,
    objectId: editObjectId,
    changes: { x: 875 },
  });
  const savedEditedClip = await toolJson('lae_library_update_edited_clip', {
    expectedRevision: (await toolJson('lae_get_project', {})).revision,
  });
  assert.equal(savedEditedClip.status, 'updated');
  assert.equal(savedEditedClip.clipId, clipForEditing.id);
  const updatedLibraryState = await toolJson('lae_get_project', {});
  const variant = await toolJson('lae_library_save_edited_clip_as_new', {
    expectedRevision: updatedLibraryState.revision,
    name: 'MCP edited variant',
    folderId: null,
  });
  assert.equal(variant.status, 'created');
  assert.notEqual(variant.clipId, clipForEditing.id);
  const openedAsComposition = await toolJson('lae_library_open_clip_as_composition', {
    expectedRevision: (await toolJson('lae_get_project', {})).revision,
    clipId: clipForEditing.id,
  });
  assert.equal(openedAsComposition.mode, 'new-composition');
  assert.equal(openedAsComposition.objectCount, 1);
  assert.equal((await toolJson('lae_get_project', {})).dirty, false);
  await toolJson('lae_create_project', { name: 'MCP Save Destination Reset', width: 800, height: 600 });
  const newProjectSave = await toolJson('lae_save_project', {});
  assert.equal(newProjectSave.status, 'destination-required');
  const newProjectSaveAs = await toolJson('lae_save_project_as', {});
  assert.equal(newProjectSaveAs.status, 'new-destination-required');
  assert.equal(await page.evaluate('window.__mcpSaveTest.pickerCalls'), 1);
  assert.equal(
    await page.evaluate(
      `JSON.parse(window.__mcpSaveTest.fileText).objects.find((item) => item.id === ${savedObjectId}).x`,
    ),
    915,
  );
  const uncommittedObject = await toolJson('lae_create_object', {
    expectedRevision: (await toolJson('lae_get_project', {})).revision,
    kind: 'circle',
    name: 'Unsaved protected object',
    properties: { x: 400, y: 300, width: 80, height: 80 },
  });
  assert.ok(uncommittedObject.id);
  const protectedOpen = await mcp.callTool({
    name: 'lae_library_edit_clip',
    arguments: { clipId: clipForEditing.id },
  });
  assert.equal(protectedOpen.isError, true);
  assert.match(protectedOpen.content?.[0]?.text ?? '', /LAE_UNSAVED_CHANGES/);
});

async function toolJson(name, args) {
  const result = await mcp.callTool({ name, arguments: args });
  assert.notEqual(result.isError, true, result.content?.[0]?.text ?? `${name} failed`);
  return JSON.parse(result.content[0].text);
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Process exited before ${url} became available.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await delay(500);
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

async function waitForPage(predicate) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await predicate()) return;
    await delay(250);
  }
  throw new Error('Timed out waiting for the LAE UI condition.');
}

class DevToolsPage {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return new DevToolsPage(socket);
  }

  command(method, params = {}) {
    const id = ++this.nextId;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools timed out on ${method}.`));
      }, 30_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  async evaluate(expression) {
    const result = await this.command('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
}
