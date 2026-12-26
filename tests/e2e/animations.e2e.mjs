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
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for DevTools command ${method}.`));
      }, 15000);
      this.pending.set(id, {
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
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, actions: app.project.actions, time: app.time, message: app.animationMessage, objects: app.project.objects, dirty: app.dirty, evaluated: app.evaluatedSelected, selectedId: app.selectedId, selectedActionId: app.selectedActionId, selectedKeyframeId: app.selectedKeyframeId, desktop: !!window.lae }; })()`,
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
  const clickAtPoint = async ({ x, y }) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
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

  console.log(
    'E2E passed: duration input/propagation/limits/history/persistence; timeline rows/locks and deletion contexts; continuous rotation wraps, reversals, multiple turns and persistence.',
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
