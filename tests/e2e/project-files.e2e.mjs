import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'undici';

class DevToolsPage {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.waiters = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      const waiters = this.waiters.get(message.method) ?? [];
      for (let index = 0; index < waiters.length; index += 1) {
        if (!waiters[index](message.params)) continue;
        waiters.splice(index, 1);
        break;
      }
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
      this.pending.set(id, {
        method: method === 'Runtime.evaluate' ? `${method} ${params.expression?.slice(0, 100)}` : method,
        resolve,
        reject,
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

  waitForEvent(method, matches = () => true) {
    return new Promise((resolve) => {
      const waiters = this.waiters.get(method) ?? [];
      waiters.push((params) => {
        if (!matches(params)) return false;
        resolve(params);
        return true;
      });
      this.waiters.set(method, waiters);
    });
  }
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const chromium = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const profile = await mkdtemp(join(tmpdir(), 'lae-project-files-'));
const downloads = join(profile, 'downloads');
const appPort = await unusedPort();
const debugPort = await unusedPort();
const app = spawn(
  process.execPath,
  ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
  { cwd: root, stdio: 'ignore' },
);
await mkdir(downloads);
let browser;
let page;

try {
  await waitFor(`http://127.0.0.1:${appPort}`, app);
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
  const targets = await (await waitFor(`http://127.0.0.1:${debugPort}/json/list`, browser)).json();
  const target = targets.find((item) => item.type === 'page');
  assert.ok(target?.webSocketDebuggerUrl, 'Chromium exposes a page for project file tests');
  page = await DevToolsPage.connect(target.webSocketDebuggerUrl);
  await page.command('Page.enable');
  await page.command('Runtime.enable');
  await page.command('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloads,
    eventsEnabled: true,
  });
  await page.command('Page.addScriptToEvaluateOnNewDocument', {
    source:
      "localStorage.setItem('lae.languagePreference', 'en'); localStorage.setItem('lae.tutorialWelcomeEnabled', 'false'); localStorage.setItem('lae.loadShowcaseAtStartup', 'false')",
  });
  await page.command('Page.navigate', { url: `http://127.0.0.1:${appPort}` });
  await waitForPage(
    page,
    "(() => { const app = window.ng?.getComponent(document.querySelector('lae-root')); return Boolean(app && app.renderer.backend !== 'unavailable'); })()",
  );

  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    const files = new Map();
    const handles = ['Systeme-solaire.json', 'Systeme-solaire-v2.json'].map((name) => ({
      name,
      getFile: async () => {
        const content = files.get(name) ?? '';
        return { text: async () => content, arrayBuffer: async () => new TextEncoder().encode(content).buffer };
      },
      createWritable: async () => {
        let nextText = '';
        return {
          write: async (blob) => {
            nextText = await blob.text();
            if (window.__projectFileTest.delayNextWrite) {
              window.__projectFileTest.delayNextWrite = false;
              window.__projectFileTest.writeStarted = true;
              await new Promise((resolve) => { window.__projectFileTest.releaseWrite = resolve; });
            }
          },
          close: async () => { files.set(name, nextText); },
          abort: async () => {},
        };
      },
    }));
    window.__projectFileTest = { files, handles, pickerCalls: [], nextHandle: 0 };
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async (options) => {
        window.__projectFileTest.pickerCalls.push(options.suggestedName);
        const handle = handles[window.__projectFileTest.nextHandle++];
        if (!handle) throw new DOMException('No test handle remains.', 'AbortError');
        return handle;
      },
    });
    Object.defineProperty(window, 'showOpenFilePicker', {
      configurable: true,
      value: async () => [handles[1]],
    });
    app.project.name = 'Systeme-solaire';
    app.changed();
  })()`);

  assert.equal(
    await page.evaluate(
      `(() => { const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }); document.dispatchEvent(event); return event.defaultPrevented; })()`,
    ),
    true,
    'Ctrl+S starts the first Save action',
  );
  await waitForPage(
    page,
    "window.__projectFileTest.files.has('Systeme-solaire.json') && !window.ng.getComponent(document.querySelector('lae-root')).dirty",
  );
  assert.deepEqual(await page.evaluate('window.__projectFileTest.pickerCalls'), ['Systeme-solaire.json']);
  const firstVersion = await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire.json")');
  assert.equal(JSON.parse(firstVersion).name, 'Systeme-solaire');

  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.project.name = 'Systeme-solaire modifié'; app.changed(); })()`,
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).save()"),
    true,
  );
  assert.equal(
    await page.evaluate('window.__projectFileTest.pickerCalls.length'),
    1,
    'Save reuses the authorized file handle without opening another picker',
  );
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire.json")')).name,
    'Systeme-solaire modifié',
  );

  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    app.project.name = 'Snapshot pendant la sauvegarde';
    app.changed();
    window.__projectFileTest.delayNextWrite = true;
    window.__pendingProjectSave = app.save();
  })()`);
  await waitForPage(page, 'window.__projectFileTest.writeStarted === true');
  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    app.project.name = 'Modifié pendant la sauvegarde';
    app.changed();
    window.__projectFileTest.releaseWrite();
  })()`);
  assert.equal(await page.evaluate('window.__pendingProjectSave'), true);
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire.json")')).name,
    'Snapshot pendant la sauvegarde',
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).dirty"),
    true,
    'edits made during an asynchronous save remain marked as unsaved',
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).save()"),
    true,
  );
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire.json")')).name,
    'Modifié pendant la sauvegarde',
  );

  assert.equal(
    await page.evaluate(
      `(() => { const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }); document.dispatchEvent(event); return event.defaultPrevented; })()`,
    ),
    true,
    'Ctrl+Shift+S starts Save As',
  );
  await waitForPage(page, "window.__projectFileTest.files.has('Systeme-solaire-v2.json')");
  assert.deepEqual(
    await page.evaluate('window.__projectFileTest.pickerCalls'),
    ['Systeme-solaire.json', 'Systeme-solaire.json'],
    'Save As always requests a new destination with a useful current filename',
  );
  const secondVersion = await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire-v2.json")');
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.project.name = 'Version deux modifiée'; app.changed(); })()`,
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).save()"),
    true,
  );
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire.json")')).name,
    'Modifié pendant la sauvegarde',
    'saving the second destination does not touch the first file',
  );
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire-v2.json")')).name,
    'Version deux modifiée',
  );
  assert.equal(JSON.parse(secondVersion).name, 'Modifié pendant la sauvegarde');

  const beforeCancel = await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    window.__projectFileTest.cancelNext = true;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => { throw new DOMException('User canceled.', 'AbortError'); } });
    return { destination: app.projectFileDestination.handle.name, json: window.__projectFileTest.files.get('Systeme-solaire-v2.json') };
  })()`);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).saveAs()"),
    false,
  );
  assert.deepEqual(
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { dirty: app.dirty, destination: app.projectFileDestination.handle.name, json: window.__projectFileTest.files.get('Systeme-solaire-v2.json') }; })()`,
    ),
    { dirty: false, destination: beforeCancel.destination, json: beforeCancel.json },
    'canceling Save As preserves the current destination, file, and clean state',
  );

  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    app.project.name = 'Permission denied';
    app.changed();
    const handle = app.projectFileDestination.handle;
    handle.createWritable = async () => { throw new DOMException('Denied.', 'NotAllowedError'); };
  })()`);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).save()"),
    false,
  );
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).projectFileFeedback"),
    'project.savePermissionDenied',
  );
  assert.equal(await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).dirty"), true);

  await page.evaluate(
    `void Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })`,
  );
  const downloadStarted = page.waitForEvent('Browser.downloadWillBegin');
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).saveAs()"),
    false,
  );
  const started = await downloadStarted;
  const completed = await page.waitForEvent(
    'Browser.downloadProgress',
    (event) => event.guid === started.guid && (event.state === 'completed' || event.state === 'canceled'),
  );
  assert.equal(completed.state, 'completed', 'the unsupported-picker fallback finishes a browser download');
  const savedDownload = join(downloads, started.suggestedFilename);
  assert.ok((await readFile(savedDownload)).length > 0);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).projectFileFeedback"),
    'project.downloadRequested',
  );
  assert.equal(await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).dirty"), true);

  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    const externallyChanged = JSON.stringify({ version: 4, name: 'External edit' });
    window.__projectFileTest.files.set('Systeme-solaire-v2.json', externallyChanged);
    app.project.name = 'Edit after conflict';
    app.changed();
  })()`);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).save()"),
    false,
    'the browser detects and refuses an external file change',
  );
  assert.equal(
    JSON.parse(await page.evaluate('window.__projectFileTest.files.get("Systeme-solaire-v2.json")')).name,
    'External edit',
  );
  assert.equal(await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).dirty"), true);

  console.log(
    'E2E project files passed: keyboard shortcuts, picker and handle reuse, Save As, project isolation, asynchronous edits, cancellation, permission and external-change failures, and browser download status.',
  );
} finally {
  if (page) page.socket.close();
  for (const child of [browser, app]) {
    if (child && child.exitCode === null) child.kill('SIGTERM');
  }
  await Promise.all(
    [browser, app]
      .filter(Boolean)
      .map((child) => (child.exitCode !== null ? Promise.resolve() : onceExit(child))),
  );
  await rm(profile, { recursive: true, force: true });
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
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

async function waitForPage(page, expression) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await page.evaluate(expression).catch(() => false)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for editor expression: ${expression}`);
}

async function onceExit(child) {
  await new Promise((resolve) => child.once('exit', resolve));
}
