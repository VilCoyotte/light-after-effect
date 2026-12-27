import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'undici';

const root = fileURLToPath(new URL('../../', import.meta.url));
const chromium = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(url, process) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (process.exitCode !== null) throw new Error(`Process exited before ${url} became available.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await delay(500);
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

class DevToolsPage {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.eventWaiters = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) {
        const waiters = this.eventWaiters.get(message.method);
        const waiter = waiters?.shift();
        waiter?.(message.params);
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(
          new Error(
            `${pending.method}: ${message.error.message}${pending.context ? ` [${pending.context}]` : ''}`,
          ),
        );
      } else pending.resolve(message.result);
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
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for DevTools command ${method}.`));
      }, 15000);
      this.pending.set(id, {
        method,
        context:
          method === 'Runtime.evaluate' && typeof params.expression === 'string'
            ? params.expression.slice(0, 180)
            : undefined,
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });
    });
  }

  waitForEvent(method) {
    return new Promise((resolve, reject) => {
      const waiters = this.eventWaiters.get(method) ?? [];
      const timeout = setTimeout(() => {
        const index = waiters.indexOf(onEvent);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for DevTools event ${method}.`));
      }, 15000);
      const onEvent = (params) => {
        clearTimeout(timeout);
        resolve(params);
      };
      waiters.push(onEvent);
      this.eventWaiters.set(method, waiters);
    });
  }

  async evaluate(expression) {
    const result = await this.command('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
}

const serverPort = await unusedPort();
const debugPort = await unusedPort();
const profile = await mkdtemp(join(tmpdir(), 'lae-e2e-'));
const downloads = join(profile, 'downloads');
await mkdir(downloads);
const app = spawn('./node_modules/.bin/ng', ['serve', '--host', '127.0.0.1', '--port', String(serverPort)], {
  cwd: root,
  stdio: 'ignore',
});
let browser;
try {
  await waitFor(`http://127.0.0.1:${serverPort}`, app);
  browser = spawn(
    chromium,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const pages = await (await waitFor(`http://127.0.0.1:${debugPort}/json/list`, browser)).json();
  const pageInfo = pages.find((item) => item.type === 'page');
  assert.ok(pageInfo?.webSocketDebuggerUrl, 'Chromium exposes a page for automation');
  const page = await DevToolsPage.connect(pageInfo.webSocketDebuggerUrl);
  await page.command('Page.enable');
  await page.command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await page.command('Runtime.enable');
  await page.command('Page.navigate', { url: `http://127.0.0.1:${serverPort}` });
  await waitForApp(page);

  const click = async (selector) =>
    page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.click(); return true; })()`,
    );
  const setSelect = async (selector, value) =>
    page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
    );
  const appState = () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, actions: app.project.actions, time: app.time, message: app.animationMessage, objects: app.project.objects, dirty: app.dirty, evaluated: app.evaluatedSelected, selectedId: app.selectedId, selectedActionId: app.selectedActionId, selectedKeyframeId: app.selectedKeyframeId, pivotEditing: app.pivotEditing, playing: app.playing, undoDepth: app.undoHistory.length, drawingTool: app.drawingTool, desktop: !!window.lae }; })()`,
    );
  const clickAt = async (selector) => {
    const point = await page.evaluate(
      `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing ${selector}'); const rect = element.getBoundingClientRect(); const x = rect.left + rect.width * (element.classList.contains('block') ? 0.25 : 0.5); const y = rect.top + rect.height / 2; return { x, y, width: rect.width, height: rect.height, hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 160) }; })()`,
    );
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  };
  const clickAtPoint = async ({ x, y, shift = false }) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers: shift ? 8 : 0,
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers: shift ? 8 : 0,
    });
  };
  const pressDelete = async () => {
    await page.command('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Delete',
      code: 'Delete',
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
    });
    await page.command('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Delete',
      code: 'Delete',
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
    });
  };

  await click('.topbar button[title="Nouveau projet"]');
  await page.evaluate(
    `(() => { const buttons = [...document.querySelectorAll('.topbar button')]; buttons.find(b => b.textContent.trim() === 'T Texte').click(); })()`,
  );
  let state;

  const duration = 'input[aria-label="Durée totale du projet en secondes"]';
  await page.evaluate(
    `(() => { const input = document.querySelector(${JSON.stringify(duration)}); input.value = '30'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new FocusEvent('blur')); })()`,
  );
  await delay(50);
  state = await appState();
  assert.equal(
    state.duration,
    30,
    `duration is updated while paused (state ${JSON.stringify(await page.evaluate(`(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, draft: app.timelinePanel?.durationDraft, error: app.timelinePanel?.durationError, value: document.querySelector(${JSON.stringify(duration)})?.value }; })()`))})`,
  );
  assert.match(await page.evaluate(`document.querySelector('.transport .muted').textContent`), /30/);

  const addKind = async (kind) => {
    await setSelect('[aria-label="Type de la nouvelle animation"]', kind);
    await click('.anim-title button');
  };
  const setProperty = async (name, value) =>
    page.evaluate(
      `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.includes(${JSON.stringify(name)})); const input = label?.querySelector('input'); if (!input) throw new Error('Missing property ${name}'); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  const selectKeyframe = async (keyframeId) =>
    page.evaluate(
      `(() => { const keyframe = document.querySelector('[data-keyframe-id="${keyframeId}"]'); if (!keyframe) throw new Error('Missing keyframe ${keyframeId}'); keyframe.click(); })()`,
    );

  await setProperty('Position X', 100);
  await setProperty('Position Y', 200);
  await setProperty('Rotation', 15);
  await setProperty('Échelle X', 1.5);
  await setProperty('Échelle Y', 1.75);
  await setProperty('Opacité', 0.8);
  await addKind('move');
  state = await appState();
  let movement = state.actions.find((action) => action.kind === 'move');
  assert.deepEqual(
    movement.keyframes.map((frame) => frame.value),
    [
      [100, 200],
      [100, 200],
    ],
  );
  await selectKeyframe(movement.keyframes[1].id);
  await setProperty('Position X', 500);
  await setProperty('Position Y', 300);
  state = await appState();
  movement = state.actions.find((action) => action.kind === 'move');
  assert.deepEqual(
    movement.keyframes.map((frame) => frame.value),
    [
      [100, 200],
      [500, 300],
    ],
  );
  await selectKeyframe(movement.keyframes[0].id);
  await setProperty('Position X', 110);
  await setProperty('Position Y', 210);
  state = await appState();
  movement = state.actions.find((action) => action.kind === 'move');
  assert.deepEqual(
    movement.keyframes.map((frame) => frame.value),
    [
      [110, 210],
      [500, 300],
    ],
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await click('.anim-card button.wide');
  state = await appState();
  movement = state.actions.find((action) => action.kind === 'move');
  assert.ok(
    movement && movement.keyframes.length >= 3,
    'movement keeps its original keyframes plus added frame',
  );
  assert.deepEqual(
    movement.keyframes.map((frame) => frame.value),
    [
      [110, 210],
      [305, 255],
      [500, 300],
    ],
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.25'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  const interpolatedPosition = await appState();
  assert.ok(Math.abs(interpolatedPosition.time - 0.25) <= 1 / 60 + 1e-8);
  assert.ok(Math.abs(interpolatedPosition.evaluated.x - 214) < 1e-8);
  assert.ok(Math.abs(interpolatedPosition.evaluated.y - 234) < 1e-8);
  const moveFramesSnapshot = JSON.stringify(movement.keyframes);
  await click('.anim-card button[aria-label="Verrouiller l’animation"]');

  await addKind('rotate');
  state = await appState();
  let rotation = state.actions.find((action) => action.kind === 'rotate');
  assert.deepEqual(
    rotation.keyframes.map((frame) => frame.value),
    [[15], [15]],
    'a new rotation animation holds the object’s effective rotation without moving it',
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  assert.equal(state.evaluated.rotation, 15, 'equal initial keys produce no rotation at intermediate times');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await selectKeyframe(rotation.keyframes[1].id);
  await setProperty('Rotation', 90);
  state = await appState();
  rotation = state.actions.find((action) => action.kind === 'rotate');
  assert.deepEqual(
    rotation.keyframes.map((frame) => frame.value),
    [[15], [90]],
  );
  const rotationHandle = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const view = app.renderer.viewOffset; const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + view.x + object.x * app.zoom, y: canvas.top + view.y + object.y * app.zoom }; return { x: canvas.left + handle.x, y: canvas.top + handle.y, center, radius: Math.hypot(handle.x - view.x - object.x * app.zoom, handle.y - view.y - object.y * app.zoom) }; })()`,
  );
  const initialAngle = Math.atan2(
    rotationHandle.y - rotationHandle.center.y,
    rotationHandle.x - rotationHandle.center.x,
  );
  const rotationPointerEnd = {
    x: rotationHandle.center.x + Math.cos(initialAngle + Math.PI / 6) * rotationHandle.radius,
    y: rotationHandle.center.y + Math.sin(initialAngle + Math.PI / 6) * rotationHandle.radius,
  };
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rotationHandle.x,
    y: rotationHandle.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: rotationPointerEnd.x,
    y: rotationPointerEnd.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rotationPointerEnd.x,
    y: rotationPointerEnd.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  state = await appState();
  rotation = state.actions.find((action) => action.kind === 'rotate');
  assert.equal(rotation.keyframes[0].value[0], 15);
  assert.ok(
    Math.abs(rotation.keyframes[1].value[0] - 120) < 1e-4,
    `canvas rotation should edit the selected key only (keys=${JSON.stringify(rotation.keyframes)}, handle=${JSON.stringify(rotationHandle)})`,
  );
  await selectKeyframe(rotation.keyframes[0].id);
  await setProperty('Rotation', 12);
  state = await appState();
  rotation = state.actions.find((action) => action.kind === 'rotate');
  assert.equal(rotation.keyframes[0].value[0], 12);
  assert.ok(Math.abs(rotation.keyframes[1].value[0] - 120) < 1e-4);
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.75'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === 'rotate'); card.querySelector('button.wide').click(); })()`,
  );
  state = await appState();
  rotation = state.actions.find((action) => action.kind === 'rotate');
  assert.equal(rotation.keyframes[0].value[0], 12);
  assert.ok(Math.abs(rotation.keyframes[1].value[0] - 66) < 1e-4);
  assert.ok(Math.abs(rotation.keyframes[2].value[0] - 120) < 1e-4);
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'move').keyframes,
    JSON.parse(moveFramesSnapshot),
  );
  assert.equal(
    state.actions.find((action) => action.kind === 'move').locked,
    true,
    'locking one action leaves it intact',
  );
  await setProperty('Échelle X', 1.5);
  await setProperty('Échelle Y', 1.75);
  await addKind('scale');
  state = await appState();
  let scale = state.actions.find((action) => action.kind === 'scale');
  assert.deepEqual(
    scale.keyframes.map((frame) => frame.value),
    [
      [1.5, 1.75],
      [1.9500000000000002, 2.275],
    ],
  );
  await selectKeyframe(scale.keyframes[1].id);
  await setProperty('Échelle X', 2);
  await setProperty('Échelle Y', 2.5);
  state = await appState();
  scale = state.actions.find((action) => action.kind === 'scale');
  assert.deepEqual(
    scale.keyframes.map((frame) => frame.value),
    [
      [1.5, 1.75],
      [2, 2.5],
    ],
  );
  await selectKeyframe(scale.keyframes[0].id);
  await setProperty('Échelle X', 1.2);
  await setProperty('Échelle Y', 1.3);
  state = await appState();
  scale = state.actions.find((action) => action.kind === 'scale');
  assert.deepEqual(
    scale.keyframes.map((frame) => frame.value),
    [
      [1.2, 1.3],
      [2, 2.5],
    ],
  );

  await setProperty('Opacité', 0.8);
  await addKind('fade');
  state = await appState();
  let fade = state.actions.find((action) => action.kind === 'fade');
  assert.deepEqual(
    fade.keyframes.map((frame) => frame.value),
    [[0.8], [1]],
  );
  await selectKeyframe(fade.keyframes[1].id);
  await setProperty('Opacité', 0.2);
  state = await appState();
  fade = state.actions.find((action) => action.kind === 'fade');
  assert.deepEqual(
    fade.keyframes.map((frame) => frame.value),
    [[0.8], [0.2]],
  );
  await selectKeyframe(fade.keyframes[0].id);
  await setProperty('Opacité', 0.9);
  state = await appState();
  fade = state.actions.find((action) => action.kind === 'fade');
  assert.deepEqual(
    fade.keyframes.map((frame) => frame.value),
    [[0.9], [0.2]],
  );
  state = await appState();
  for (const kind of ['move', 'rotate', 'scale', 'fade']) {
    assert.ok(
      state.actions.some((action) => action.kind === kind),
      `${kind} action remains independently stored`,
    );
  }
  assert.equal(
    JSON.stringify(state.actions.find((action) => action.kind === 'move').keyframes),
    moveFramesSnapshot,
  );
  assert.equal(new Set(state.actions.map((action) => action.id)).size, state.actions.length);

  for (const kind of ['bounce', 'pulse', 'shake', 'typewriter']) {
    await page.evaluate(
      `(() => { const slider = document.querySelector('.scrubber'); slider.value = '4'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
    await addKind(kind);
    state = await appState();
    assert.ok(
      state.actions.some((action) => action.kind === kind),
      `${kind} can be created through the inspector`,
    );
  }

  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.ok(
    !state.actions.some((action) => action.kind === 'typewriter'),
    'undo removes only the last added animation',
  );
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.ok(
    state.actions.some((action) => action.kind === 'typewriter'),
    'redo restores that animation',
  );

  await page.evaluate(
    `(() => { const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === 'rotate'); card.querySelector('button[title="Dupliquer l’animation"]').click(); })()`,
  );
  state = await appState();
  const rotations = state.actions.filter((action) => action.kind === 'rotate');
  assert.equal(rotations.length, 2, 'animation duplication creates an independent instance');
  assert.notEqual(rotations[0].id, rotations[1].id);
  await page.evaluate(
    `(() => { const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === 'rotate' && item.querySelector('button[title="Dupliquer l’animation"]')); card.querySelector('button[title="Dupliquer l’animation"]').closest('.anim-row').querySelectorAll('button')[2].click(); })()`,
  );
  state = await appState();
  assert.equal(
    state.actions.filter((action) => action.kind === 'rotate').length,
    1,
    'deleting one action preserves the duplicate',
  );

  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  const actionCountBeforeConflict = state.actions.length;
  await addKind('shake');
  state = await appState();
  assert.equal(state.actions.length, actionCountBeforeConflict, 'conflicting animation is rejected');
  assert.match(state.message, /chevauche/);
  assert.ok(await page.evaluate(`Boolean(document.querySelector('[role="alert"]'))`));

  await click('.topbar button[title="Dupliquer le calque sélectionné"]');
  state = await appState();
  assert.equal(state.objects.length, 2, 'duplicating an object creates a second independent object');
  assert.ok(state.actions.some((action) => action.target === state.objects[1].id));
  assert.equal(new Set(state.actions.map((action) => action.id)).size, state.actions.length);

  await click('.topbar button[title="Enregistrer le projet"]');
  let projectFile;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    projectFile = (await readdir(downloads)).find((file) => file.endsWith('.json'));
    if (projectFile) break;
    await delay(50);
  }
  assert.ok(projectFile, 'save downloads a project JSON file');
  const savedProject = JSON.parse(await readFile(join(downloads, projectFile), 'utf8'));
  assert.deepEqual(savedProject.actions, state.actions);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (!state.dirty) break;
    await delay(20);
  }
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const fileChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  const chooser = await fileChooser;
  await page.command('DOM.setFileInputFiles', {
    backendNodeId: chooser.backendNodeId,
    files: [join(downloads, projectFile)],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (!state.dirty && state.actions.length === savedProject.actions.length) break;
    await delay(50);
  }
  assert.deepEqual(state.actions, savedProject.actions, 'reopening restores all action data and IDs');
  assert.equal(state.objects.length, savedProject.objects.length);

  await page.evaluate(`(() => { const play = document.querySelector('.transport .play'); play.click(); })()`);
  await delay(250);
  await page.evaluate(`document.querySelector('.transport .play').click()`);
  state = await appState();
  assert.ok(state.time > 0.5, 'playback advances the timeline from the UI');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '29.9'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await click('.transport .play');
  await delay(350);
  await click('.transport .play');
  state = await appState();
  assert.ok(state.time < 2, 'looped playback returns to the start');

  await click('.topbar button[title="Nouveau projet"]');
  await page.evaluate(
    `(() => { const buttons = [...document.querySelectorAll('.topbar button')]; buttons.find(b => b.textContent.trim() === 'T Texte').click(); })()`,
  );
  await addKind('move');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('.anim-card button.wide').click(); })()`,
  );
  await addKind('rotate');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '1'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === 'rotate'); card.querySelector('button.wide').click(); })()`,
  );
  await addKind('scale');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '1.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === 'scale'); card.querySelector('button.wide').click(); })()`,
  );
  state = await appState();
  const deletionObject = structuredClone(state.objects[0]);
  const moveBeforeDelete = structuredClone(state.actions.find((action) => action.kind === 'move'));
  const scaleBeforeDelete = structuredClone(state.actions.find((action) => action.kind === 'scale'));
  assert.ok(moveBeforeDelete.keyframes.length > 2);
  assert.ok(state.actions.find((action) => action.kind === 'rotate').keyframes.length > 2);
  assert.ok(scaleBeforeDelete.keyframes.length > 2);
  const alignment = await page.evaluate(
    `(() => { const rows = [...document.querySelectorAll('.track-action-row')]; return rows.map(row => { const block = row.querySelector('.block'); const lock = row.querySelector('.track-lock'); const blockRect = block.getBoundingClientRect(); const lockRect = lock.getBoundingClientRect(); return { label: row.querySelector('.track-name').textContent.trim(), actionId: block.dataset.actionId, lockId: lock.dataset.actionId, blockY: blockRect.top + blockRect.height / 2, lockY: lockRect.top + lockRect.height / 2 }; }); })()`,
  );
  assert.equal(alignment.length, 3, 'each animation gets its own timeline row');
  for (const row of alignment) {
    assert.ok(row.label.length > 0);
    assert.equal(row.actionId, row.lockId);
    assert.ok(Math.abs(row.blockY - row.lockY) <= 1, `${row.label} lock aligns with its block`);
  }
  assert.deepEqual(
    alignment.map((row) => row.label),
    ['Déplacer 1', 'Rotation 1', 'Échelle 1'],
  );
  const scaleId = scaleBeforeDelete.id;
  await click(`.track-lock[data-action-id="${scaleId}"]`);
  state = await appState();
  assert.equal(state.actions.find((action) => action.id === scaleId).locked, true);
  assert.equal(state.actions.find((action) => action.kind === 'move').locked, false);
  await click(`.track-lock[data-action-id="${scaleId}"]`);
  state = await appState();
  assert.equal(state.actions.find((action) => action.id === scaleId).locked, false);
  await page.evaluate(
    `(() => { const zoom = document.querySelector('.time-zoom input[aria-label="Zoom temporel"]'); zoom.value = '200'; zoom.dispatchEvent(new Event('input', { bubbles: true })); zoom.dispatchEvent(new Event('change', { bubbles: true })); const scroll = document.querySelector('.timeline-scroll'); scroll.scrollLeft = 100; })()`,
  );
  await delay(50);
  const fixedLabel = await page.evaluate(
    `(() => { const scroll = document.querySelector('.timeline-scroll'); const label = document.querySelector('.track-action-label'); return { scrollLeft: scroll.scrollLeft, labelLeft: label.getBoundingClientRect().left, viewportLeft: scroll.getBoundingClientRect().left, padding: parseFloat(getComputedStyle(scroll).getPropertyValue('--timeline-horizontal-padding')) }; })()`,
  );
  assert.ok(
    fixedLabel.scrollLeft > 0,
    `timeline supports horizontal scrolling at increased zoom (${JSON.stringify(fixedLabel)})`,
  );
  assert.ok(Math.abs(fixedLabel.labelLeft - fixedLabel.viewportLeft - fixedLabel.padding) <= 1);
  await page.command('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(100);
  const resizedAlignment = await page.evaluate(
    `(() => ({ differences: [...document.querySelectorAll('.track-action-row')].map(row => { const block = row.querySelector('.block').getBoundingClientRect(); const lock = row.querySelector('.track-lock').getBoundingClientRect(); return Math.abs(block.top + block.height / 2 - lock.top - lock.height / 2); }) }))()`,
  );
  assert.equal(resizedAlignment.differences.length, 3);
  assert.ok(
    resizedAlignment.differences.every((difference) => difference <= 1),
    'timeline rows remain aligned after viewport resize',
  );
  await page.command('Emulation.clearDeviceMetricsOverride');
  const rotationId = state.actions.find((action) => action.kind === 'rotate').id;
  assert.ok(
    await page.evaluate(`Boolean(document.querySelector('.block[data-action-id="${rotationId}"]'))`),
    'the second animation has a visible timeline block',
  );
  await click(`.block[data-action-id="${rotationId}"]`);
  await delay(50);
  state = await appState();
  assert.equal(
    state.selectedActionId,
    state.actions.find((action) => action.kind === 'rotate').id,
    'clicking the timeline block selects its action',
  );
  assert.equal(state.selectedKeyframeId, null);
  await pressDelete();
  state = await appState();
  assert.equal(state.objects.length, 1, 'deleting a timeline animation keeps its owner object');
  assert.deepEqual(state.objects[0], deletionObject);
  assert.equal(state.actions.length, 2, 'Delete removes only the selected animation');
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'move'),
    moveBeforeDelete,
  );
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'scale'),
    scaleBeforeDelete,
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  const restoredRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(restoredRotation, 'undo restores the removed animation');
  assert.ok(restoredRotation.keyframes.length > 2);
  assert.equal(restoredRotation.id, rotationId);
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'move'),
    moveBeforeDelete,
  );
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.equal(
    state.actions.some((action) => action.id === rotationId),
    false,
  );
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'move'),
    moveBeforeDelete,
  );

  const moveKeyframesBefore = structuredClone(moveBeforeDelete.keyframes);
  const removedKeyframeId = moveKeyframesBefore[1].id;
  await selectKeyframe(removedKeyframeId);
  state = await appState();
  assert.equal(state.selectedKeyframeId, removedKeyframeId);
  await pressDelete();
  state = await appState();
  const moveAfterKeyRemoval = state.actions.find((action) => action.kind === 'move');
  assert.equal(state.objects.length, 1);
  assert.equal(
    moveAfterKeyRemoval.keyframes.some((frame) => frame.id === removedKeyframeId),
    false,
  );
  assert.deepEqual(
    moveAfterKeyRemoval.keyframes,
    moveKeyframesBefore.filter((frame) => frame.id !== removedKeyframeId),
  );
  assert.ok(state.actions.find((action) => action.kind === 'scale'));

  const moveId = moveAfterKeyRemoval.id;
  await click(`.track-lock[data-action-id="${moveId}"]`);
  state = await appState();
  const lockedProjectSnapshot = structuredClone({ objects: state.objects, actions: state.actions });
  await click(`.block[data-action-id="${moveId}"]`);
  await pressDelete();
  state = await appState();
  assert.deepEqual({ objects: state.objects, actions: state.actions }, lockedProjectSnapshot);

  const lockedKeyframeId = state.actions.find((action) => action.id === moveId).keyframes[0].id;
  await selectKeyframe(lockedKeyframeId);
  await pressDelete();
  state = await appState();
  assert.deepEqual({ objects: state.objects, actions: state.actions }, lockedProjectSnapshot);

  await page.evaluate(
    `(() => { const buttons = [...document.querySelectorAll('.topbar button')]; buttons.find(b => b.textContent.trim() === 'T Texte').click(); })()`,
  );
  await addKind('move');
  await addKind('rotate');
  state = await appState();
  const preservedObject = structuredClone(state.objects[1]);
  const preservedActions = structuredClone(
    state.actions.filter((action) => action.target === preservedObject.id),
  );
  const deletedObjectId = state.objects[0].id;
  await click(`.track-object-label[data-object-id="${deletedObjectId}"]`);
  state = await appState();
  assert.equal(state.selectedId, deletedObjectId);
  assert.equal(state.selectedActionId, null);
  await pressDelete();
  state = await appState();
  assert.deepEqual(state.objects, [preservedObject], 'explicit object selection removes only that object');
  assert.deepEqual(state.actions, preservedActions);

  const noSelectionSnapshot = structuredClone({ objects: state.objects, actions: state.actions });
  const canvasPoint = await page.evaluate(
    `(() => { const rect = document.querySelector('canvas').getBoundingClientRect(); return { x: rect.left + 2, y: rect.top + 2 }; })()`,
  );
  await clickAtPoint(canvasPoint);
  state = await appState();
  assert.equal(state.selectedId, null);
  assert.equal(state.selectedActionId, null);
  await pressDelete();
  state = await appState();
  assert.deepEqual({ objects: state.objects, actions: state.actions }, noSelectionSnapshot);

  await click(`.track-object-label[data-object-id="${preservedObject.id}"]`);
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel .property-section input'); input.focus(); input.value = 'Text'; input.dispatchEvent(new Event('input', { bubbles: true })); input.setSelectionRange(3, 4); })()`,
  );
  await pressDelete();
  state = await appState();
  assert.equal(state.objects.length, 1, 'Delete in the name input does not remove its object');
  assert.equal(state.objects[0].name, 'Tex', 'Delete keeps its normal text-editing behavior');

  await page.evaluate(
    `(() => { window.confirm = () => true; const app = window.ng.getComponent(document.querySelector('lae-root')); app.newProject(); const button = [...document.querySelectorAll('.topbar button')].find(item => item.textContent.trim() === 'T Texte'); button.click(); })()`,
  );
  await setProperty('Rotation', 0);
  await addKind('rotate');
  state = await appState();
  let draggedRotation = state.actions.find((action) => action.kind === 'rotate');
  await selectKeyframe(draggedRotation.keyframes.at(-1).id);
  const rotationHandleForRepro = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const view = app.renderer.viewOffset; const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + view.x + object.x * app.zoom, y: canvas.top + view.y + object.y * app.zoom }; return { x: canvas.left + handle.x, y: canvas.top + handle.y, center, radius: Math.hypot(handle.x - view.x - object.x * app.zoom, handle.y - view.y - object.y * app.zoom) }; })()`,
  );
  const startPointerAngle = Math.atan2(
    rotationHandleForRepro.y - rotationHandleForRepro.center.y,
    rotationHandleForRepro.x - rotationHandleForRepro.center.x,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rotationHandleForRepro.x,
    y: rotationHandleForRepro.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let step = 1; step <= 60; step += 1) {
    const pointerAngle = startPointerAngle - (Math.PI * 1.5 * step) / 60;
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: rotationHandleForRepro.center.x + Math.cos(pointerAngle) * rotationHandleForRepro.radius,
      y: rotationHandleForRepro.center.y + Math.sin(pointerAngle) * rotationHandleForRepro.radius,
      button: 'left',
      buttons: 1,
    });
  }
  const finalPointerAngle = startPointerAngle - Math.PI * 1.5;
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rotationHandleForRepro.center.x + Math.cos(finalPointerAngle) * rotationHandleForRepro.radius,
    y: rotationHandleForRepro.center.y + Math.sin(finalPointerAngle) * rotationHandleForRepro.radius,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  state = await appState();
  draggedRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(
    Math.abs(draggedRotation.keyframes.at(-1).value[0] + 270) < 1e-4,
    `a 270 degree counterclockwise handle drag must preserve its direction without an extra turn (key=${draggedRotation.keyframes.at(-1).value[0]})`,
  );

  const secondRotationHandle = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const view = app.renderer.viewOffset; const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + view.x + object.x * app.zoom, y: canvas.top + view.y + object.y * app.zoom }; return { x: canvas.left + handle.x, y: canvas.top + handle.y, center, radius: Math.hypot(handle.x - view.x - object.x * app.zoom, handle.y - view.y - object.y * app.zoom) }; })()`,
  );
  const secondStartAngle = Math.atan2(
    secondRotationHandle.y - secondRotationHandle.center.y,
    secondRotationHandle.x - secondRotationHandle.center.x,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: secondRotationHandle.x,
    y: secondRotationHandle.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  let priorRotationValue = -270;
  let largestRotationStep = 0;
  const rotationOffsets = [
    ...Array.from({ length: 120 }, (_value, index) => (Math.PI * 4 * (index + 1)) / 120),
    ...Array.from({ length: 45 }, (_value, index) => Math.PI * 4 - (Math.PI * 1.5 * (index + 1)) / 45),
  ];
  for (const offset of rotationOffsets) {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: secondRotationHandle.center.x + Math.cos(secondStartAngle + offset) * secondRotationHandle.radius,
      y: secondRotationHandle.center.y + Math.sin(secondStartAngle + offset) * secondRotationHandle.radius,
      button: 'left',
      buttons: 1,
    });
    const currentRotationValue = await page.evaluate(
      `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.kind === 'rotate').keyframes.at(-1).value[0])()`,
    );
    largestRotationStep = Math.max(largestRotationStep, Math.abs(currentRotationValue - priorRotationValue));
    priorRotationValue = currentRotationValue;
  }
  const finalRotationOffset = rotationOffsets.at(-1);
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x:
      secondRotationHandle.center.x +
      Math.cos(secondStartAngle + finalRotationOffset) * secondRotationHandle.radius,
    y:
      secondRotationHandle.center.y +
      Math.sin(secondStartAngle + finalRotationOffset) * secondRotationHandle.radius,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  state = await appState();
  draggedRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(
    largestRotationStep < 10,
    `rotation must remain continuous through wraps and a direction reversal (largest step=${largestRotationStep})`,
  );
  assert.ok(Math.abs(draggedRotation.keyframes.at(-1).value[0] - 180) < 1e-4);

  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  assert.ok(
    Math.abs(state.evaluated.rotation - 90) < 1e-4,
    'the preview interpolates the continuous angle halfway',
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  draggedRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(Math.abs(draggedRotation.keyframes.at(-1).value[0] + 270) < 1e-4);
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  draggedRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(Math.abs(draggedRotation.keyframes.at(-1).value[0] - 180) < 1e-4);

  await selectKeyframe(draggedRotation.keyframes.at(-1).id);
  await click('.anim-card button[aria-label="Verrouiller l’animation"]');
  state = await appState();
  assert.equal(state.actions.find((action) => action.kind === 'rotate').locked, true);
  const lockedRotationSnapshot = structuredClone(state.actions.find((action) => action.kind === 'rotate'));
  const lockedRotationHandle = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const canvas = document.querySelector('canvas').getBoundingClientRect(); return { x: canvas.left + handle.x, y: canvas.top + handle.y }; })()`,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: lockedRotationHandle.x,
    y: lockedRotationHandle.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: lockedRotationHandle.x + 30,
    y: lockedRotationHandle.y + 30,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: lockedRotationHandle.x + 30,
    y: lockedRotationHandle.y + 30,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  state = await appState();
  assert.deepEqual(
    state.actions.find((action) => action.kind === 'rotate'),
    lockedRotationSnapshot,
  );
  await click('.anim-card button[aria-label="Déverrouiller l’animation"]');

  await click('.topbar button[title="Enregistrer le projet"]');
  let rotationProjectFile;
  let savedRotation;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
      if (
        Math.abs(saved.actions.find((action) => action.kind === 'rotate')?.keyframes.at(-1).value[0] - 180) <
        1e-4
      ) {
        rotationProjectFile = file;
        savedRotation = saved;
        break;
      }
    }
    if (rotationProjectFile) break;
    await delay(50);
  }
  assert.ok(
    rotationProjectFile,
    `the edited rotation is saved to a project file (state=${JSON.stringify(await appState())}, files=${JSON.stringify(await readdir(downloads))})`,
  );
  assert.ok(
    Math.abs(
      savedRotation.actions.find((action) => action.kind === 'rotate').keyframes.at(-1).value[0] - 180,
    ) < 1e-4,
  );
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const rotationProjectChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  const rotationChooser = await rotationProjectChooser;
  await page.command('DOM.setFileInputFiles', {
    backendNodeId: rotationChooser.backendNodeId,
    files: [join(downloads, rotationProjectFile)],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (
      Math.abs(state.actions.find((action) => action.kind === 'rotate')?.keyframes.at(-1).value[0] - 180) <
      1e-4
    )
      break;
    await delay(50);
  }
  assert.ok(
    Math.abs(state.actions.find((action) => action.kind === 'rotate').keyframes.at(-1).value[0] - 180) < 1e-4,
    'save and reopen preserve the signed cumulative rotation',
  );

  await page.evaluate(
    `(() => { window.confirm = () => true; const app = window.ng.getComponent(document.querySelector('lae-root')); app.newProject(); [...document.querySelectorAll('.topbar button')].find(button => button.textContent.trim() === 'T Texte').click(); })()`,
  );
  const setDurationFromField = async (value) =>
    page.evaluate(
      `(() => { const input = document.querySelector(${JSON.stringify(duration)}); input.focus(); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.blur(); })()`,
    );
  const setDurationAndEnter = async (value) => {
    await page.evaluate(
      `(() => { const input = document.querySelector(${JSON.stringify(duration)}); input.focus(); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
    await page.command('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await page.command('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  };
  await setDurationFromField(7);
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '4.966666666666667'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await addKind('move');
  await addKind('rotate');
  for (const kind of ['move', 'rotate']) {
    await page.evaluate(
      `(() => { const card = [...document.querySelectorAll('.anim-card')].find(item => item.querySelector('select')?.value === ${JSON.stringify(kind)}); card.querySelector('button[aria-label="Verrouiller l’animation"]').click(); })()`,
    );
  }
  state = await appState();
  const actionDataBeforeDurationChange = structuredClone(state.actions);
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '5.966666666666667'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); const zoom = document.querySelector('.time-zoom input[aria-label="Zoom temporel"]'); zoom.value = '100'; zoom.dispatchEvent(new Event('input', { bubbles: true })); zoom.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await page.evaluate(`document.querySelector(${JSON.stringify(duration)}).focus()`);
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'ArrowDown',
    code: 'ArrowDown',
    windowsVirtualKeyCode: 40,
    nativeVirtualKeyCode: 40,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'ArrowDown',
    code: 'ArrowDown',
    windowsVirtualKeyCode: 40,
    nativeVirtualKeyCode: 40,
  });
  const exactDurationState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const axis = document.querySelector('.ruler-axis').getBoundingClientRect(); return { duration: app.project.duration, time: app.time, fieldValue: document.querySelector(${JSON.stringify(duration)}).value, timecode: document.querySelector('.timecode').textContent.trim(), durationLabel: document.querySelector('.transport .muted').textContent.trim(), lastTick: document.querySelector('.ruler-tick.last').textContent.trim(), scrubberMax: document.querySelector('.scrubber').max, scrubberValue: document.querySelector('.scrubber').value, zoom: document.querySelector('.zoom-value').textContent.trim(), axis: { left: axis.left, width: axis.width }, blocks: [...document.querySelectorAll('.track-action-row')].map(row => { const rect = row.querySelector('.block').getBoundingClientRect(); const keyframes = [...row.querySelectorAll('.timeline-keyframe')].map(keyframe => { const frame = keyframe.getBoundingClientRect(); return frame.left + frame.width / 2; }); return { left: rect.left, width: rect.width, keyframes }; }), actions: app.project.actions, contentWidth: document.querySelector('.timeline-content').getBoundingClientRect().width }; })()`,
  );
  assert.equal(exactDurationState.fieldValue, '6');
  assert.equal(exactDurationState.duration, 6);
  assert.ok(Math.abs(exactDurationState.time - 5.966666666666667) < 1e-8);
  assert.equal(exactDurationState.timecode, '5.97 s');
  assert.equal(exactDurationState.durationLabel, '/ 6 s');
  assert.equal(exactDurationState.lastTick, '6s');
  assert.equal(exactDurationState.scrubberMax, '6');
  assert.ok(Math.abs(Number(exactDurationState.scrubberValue) - exactDurationState.time) < 1e-8);
  assert.equal(exactDurationState.zoom, '100%');
  assert.deepEqual(exactDurationState.actions, actionDataBeforeDurationChange);
  exactDurationState.actions.forEach((action, index) => {
    const position = exactDurationState.blocks[index];
    const expectedStart = exactDurationState.axis.left + (action.start / 6) * exactDurationState.axis.width;
    const expectedEnd =
      exactDurationState.axis.left + ((action.start + action.duration) / 6) * exactDurationState.axis.width;
    assert.ok(
      Math.abs(position.left - expectedStart) <= 1,
      `${action.kind} block begins at its 6 second scale position`,
    );
    assert.ok(Math.abs(position.left + position.width - expectedEnd) <= 1);
    action.keyframes.forEach((frame, frameIndex) => {
      const expectedFrame = exactDurationState.axis.left + (frame.time / 6) * exactDurationState.axis.width;
      assert.ok(Math.abs(position.keyframes[frameIndex] - expectedFrame) <= 1);
    });
  });

  await setDurationFromField(5.9);
  const refusedDurationState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, draft: app.timelinePanel.durationDraft, fieldValue: document.querySelector(${JSON.stringify(duration)}).value, error: document.querySelector('[role="alert"]')?.textContent.trim() }; })()`,
  );
  assert.equal(refusedDurationState.duration, 6);
  assert.equal(
    refusedDurationState.fieldValue,
    '6',
    `rejected duration should restore the model value (${JSON.stringify(refusedDurationState)})`,
  );
  assert.match(refusedDurationState.error, /durée minimale autorisée/);
  assert.deepEqual((await appState()).actions, actionDataBeforeDurationChange);

  await page.evaluate(
    `(() => { const zoom = document.querySelector('.time-zoom input[aria-label="Zoom temporel"]'); zoom.value = '200'; zoom.dispatchEvent(new Event('input', { bubbles: true })); zoom.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await setDurationAndEnter(30);
  let expandedDuration = await page.evaluate(
    `(() => ({ duration: window.ng.getComponent(document.querySelector('lae-root')).project.duration, fieldValue: document.querySelector(${JSON.stringify(duration)}).value, label: document.querySelector('.transport .muted').textContent.trim(), lastTick: document.querySelector('.ruler-tick.last').textContent.trim(), scrubberMax: document.querySelector('.scrubber').max, zoom: document.querySelector('.zoom-value').textContent.trim() }))()`,
  );
  assert.equal(expandedDuration.duration, 30);
  assert.equal(expandedDuration.fieldValue, '30');
  assert.equal(expandedDuration.label, '/ 30 s');
  assert.equal(expandedDuration.lastTick, '30s');
  assert.equal(expandedDuration.scrubberMax, '30');
  assert.equal(expandedDuration.zoom, '200%');
  await click('.topbar button[title="Annuler"]');
  assert.equal((await appState()).duration, 6, 'undo restores the prior effective duration');
  assert.equal(await page.evaluate(`document.querySelector('.ruler-tick.last').textContent.trim()`), '6s');
  await click('.topbar button[title="Rétablir"]');
  expandedDuration = await page.evaluate(
    `(() => ({ duration: window.ng.getComponent(document.querySelector('lae-root')).project.duration, fieldValue: document.querySelector(${JSON.stringify(duration)}).value, label: document.querySelector('.transport .muted').textContent.trim(), lastTick: document.querySelector('.ruler-tick.last').textContent.trim(), scrubberMax: document.querySelector('.scrubber').max }))()`,
  );
  assert.equal(expandedDuration.duration, 30);
  assert.equal(expandedDuration.fieldValue, '30');
  assert.equal(expandedDuration.label, '/ 30 s');
  assert.equal(expandedDuration.lastTick, '30s');
  assert.equal(expandedDuration.scrubberMax, '30');

  await page.evaluate(`document.querySelector(${JSON.stringify(duration)}).focus()`);
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'ArrowUp',
    code: 'ArrowUp',
    windowsVirtualKeyCode: 38,
    nativeVirtualKeyCode: 38,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'ArrowUp',
    code: 'ArrowUp',
    windowsVirtualKeyCode: 38,
    nativeVirtualKeyCode: 38,
  });
  assert.equal(
    (await appState()).duration,
    31,
    'the numeric spinner arrow commits without leaving the field',
  );
  assert.equal(await page.evaluate(`document.querySelector('.ruler-tick.last').textContent.trim()`), '31s');

  await click('.topbar button[title="Enregistrer le projet"]');
  let savedDurationFile;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
      if (saved.duration === 31 && saved.actions.length === actionDataBeforeDurationChange.length) {
        savedDurationFile = file;
        break;
      }
    }
    if (savedDurationFile) break;
    await delay(50);
  }
  assert.ok(savedDurationFile, 'the updated duration is saved');
  const durationProjectChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  const durationChooser = await durationProjectChooser;
  await page.command('DOM.setFileInputFiles', {
    backendNodeId: durationChooser.backendNodeId,
    files: [join(downloads, savedDurationFile)],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (state.duration === 31) break;
    await delay(50);
  }
  assert.equal(state.duration, 31);
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(duration)}).value`), '31');
  assert.equal(await page.evaluate(`document.querySelector('.ruler-tick.last').textContent.trim()`), '31s');

  await page.evaluate(
    `(() => { window.confirm = () => true; window.ng.getComponent(document.querySelector('lae-root')).newProject(); })()`,
  );
  const rotationImagePath = join(downloads, 'rotation-import.svg');
  await writeFile(
    rotationImagePath,
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#ff6600"/></svg>',
  );
  const documentNode = await page.command('DOM.getDocument');
  const imageInput = await page.command('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: 'input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]',
  });
  await page.command('DOM.setFileInputFiles', {
    nodeId: imageInput.nodeId,
    files: [rotationImagePath],
  });
  await page.evaluate(
    `(() => document.querySelector('input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]').dispatchEvent(new Event('change', { bubbles: true })))()`,
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (state.objects.some((object) => object.kind === 'image')) break;
    await delay(50);
  }
  assert.equal(state.objects.at(-1)?.kind, 'image', 'rotation is tested on an image imported through the UI');
  await setProperty('Rotation', 45);
  await addKind('rotate');
  state = await appState();
  const quarterTurnRotation = state.actions.find((action) => action.kind === 'rotate');
  assert.deepEqual(
    quarterTurnRotation.keyframes.map((frame) => frame.value),
    [[45], [45]],
    'a rotation animation starts with two keys matching the imported image rotation',
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  assert.equal(state.evaluated.rotation, 45, 'new image rotation animation produces no movement');
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await selectKeyframe(quarterTurnRotation.keyframes[0].id);
  await setProperty('Rotation', 0);
  await selectKeyframe(quarterTurnRotation.keyframes.at(-1).id);
  await setProperty('Rotation', 0);
  const quarterTurnHandle = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const view = app.renderer.viewOffset; const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + view.x + object.x * app.zoom, y: canvas.top + view.y + object.y * app.zoom }; return { x: canvas.left + handle.x, y: canvas.top + handle.y, center, radius: Math.hypot(handle.x - view.x - object.x * app.zoom, handle.y - view.y - object.y * app.zoom) }; })()`,
  );
  const quarterTurnStartAngle = Math.atan2(
    quarterTurnHandle.y - quarterTurnHandle.center.y,
    quarterTurnHandle.x - quarterTurnHandle.center.x,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: quarterTurnHandle.x,
    y: quarterTurnHandle.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let step = 1; step <= 36; step += 1) {
    const pointerAngle = quarterTurnStartAngle - (Math.PI / 2) * (step / 36);
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: quarterTurnHandle.center.x + Math.cos(pointerAngle) * quarterTurnHandle.radius,
      y: quarterTurnHandle.center.y + Math.sin(pointerAngle) * quarterTurnHandle.radius,
      button: 'left',
      buttons: 1,
    });
  }
  const quarterTurnEndAngle = quarterTurnStartAngle - Math.PI / 2;
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: quarterTurnHandle.center.x + Math.cos(quarterTurnEndAngle) * quarterTurnHandle.radius,
    y: quarterTurnHandle.center.y + Math.sin(quarterTurnEndAngle) * quarterTurnHandle.radius,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  state = await appState();
  const quarterTurnAfterDrag = state.actions.find((action) => action.kind === 'rotate');
  assert.ok(
    Math.abs(quarterTurnAfterDrag.keyframes.at(-1).value[0] + 90) < 1e-4,
    `a 90 degree counterclockwise drag from a zero start key must store -90 degrees (stored=${quarterTurnAfterDrag.keyframes.at(-1).value[0]})`,
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = '0.5'; slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  assert.ok(
    Math.abs(state.evaluated.rotation + 45) < 1e-4,
    'the preview follows the 90 degree counterclockwise path',
  );

  await selectKeyframe(quarterTurnAfterDrag.keyframes[0].id);
  await setProperty('Rotation', 37);
  await selectKeyframe(quarterTurnAfterDrag.keyframes.at(-1).id);
  await setProperty('Rotation', 397);
  const dragRotationByTrigDegrees = async (degrees) => {
    const handle = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const handle = app.renderer.getSelectionHandles(object).rotate; const view = app.renderer.viewOffset; const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + view.x + object.x * app.zoom, y: canvas.top + view.y + object.y * app.zoom }; return { x: canvas.left + handle.x, y: canvas.top + handle.y, center, radius: Math.hypot(handle.x - view.x - object.x * app.zoom, handle.y - view.y - object.y * app.zoom) }; })()`,
    );
    const initialAngle = Math.atan2(handle.y - handle.center.y, handle.x - handle.center.x);
    const steps = Math.max(1, Math.ceil(Math.abs(degrees) / 5));
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: handle.x,
      y: handle.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    for (let step = 1; step <= steps; step += 1) {
      const pointerAngle = initialAngle - ((degrees * Math.PI) / 180) * (step / steps);
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: handle.center.x + Math.cos(pointerAngle) * handle.radius,
        y: handle.center.y + Math.sin(pointerAngle) * handle.radius,
        button: 'left',
        buttons: 1,
      });
    }
    const finalAngle = initialAngle - (degrees * Math.PI) / 180;
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: handle.center.x + Math.cos(finalAngle) * handle.radius,
      y: handle.center.y + Math.sin(finalAngle) * handle.radius,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
    const updatedState = await appState();
    return updatedState.actions.find((action) => action.kind === 'rotate').keyframes.at(-1).value[0];
  };
  const fullTurnEditBaseline = await dragRotationByTrigDegrees(90);
  assert.ok(
    Math.abs(fullTurnEditBaseline - 307) < 1e-4,
    `editing a 397 degree key with a 90 degree counterclockwise gesture preserves its continuous angle (${fullTurnEditBaseline})`,
  );
  const successiveRotationEdit = await dragRotationByTrigDegrees(90);
  assert.ok(
    Math.abs(successiveRotationEdit - 217) < 1e-4,
    `a successive gesture on the same key starts from its current effective rotation (${successiveRotationEdit})`,
  );
  await selectKeyframe(quarterTurnAfterDrag.keyframes.at(-1).id);
  await setProperty('Rotation', 720);
  const edited720 = await dragRotationByTrigDegrees(90);
  assert.ok(
    Math.abs(edited720 - 630) < 1e-4,
    `a 90 degree counterclockwise gesture from 720 degrees records 630 degrees (${edited720})`,
  );
  await selectKeyframe(quarterTurnAfterDrag.keyframes.at(-1).id);
  await setProperty('Rotation', 397);
  for (const degrees of [90, -90, 180, -180, 270, -270, 360, -360, 450, -450, 720, -720]) {
    const recordedAngle = await dragRotationByTrigDegrees(degrees);
    assert.ok(
      Math.abs(recordedAngle - (397 - degrees)) < 1e-4,
      `a ${degrees} degree trig gesture from 397 degrees should record ${397 - degrees}, received ${recordedAngle}`,
    );
    await selectKeyframe(quarterTurnAfterDrag.keyframes.at(-1).id);
    await setProperty('Rotation', 397);
  }

  await page.evaluate(
    `(() => { window.confirm = () => true; window.ng.getComponent(document.querySelector('lae-root')).newProject(); })()`,
  );
  const pivotImagePath = join(downloads, 'pivot-import.svg');
  await writeFile(
    pivotImagePath,
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#ff6600"/><circle cx="25" cy="20" r="12" fill="#1111ee"/></svg>',
  );
  const pivotDocument = await page.command('DOM.getDocument');
  const pivotImageInput = await page.command('DOM.querySelector', {
    nodeId: pivotDocument.root.nodeId,
    selector: 'input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]',
  });
  await page.command('DOM.setFileInputFiles', { nodeId: pivotImageInput.nodeId, files: [pivotImagePath] });
  await page.evaluate(
    `(() => document.querySelector('input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]').dispatchEvent(new Event('change', { bubbles: true })))()`,
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (state.objects.some((object) => object.kind === 'image')) break;
    await delay(50);
  }
  const pivotImage = state.objects.find((object) => object.kind === 'image');
  assert.ok(pivotImage, 'pivot E2E uses an image imported through the application file input');
  assert.equal(pivotImage.pivotX ?? 50, 50, 'new image pivot starts centered');
  assert.equal(pivotImage.pivotY ?? 50, 50);
  assert.equal(pivotImage.pivotLocked ?? true, true, 'new image pivot is locked by default');
  await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).select(${JSON.stringify(pivotImage.id)}))()`,
  );

  await setProperty('Rotation', 32);
  await setProperty('Échelle X', 1.45);
  await setProperty('Échelle Y', 0.7);
  await addKind('rotate');
  state = await appState();
  let pivotRotation = state.actions.find((action) => action.kind === 'rotate');
  await selectKeyframe(pivotRotation.keyframes.at(-1).id);
  await setProperty('Rotation', 112);
  await addKind('scale');
  state = await appState();
  let pivotScale = state.actions.find((action) => action.kind === 'scale');
  await selectKeyframe(pivotScale.keyframes.at(-1).id);
  await setProperty('Échelle X', 2.1);
  await setProperty('Échelle Y', 1.15);
  await addKind('move');
  state = await appState();
  let pivotMove = state.actions.find((action) => action.kind === 'move');
  await selectKeyframe(pivotMove.keyframes.at(-1).id);
  await setProperty('Position X', 1100);
  await setProperty('Position Y', 620);
  state = await appState();
  pivotRotation = state.actions.find((action) => action.kind === 'rotate');
  pivotScale = state.actions.find((action) => action.kind === 'scale');
  pivotMove = state.actions.find((action) => action.kind === 'move');
  const pivotActionsBefore = structuredClone(state.actions);
  assert.ok(pivotActionsBefore.every((action) => action.target === pivotImage.id));
  const pivotObjectBefore = structuredClone(state.objects.find((object) => object.kind === 'image'));
  const pivotUndoBefore = state.undoDepth;
  const pivotVisualSignature = async () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.extractFrame().then(canvas => { const context = canvas.getContext('2d'); const image = context.getImageData(0, 0, canvas.width, canvas.height).data; let hash = 2166136261; for (let index = 0; index < image.length; index += 1) hash = Math.imul(hash ^ image[index], 16777619); return { width: canvas.width, height: canvas.height, hash: hash >>> 0 }; }); })()`,
    );

  await click('lae-inspector-panel .pivot-controls button');
  assert.match(
    await page.evaluate(`document.querySelector('.pivot-confirmation').textContent`),
    /Modification du point de pivot/,
  );
  assert.match(
    await page.evaluate(`document.querySelector('.pivot-confirmation').textContent`),
    /Les images clés existantes seront conservées\./,
  );
  await click('.pivot-confirmation button:not(.primary)');
  state = await appState();
  assert.deepEqual(
    state.objects.find((object) => object.kind === 'image'),
    pivotObjectBefore,
    'canceling warning changes nothing',
  );
  assert.equal(state.pivotEditing, false);

  const visualBeforePivotDrag = await pivotVisualSignature();
  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  state = await appState();
  assert.equal(state.pivotEditing, true);
  assert.equal(state.playing, false, 'pivot editing pauses playback');
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.togglePlayback(); app.seek(0); })()`,
  );
  assert.equal((await appState()).playing, false, 'playback and seeking are disabled during pivot editing');

  const dragPivotToPercent = async (percentX, percentY) => {
    const geometry = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const pivot = app.renderer.pivotScreenPoint(object); const rect = document.querySelector('canvas').getBoundingClientRect(); const localX = object.width * ${JSON.stringify(percentX)} / 100; const localY = object.height * ${JSON.stringify(percentY)} / 100; const px = object.width * (object.pivotX ?? 50) / 100; const py = object.height * (object.pivotY ?? 50) / 100; const dx = (localX - px) * object.scaleX; const dy = (localY - py) * object.scaleY; const radians = object.rotation * Math.PI / 180; const targetWorld = { x: object.x + (object.pivotOffsetX ?? 0) + dx * Math.cos(radians) - dy * Math.sin(radians), y: object.y + (object.pivotOffsetY ?? 0) + dx * Math.sin(radians) + dy * Math.cos(radians) }; const view = app.renderer.viewOffset; return { start: { x: rect.left + pivot.x, y: rect.top + pivot.y }, end: { x: rect.left + view.x + targetWorld.x * app.zoom, y: rect.top + view.y + targetWorld.y * app.zoom } }; })()`,
    );
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: geometry.start.x,
      y: geometry.start.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    for (let step = 1; step <= 16; step += 1) {
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: geometry.start.x + ((geometry.end.x - geometry.start.x) * step) / 16,
        y: geometry.start.y + ((geometry.end.y - geometry.start.y) * step) / 16,
        button: 'left',
        buttons: 1,
      });
    }
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: geometry.end.x,
      y: geometry.end.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  };
  await dragPivotToPercent(130, -20);
  state = await appState();
  const draggedPivot = state.objects.find((object) => object.kind === 'image');
  assert.ok(
    Math.abs(draggedPivot.pivotX - 130) < 0.1,
    `pointer pivot X should reach 130% (state=${JSON.stringify({ draggedPivot, selectedId: state.selectedId, pivotEditing: state.pivotEditing })})`,
  );
  assert.ok(
    Math.abs(draggedPivot.pivotY + 20) < 0.1,
    `pointer pivot Y should reach -20% (${draggedPivot.pivotY})`,
  );
  assert.deepEqual(
    await pivotVisualSignature(),
    visualBeforePivotDrag,
    'moving the pivot preserves rendered image pixels',
  );
  assert.deepEqual(state.actions, pivotActionsBefore, 'pivot editing preserves every animation and keyframe');
  assert.ok(Number.isFinite(draggedPivot.pivotOffsetX) && Number.isFinite(draggedPivot.pivotOffsetY));
  await dragPivotToPercent(80, 40);
  state = await appState();
  assert.ok(Math.abs(state.objects.find((object) => object.kind === 'image').pivotX - 80) < 0.1);
  assert.ok(Math.abs(state.objects.find((object) => object.kind === 'image').pivotY - 40) < 0.1);
  assert.deepEqual(
    await pivotVisualSignature(),
    visualBeforePivotDrag,
    'a pivot outside the image remains draggable without moving the image',
  );

  await click('lae-inspector-panel .pivot-controls button');
  state = await appState();
  assert.equal(state.pivotEditing, false);
  assert.equal(state.objects.find((object) => object.kind === 'image').pivotLocked, true);
  assert.equal(
    state.undoDepth,
    pivotUndoBefore + 1,
    'a completed multi-move pivot edit creates one undo entry',
  );
  const pivotTransformAt = async (time) =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.seek(${JSON.stringify(time)}); const object = app.evaluatedSelected; const record = app.renderer.displayObjects.get(object.id); const pivot = record.container.toGlobal(record.container.pivot); const corner = record.container.toGlobal({ x: 0, y: 0 }); const expected = app.renderer.pivotScreenPoint(object); return { pivot: { x: pivot.x, y: pivot.y }, expected, vector: { x: corner.x - pivot.x, y: corner.y - pivot.y }, rotation: object.rotation, scaleX: object.scaleX, scaleY: object.scaleY, x: object.x }; })()`,
    );
  const pivotTransformStart = await pivotTransformAt(0);
  const pivotTransformEnd = await pivotTransformAt(1);
  assert.ok(
    Math.hypot(
      pivotTransformStart.pivot.x - pivotTransformStart.expected.x,
      pivotTransformStart.pivot.y - pivotTransformStart.expected.y,
    ) < 1e-4,
  );
  assert.ok(
    Math.hypot(
      pivotTransformEnd.pivot.x - pivotTransformEnd.expected.x,
      pivotTransformEnd.pivot.y - pivotTransformEnd.expected.y,
    ) < 1e-4,
  );
  assert.notDeepEqual(
    pivotTransformStart.vector,
    pivotTransformEnd.vector,
    'animated rotation and scale transform around the custom Pixi pivot',
  );
  const exportedPivotFrame = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.exportFrames(app.project, 1).then(frames => ({ count: frames.length, png: frames[0]?.startsWith('data:image/png;base64,') ?? false })); })()`,
  );
  assert.deepEqual(
    exportedPivotFrame,
    { count: 1, png: true },
    'PNG export renders the custom pivot through the shared scene evaluator',
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  const pivotAfterUndo = state.objects.find((object) => object.kind === 'image');
  assert.equal(pivotAfterUndo.pivotX, pivotObjectBefore.pivotX);
  assert.equal(pivotAfterUndo.pivotY, pivotObjectBefore.pivotY);
  assert.equal(pivotAfterUndo.pivotOffsetX, pivotObjectBefore.pivotOffsetX);
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.ok(Math.abs(state.objects.find((object) => object.kind === 'image').pivotX - 80) < 0.1);

  const pivotBeforeEscape = structuredClone(state.objects.find((object) => object.kind === 'image'));
  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  await setProperty('X (%)', 83);
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  state = await appState();
  assert.deepEqual(
    state.objects.find((object) => object.kind === 'image'),
    pivotBeforeEscape,
    'Escape restores pivot and compensation',
  );

  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  await setProperty('X (%)', 83);
  await setProperty('Y (%)', 27);
  await click('lae-inspector-panel .pivot-controls button');
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.kind === 'image').pivotX,
    83,
    'numeric pivot X is committed',
  );
  assert.equal(
    state.objects.find((object) => object.kind === 'image').pivotY,
    27,
    'numeric pivot Y is committed',
  );

  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  await click('.pivot-properties button.wide');
  state = await appState();
  assert.equal(state.objects.find((object) => object.kind === 'image').pivotX, 50);
  assert.equal(state.objects.find((object) => object.kind === 'image').pivotY, 50);
  await click('lae-inspector-panel .pivot-controls button');
  assert.deepEqual(state.actions, pivotActionsBefore, 'recenter does not rewrite animation data');

  state = await appState();
  const undoDepthBeforeNoopPivot = state.undoDepth;
  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  await click('lae-inspector-panel .pivot-controls button');
  state = await appState();
  assert.equal(state.undoDepth, undoDepthBeforeNoopPivot, 'an unchanged pivot edit creates no history entry');

  const pivotZoomBeforeResize = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).zoom`,
  );
  await page.command('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(150);
  await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).fit()`);
  const pivotZoomAfterResize = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).zoom`,
  );
  assert.notEqual(
    pivotZoomAfterResize,
    pivotZoomBeforeResize,
    'pivot interaction is retested after viewport zoom changes',
  );
  await click('lae-inspector-panel .pivot-controls button');
  await click('.pivot-confirmation .primary');
  await dragPivotToPercent(75, 65);
  state = await appState();
  assert.ok(Math.abs(state.objects.find((object) => object.kind === 'image').pivotX - 75) < 0.1);
  assert.ok(Math.abs(state.objects.find((object) => object.kind === 'image').pivotY - 65) < 0.1);
  await click('lae-inspector-panel .pivot-controls button');

  await click('.topbar button[title="Enregistrer le projet"]');
  let pivotProjectFile;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      try {
        const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
        if (
          saved.objects?.some(
            (object) =>
              object.kind === 'image' &&
              Math.abs(object.pivotX - 75) < 0.1 &&
              Math.abs(object.pivotY - 65) < 0.1,
          )
        ) {
          pivotProjectFile = file;
          break;
        }
      } catch {}
    }
    if (pivotProjectFile) break;
    await delay(50);
  }
  assert.ok(pivotProjectFile, 'saving stores custom pivot and compensation data');
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const pivotProjectChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  const pivotChooser = await pivotProjectChooser;
  await page.command('DOM.setFileInputFiles', {
    backendNodeId: pivotChooser.backendNodeId,
    files: [join(downloads, pivotProjectFile)],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (state.objects.some((object) => object.kind === 'image' && Math.abs(object.pivotX - 75) < 0.1)) break;
    await delay(50);
  }
  const pivotAfterOpen = state.objects.find((object) => object.kind === 'image');
  const savedPivotProject = JSON.parse(await readFile(join(downloads, pivotProjectFile), 'utf8'));
  const savedPivotObject = savedPivotProject.objects.find((object) => object.kind === 'image');
  assert.ok(Math.abs(pivotAfterOpen.pivotX - 75) < 0.1);
  assert.ok(Math.abs(pivotAfterOpen.pivotY - 65) < 0.1);
  assert.equal(pivotAfterOpen.pivotOffsetX, savedPivotObject.pivotOffsetX);
  assert.equal(pivotAfterOpen.pivotOffsetY, savedPivotObject.pivotOffsetY);
  assert.equal(pivotAfterOpen?.pivotLocked, true);
  assert.deepEqual(state.actions, pivotActionsBefore, 'reopening retains all animation keys and settings');

  const shapeButton = '.shape-tool-control > button';
  await click(shapeButton);
  assert.equal(await page.evaluate(`document.querySelector('.shape-tool-menu') !== null`), true);
  const countBeforeShapeMenu = (await appState()).objects.length;
  await click(shapeButton);
  assert.equal(
    (await appState()).objects.length,
    countBeforeShapeMenu,
    'opening the shape menu does not create an object',
  );
  await click(shapeButton);
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  assert.equal(
    await page.evaluate(`document.querySelector('.shape-tool-menu') === null`),
    true,
    'Escape closes an open shape menu',
  );
  await click(shapeButton);
  await clickAtPoint(
    await page.evaluate(
      `(() => { const canvas = document.querySelector('canvas').getBoundingClientRect(); return { x: canvas.left + 3, y: canvas.top + 3 }; })()`,
    ),
  );
  assert.equal(
    await page.evaluate(`document.querySelector('.shape-tool-menu') === null`),
    true,
    'outside click closes the menu',
  );
  await click(shapeButton);
  await delay(50);
  const visibleShapeMenu = await page.evaluate(
    `(() => { const menu = document.querySelector('.shape-tool-menu'); const bounds = menu.getBoundingClientRect(); const commands = [...menu.querySelectorAll('[role="menuitem"]')].map(button => { const rect = button.getBoundingClientRect(); const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2); return { label: button.textContent.trim(), visible: getComputedStyle(button).visibility === 'visible' && rect.width > 0 && rect.height > 0, clickable: hit === button || button.contains(hit), inViewport: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight }; }); return { menuInViewport: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight, commands }; })()`,
  );
  assert.equal(visibleShapeMenu.menuInViewport, true, 'shape menu is positioned within the visible viewport');
  assert.equal(visibleShapeMenu.commands.length, 7);
  assert.ok(
    visibleShapeMenu.commands.every((command) => command.visible && command.clickable && command.inViewport),
    `all menu commands are visibly hit-testable: ${JSON.stringify(visibleShapeMenu)}`,
  );
  await clickAt('.shape-tool-menu button[role="menuitem"]');
  assert.equal(
    (await appState()).objects.length,
    countBeforeShapeMenu,
    'selecting an item only activates its tool',
  );
  assert.equal((await appState()).drawingTool, 'rectangle');

  const compositionPoint = async (x, y) =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); const view = app.renderer.viewOffset; return { x: canvas.left + view.x + ${x} * app.zoom, y: canvas.top + view.y + ${y} * app.zoom }; })()`,
    );
  const moveMouse = async ({ x, y }) => {
    await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await delay(50);
  };
  const frameHash = async () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.extractFrame().then(canvas => { const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data; let hash = 2166136261; for (const byte of data) hash = Math.imul(hash ^ byte, 16777619); return hash >>> 0; }); })()`,
    );
  const beforePreview = await frameHash();
  const rectStart = await compositionPoint(120, 110);
  await clickAtPoint(rectStart);
  await moveMouse(await compositionPoint(330, 260));
  const afterPreview = await frameHash();
  assert.notEqual(
    afterPreview,
    beforePreview,
    'a released mouse movement updates the temporary Pixi preview',
  );
  await clickAtPoint(await compositionPoint(330, 260));
  state = await appState();
  let drawnRectangle = state.objects.at(-1);
  assert.equal(drawnRectangle.kind, 'rect');
  assert.ok(Math.abs(drawnRectangle.width - 210) < 0.01);
  assert.ok(Math.abs(drawnRectangle.height - 150) < 0.01);
  assert.equal(state.drawingTool, 'rectangle', 'tool stays active after a completed shape');
  assert.equal(drawnRectangle.pivotX, 50);
  assert.equal(drawnRectangle.pivotY, 50);
  assert.equal(drawnRectangle.fillEnabled, true);

  const fillCheckbox = await page.evaluate(
    `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.trim() === 'Remplissage'); return label?.querySelector('input[type="checkbox"]')?.checked; })()`,
  );
  assert.equal(fillCheckbox, true);
  await page.evaluate(
    `(() => { const input = document.querySelector('.vector-style input[type="color"]'); input.value = '#3456ab'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  assert.equal(
    (await appState()).objects.at(-1).fillColor,
    '#3456ab',
    'fill color picker updates the vector object',
  );
  await page.evaluate(
    `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.trim() === 'Remplissage'); const input = label.querySelector('input'); input.click(); })()`,
  );
  state = await appState();
  drawnRectangle = state.objects.at(-1);
  assert.equal(
    drawnRectangle.fillEnabled,
    false,
    'inspector fill toggle updates the scene object immediately',
  );
  await page.evaluate(
    `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.trim() === 'Contour'); label.querySelector('input').click(); })()`,
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('[aria-label="Code hexadécimal du contour"]'); input.value = '#12abef'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await page.evaluate(
    `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.includes('Épaisseur')); const input = label.querySelector('input'); input.value = '7'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); const style = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.includes('Style du contour')).querySelector('select'); style.value = 'dotted'; style.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  drawnRectangle = state.objects.at(-1);
  assert.equal(drawnRectangle.strokeEnabled, true);
  assert.equal(drawnRectangle.strokeColor, '#12abef');
  assert.equal(drawnRectangle.strokeWidth, 7);
  assert.equal(drawnRectangle.strokeStyle, 'dotted');
  const styleFrameHash = await frameHash();
  assert.notEqual(styleFrameHash, afterPreview, 'inspector style changes reach the rendered Pixi scene');

  await clickAtPoint(await compositionPoint(360, 350));
  await clickAtPoint({ ...(await compositionPoint(420, 375)), shift: true });
  state = await appState();
  const drawnSquare = state.objects.at(-1);
  assert.equal(drawnSquare.kind, 'rect');
  assert.ok(
    Math.abs(drawnSquare.width - drawnSquare.height) < 0.01,
    'Shift constrains a rectangle to a square',
  );

  const createByClicks = async (label, points) => {
    await click(shapeButton);
    await delay(50);
    const index = await page.evaluate(
      `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes(${JSON.stringify(label)})))`,
    );
    assert.ok(index >= 0, `shape menu exposes ${label}`);
    await clickAt(`.shape-tool-menu button:nth-child(${index + 1})`);
    for (const point of points) {
      await clickAtPoint({ ...(await compositionPoint(point[0], point[1])), shift: Boolean(point[2]) });
    }
    return (await appState()).objects.at(-1);
  };
  const drawnEllipse = await createByClicks('Ellipse', [
    [420, 100],
    [560, 220, true],
  ]);
  assert.equal(drawnEllipse.kind, 'circle');
  assert.ok(
    Math.abs(drawnEllipse.width - drawnEllipse.height) < 0.01,
    'Shift constrains an ellipse to a circle',
  );
  const drawnTriangle = await createByClicks('Triangle', [
    [600, 100],
    [730, 120],
    [650, 260],
  ]);
  assert.equal(drawnTriangle.kind, 'triangle');
  assert.equal(drawnTriangle.geometryPoints.length, 3);
  const drawnLine = await createByClicks('Ligne libre', [
    [750, 100],
    [890, 200],
  ]);
  assert.equal(drawnLine.kind, 'line');
  const drawnHorizontal = await createByClicks('Ligne horizontale', [
    [750, 280],
    [890, 330],
  ]);
  assert.equal(drawnHorizontal.height, 0, 'horizontal line retains its zero geometric height');
  const drawnVertical = await createByClicks('Ligne verticale', [
    [920, 100],
    [960, 220],
  ]);
  assert.equal(drawnVertical.width, 0, 'vertical line retains its zero geometric width');
  const drawnArrow = await createByClicks('Flèche', [
    [920, 280],
    [1050, 360],
  ]);
  assert.equal(drawnArrow.kind, 'arrow');
  assert.equal(drawnArrow.strokeEnabled, true);

  await click('.topbar button[title="Mode sélection"]');
  assert.equal((await appState()).drawingTool, null, 'selection command exits drawing mode');
  const lineMidpoint = await compositionPoint(820, 150);
  await clickAtPoint(lineMidpoint);
  assert.equal(
    (await appState()).selectedId,
    drawnLine.id,
    'thin vector lines remain selectable by their rendered path',
  );

  const countAfterShapes = (await appState()).objects.length;
  await click(shapeButton);
  await delay(50);
  await clickAt('.shape-tool-menu button:nth-child(4)');
  await clickAtPoint(await compositionPoint(140, 400));
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  state = await appState();
  assert.equal(
    state.objects.length,
    countAfterShapes,
    'Escape discards pending geometry without adding an object',
  );
  assert.equal(
    state.drawingTool,
    'free-line',
    'first Escape cancels construction but leaves the tool active',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  assert.equal((await appState()).drawingTool, null, 'second Escape exits drawing mode');

  await click(shapeButton);
  await delay(50);
  await clickAt('.shape-tool-menu button:nth-child(1)');
  await clickAtPoint(await compositionPoint(1200, 100));
  await clickAtPoint(await compositionPoint(1330, 220));
  const undoShapeId = (await appState()).objects.at(-1).id;
  const countBeforeShapeUndo = (await appState()).objects.length;
  await click('.topbar button[title="Annuler"]');
  assert.equal(
    (await appState()).objects.length,
    countBeforeShapeUndo - 1,
    'one Undo removes one completed shape',
  );
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.equal(state.objects.length, countBeforeShapeUndo, 'Redo restores the completed shape');
  await click('.topbar button[title="Mode sélection"]');
  await clickAtPoint(await compositionPoint(1265, 160));
  assert.equal((await appState()).selectedId, undoShapeId, 'the restored vector is selected from the canvas');
  await setSelect('[aria-label="Type de la nouvelle animation"]', 'rotate');
  await click('.anim-title button');
  state = await appState();
  assert.ok(
    state.actions.some((action) => action.target === state.selectedId && action.kind === 'rotate'),
    'new vector shapes accept animation actions',
  );

  await click('.topbar button[title="Enregistrer le projet"]');
  let vectorProjectFile;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
      if (
        saved.objects?.some((object) => object.kind === 'arrow') &&
        saved.objects?.some((object) => object.kind === 'triangle')
      ) {
        vectorProjectFile = file;
        break;
      }
    }
    if (vectorProjectFile) break;
    await delay(50);
  }
  assert.ok(vectorProjectFile, 'vector project data is saved as JSON');
  const vectorProject = JSON.parse(await readFile(join(downloads, vectorProjectFile), 'utf8'));
  assert.ok(
    vectorProject.objects.some((object) => object.kind === 'line' && object.width > 0 && object.height === 0),
  );
  assert.ok(
    vectorProject.objects.some((object) => object.kind === 'line' && object.width === 0 && object.height > 0),
  );
  assert.ok(
    vectorProject.objects.some((object) => object.kind === 'triangle' && object.geometryPoints.length === 3),
  );
  const vectorObjectWithStyle = vectorProject.objects.find(
    (object) => object.kind === 'rect' && object.strokeColor === '#12abef',
  );
  assert.ok(vectorObjectWithStyle, 'vector appearance persists with its geometry');
  const vectorProjectChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  const vectorChooser = await vectorProjectChooser;
  await page.command('DOM.setFileInputFiles', {
    backendNodeId: vectorChooser.backendNodeId,
    files: [join(downloads, vectorProjectFile)],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (!state.dirty && state.objects.length === vectorProject.objects.length) break;
    await delay(50);
  }
  assert.ok(state.objects.some((object) => object.kind === 'arrow'));
  assert.ok(state.objects.some((object) => object.kind === 'triangle'));
  assert.deepEqual(
    state.actions,
    vectorProject.actions,
    'reopening retains vector animations and other project actions',
  );

  console.log(
    'E2E passed: timeline, rotation and pivot regressions; vector tools, preview, styles, all seven shapes, thin-line selection, Escape, undo/redo, animation and persistence.',
  );
} finally {
  if (browser) {
    browser.kill('SIGTERM');
    await new Promise((resolve) => browser.once('exit', resolve));
  }
  app.kill('SIGTERM');
  await new Promise((resolve) => app.once('exit', resolve));
  await rm(profile, { recursive: true, force: true });
}

async function waitForApp(page) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if (await page.evaluate(`Boolean(window.ng?.getComponent(document.querySelector('lae-root')))`)) return;
    } catch {}
    await delay(100);
  }
  throw new Error('Angular app did not become ready.');
}
