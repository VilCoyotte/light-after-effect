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
    this.eventHistory = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) {
        const history = this.eventHistory.get(message.method) ?? [];
        history.push(message.params);
        if (history.length > 20) history.shift();
        this.eventHistory.set(message.method, history);
        const waiters = this.eventWaiters.get(message.method);
        if (waiters) {
          for (let index = 0; index < waiters.length; index += 1) {
            if (waiters[index](message.params)) {
              waiters.splice(index, 1);
              break;
            }
          }
        }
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
        const context = this.pending.get(id)?.context;
        this.pending.delete(id);
        reject(
          new Error(`Timed out waiting for DevTools command ${method}${context ? `: ${context}` : ''}.`),
        );
      }, 60000);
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

  waitForEvent(method, matches = () => true) {
    const previous = this.eventHistory.get(method)?.find(matches);
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const waiters = this.eventWaiters.get(method) ?? [];
      const timeout = setTimeout(() => {
        const index = waiters.indexOf(onEvent);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for DevTools event ${method}.`));
      }, 15000);
      const onEvent = (params) => {
        if (!matches(params)) return false;
        clearTimeout(timeout);
        resolve(params);
        return true;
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }
}

async function captureViewportPixels(page) {
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  const png = Buffer.from(screenshot.data, 'base64');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const child = spawn(
    'ffmpeg',
    ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const chunks = [];
  let stderr = '';
  child.stdout.on('data', (chunk) => chunks.push(chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`Unable to decode Chromium screenshot: ${stderr}`)),
    );
  });
  child.stdin.end(png);
  await closed;
  const pixels = Buffer.concat(chunks);
  assert.equal(pixels.length, width * height * 4, 'Chromium screenshot decodes to a full RGBA viewport');
  return { width, height, pixels };
}

const serverPort = await unusedPort();
const debugPort = await unusedPort();
const profile = await mkdtemp(join(tmpdir(), 'lae-e2e-'));
const downloads = join(profile, 'downloads');
await mkdir(downloads);
const app = spawn(
  process.execPath,
  ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(serverPort)],
  {
    cwd: root,
    stdio: 'ignore',
  },
);
let browser;
try {
  await waitFor(`http://127.0.0.1:${serverPort}`, app);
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
  const pages = await (await waitFor(`http://127.0.0.1:${debugPort}/json/list`, browser)).json();
  const pageInfo = pages.find((item) => item.type === 'page');
  assert.ok(pageInfo?.webSocketDebuggerUrl, 'Chromium exposes a page for automation');
  const page = await DevToolsPage.connect(pageInfo.webSocketDebuggerUrl);
  await page.command('Page.enable');
  await page.command('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloads,
    eventsEnabled: true,
  });
  await page.command('Runtime.enable');
  await page.command('Page.addScriptToEvaluateOnNewDocument', {
    source:
      "localStorage.setItem('lae.languagePreference', 'fr'); Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });",
  });
  await page.command('Page.navigate', { url: `http://127.0.0.1:${serverPort}` });
  await waitForApp(page);

  const click = async (selector) =>
    page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.click(); return true; })()`,
    );
  const setFileInputFiles = async (selector, files) => {
    const documentNode = await page.command('DOM.getDocument');
    const input = await page.command('DOM.querySelector', {
      nodeId: documentNode.root.nodeId,
      selector,
    });
    assert.ok(input.nodeId, `File input ${selector} is present in the current document`);
    await page.command('DOM.setFileInputFiles', { nodeId: input.nodeId, files });
  };
  const setSelect = async (selector, value) =>
    page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
    );
  const mouseClick = async (selector) => {
    const bounds = await page.evaluate(
      `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing ${selector}'); const rect = element.getBoundingClientRect(); const x = rect.left + rect.width / 2; const y = rect.top + rect.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, width: rect.width, height: rect.height, hit: hit?.outerHTML.slice(0, 120), target: element.contains(hit) }; })()`,
    );
    assert.ok(
      bounds.width > 0 && bounds.height > 0 && bounds.target,
      `click target ${selector} receives pointer events: ${JSON.stringify(bounds)}`,
    );
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: bounds.x,
      y: bounds.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: bounds.x,
      y: bounds.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  };
  const mouseClickAt = async ({ x, y }) => {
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

  const waitForEditorState = async (expression, message) => {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        ready = await page.evaluate(expression);
      } catch {
        ready = false;
      }
      if (ready) break;
      await delay(50);
    }
    assert.equal(ready, true, message);
  };
  const openHelpMenuItem = async (selector) => {
    const visible = await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (!visible) await mouseClick('[data-menu-button="help"]');
    await waitForEditorState(
      `window.ng.getComponent(document.querySelector('lae-root')).openMenu === 'help' && Boolean(document.querySelector(${JSON.stringify(selector)}))`,
      `Help displays ${selector}`,
    );
  };
  await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    app.mcpAccessEnabled = true;
    app.mcpAccessToken = 'mcp-token-test-value-12345678901234567890';
    app.mcpTokenVisible = false;
    app.mcpCopyFeedback = '';
    app.changeDetector.detectChanges();
  })()`);
  await openHelpMenuItem('.mcp-preferences [data-mcp-token-field]');
  assert.deepEqual(
    await page.evaluate(
      `(() => { const input = document.querySelector('[data-mcp-token-field]'); return { type: input.type, value: input.value }; })()`,
    ),
    { type: 'password', value: 'mcp-token-test-value-12345678901234567890' },
    'the MCP token starts masked in Help preferences',
  );
  await page.evaluate(`(() => {
    window.__mcpClipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value) => window.__mcpClipboardWrites.push(value) } });
  })()`);
  await click('.mcp-token-actions > button:last-child');
  await waitForEditorState(
    `window.__mcpClipboardWrites?.length === 1 && document.querySelector('.mcp-copy-feedback')?.textContent.includes('copié')`,
    'copy works while the token is hidden and confirms success',
  );
  assert.equal(
    await page.evaluate(`window.__mcpClipboardWrites[0]`),
    'mcp-token-test-value-12345678901234567890',
    'the clipboard receives the original token without revealing it',
  );
  await click('.mcp-token-visibility');
  assert.equal(await page.evaluate(`document.querySelector('[data-mcp-token-field]').type`), 'text');
  assert.equal(
    await page.evaluate(
      `(() => { const field = document.querySelector('[data-mcp-token-field]'); field.focus(); const event = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }); field.dispatchEvent(event); return event.defaultPrevented; })()`,
    ),
    false,
    'the global Ctrl+C handler does not intercept copy while the token field has focus',
  );
  await page.evaluate(`(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('clipboard unavailable'); } } });
    document.execCommand = () => true;
  })()`);
  await click('.mcp-token-actions > button:last-child');
  await waitForEditorState(
    `document.querySelector('.mcp-copy-feedback')?.textContent.includes('copié')`,
    'the compatibility copy fallback confirms success',
  );
  await page.evaluate(`document.execCommand = () => false`);
  await click('.mcp-token-actions > button:last-child');
  await waitForEditorState(
    `document.querySelector('.mcp-copy-feedback')?.textContent.includes('Impossible de copier')`,
    'copy failure displays an explicit manual-copy instruction',
  );
  const reloadEditor = async () => {
    const loaded = page.waitForEvent('Page.loadEventFired');
    await page.command('Page.reload');
    await loaded;
    await waitForApp(page);
  };
  const projectSnapshot = () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return JSON.stringify({ project: app.project, selection: app.selectedObjectIds, selectedAction: app.selectedActionId, selectedKeyframe: app.selectedKeyframeId, time: app.time, dirty: app.dirty, undo: app.undoHistory, redo: app.redoHistory }); })()`,
    );
  const visitGuidedTour = async (startFromHelp) => {
    const before = await projectSnapshot();
    if (startFromHelp) {
      await openHelpMenuItem('[data-help-action="tutorial"]');
      await mouseClick('[data-help-action="tutorial"]');
    } else {
      await mouseClick('[data-startup-action="tour"]');
    }
    const initial = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const next = document.querySelector('[data-tutorial-action="next"]'); const focus = document.querySelector('.tutorial-focus'); return { active: app.tutorial.active(), steps: app.tutorial.stepCount, target: focus?.getBoundingClientRect().width ?? 0, nextVisible: Boolean(next && next.getBoundingClientRect().width > 0 && !next.disabled) }; })()`,
    );
    assert.equal(initial.active, true, 'the guided tour starts without changing the current project');
    assert.equal(initial.steps, 24, 'the tour keeps two explanatory steps in each of twelve chapters');
    assert.ok(initial.target > 0, 'the first tour step highlights its interface target');
    assert.equal(initial.nextVisible, true, 'Next is available on the first step');
    await mouseClick('[data-tutorial-action="next"]');
    await waitForEditorState(
      `window.ng.getComponent(document.querySelector('lae-root')).tutorial.currentIndex() === 1 && document.querySelector('[data-tutorial-action="previous"]')?.disabled === false`,
      'Next advances from the first tour step',
    );
    await mouseClick('[data-tutorial-action="previous"]');
    await waitForEditorState(
      `window.ng.getComponent(document.querySelector('lae-root')).tutorial.currentIndex() === 0`,
      'Previous returns to the first tour step',
    );
    await delay(150);
    assert.equal(
      await page.evaluate(
        `window.ng.getComponent(document.querySelector('lae-root')).tutorial.currentIndex()`,
      ),
      0,
      'Previous returns to the first explanatory step',
    );
    for (let index = 1; index < initial.steps; index += 1) {
      await mouseClick('[data-tutorial-action="next"]');
      await waitForEditorState(
        `window.ng.getComponent(document.querySelector('lae-root')).tutorial.currentIndex() === ${index} && document.querySelector('.step-meta')?.innerText.includes('${index + 1} / ${initial.steps}')`,
        `Next advances to tour step ${index + 1}`,
      );
      await delay(100);
      const step = await page.evaluate(
        `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const next = document.querySelector('[data-tutorial-action="next"]'); const focus = document.querySelector('.tutorial-focus'); return { index: app.tutorial.currentIndex(), target: focus?.getBoundingClientRect().width ?? 0, nextVisible: Boolean(next && next.getBoundingClientRect().width > 0 && !next.disabled) }; })()`,
      );
      assert.equal(step.index, index, `Next freely opens tour step ${index + 1}`);
      assert.ok(step.target > 0, `tour step ${index + 1} highlights an interface area`);
      assert.equal(step.nextVisible, true, `Next remains available on tour step ${index + 1}`);
    }
    await mouseClick('[data-tutorial-action="next"]');
    await waitForEditorState(
      `window.ng.getComponent(document.querySelector('lae-root')).tutorial.conclusion()`,
      'the tour conclusion becomes active after Next on the final step',
    );
    await delay(100);
    const conclusionUi = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const card = document.querySelector('.conclusion-card'); const finish = document.querySelector('[data-tutorial-action="finish"]'); return { active: app.tutorial.active(), conclusion: app.tutorial.conclusion(), card: Boolean(card), cardWidth: card?.getBoundingClientRect().width ?? 0, finish: Boolean(finish), step: app.tutorial.currentIndex() }; })()`,
    );
    assert.equal(
      conclusionUi.card,
      true,
      `Next opens the tour conclusion after the final step: ${JSON.stringify(conclusionUi)}`,
    );
    assert.equal(
      await projectSnapshot(),
      before,
      'a complete tour does not change project data, selection, time or history',
    );
    await mouseClick('[data-tutorial-action="finish"]');
    assert.equal(
      await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).tutorial.active()`),
      false,
      'Finish closes the guided tour',
    );
    await delay(150);
  };

  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.i18n.language() === 'fr' && app.project.name === 'Nouveau projet' && app.tutorial.welcomeOpen(); })()`,
    'the startup screen appears on first use',
  );
  const welcome = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const card = document.querySelector('.welcome-card'); const illustration = document.querySelector('.welcome-preview').getBoundingClientRect(); const actions = [...document.querySelectorAll('[data-startup-action]')]; return { open: app.tutorial.welcomeOpen(), name: app.project.name, size: [app.project.width, app.project.height], duration: app.project.duration, count: app.project.objects.length, animations: app.project.actions.length, loadShowcase: app.loadShowcaseAtStartup, startupPreference: app.tutorial.welcomeEnabled(), cardOverflow: card.scrollWidth > card.clientWidth, illustrationVisible: illustration.width > 0 && illustration.height > 0, actions: actions.map(item => ({ id: item.dataset.startupAction, label: item.innerText.trim(), width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height, visible: item.getBoundingClientRect().width > 0 })) }; })()`,
  );
  assert.equal(welcome.open, true, 'the startup screen appears by default');
  assert.deepEqual(welcome.size, [1920, 1080]);
  assert.equal(welcome.duration, 10, 'the blank project retains the standard composition duration');
  assert.equal(welcome.count, 0, 'startup is blank by default');
  assert.equal(welcome.animations, 0, 'the blank startup project has no animations');
  assert.equal(welcome.loadShowcase, false, 'the example startup preference defaults to off');
  assert.equal(welcome.startupPreference, true, 'the startup screen preference defaults to on');
  assert.equal(welcome.cardOverflow, false, 'the startup screen fits its available width');
  assert.equal(welcome.illustrationVisible, true, 'the existing startup illustration remains visible');
  assert.deepEqual(
    welcome.actions.map((action) => action.id),
    ['new-project', 'open-project', 'example', 'tour'],
  );
  assert.ok(
    welcome.actions.every(
      (action) => action.visible && action.label && action.width > 0 && action.height > 0,
    ),
  );
  assert.deepEqual(
    await page.evaluate(`Boolean(document.querySelector('[data-tutorial-action="welcome-later"]'))`),
    false,
    'the obsolete Later command is not rendered',
  );

  await visitGuidedTour(false);
  await openHelpMenuItem('[data-help-action="demo"]');
  await mouseClick('[data-help-action="demo"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.length >= 50`,
    'Help manually opens the example project from a blank project',
  );
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).loadShowcaseAtStartup`),
    false,
    'manually opening the example does not change its startup preference',
  );
  await visitGuidedTour(true);

  await mouseClick('.topbar .toolbar button[title="Nouveau projet"]');
  const textButton = await page.evaluate(
    `(() => { const button = [...document.querySelectorAll('.topbar .toolbar button')].find(item => item.textContent.includes('Texte')); const rect = button.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await mouseClickAt(textButton);
  const unsavedBeforeExample = await projectSnapshot();
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).dirty`),
    true,
    'a real toolbar edit creates unsaved project changes',
  );
  await page.evaluate(
    `window.__exampleConfirmCount = 0; window.confirm = () => { window.__exampleConfirmCount += 1; return false; }`,
  );
  await openHelpMenuItem('[data-help-action="demo"]');
  await mouseClick('[data-help-action="demo"]');
  assert.equal(
    await page.evaluate('window.__exampleConfirmCount'),
    1,
    'opening the example asks before discarding edits',
  );
  assert.equal(
    await projectSnapshot(),
    unsavedBeforeExample,
    'declining the prompt preserves the unsaved project',
  );
  await page.evaluate(`window.confirm = () => { window.__exampleConfirmCount += 1; return true; }`);
  await click('[data-help-menu-button]');
  await waitForEditorState(
    `Boolean(document.querySelector('[data-help-action="demo"]'))`,
    'Help renders the example command before confirming the project switch',
  );
  await click('[data-help-action="demo"]');
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length >= 50 && !app.dirty; })()`,
    'confirming the example load opens the example and clears the previous edit',
  );
  assert.equal(await page.evaluate('window.__exampleConfirmCount'), 2);

  await reloadEditor();
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the enabled startup screen returns after reload',
  );
  await mouseClick('[data-tutorial-action="dont-show-startup"]');
  await mouseClick('[data-startup-action="new-project"]');
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return !app.tutorial.welcomeOpen() && app.project.objects.length === 0; })()`,
    'Create a new project closes the startup screen and opens a blank project',
  );
  assert.equal(
    await page.evaluate(`localStorage.getItem('lae.tutorialWelcomeEnabled')`),
    'false',
    'the startup screen preference is saved when requested from the screen',
  );
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return !app.tutorial.welcomeOpen() && app.project.objects.length === 0; })()`,
    'the disabled startup screen leaves a blank project ready to edit',
  );
  await openHelpMenuItem('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="startup-screen"]');
  assert.equal(await page.evaluate(`localStorage.getItem('lae.tutorialWelcomeEnabled')`), 'true');
  await reloadEditor();
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the startup screen can be re-enabled from Help preferences',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); window.__startupOriginalOpenProject = app.projectFiles.openProject.bind(app.projectFiles); window.__startupOpenResult = null; app.projectFiles.openProject = async () => { window.__startupOpenResult = 'cancelled'; return null; }; })()`,
  );
  await mouseClick('[data-startup-action="open-project"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen() && window.__startupOpenResult === 'cancelled'`,
    'cancelling the file picker leaves the startup screen available',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.projectFiles.openProject = window.__startupOriginalOpenProject; })()`,
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); window.__startupOpenResult = null; app.projectFiles.openProject = async () => { window.__startupOpenResult = 'error'; throw new Error('test open error'); }; window.__startupOpenAlertCount = 0; window.__startupOriginalAlert = window.alert; window.alert = () => { window.__startupOpenAlertCount += 1; }; })()`,
  );
  await mouseClick('[data-startup-action="open-project"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen() && window.__startupOpenResult === 'error' && window.__startupOpenAlertCount === 1`,
    'an opening error is reported without closing the startup screen',
  );
  await page.evaluate('window.alert = window.__startupOriginalAlert');

  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.projectFiles.openProject = async () => { window.__startupOpenResult = 'success'; return { project: { ...app.project, name: 'Opened from startup screen' }, destination: null, suggestedFileName: 'Opened from startup screen.json' }; }; })()`,
  );
  await mouseClick('[data-startup-action="open-project"]');
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return window.__startupOpenResult === 'success' && app.project.name === 'Opened from startup screen' && !app.tutorial.welcomeOpen(); })()`,
    'a successfully opened project closes the startup screen',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.projectFiles.openProject = window.__startupOriginalOpenProject; })()`,
  );

  await reloadEditor();
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the startup screen remains enabled after opening a project',
  );
  await mouseClick('[data-startup-action="example"]');
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length >= 50 && !app.tutorial.welcomeOpen() && !app.tutorial.active(); })()`,
    'the example action loads the example without launching the guided tour',
  );

  const startupPreferences = async () =>
    page.evaluate(
      `(() => ({ welcome: localStorage.getItem('lae.tutorialWelcomeEnabled'), showcase: localStorage.getItem('lae.loadShowcaseAtStartup') }))()`,
    );
  await openHelpMenuItem('[data-startup-preference="showcase"]');
  await mouseClick('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="showcase"]');
  assert.deepEqual(await startupPreferences(), { welcome: 'false', showcase: 'true' });
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length >= 50 && !app.tutorial.welcomeOpen(); })()`,
    'the example preference loads the example while the disabled startup screen stays hidden',
  );
  await openHelpMenuItem('[data-startup-preference="showcase"]');
  await mouseClick('[data-startup-preference="showcase"]');
  assert.deepEqual(await startupPreferences(), { welcome: 'false', showcase: 'false' });
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.i18n.language() === 'fr' && app.project.name === 'Nouveau projet' && app.project.objects.length === 0 && !app.tutorial.welcomeOpen(); })()`,
    'disabling the example preference restores blank startup independently of the hidden startup screen',
  );
  await openHelpMenuItem('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="startup-screen"]');
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length === 0 && app.tutorial.welcomeOpen(); })()`,
    'enabling the startup screen does not load the example project',
  );
  await mouseClick('[data-startup-action="example"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.length >= 50 && !window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the example start action closes the startup screen',
  );
  await openHelpMenuItem('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="showcase"]');
  assert.deepEqual(await startupPreferences(), { welcome: 'false', showcase: 'true' });
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length >= 50 && !app.tutorial.welcomeOpen(); })()`,
    'the startup example preference works independently from the startup screen',
  );
  await openHelpMenuItem('[data-startup-preference="startup-screen"]');
  await mouseClick('[data-startup-preference="startup-screen"]');
  await reloadEditor();
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.length >= 50 && app.tutorial.welcomeOpen(); })()`,
    'showing the startup screen does not change the enabled example preference',
  );
  await mouseClick('[data-startup-action="example"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.length >= 50 && !window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the final example remains available from the startup screen',
  );

  const projectBeforeLanguageSwitch = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { objectIds: app.project.objects.map(object => object.id), selection: [...app.selectedObjectIds], time: app.time, undoCount: app.undoHistory.length }; })()`,
  );
  for (const [language, expectedToolbar, expectedLayers, expectedInspector, expectedLoop] of [
    ['en', 'New', 'LAYERS', 'Name', 'Loop'],
    ['es', 'Nuevo', 'CAPAS', 'Nombre', 'Bucle'],
    ['fr', 'Nouveau', 'CALQUES', 'Nom', 'Boucle'],
  ]) {
    await setSelect('.language-control select', language);
    const state = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { preference: app.i18n.preference(), language: app.i18n.language(), toolbarText: document.querySelector('.topbar .toolbar')?.innerText ?? '', layersText: document.querySelector('.layers .panel-title')?.innerText ?? '', inspectorText: document.querySelector('.inspector')?.innerText ?? '', timelineText: document.querySelector('.timeline .transport')?.innerText ?? '', objectIds: app.project.objects.map(object => object.id), selection: [...app.selectedObjectIds], time: app.time, undoCount: app.undoHistory.length }; })()`,
    );
    assert.equal(state.language, language, `selecting ${language} updates the active UI language`);
    assert.ok(
      state.toolbarText.includes(expectedToolbar),
      `${language} toolbar labels are visibly translated`,
    );
    assert.ok(state.layersText.includes(expectedLayers), `${language} layer panel is visibly translated`);
    assert.ok(state.inspectorText.includes(expectedInspector), `${language} inspector is visibly translated`);
    assert.ok(state.timelineText.includes(expectedLoop), `${language} timeline is visibly translated`);
    assert.deepEqual(
      state.objectIds,
      projectBeforeLanguageSwitch.objectIds,
      'language changes preserve project objects',
    );
    assert.deepEqual(
      state.selection,
      projectBeforeLanguageSwitch.selection,
      'language changes preserve selection',
    );
    assert.equal(state.time, projectBeforeLanguageSwitch.time, 'language changes preserve playback time');
    assert.equal(
      state.undoCount,
      projectBeforeLanguageSwitch.undoCount,
      'language changes do not add history entries',
    );
  }
  await setSelect('.language-control select', 'auto');
  const automaticLanguage = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const candidates = [...navigator.languages, navigator.language].map(value => value.replaceAll('_', '-').split('-')[0].toLowerCase()); const detected = candidates.find(value => ['en', 'fr', 'es'].includes(value)) ?? 'en'; return { preference: app.i18n.preference(), language: app.i18n.language(), detected }; })()`,
  );
  assert.equal(automaticLanguage.preference, 'auto', 'Automatic remains the saved preference');
  assert.equal(
    automaticLanguage.language,
    automaticLanguage.detected,
    'Automatic follows the browser language in web mode',
  );
  await setSelect('.language-control select', 'fr');
  const languagePreference = await page.evaluate(`localStorage.getItem('lae.languagePreference')`);
  assert.equal(languagePreference, 'fr', 'manual language preference is stored outside project data');
  const reloadFinished = page.waitForEvent('Page.loadEventFired');
  await page.command('Page.reload');
  await reloadFinished;
  await waitForApp(page);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (
      await page.evaluate(
        `Boolean(window.ng?.getComponent(document.querySelector('lae-root'))?.tutorial?.welcomeOpen?.())`,
      )
    )
      break;
    await delay(50);
  }
  assert.equal(
    await page.evaluate(
      `Boolean(window.ng?.getComponent(document.querySelector('lae-root'))?.tutorial?.welcomeOpen?.())`,
    ),
    true,
    'the welcome prompt remains enabled after dismissing it temporarily',
  );
  await click('[data-startup-action="example"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.length >= 50 && !window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`,
    'the startup screen closes through its example action',
  );
  assert.deepEqual(
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { language: app.i18n.language(), preference: app.i18n.preference() }; })()`,
    ),
    { language: 'fr', preference: 'fr' },
    'a manually selected language survives an application reload',
  );
  await click('[data-help-menu-button]');
  assert.equal(
    await page.evaluate(`document.querySelector('.app-menu input[type="checkbox"]').checked`),
    true,
    'Help exposes the enabled startup welcome preference',
  );
  await click('.app-menu input[type="checkbox"]');
  assert.equal(await page.evaluate(`localStorage.getItem('lae.tutorialWelcomeEnabled')`), 'false');
  const disabledWelcomeReload = page.waitForEvent('Page.loadEventFired');
  await page.command('Page.reload');
  await disabledWelcomeReload;
  await waitForApp(page);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (
      await page.evaluate(
        `window.ng?.getComponent(document.querySelector('lae-root'))?.project?.width === 1920`,
      )
    )
      break;
    await delay(50);
  }
  assert.equal(
    await page.evaluate(
      `window.ng?.getComponent(document.querySelector('lae-root'))?.tutorial?.welcomeOpen?.()`,
    ),
    false,
    'disabled startup welcome stays hidden after reload',
  );
  await click('[data-help-menu-button]');
  await click('.app-menu input[type="checkbox"]');
  assert.equal(await page.evaluate(`localStorage.getItem('lae.tutorialWelcomeEnabled')`), 'true');
  await click('.video-export-trigger');
  const videoDialogState = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); for (let attempt = 0; attempt < 100 && app.videoToolsChecking; attempt++) await new Promise(resolve => setTimeout(resolve, 50)); const select = document.querySelector('.video-export-options select'); return { visible: Boolean(document.querySelector('.video-export-dialog')), selectedFormat: select?.value, formatOptions: [...(select?.options ?? [])].map(option => ({ value: option.value, selected: option.selected, text: option.textContent })), componentFormat: app.videoFormat, selectedResolution: document.querySelectorAll('.video-export-options select')[1]?.value, selectedFps: document.querySelectorAll('.video-export-options select')[2]?.value, browserFormats: app.browserVideoFormats, desktopMode: app.videoExportDesktopMode, encoderAvailable: app.videoTools?.available }; })()`,
  );
  assert.equal(videoDialogState.visible, true, 'video export opens a visible configuration dialog');
  assert.equal(videoDialogState.desktopMode, false, 'browser mode is detected without an Electron bridge');
  assert.equal(videoDialogState.encoderAvailable, true, 'the local FFmpeg service is available to Angular');
  assert.ok(
    videoDialogState.browserFormats.includes('mov'),
    `transparent MOV is offered in Angular mode (${JSON.stringify(videoDialogState)})`,
  );
  assert.equal(videoDialogState.selectedFormat, 'mov', JSON.stringify(videoDialogState));
  assert.equal(videoDialogState.selectedResolution, 'fullHd', 'Full HD is selected by default');
  assert.equal(videoDialogState.selectedFps, '30', '30 FPS is selected by default');
  await setSelect('.video-export-options select', 'mov');
  await setSelect('.video-export-options > label:nth-child(3) select', 'hd');
  await page.evaluate(
    `(() => { const input = document.querySelector('.video-export-filename input'); input.value = 'transparent prototype'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).videoFileName`),
    'transparent prototype',
    'custom filename input updates the Angular export setting',
  );
  await page.evaluate(
    `(() => { const originalFetch = window.fetch.bind(window); window.fetch = async (input, init) => { if (typeof input === 'string' && input.endsWith('/api/video-export/sessions') && init?.method === 'POST') window.__laeExportRequest = JSON.parse(init.body); const response = await originalFetch(input, init); if (typeof input === 'string' && input.endsWith('/api/video-export/sessions') && init?.method === 'POST') window.__laeSessionReply = await response.clone().json(); return response; }; })()`,
  );
  const originalProjectDuration = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const duration = app.project.duration; const backgroundColor = app.project.backgroundColor; app.project.backgroundColor = null; app.project.duration = 0.1; app.videoFps = 24; app.changeDetector.detectChanges(); return { duration, backgroundColor }; })()`,
  );
  await click('.video-export-actions button.primary');
  const browserExportState = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); for (let attempt = 0; attempt < 400 && app.videoExportStatus !== 'complete' && app.videoExportStatus !== 'error'; attempt++) await new Promise(resolve => setTimeout(resolve, 25)); return { status: app.videoExportStatus, error: app.videoExportError, result: app.videoResult }; })()`,
  );
  assert.equal(
    browserExportState.status,
    'complete',
    `browser transparent MOV export completes: ${browserExportState.error}`,
  );
  assert.equal(browserExportState.result.frameCount, 3, 'browser export renders the requested frame count');
  assert.equal(
    await page.evaluate('window.__laeExportRequest.fileName'),
    'transparent prototype',
    'browser encoder receives the custom filename',
  );
  assert.equal(
    await page.evaluate('window.__laeSessionReply.outputName'),
    'transparent prototype.mov',
    'local encoder session retains the requested filename',
  );
  assert.equal(browserExportState.result.outputPath, 'transparent prototype.mov');
  const browserVideoPath = join(downloads, browserExportState.result.outputPath);
  let browserVideo;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      browserVideo = await readFile(browserVideoPath);
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(browserVideo?.length, 'browser export downloads a non-empty MOV file');
  let browserVideoProbe;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      browserVideoProbe = JSON.parse(
        await runCapture('ffprobe', [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_name,width,height,pix_fmt',
          '-of',
          'json',
          browserVideoPath,
        ]),
      );
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(browserVideoProbe?.streams?.length, 'downloaded browser video is a valid, probeable file');
  assert.equal(browserVideoProbe.streams[0].codec_name, 'qtrle');
  assert.equal(browserVideoProbe.streams[0].pix_fmt, 'argb');
  assert.equal(browserVideoProbe.streams[0].width, 1280);
  assert.equal(browserVideoProbe.streams[0].height, 720);
  const browserVideoPixels = await runCaptureBuffer('ffmpeg', [
    '-v',
    'error',
    '-i',
    browserVideoPath,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    'pipe:1',
  ]);
  assert.equal(browserVideoPixels.length, 1280 * 720 * 4, 'the decoded browser MOV has a full RGBA frame');
  assert.equal(browserVideoPixels[3], 0, 'transparent composition pixels remain alpha zero in browser MOV');
  assert.ok(
    browserVideoPixels.some((alpha, index) => index % 4 === 3 && alpha > 0),
    'visible scene content remains present in the transparent browser MOV',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.project.duration = ${originalProjectDuration.duration}; app.project.backgroundColor = ${JSON.stringify(originalProjectDuration.backgroundColor)}; app.videoExportOpen = false; app.changeDetector.detectChanges(); })()`,
  );
  const appState = () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, actions: app.project.actions, time: app.time, message: app.animationMessage, pointEditMessage: app.pointEditMessage, objects: app.project.objects, dirty: app.dirty, evaluated: app.evaluatedSelected, selectedId: app.selectedId, selectedIds: app.selectedObjectIds, selectedActionId: app.selectedActionId, selectedKeyframeId: app.selectedKeyframeId, pivotEditing: app.pivotEditing, pointEditing: app.pointEditing, selectedGeometryPointId: app.selectedGeometryPointId, playing: app.playing, undoDepth: app.undoHistory.length, drawingTool: app.drawingTool, constructionPointCount: app.shapeDrawing.constructionPointCount, spacePressed: app.spacePressed, interaction: app.interaction?.type, zoom: app.zoom, viewOffset: app.renderer.viewOffset, canvasBounds: document.querySelector('canvas').getBoundingClientRect().toJSON(), desktop: !!window.lae }; })()`,
    );
  const clickAt = async (selector, { control = false, shift = false } = {}) => {
    const point = await page.evaluate(
      `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing ${selector}'); element.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = element.getBoundingClientRect(); const x = rect.left + rect.width * (element.classList.contains('block') ? 0.25 : 0.5); const y = rect.top + rect.height / 2; return { x, y, width: rect.width, height: rect.height, hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 160) }; })()`,
    );
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers: (shift ? 8 : 0) | (control ? 2 : 0),
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers: (shift ? 8 : 0) | (control ? 2 : 0),
    });
  };
  const clickAtPoint = async ({ x, y, shift = false, control = false }) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers: (shift ? 8 : 0) | (control ? 2 : 0),
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers: (shift ? 8 : 0) | (control ? 2 : 0),
    });
  };
  const doubleClickAt = async ({ x, y }) => {
    for (const clickCount of [1, 2]) {
      await page.command('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount,
      });
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount,
      });
      if (clickCount === 1) await delay(80);
    }
  };
  const rightClickAtPoint = async ({ x, y }) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'right',
      buttons: 2,
      clickCount: 1,
    });
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'right',
      buttons: 0,
      clickCount: 1,
    });
  };
  const dragCanvasPoint = async (from, to) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: from.x,
      y: from.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await delay(20);
    for (let step = 1; step <= 8; step += 1) {
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.x + ((to.x - from.x) * step) / 8,
        y: from.y + ((to.y - from.y) * step) / 8,
        buttons: 1,
      });
    }
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: to.x,
      y: to.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  };
  const dragArc = async (center, start, delta) => {
    const radius = Math.hypot(start.x - center.x, start.y - center.y);
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    await page.command('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: start.x,
      y: start.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    for (let step = 1; step <= 16; step += 1) {
      const angle = startAngle + (delta * step) / 16;
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: center.x + Math.cos(angle) * radius,
        y: center.y + Math.sin(angle) * radius,
        buttons: 1,
      });
    }
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: center.x + Math.cos(startAngle + delta) * radius,
      y: center.y + Math.sin(startAngle + delta) * radius,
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

  if (
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`)
  ) {
    await page.evaluate('window.confirm = () => true');
    await click('[data-startup-action="new-project"]');
  } else {
    await click('.topbar button[title="Nouveau projet"]');
  }
  await page.evaluate(
    `(() => { const buttons = [...document.querySelectorAll('.topbar button')]; buttons.find(b => b.textContent.trim() === 'T Texte').click(); })()`,
  );
  let state;

  state = await appState();
  const firstLayerId = state.selectedId;
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).tutorial.welcomeOpen()`),
    false,
    'the startup screen was closed before layer interaction',
  );
  const visibilityRenderPoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(firstLayerId)}); const bounds = app.renderer.getObjectScreenBounds(object); const extracted = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); const pixels = extracted.getContext('2d').getImageData(0, 0, extracted.width, extracted.height).data; for (let y = Math.max(0, Math.ceil(bounds.top + 4)); y < Math.min(extracted.height, Math.floor(bounds.bottom - 4)); y++) for (let x = Math.max(0, Math.ceil(bounds.left + 4)); x < Math.min(extracted.width, Math.floor(bounds.right - 4)); x++) { const alpha = pixels[(y * extracted.width + x) * 4 + 3]; if (alpha > 0) return { x, y, alpha }; } throw new Error('The created text has no rendered pixels inside its bounds'); })()`,
  );
  const visibilityPixelBefore = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); return [...canvas.getContext('2d').getImageData(${visibilityRenderPoint.x}, ${visibilityRenderPoint.y}, 1, 1).data]; })()`,
  );
  assert.ok(
    visibilityPixelBefore[3] > 0,
    'the selected layer has visible pixels in the actual PixiJS canvas',
  );
  assert.equal(
    await page.evaluate(
      `document.querySelector(${JSON.stringify(`.layer[data-object-id="${firstLayerId}"] .visibility-toggle`)})?.getAttribute('aria-label')`,
    ),
    'Masquer le calque',
    'the visible layer exposes the hide tooltip',
  );
  const visibilityUndoDepth = state.undoDepth;
  const visibilityButtonPoint = await page.evaluate(
    `(() => { const button = document.querySelector(${JSON.stringify(`.layer[data-object-id="${firstLayerId}"] .visibility-toggle`)}); const rect = button.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, rect: rect.toJSON(), hit: document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.outerHTML.slice(0, 200) }; })()`,
  );
  await clickAtPoint(visibilityButtonPoint);
  await delay(50);
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === firstLayerId)?.visible,
    false,
    `visibility click should toggle the actual button at ${JSON.stringify(visibilityButtonPoint)}`,
  );
  assert.equal(state.undoDepth, visibilityUndoDepth + 1, 'one visibility click creates one undo step');
  assert.ok(state.selectedIds.includes(firstLayerId), 'hiding a layer preserves its list selection');
  assert.ok(
    await page.evaluate(
      `Boolean(document.querySelector('.track-object-label[data-object-id="${firstLayerId}"]'))`,
    ),
    'hiding a layer keeps its track in the timeline',
  );
  const hiddenVisibilityButton = await page.evaluate(
    `document.querySelector(${JSON.stringify(`.layer[data-object-id="${firstLayerId}"] .visibility-toggle`)})?.getAttribute('aria-label')`,
  );
  const visibilityPixelAfterHide = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); return [...canvas.getContext('2d').getImageData(${visibilityRenderPoint.x}, ${visibilityRenderPoint.y}, 1, 1).data]; })()`,
  );
  assert.equal(hiddenVisibilityButton, 'Afficher le calque', 'the hidden layer exposes the show tooltip');
  assert.equal(
    visibilityPixelAfterHide[3],
    0,
    'the layer disappears from the rendered PixiJS canvas immediately',
  );
  const hiddenVideoPixel = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); const scenePoint = app.screenToComposition(${visibilityRenderPoint.x}, ${visibilityRenderPoint.y}); const session = await app.renderer.createVideoFrameSession(app.project, app.project.width, app.project.height, null); try { const pixels = await session.render(0); const offset = (Math.round(scenePoint.y) * app.project.width + Math.round(scenePoint.x)) * 4; return [...pixels.slice(offset, offset + 4)]; } finally { session.destroy(); } })()`,
  );
  assert.equal(hiddenVideoPixel[3], 0, 'the shared video-frame renderer also excludes the hidden layer');
  const hiddenPngPixel = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); const scenePoint = app.screenToComposition(${visibilityRenderPoint.x}, ${visibilityRenderPoint.y}); const frame = (await app.renderer.exportFrames(app.project, 1))[0]; const image = new Image(); image.src = frame; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); return [...context.getImageData(Math.round(scenePoint.x), Math.round(scenePoint.y), 1, 1).data]; })()`,
  );
  assert.equal(hiddenPngPixel[3], 0, 'PNG export also excludes the hidden layer');
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.setObjectSelection([]); app.render(); })()`,
  );
  const hiddenCanvasPoint = await page.evaluate(
    `(() => { const canvas = document.querySelector('canvas').getBoundingClientRect(); return { x: canvas.left + ${visibilityRenderPoint.x}, y: canvas.top + ${visibilityRenderPoint.y} }; })()`,
  );
  await clickAtPoint(hiddenCanvasPoint);
  assert.equal(
    (await appState()).selectedIds.includes(firstLayerId),
    false,
    'an invisible layer cannot be selected by clicking its old canvas position',
  );
  await clickAt(`.layer[data-object-id="${firstLayerId}"] .layer-name`);
  assert.ok(
    (await appState()).selectedIds.includes(firstLayerId),
    'an invisible layer remains selectable from its layer row',
  );
  await click('.topbar button[title="Annuler"]');
  assert.equal((await appState()).objects.find((object) => object.id === firstLayerId)?.visible, true);
  await click('.topbar button[title="Rétablir"]');
  assert.equal((await appState()).objects.find((object) => object.id === firstLayerId)?.visible, false);
  await clickAtPoint(
    await page.evaluate(
      `(() => { const button = document.querySelector(${JSON.stringify(`.layer[data-object-id="${firstLayerId}"] .visibility-toggle`)}); const rect = button.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
    ),
  );
  assert.equal((await appState()).objects.find((object) => object.id === firstLayerId)?.visible, true);
  const visibilityPixelAfterShow = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); return [...canvas.getContext('2d').getImageData(${visibilityRenderPoint.x}, ${visibilityRenderPoint.y}, 1, 1).data]; })()`,
  );
  assert.ok(visibilityPixelAfterShow[3] > 0, 'showing a layer restores its rendered pixels immediately');
  await click('.topbar button[title="Dupliquer le calque sélectionné"]');
  state = await appState();
  const secondLayerId = state.selectedId;
  assert.equal(state.objects.length, 2, 'the existing duplicate command creates a second independent object');
  const firstLabelPoint = await page.evaluate(
    `(() => { const rect = document.querySelector('.track-object-label[data-object-id="${firstLayerId}"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint({ ...firstLabelPoint, control: true });
  state = await appState();
  assert.deepEqual(
    new Set(state.selectedIds),
    new Set([firstLayerId, secondLayerId]),
    'Ctrl-click in the timeline adds a second object',
  );
  await waitForEditorState(
    `document.querySelector('lae-inspector-panel .panel-title')?.textContent.includes('2 OBJETS SÉLECTIONNÉS')`,
    'the inspector renders the confirmed two-object selection',
  );
  assert.match(
    await page.evaluate(`document.querySelector('lae-inspector-panel .panel-title').textContent`),
    /2 OBJETS SÉLECTIONNÉS/,
  );
  const secondLabelPoint = await page.evaluate(
    `(() => { const rect = document.querySelector('.track-object-label[data-object-id="${secondLayerId}"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(secondLabelPoint);
  state = await appState();
  assert.deepEqual(
    state.selectedIds,
    [secondLayerId],
    'a normal timeline click replaces the current selection',
  );
  await clickAtPoint({ ...firstLabelPoint, shift: true });
  state = await appState();
  assert.equal(state.selectedIds.length, 2, 'Shift-click selects the inclusive range of timeline objects');

  const lockedGroupId = state.selectedIds[0];
  await click(`.layer[data-object-id="${lockedGroupId}"] button[aria-label="Verrouiller le calque"]`);
  const lockedGroupBefore = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selectedObjectIds.map(id => { const object = app.project.objects.find(item => item.id === id); return [id, object.x, object.y]; }); })()`,
  );
  const lockedGroupPoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === app.selectedId); const bounds = app.renderer.getObjectScreenBounds(object); const rect = document.querySelector('canvas').getBoundingClientRect(); return { x: rect.left + (bounds.left + bounds.right) / 2, y: rect.top + (bounds.top + bounds.bottom) / 2 }; })()`,
  );
  await dragCanvasPoint(lockedGroupPoint, { x: lockedGroupPoint.x + 20, y: lockedGroupPoint.y + 20 });
  state = await appState();
  assert.deepEqual(
    state.selectedIds.map((id) => {
      const object = state.objects.find((item) => item.id === id);
      return [id, object.x, object.y];
    }),
    lockedGroupBefore,
    'one locked object blocks the entire collective movement',
  );
  assert.match(state.message, /Transformation collective bloquée/);
  await click(`.layer[data-object-id="${lockedGroupId}"] button[aria-label="Déverrouiller le calque"]`);

  const groupBeforeMove = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selectedObjectIds.map(id => { const object = app.project.objects.find(item => item.id === id); return { id, x: object.x, y: object.y }; }); })()`,
  );
  const groupObjectPoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === app.selectedId); const bounds = app.renderer.getObjectScreenBounds(object); const rect = document.querySelector('canvas').getBoundingClientRect(); return { x: rect.left + (bounds.left + bounds.right) / 2, y: rect.top + (bounds.top + bounds.bottom) / 2 }; })()`,
  );
  await dragCanvasPoint(groupObjectPoint, { x: groupObjectPoint.x + 18, y: groupObjectPoint.y + 11 });
  state = await appState();
  const groupAfterMove = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selectedObjectIds.map(id => { const object = app.project.objects.find(item => item.id === id); return { id, x: object.x, y: object.y }; }); })()`,
  );
  for (const before of groupBeforeMove) {
    const after = groupAfterMove.find((item) => item.id === before.id);
    assert.ok(
      after && Math.abs(after.x - before.x - 18 / state.zoom) < 0.1,
      `group dragging moves each selected object by the same scene-space X delta (${JSON.stringify({ before, after, zoom: state.zoom, interaction: state.interaction, selectedIds: state.selectedIds, message: state.message })})`,
    );
    assert.ok(
      after && Math.abs(after.y - before.y - 11 / state.zoom) < 0.1,
      `group dragging moves each selected object by the same scene-space Y delta (${JSON.stringify({ before, after, zoom: state.zoom })})`,
    );
  }
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(state.selectedIds.length, 2, 'undo restores the full selection after a collective move');
  assert.deepEqual(
    state.selectedIds.map((id) => {
      const object = state.objects.find((item) => item.id === id);
      return [id, object.x, object.y];
    }),
    state.selectedIds.map((id) => {
      const object = groupBeforeMove.find((item) => item.id === id);
      return [id, object.x, object.y];
    }),
  );

  const groupHandleState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const states = app.project.objects.filter(item => app.selectedObjectIds.includes(item.id)); const bounds = app.renderer.collectiveBounds(states); const canvas = document.querySelector('canvas').getBoundingClientRect(); const center = { x: canvas.left + (bounds.left + bounds.right) / 2, y: canvas.top + (bounds.top + bounds.bottom) / 2 }; return { bounds: { left: canvas.left + bounds.left, top: canvas.top + bounds.top, right: canvas.left + bounds.right, bottom: canvas.top + bounds.bottom }, center, canvas: canvas.toJSON(), zoom: app.zoom, objects: states.map(item => ({ id: item.id, x: item.x, y: item.y, rotation: item.rotation, scaleX: item.scaleX, scaleY: item.scaleY })) }; })()`,
  );
  const rotateHandle = {
    x: (groupHandleState.bounds.left + groupHandleState.bounds.right) / 2,
    y: groupHandleState.bounds.top - 24,
  };
  await dragArc(groupHandleState.center, rotateHandle, Math.PI / 3);
  state = await appState();
  for (const before of groupHandleState.objects) {
    const after = state.objects.find((item) => item.id === before.id);
    assert.ok(
      after && Math.abs(after.rotation - 60) < 1e-4,
      'canvas rotation changes each individual angle by the collective delta',
    );
  }
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.ok(state.selectedIds.length === 2);

  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const [first, second] = app.selectedObjectIds; const makeRotation = (target, id) => ({ id, target, kind: 'rotate', start: 0, duration: 1, from: [0], to: [0], ease: 'linear', keyframes: [{ id: id + '-start', time: 0, value: [0] }, { id: id + '-end', time: 1, value: [0] }] }); const positionTrack = { id: 'group-transform-position-track', target: first, kind: 'move', start: 0, duration: 1, locked: false, keyframes: [{ id: 'group-transform-position-start', time: 0, value: [app.project.objects.find(object => object.id === first).x, app.project.objects.find(object => object.id === first).y] }, { id: 'group-transform-position-end', time: 1, value: [app.project.objects.find(object => object.id === first).x, app.project.objects.find(object => object.id === first).y] }] }; app.project.actions.push(positionTrack, makeRotation(first, 'group-transform-first-rotation'), makeRotation(second, 'group-transform-second-rotation')); app.selectedActionId = positionTrack.id; app.selectedKeyframeId = null; app.render(); })()`,
  );
  const animatedGroupRotationState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const states = app.project.objects.filter(item => app.selectedObjectIds.includes(item.id)); const bounds = app.renderer.collectiveBounds(states); const canvas = document.querySelector('canvas').getBoundingClientRect(); return { center: { x: canvas.left + (bounds.left + bounds.right) / 2, y: canvas.top + (bounds.top + bounds.bottom) / 2 }, handle: { x: canvas.left + (bounds.left + bounds.right) / 2, y: canvas.top + bounds.top - 24 } }; })()`,
  );
  await dragArc(animatedGroupRotationState.center, animatedGroupRotationState.handle, Math.PI / 6);
  state = await appState();
  for (const id of state.selectedIds) {
    const action = state.actions.find((item) => item.target === id && item.kind === 'rotate');
    assert.ok(
      Math.abs(action.keyframes[0].value[0] - 30) < 1e-4,
      'collective rotation edits each object rotation track even when a different property track is selected',
    );
  }
  await click('.topbar button[title="Annuler"]');

  const scaleHandleState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const states = app.project.objects.filter(item => app.selectedObjectIds.includes(item.id)); const bounds = app.renderer.collectiveBounds(states); const canvas = document.querySelector('canvas').getBoundingClientRect(); return { bounds: { left: canvas.left + bounds.left, top: canvas.top + bounds.top, right: canvas.left + bounds.right, bottom: canvas.top + bounds.bottom }, center: { x: canvas.left + (bounds.left + bounds.right) / 2, y: canvas.top + (bounds.top + bounds.bottom) / 2 } }; })()`,
  );
  const scaleHandle = { x: scaleHandleState.bounds.right, y: scaleHandleState.bounds.bottom };
  const scaleStartRadius = Math.hypot(
    scaleHandle.x - scaleHandleState.center.x,
    scaleHandle.y - scaleHandleState.center.y,
  );
  const scaleEnd = {
    x: scaleHandleState.center.x + (scaleHandle.x - scaleHandleState.center.x) * 1.5,
    y: scaleHandleState.center.y + (scaleHandle.y - scaleHandleState.center.y) * 1.5,
  };
  await dragCanvasPoint(scaleHandle, scaleEnd);
  state = await appState();
  assert.ok(
    state.selectedIds.every(
      (id) => Math.abs(state.objects.find((item) => item.id === id).scaleX - 1.5) < 1e-4,
    ),
    'collective canvas scaling is uniform and changes every object scale',
  );
  assert.ok(scaleStartRadius > 10);
  await click('.topbar button[title="Annuler"]');

  const marqueeBounds = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const bounds = app.renderer.collectiveBounds(app.project.objects.filter(item => app.selectedObjectIds.includes(item.id))); const rect = document.querySelector('canvas').getBoundingClientRect(); return { from: { x: rect.left + bounds.right + 8, y: rect.top + bounds.bottom + 8 }, to: { x: rect.left + bounds.left - 8, y: rect.top + bounds.top - 8 } }; })()`,
  );
  await dragCanvasPoint(marqueeBounds.from, marqueeBounds.to);
  state = await appState();
  assert.equal(
    state.selectedIds.length,
    2,
    'reverse-direction marquee selection includes both intersecting object bounds',
  );

  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const input = document.querySelector('[aria-label="Rotation collective"]'); input.value = '45'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); input.blur(); })()`,
  );
  state = await appState();
  assert.ok(
    state.selectedIds.every(
      (id) => Math.abs(state.objects.find((object) => object.id === id).rotation - 45) < 1e-4,
    ),
    'collective numeric rotation applies relative to each starting orientation',
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.ok(
    state.selectedIds.every(
      (id) => Math.abs(state.objects.find((object) => object.id === id).rotation) < 1e-4,
    ),
  );

  await click('.topbar button[title="Dupliquer le calque sélectionné"]');
  state = await appState();
  const duplicatedIds = [...state.selectedIds];
  assert.equal(duplicatedIds.length, 2, 'multiple duplication selects both copies');
  assert.equal(state.objects.length, 4);
  await page.evaluate(
    `(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true })))()`,
  );
  state = await appState();
  assert.equal(state.objects.length, 6, 'Ctrl+D duplicates all selected objects');
  assert.equal(state.selectedIds.length, 2, 'Ctrl+D selects only its newly created copies');
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(state.objects.length, 4, 'undo restores the prior multi-object duplicate state');
  assert.equal(state.selectedIds.length, 2, 'undo restores selection of the objects present before Ctrl+D');
  await page.evaluate(
    `(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true })))()`,
  );
  await page.evaluate(
    `(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, bubbles: true })))()`,
  );
  state = await appState();
  assert.equal(state.objects.length, 2, 'cut removes the full selection atomically');
  await page.evaluate(
    `(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true })))()`,
  );
  state = await appState();
  assert.equal(state.objects.length, 4, 'paste creates independent copies for every clipboard object');
  assert.equal(state.selectedIds.length, 2, 'paste selects all newly created copies');
  assert.equal(new Set(state.objects.map((object) => object.id)).size, 4, 'all pasted object IDs are unique');
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(state.objects.length, 2, 'undo removes a multiple paste as one operation');
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(state.objects.length, 4, 'undo restores a cut selection atomically');
  await page.evaluate(
    `(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true })))()`,
  );
  state = await appState();
  assert.equal(state.selectedIds.length, 4, 'Ctrl+A selects every graphic object in the composition');
  await pressDelete();
  state = await appState();
  assert.equal(state.objects.length, 0, 'Delete removes all selected objects as one operation');
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(state.objects.length, 4, 'undo restores every deleted object');
  assert.equal(state.selectedIds.length, 4, 'undo restores the prior global selection');

  await page.evaluate(
    `(() => { window.confirm = () => true; const app = window.ng.getComponent(document.querySelector('lae-root')); app.newProject(); [...document.querySelectorAll('.topbar button')].find(item => item.textContent.trim() === 'T Texte').click(); })()`,
  );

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
  await fileChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, projectFile)]);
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
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel textarea'); input.value = 'Hello world'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await setSelect('[aria-label="Unité d’animation du texte"]', 'word');
  await setSelect('[aria-label="Effet d’animation du texte"]', 'position');
  await setSelect('[aria-label="Ordre d’animation du texte"]', 'random');
  const initialTextSeed = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).selected.textAnimation.randomSeed)()`,
  );
  await click('[aria-label="Générer un nouvel ordre aléatoire du texte"]');
  const regeneratedTextSeed = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).selected.textAnimation.randomSeed)()`,
  );
  assert.notEqual(
    regeneratedTextSeed,
    initialTextSeed,
    'explicit random regeneration changes the stored seed',
  );
  await click('.topbar button[title="Annuler"]');
  assert.equal(
    await page.evaluate(
      `(() => window.ng.getComponent(document.querySelector('lae-root')).selected.textAnimation.randomSeed)()`,
    ),
    initialTextSeed,
    'undo restores the prior deterministic text order',
  );
  await click('.topbar button[title="Rétablir"]');
  assert.equal(
    await page.evaluate(
      `(() => window.ng.getComponent(document.querySelector('lae-root')).selected.textAnimation.randomSeed)()`,
    ),
    regeneratedTextSeed,
    'redo restores the regenerated text order',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('[aria-label="Progression du texte en pourcentage"]'); input.value = '50'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  let textRenderState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.selected; const record = app.renderer.displayObjects.get(object.id); return { text: object.text, progress: object.textProgress, settings: object.textAnimation, completeTextVisible: record.text.visible, units: record.textUnits.map(unit => ({ visible: unit.container.visible, x: unit.container.x, alpha: unit.container.alpha, rotation: unit.container.rotation, scaleX: unit.container.scale.x, scaleY: unit.container.scale.y })), canvas: document.querySelector('canvas').getBoundingClientRect().toJSON() }; })()`,
  );
  assert.equal(textRenderState.text, 'Hello world');
  assert.equal(textRenderState.progress, 50);
  assert.equal(textRenderState.units.length, 2, 'word mode creates one display unit per word');
  assert.equal(
    textRenderState.completeTextVisible,
    false,
    'partial progress replaces the normal full text rendering',
  );
  assert.ok(
    textRenderState.units.some((unit) => unit.visible),
    'partial progress draws visible text units in PixiJS',
  );
  const stableTextRenderState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.renderer.render(app.project, app.time); const record = app.renderer.displayObjects.get(app.selected.id); return record.textUnits.map(unit => [unit.container.visible, unit.container.x, unit.container.alpha]); })()`,
  );
  assert.deepEqual(
    stableTextRenderState,
    textRenderState.units.map((unit) => [unit.visible, unit.x, unit.alpha]),
    'random order and per-unit render remain deterministic at the same time',
  );
  await click('[aria-label="Ajouter une animation de progression du texte"]');
  state = await appState();
  const textProgressAction = state.actions.find((action) => action.kind === 'textProgress');
  assert.ok(textProgressAction, 'the inspector adds a keyframed text progress action');
  assert.deepEqual(
    textProgressAction.keyframes.map((keyframe) => keyframe.value),
    [[50], [50]],
    'new progress keys initialize to the effective current value',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('[aria-label="Progression du texte en pourcentage"]'); input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  textRenderState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const record = app.renderer.displayObjects.get(app.selected.id); return { progress: app.evaluatedSelected.textProgress, visibleUnits: record.textUnits.filter(unit => unit.container.visible).length, fullTextVisible: record.text.visible }; })()`,
  );
  assert.equal(textRenderState.visibleUnits, 0, 'zero progress hides every unit in the actual Pixi renderer');
  assert.equal(textRenderState.fullTextVisible, false);

  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.newProject(); [...document.querySelectorAll('.topbar button')].find(item => item.textContent.trim() === 'T Texte').click(); })()`,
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
  await rotationProjectChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, rotationProjectFile)]);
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
  const shortenedDurationState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { duration: app.project.duration, draft: app.timelinePanel.durationDraft, fieldValue: document.querySelector(${JSON.stringify(duration)}).value, error: document.querySelector('[role="alert"]')?.textContent.trim() }; })()`,
  );
  assert.equal(shortenedDurationState.duration, 5.9);
  assert.equal(
    shortenedDurationState.fieldValue,
    '5.9',
    `shortened duration should remain in the model (${JSON.stringify(shortenedDurationState)})`,
  );
  assert.equal(shortenedDurationState.error, undefined);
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
  assert.equal((await appState()).duration, 5.9, 'undo restores the prior shortened duration');
  assert.equal(await page.evaluate(`document.querySelector('.ruler-tick.last').textContent.trim()`), '5,9s');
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
  await durationProjectChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, savedDurationFile)]);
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
  await setFileInputFiles('input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]', [
    rotationImagePath,
  ]);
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
  await setFileInputFiles('input[type="file"][accept="image/png,image/jpeg,image/svg+xml"]', [
    pivotImagePath,
  ]);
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
    const pivotHit = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const rect = document.querySelector('canvas').getBoundingClientRect(); return app.renderer.pivotHandleAt(app.project, app.time, app.selectedId, ${geometry.start.x} - rect.left, ${geometry.start.y} - rect.top); })()`,
    );
    assert.equal(pivotHit, true, `pivot handle should be hit at ${JSON.stringify(geometry.start)}`);
    const pointerTarget = await page.evaluate(
      `(() => { const target = document.elementFromPoint(${geometry.start.x}, ${geometry.start.y}); return { tag: target?.tagName, className: target?.className, canvas: target === document.querySelector('canvas'), controls: !!target?.closest('.canvas-zoom-controls') }; })()`,
    );
    assert.ok(
      pointerTarget.canvas,
      `pivot screen point should reach the Pixi canvas: ${JSON.stringify(pointerTarget)}`,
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
    `pointer pivot X should reach 130% (state=${JSON.stringify({ draggedPivot, selectedId: state.selectedId, pivotEditing: state.pivotEditing, interaction: await page.evaluate("(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { interaction: app.interaction, spacePressed: app.spacePressed, zoom: app.zoom, view: app.renderer.viewOffset }; })()") })})`,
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
  await setProperty('Pivot X', 83);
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
  await setProperty('Pivot X', 83);
  await setProperty('Pivot Y', 27);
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
  await pivotProjectChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, pivotProjectFile)]);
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
  assert.equal(visibleShapeMenu.commands.length, 10);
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
  const renderedCanvasPixelAt = async ({ x, y }) =>
    page.evaluate(
      `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); const rendered = await app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); return [...rendered.getContext('2d').getImageData(Math.round(${x} - canvas.left), Math.round(${y} - canvas.top), 1, 1).data]; })()`,
    );
  const screenNeighborhoodChanged = (before, after, { x, y }, radius = 12) => {
    assert.equal(before.width, after.width);
    assert.equal(before.height, after.height);
    let changedPixels = 0;
    for (let offsetY = -radius; offsetY <= radius; offsetY++) {
      for (let offsetX = -radius; offsetX <= radius; offsetX++) {
        const px = Math.round(x) + offsetX;
        const py = Math.round(y) + offsetY;
        if (px < 0 || py < 0 || px >= before.width || py >= before.height) continue;
        const offset = (py * before.width + px) * 4;
        const difference = [0, 1, 2].reduce(
          (sum, channel) => sum + Math.abs(before.pixels[offset + channel] - after.pixels[offset + channel]),
          0,
        );
        if (difference > 60) changedPixels++;
      }
    }
    return changedPixels > 2;
  };
  const turquoiseHandle = [0x45, 0xd6, 0xbd];
  const orangeHandle = [0xff, 0xb4, 0x54];
  const assertHandleColor = (actual, expected, message) => {
    assert.ok(
      expected.every((channel, index) => Math.abs(actual[index] - channel) <= 2),
      `${message}: ${JSON.stringify(actual)}`,
    );
  };
  const handleColorAt = async (x, y) => renderedCanvasPixelAt(await compositionPoint(x, y));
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
    await waitForEditorState(
      `[...document.querySelectorAll('.shape-tool-menu button')].some(button => button.textContent.includes(${JSON.stringify(label)}))`,
      `shape menu renders ${label}`,
    );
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

  await click(shapeButton);
  await delay(50);
  const polylineToolIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Polyligne')))`,
  );
  assert.ok(polylineToolIndex >= 0, 'shape menu exposes the polyline tool');
  await clickAt(`.shape-tool-menu button:nth-child(${polylineToolIndex + 1})`);
  const polylineVertices = [
    [1100, 450],
    [1150, 500],
    [1200, 450],
    [1250, 500],
    [1300, 450],
  ];
  for (const [x, y] of polylineVertices) await clickAtPoint(await compositionPoint(x, y));
  assert.equal(
    (await appState()).objects.some((object) => object.kind === 'polyline'),
    false,
    'polyline vertices remain in construction preview until Enter',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  state = await appState();
  const drawnPolyline = state.objects.at(-1);
  assert.equal(drawnPolyline.kind, 'polyline');
  assert.equal(drawnPolyline.geometryPoints.length, 5);
  assert.equal(new Set(drawnPolyline.geometryPoints.map((point) => point.id)).size, 5);
  assert.equal(drawnPolyline.fillEnabled, false);
  assert.equal(drawnPolyline.strokeEnabled, true);
  assert.equal(state.drawingTool, 'polyline', 'polyline tool remains active after validation');

  await click('.topbar button[title="Mode sélection"]');
  assert.equal((await appState()).drawingTool, null, 'selection command exits drawing mode');
  await clickAtPoint(await compositionPoint(820, 280));
  assert.equal((await appState()).selectedId, drawnHorizontal.id, 'created horizontal line can be selected');
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  assert.equal((await appState()).pointEditing, true, 'point editing is an explicit inspector mode');
  await clickAt('lae-inspector-panel button[data-geometry-point-index="1"]');
  const initialLineState = (await appState()).objects.find((object) => object.id === drawnHorizontal.id);
  const pointBId = initialLineState.geometryPoints[1].id;
  const initialTransform = {
    x: initialLineState.x,
    y: initialLineState.y,
    rotation: initialLineState.rotation,
    scaleX: initialLineState.scaleX,
    scaleY: initialLineState.scaleY,
    pivotX: initialLineState.pivotX,
    pivotY: initialLineState.pivotY,
  };
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation au point"]');
  state = await appState();
  let pointAction = state.actions.find((action) => action.kind === 'point' && action.pointId === pointBId);
  assert.ok(pointAction, 'point animation is created for the selected point');
  assert.deepEqual(
    pointAction.keyframes[0].value,
    pointAction.keyframes.at(-1).value,
    'new point keys have identical initial values',
  );
  await clickAt(`.timeline-keyframe[data-keyframe-id="${pointAction.keyframes.at(-1).id}"]`);
  await click(`.timeline-keyframe[data-keyframe-id="${pointAction.keyframes.at(-1).id}"]`);
  state = await appState();
  assert.equal(
    state.selectedKeyframeId,
    pointAction.keyframes.at(-1).id,
    'timeline click selects the final point keyframe',
  );
  assert.equal(
    state.time,
    pointAction.keyframes.at(-1).time,
    'timeline click moves the playhead to the final point keyframe',
  );
  const beforePointDrag = await frameHash();
  await dragCanvasPoint(await compositionPoint(890, 280), await compositionPoint(890, 350));
  state = await appState();
  pointAction = state.actions.find((action) => action.id === pointAction.id);
  assert.ok(
    Math.hypot(pointAction.keyframes[0].value[0] - 140, pointAction.keyframes[0].value[1]) < 0.1,
    'dragging the final key preserves the first point key',
  );
  assert.ok(
    Math.hypot(pointAction.keyframes.at(-1).value[0] - 140, pointAction.keyframes.at(-1).value[1] - 70) < 0.1,
    'drag records the selected endpoint in local coordinates',
  );
  assert.deepEqual(
    [
      state.objects.find((object) => object.id === drawnHorizontal.id).x,
      state.objects.find((object) => object.id === drawnHorizontal.id).y,
      state.objects.find((object) => object.id === drawnHorizontal.id).rotation,
      state.objects.find((object) => object.id === drawnHorizontal.id).scaleX,
      state.objects.find((object) => object.id === drawnHorizontal.id).scaleY,
      state.objects.find((object) => object.id === drawnHorizontal.id).pivotX,
      state.objects.find((object) => object.id === drawnHorizontal.id).pivotY,
      state.objects.find((object) => object.id === drawnHorizontal.id).pivotOffsetX,
      state.objects.find((object) => object.id === drawnHorizontal.id).pivotOffsetY,
    ],
    [
      initialTransform.x,
      initialTransform.y,
      initialTransform.rotation,
      initialTransform.scaleX,
      initialTransform.scaleY,
      initialTransform.pivotX,
      initialTransform.pivotY,
      initialTransform.pivotOffsetX,
      initialTransform.pivotOffsetY,
    ],
    'editing a point preserves global object transforms',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.seek(${pointAction.start + pointAction.duration * 0.5}); })()`,
  );
  state = await appState();
  const halfwayPoints = state.evaluated.geometryPoints;
  assert.ok(Math.hypot(halfwayPoints[0].x, halfwayPoints[0].y) < 0.1, 'point A stays fixed at the midpoint');
  assert.ok(
    Math.hypot(halfwayPoints[1].x - 140, halfwayPoints[1].y - 35) < 0.1,
    'point B interpolates at the midpoint',
  );
  const middlePointFrame = await frameHash();
  assert.notEqual(middlePointFrame, beforePointDrag, 'evaluated point geometry reaches the Pixi render');
  await clickAt(`.timeline-keyframe[data-keyframe-id="${pointAction.keyframes.at(-1).id}"]`);
  await click(`.timeline-keyframe[data-keyframe-id="${pointAction.keyframes.at(-1).id}"]`);
  state = await appState();
  assert.equal(
    state.selectedKeyframeId,
    pointAction.keyframes.at(-1).id,
    'second timeline click reselects final keyframe',
  );
  await delay(50);
  const finalPoint = await compositionPoint(890, 350);
  await dragCanvasPoint(finalPoint, await compositionPoint(890, 365));
  state = await appState();
  pointAction = state.actions.find((action) => action.id === pointAction.id);
  assert.ok(
    Math.hypot(pointAction.keyframes[0].value[0] - 140, pointAction.keyframes[0].value[1]) < 0.1,
    'successive point edits still preserve the first key',
  );
  assert.ok(
    Math.hypot(pointAction.keyframes.at(-1).value[0] - 140, pointAction.keyframes.at(-1).value[1] - 85) < 0.1,
    'a repeated gesture updates the same endpoint key',
  );
  await click('.topbar button[title="Annuler"]');
  pointAction = (await appState()).actions.find((action) => action.id === pointAction.id);
  assert.ok(
    Math.hypot(pointAction.keyframes.at(-1).value[0] - 140, pointAction.keyframes.at(-1).value[1] - 70) < 0.1,
    'one Undo reverses one point drag gesture',
  );
  await click('.topbar button[title="Rétablir"]');
  pointAction = (await appState()).actions.find((action) => action.id === pointAction.id);
  assert.ok(
    Math.hypot(pointAction.keyframes.at(-1).value[0] - 140, pointAction.keyframes.at(-1).value[1] - 85) < 0.1,
    'Redo restores the point drag',
  );
  await click(`.track-lock[data-action-id="${pointAction.id}"]`);
  await dragCanvasPoint(await compositionPoint(890, 365), await compositionPoint(890, 385));
  pointAction = (await appState()).actions.find((action) => action.id === pointAction.id);
  assert.equal(pointAction.locked, true, 'point animation has an individual timeline lock');
  assert.ok(
    Math.hypot(pointAction.keyframes.at(-1).value[0] - 140, pointAction.keyframes.at(-1).value[1] - 85) < 0.1,
    'locked point animation prevents geometry edits',
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.seek(${pointAction.start}); })()`,
  );
  await click('.transport .play');
  await delay(350);
  state = await appState();
  assert.ok(state.time > pointAction.start, 'point preview advances from the shared composition clock');
  assert.ok(
    state.evaluated.geometryPoints[1].y > 0 && state.evaluated.geometryPoints[1].y < 70,
    'playback evaluates an intermediate point position',
  );
  await click('.transport .play');
  const exportedPointFrame = await frameHash();
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');
  assert.equal(
    (await appState()).pointEditing,
    false,
    'finishing point editing restores classic selection mode',
  );
  assert.equal(
    await frameHash(),
    exportedPointFrame,
    'point handles and A/B labels stay out of exported frames',
  );

  await clickAtPoint(await compositionPoint(1200, 450));
  assert.equal((await appState()).selectedId, drawnPolyline.id, 'polyline can be selected on its path');
  const solidPolylineHash = await frameHash();
  await setSelect('lae-inspector-panel .vector-style select', 'dashed');
  state = await appState();
  assert.equal(state.objects.find((object) => object.id === drawnPolyline.id).strokeStyle, 'dashed');
  const dashedPolylineHash = await frameHash();
  await setSelect('lae-inspector-panel .vector-style select', 'dotted');
  state = await appState();
  assert.equal(state.objects.find((object) => object.id === drawnPolyline.id).strokeStyle, 'dotted');
  assert.notEqual(await frameHash(), dashedPolylineHash, 'dotted polyline stroke reaches the Pixi renderer');
  await setSelect('lae-inspector-panel .vector-style select', 'solid');
  assert.equal(await frameHash(), solidPolylineHash, 'solid polyline joins render consistently');
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  await clickAt('lae-inspector-panel button[data-geometry-point-index="2"]');
  const polylineBeforeAnimation = (await appState()).objects.find((object) => object.id === drawnPolyline.id);
  const polylineTransformBeforeAnimation = {
    x: polylineBeforeAnimation.x,
    y: polylineBeforeAnimation.y,
    rotation: polylineBeforeAnimation.rotation,
    scaleX: polylineBeforeAnimation.scaleX,
    scaleY: polylineBeforeAnimation.scaleY,
    pivotX: polylineBeforeAnimation.pivotX,
    pivotY: polylineBeforeAnimation.pivotY,
    pivotOffsetX: polylineBeforeAnimation.pivotOffsetX,
    pivotOffsetY: polylineBeforeAnimation.pivotOffsetY,
  };
  const originalPolylineIds = polylineBeforeAnimation.geometryPoints.map((point) => point.id);
  const animatedVertexId = originalPolylineIds[2];
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation au point"]');
  state = await appState();
  let polylinePointAction = state.actions.find(
    (action) => action.kind === 'point' && action.pointId === animatedVertexId,
  );
  assert.ok(polylinePointAction, 'polyline vertices use the shared point animation action');
  assert.deepEqual(
    polylinePointAction.keyframes[0].value,
    polylinePointAction.keyframes.at(-1).value,
    'polyline point animation initializes without movement',
  );
  assert.ok(
    await page.evaluate(
      `[...document.querySelectorAll('.track-action-label')].some(label => label.textContent.includes('Point 3 · Position'))`,
    ),
    'timeline labels the animated polyline vertex by its ordinal',
  );
  await click(`.timeline-keyframe[data-keyframe-id="${polylinePointAction.keyframes.at(-1).id}"]`);
  await click(`.timeline-keyframe[data-keyframe-id="${polylinePointAction.keyframes.at(-1).id}"]`);
  state = await appState();
  assert.equal(state.selectedKeyframeId, polylinePointAction.keyframes.at(-1).id);
  await delay(50);
  const polylineDragStart = await compositionPoint(1200, 450);
  assert.equal(
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); return app.renderer.geometryPointHandleAt(app.project, app.time, ${JSON.stringify(drawnPolyline.id)}, ${polylineDragStart.x} - canvas.left, ${polylineDragStart.y} - canvas.top, ${JSON.stringify(animatedVertexId)}); })()`,
    ),
    animatedVertexId,
    'the selected polyline vertex has a hittable canvas handle at the key time',
  );
  await dragCanvasPoint(polylineDragStart, await compositionPoint(1200, 520));
  state = await appState();
  polylinePointAction = state.actions.find((action) => action.id === polylinePointAction.id);
  assert.ok(
    Math.hypot(
      polylinePointAction.keyframes.at(-1).value[0] - 100,
      polylinePointAction.keyframes.at(-1).value[1] - 70,
    ) < 0.1,
    `the selected third vertex key records the local mouse movement (${JSON.stringify(polylinePointAction.keyframes.at(-1).value)})`,
  );
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.seek(${polylinePointAction.start + polylinePointAction.duration * 0.5}); })()`,
  );
  state = await appState();
  const expectedPolylineMidpoint = [
    [0, 0],
    [50, 50],
    [100, 35],
    [150, 50],
    [200, 0],
  ];
  assert.deepEqual(
    state.evaluated.geometryPoints.map(({ id }) => id),
    originalPolylineIds,
    'polyline point order and IDs stay stable during interpolation',
  );
  assert.ok(
    state.evaluated.geometryPoints.every(
      (point, index) =>
        Math.hypot(
          point.x - expectedPolylineMidpoint[index][0],
          point.y - expectedPolylineMidpoint[index][1],
        ) < 0.01,
    ),
    'only the third vertex moves at the interpolation midpoint',
  );
  assert.deepEqual(
    [
      state.objects.find((object) => object.id === drawnPolyline.id).x,
      state.objects.find((object) => object.id === drawnPolyline.id).y,
      state.objects.find((object) => object.id === drawnPolyline.id).rotation,
      state.objects.find((object) => object.id === drawnPolyline.id).scaleX,
      state.objects.find((object) => object.id === drawnPolyline.id).scaleY,
      state.objects.find((object) => object.id === drawnPolyline.id).pivotX,
      state.objects.find((object) => object.id === drawnPolyline.id).pivotY,
      state.objects.find((object) => object.id === drawnPolyline.id).pivotOffsetX,
      state.objects.find((object) => object.id === drawnPolyline.id).pivotOffsetY,
    ],
    Object.values(polylineTransformBeforeAnimation),
    'vertex animation leaves global transform and pivot unchanged',
  );

  const beforePolylineInsertion = state.evaluated.geometryPoints.map((point) => [point.id, point.x, point.y]);
  const beforePolylineInsertionBase = state.objects
    .find((object) => object.id === drawnPolyline.id)
    .geometryPoints.map((point) => [point.id, point.x, point.y]);
  await rightClickAtPoint(await compositionPoint(1125, 475));
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('.point-context-menu'))`),
    true,
    'right-clicking a polyline segment opens its context menu',
  );
  await clickAt('.point-context-menu button');
  state = await appState();
  const insertedPointId = state.selectedGeometryPointId;
  assert.equal(state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length, 6);
  const insertedPoint = state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints[1];
  assert.ok(
    Math.hypot(insertedPoint.x - 25, insertedPoint.y - 25) < 2,
    `inserted vertex lies at the clicked segment position (${JSON.stringify(insertedPoint)})`,
  );
  assertHandleColor(
    await handleColorAt(1125, 475),
    turquoiseHandle,
    'the inserted polyline vertex is rendered as selected',
  );
  assertHandleColor(
    await handleColorAt(1100, 450),
    orangeHandle,
    'the previously active polyline vertex returns to its normal color after insertion',
  );
  const afterPolylineInsertionEvaluated = state.evaluated.geometryPoints
    .filter((point) => point.id !== insertedPointId)
    .map((point) => [point.id, point.x, point.y]);
  assert.ok(
    afterPolylineInsertionEvaluated.every(
      ([id, x, y], index) =>
        id === beforePolylineInsertion[index][0] &&
        Math.hypot(x - beforePolylineInsertion[index][1], y - beforePolylineInsertion[index][2]) < 0.01,
    ),
    'segment insertion preserves the evaluated polyline appearance at the current time',
  );
  assert.deepEqual(
    state.objects
      .find((object) => object.id === drawnPolyline.id)
      .geometryPoints.filter((point) => point.id !== insertedPointId)
      .map((point) => [point.id, point.x, point.y]),
    beforePolylineInsertionBase,
    'segment insertion preserves the base coordinates of all existing vertices',
  );
  await click('.topbar button[title="Annuler"]');
  assert.equal(
    (await appState()).objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
    5,
    'one Undo removes one inserted vertex',
  );
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.ok(
    state.objects
      .find((object) => object.id === drawnPolyline.id)
      .geometryPoints.some((point) => point.id === insertedPointId),
    'Redo restores the inserted vertex with its stable ID',
  );
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[data-geometry-point-index="1"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[data-geometry-point-index="1"]');
  await delay(50);
  assert.equal((await appState()).selectedGeometryPointId, insertedPointId);
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[aria-label="Supprimer le sommet sélectionné"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[aria-label="Supprimer le sommet sélectionné"]');
  await delay(50);
  state = await appState();
  assert.equal(state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length, 5);
  assert.equal(
    state.selectedGeometryPointId,
    originalPolylineIds[1],
    'deletion selects a surviving adjacent vertex using its stable ID',
  );
  assertHandleColor(
    await handleColorAt(1150, 500),
    turquoiseHandle,
    'the adjacent surviving point is rendered as selected after deletion',
  );
  await click('.topbar button[title="Annuler"]');
  await delay(50);
  assert.equal(
    (await appState()).objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
    6,
  );

  await clickAt('lae-inspector-panel button[data-geometry-point-index="3"]');
  const lockedPolylineAction = state.actions.find(
    (action) => action.kind === 'point' && action.pointId === animatedVertexId,
  );
  await click(`.track-lock[data-action-id="${lockedPolylineAction.id}"]`);
  await rightClickAtPoint(await compositionPoint(1200, 485));
  await click('.point-context-menu button');
  assert.equal(
    (await appState()).objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
    6,
    'a vertex with a locked point animation cannot be deleted',
  );
  await click(`.track-lock[data-action-id="${lockedPolylineAction.id}"]`);
  await clickAt('lae-inspector-panel button[data-geometry-point-index="3"]');
  await rightClickAtPoint(await compositionPoint(1200, 485));
  const secondPolylineDeleteMenu = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { menu: document.querySelector('.point-context-menu')?.textContent?.trim(), selection: app.selectedGeometryPointId, selectedAction: app.selectedActionId, confirmation: app.pointDeletionConfirmation, message: app.pointEditMessage, actions: app.project.actions.filter(action => action.kind === 'point' && action.target === ${JSON.stringify(drawnPolyline.id)}).map(action => ({ pointId: action.pointId, locked: action.locked })) }; })()`,
  );
  await click('.point-context-menu button');
  const secondPolylineDeleteRequest = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { confirmation: app.pointDeletionConfirmation, points: app.selected.geometryPoints.length, actionCount: app.project.actions.filter(action => action.kind === 'point' && action.pointId === ${JSON.stringify(animatedVertexId)}).length }; })()`,
  );
  await delay(50);
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('[role="alertdialog"]'))`),
    true,
    `deleting an animated vertex asks for confirmation (${JSON.stringify({ menu: secondPolylineDeleteMenu, afterRequest: secondPolylineDeleteRequest })})`,
  );
  await click('[role="alertdialog"] button:first-of-type');
  assert.equal(
    (await appState()).objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
    6,
    'canceling animated vertex deletion preserves the vertex',
  );
  await rightClickAtPoint(await compositionPoint(1200, 485));
  await click('.point-context-menu button');
  await delay(50);
  await click('[role="alertdialog"] button.danger');
  state = await appState();
  assert.equal(state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length, 5);
  assert.equal(
    state.actions.some((action) => action.kind === 'point' && action.pointId === animatedVertexId),
    false,
    'confirmed deletion removes only the deleted vertex animation',
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.ok(
    state.objects
      .find((object) => object.id === drawnPolyline.id)
      .geometryPoints.some((point) => point.id === animatedVertexId),
  );
  assert.ok(state.actions.some((action) => action.kind === 'point' && action.pointId === animatedVertexId));
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');
  const polylineExportRestoreState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const action = app.project.actions.find(item => item.kind === 'point' && item.pointId === ${JSON.stringify(animatedVertexId)}); return { duration: app.project.duration, action: structuredClone(action) }; })()`,
  );

  const exportAnimatedPolyline = async (format, fileName) => {
    console.log(`E2E exporting animated polyline as ${format}`);
    await click('.video-export-trigger');
    await page.evaluate(
      `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); for (let attempt = 0; attempt < 100 && app.videoToolsChecking; attempt++) await new Promise(resolve => setTimeout(resolve, 50)); })()`,
    );
    await setSelect('.video-export-options select', format);
    await setSelect('.video-export-options > label:nth-child(3) select', 'hd');
    await setSelect('.video-export-options > label:nth-child(4) select', '24');
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const input = document.querySelector('[aria-label="Nom du fichier"]'); if (!input) throw new Error('Missing video filename input'); input.value = ${JSON.stringify(fileName)}; input.dispatchEvent(new Event('input', { bubbles: true })); app.project.duration = 0.125; const action = app.project.actions.find(item => item.kind === 'point' && item.pointId === ${JSON.stringify(animatedVertexId)}); action.start = 0; action.duration = 0.125; action.keyframes[0].time = 0; action.keyframes[0].value = [100, 0]; action.keyframes.at(-1).time = 0.125; action.keyframes.at(-1).value = [100, 70]; app.changeDetector.detectChanges(); })()`,
    );
    const downloadStarted = page.waitForEvent(
      'Browser.downloadWillBegin',
      (event) => event.suggestedFilename === `${fileName}.${format}`,
    );
    const downloadCompleted = downloadStarted.then((start) =>
      page.waitForEvent(
        'Browser.downloadProgress',
        (event) => event.guid === start.guid && (event.state === 'completed' || event.state === 'canceled'),
      ),
    );
    await click('.video-export-actions button.primary');
    let result;
    for (let attempt = 0; attempt < 400; attempt += 1) {
      result = await page.evaluate(
        `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { status: app.videoExportStatus, error: app.videoExportError, result: app.videoResult }; })()`,
      );
      if (result.status === 'complete' || result.status === 'error') break;
      await delay(50);
    }
    assert.equal(result.status, 'complete', `${format} polyline export completes: ${result.error}`);
    assert.equal(result.result.frameCount, 3, `${format} polyline export contains three sampled frames`);
    assert.equal(result.result.outputPath, `${fileName}.${format}`);
    const startedDownload = await downloadStarted;
    const completedDownload = await downloadCompleted;
    assert.equal(startedDownload.suggestedFilename, result.result.outputPath);
    assert.equal(
      completedDownload.state,
      'completed',
      `${format} browser download completes (event=${JSON.stringify(completedDownload)})`,
    );
    const path = join(downloads, result.result.outputPath);
    let contents;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        contents = await readFile(path);
        break;
      } catch {
        await delay(50);
      }
    }
    assert.ok(contents?.length, `${format} polyline video reaches the browser download folder`);
    await click('.video-export-actions button:first-of-type');
    console.log(`E2E downloaded animated polyline ${format}`);
    return { path, contents };
  };
  const animatedPolylineMov = await exportAnimatedPolyline('mov', 'polyline animated');
  const animatedPolylineMp4 = await exportAnimatedPolyline('mp4', 'polyline standard');
  await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.project.duration = ${polylineExportRestoreState.duration}; const current = app.project.actions.find(item => item.id === ${JSON.stringify(polylineExportRestoreState.action.id)}); Object.assign(current, ${JSON.stringify(polylineExportRestoreState.action)}); app.time = Math.min(app.time, app.project.duration); app.render(); app.changeDetector.detectChanges(); })()`,
  );
  console.log('E2E restored the project after the short polyline exports');
  const probePolylineVideo = async (path) =>
    JSON.parse(
      await runCapture('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,pix_fmt,nb_frames',
        '-of',
        'json',
        path,
      ]),
    ).streams[0];
  const polylineMovProbe = await probePolylineVideo(animatedPolylineMov.path);
  const polylineMp4Probe = await probePolylineVideo(animatedPolylineMp4.path);
  assert.equal(polylineMovProbe.codec_name, 'qtrle');
  assert.equal(polylineMovProbe.pix_fmt, 'argb');
  assert.equal(polylineMp4Probe.codec_name, 'h264');
  assert.equal(polylineMp4Probe.pix_fmt, 'yuv420p');
  const decodePolylineVideo = (path) =>
    runCaptureBuffer('ffmpeg', [
      '-v',
      'error',
      '-i',
      path,
      '-frames:v',
      '3',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ]);
  const movPolylineFrames = await decodePolylineVideo(animatedPolylineMov.path);
  const mp4PolylineFrames = await decodePolylineVideo(animatedPolylineMp4.path);
  const frameBytes = 1280 * 720 * 4;
  assert.equal(movPolylineFrames.length, frameBytes * 3);
  assert.equal(mp4PolylineFrames.length, frameBytes * 3);
  assert.equal(movPolylineFrames[3], 0, 'polyline MOV keeps transparent composition pixels');
  assert.equal(mp4PolylineFrames[3], 255, 'polyline MP4 applies an opaque background');
  const changedPixelsInPolylineRegion = (frames) => {
    let changed = 0;
    for (let y = 285; y < 365; y += 1) {
      for (let x = 710; x < 890; x += 1) {
        const pixelOffset = (y * 1280 + x) * 4;
        if (
          [0, 1, 2, 3].some(
            (channel) =>
              Math.abs(frames[pixelOffset + channel] - frames[frameBytes * 2 + pixelOffset + channel]) > 3,
          )
        ) {
          changed += 1;
        }
      }
    }
    return changed;
  };
  assert.ok(changedPixelsInPolylineRegion(movPolylineFrames) > 0, 'decoded MOV frames show vertex animation');
  assert.ok(changedPixelsInPolylineRegion(mp4PolylineFrames) > 0, 'decoded MP4 frames show vertex animation');
  console.log('E2E verified animated polyline pixels in transparent MOV and MP4 frames');

  await clickAtPoint(await compositionPoint(1200, 485));
  assert.equal((await appState()).selectedId, drawnPolyline.id);
  if (!(await appState()).pointEditing) {
    await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  }
  const deletePolylineVertex = async (ordinal, expectedCount) => {
    const pointSelector = `lae-inspector-panel button[data-geometry-point-index="${ordinal - 1}"]`;
    await page.evaluate(
      `document.querySelector(${JSON.stringify(pointSelector)})?.scrollIntoView({ block: 'center', inline: 'nearest' })`,
    );
    await clickAt(pointSelector);
    await delay(50);
    let beforeDeletion = await appState();
    assert.equal(
      beforeDeletion.selectedGeometryPointId,
      beforeDeletion.objects.find((object) => object.id === drawnPolyline.id).geometryPoints[ordinal - 1].id,
      `point ${ordinal} is selected before deletion`,
    );
    assert.equal(
      await page.evaluate(
        `document.querySelector('[aria-label="Supprimer le sommet sélectionné"]').disabled`,
      ),
      false,
      `point ${ordinal} is deletable while the polyline has more than two vertices`,
    );
    await clickAt('lae-inspector-panel button[aria-label="Supprimer le sommet sélectionné"]');
    for (let attempt = 0; attempt < 20; attempt += 1) {
      state = await appState();
      if (
        state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length === expectedCount
      )
        break;
      await delay(25);
    }
    assert.equal(
      state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
      expectedCount,
      `deleting point ${ordinal} reduces the polyline to ${expectedCount} vertices`,
    );
  };
  await deletePolylineVertex(6, 5);
  await deletePolylineVertex(5, 4);
  await deletePolylineVertex(1, 3);
  await deletePolylineVertex(1, 2);
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === drawnPolyline.id).geometryPoints.length,
    2,
    'polyline point deletion stops at two vertices without removing the animated one',
  );
  assert.equal(
    await page.evaluate(`document.querySelector('[aria-label="Supprimer le sommet sélectionné"]').disabled`),
    true,
    'the final two polyline vertices cannot be reduced to one',
  );
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');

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
  await clickAt('.shape-tool-menu button:nth-child(4)');
  const countBeforeRightClick = (await appState()).objects.length;
  const pendingLineStart = await compositionPoint(180, 400);
  await clickAtPoint(pendingLineStart);
  await page.evaluate(
    `window.__shapeContextMenuPrevented = false; document.addEventListener('contextmenu', event => { window.__shapeContextMenuPrevented = event.defaultPrevented; }, { once: true });`,
  );
  await rightClickAtPoint(await compositionPoint(260, 440));
  state = await appState();
  assert.equal(state.drawingTool, null, 'right click exits drawing mode');
  assert.equal(state.objects.length, countBeforeRightClick, 'right click discards unfinished geometry');
  assert.equal(
    await page.evaluate('window.__shapeContextMenuPrevented'),
    true,
    'right click suppresses the browser context menu',
  );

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
  assert.equal(vectorProject.version, 5, 'animated clips use the current project schema');
  assert.ok(
    vectorProject.actions.some((action) => action.kind === 'point' && action.locked),
    'locked point animation is persisted independently',
  );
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
  await vectorProjectChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, vectorProjectFile)]);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    state = await appState();
    if (!state.dirty && state.objects.length === vectorProject.objects.length) break;
    await delay(50);
  }
  assert.ok(state.objects.some((object) => object.kind === 'arrow'));
  assert.ok(state.objects.some((object) => object.kind === 'triangle'));
  assert.deepEqual(
    state.actions.map(({ duration: _duration, ...action }) => action),
    vectorProject.actions.map(({ duration: _duration, ...action }) => action),
    'reopening retains vector animations and other project actions',
  );
  state.actions.forEach((action, index) => {
    assert.ok(
      Math.abs(action.duration - vectorProject.actions[index].duration) < 1e-8,
      'reopened animation duration matches its saved keyframe span',
    );
  });
  assert.ok(
    state.objects
      .find((object) => object.id === drawnHorizontal.id)
      .geometryPoints.every((point) => point.id),
    'reopening restores stable geometry point identifiers',
  );

  const stageCanvas = 'lae-root canvas';
  const zoomInput = 'input[aria-label="Zoom de la scène en pourcentage"]';
  const getCanvasTransform = () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector(${JSON.stringify(stageCanvas)}).getBoundingClientRect(); const view = app.renderer.viewOffset; return { zoom: app.zoom, field: document.querySelector(${JSON.stringify(zoomInput)}).value, view, canvas: { left: canvas.left, top: canvas.top, width: canvas.width, height: canvas.height }, history: app.undoHistory.length, playing: app.playing, timelineZoom: document.querySelector('.zoom-value').textContent.trim() }; })()`,
    );
  const sceneToScreen = (x, y) =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector(${JSON.stringify(stageCanvas)}).getBoundingClientRect(); const view = app.renderer.viewOffset; return { x: canvas.left + view.x + ${x} * app.zoom, y: canvas.top + view.y + ${y} * app.zoom }; })()`,
    );
  const safeObjectPoint = (objectId) =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.evaluatedSelected; const canvas = document.querySelector('canvas').getBoundingClientRect(); const view = app.renderer.viewOffset; const ratios = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75]; for (const rx of ratios) for (const ry of ratios) { const sceneX = object.x + object.width * rx; const sceneY = object.y + object.height * ry; const x = view.x + sceneX * app.zoom; const y = view.y + sceneY * app.zoom; if (!app.renderer.selectionHandleAt(app.project, app.time, ${JSON.stringify(objectId)}, x, y) && app.renderer.pickObject(app.project, app.time, x, y)?.id === ${JSON.stringify(objectId)}) return { x: canvas.left + x, y: canvas.top + y }; } throw new Error('No safe interior point found for the selected object.'); })()`,
    );
  const sceneAtScreen = (x, y) =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector(${JSON.stringify(stageCanvas)}).getBoundingClientRect(); const view = app.renderer.viewOffset; return { x: ((${x} - canvas.left) - view.x) / app.zoom, y: ((${y} - canvas.top) - view.y) / app.zoom }; })()`,
    );
  const wheelAt = async (x, y, deltaY) => {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY,
    });
    await delay(50);
  };
  const setCanvasZoomPercent = async (percent) =>
    page.evaluate(
      `(() => { const input = document.querySelector(${JSON.stringify(zoomInput)}); input.focus(); input.value = ${JSON.stringify(String(percent))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
  const projectNavigationSnapshot = () =>
    page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { objects: JSON.stringify(app.project.objects), actions: JSON.stringify(app.project.actions), projectSize: [app.project.width, app.project.height], undoDepth: app.undoHistory.length }; })()`,
    );

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  const navigationProjectBefore = await projectNavigationSnapshot();
  const initialView = await getCanvasTransform();
  const initialExport = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.exportFrames(app.project, 1).then(frames => frames[0]); })()`,
  );
  const wheelAnchor = {
    x: Math.round(initialView.canvas.left + initialView.canvas.width * 0.42),
    y: Math.round(initialView.canvas.top + initialView.canvas.height * 0.43),
  };
  const sceneBeforeWheel = await sceneAtScreen(wheelAnchor.x, wheelAnchor.y);
  const renderBeforeWheel = await frameHash();
  await wheelAt(wheelAnchor.x, wheelAnchor.y, -100);
  let wheelView = await getCanvasTransform();
  assert.ok(
    Math.abs(wheelView.zoom / initialView.zoom - 1.2) < 0.003,
    'wheel up zooms by the multiplicative 1.2 step',
  );
  assert.ok(
    Math.abs(Number(wheelView.field) / (initialView.zoom * 100 * 1.2) - 1) < 0.003,
    'wheel updates the percentage control immediately',
  );
  const sceneAfterWheel = await sceneAtScreen(wheelAnchor.x, wheelAnchor.y);
  assert.ok(
    Math.hypot(sceneAfterWheel.x - sceneBeforeWheel.x, sceneAfterWheel.y - sceneBeforeWheel.y) < 0.02,
    'wheel zoom keeps the scene point under the pointer',
  );
  assert.notEqual(await frameHash(), renderBeforeWheel, 'wheel zoom changes the rendered canvas output');
  const scrollYBeforeWheel = await page.evaluate('window.scrollY');
  assert.equal(scrollYBeforeWheel, 0, 'canvas zoom does not scroll the page');
  await wheelAt(wheelAnchor.x, wheelAnchor.y, 100);
  wheelView = await getCanvasTransform();
  assert.ok(Math.abs(wheelView.zoom - initialView.zoom) < 0.0001, 'wheel down restores the previous zoom');

  await setCanvasZoomPercent(250);
  wheelView = await getCanvasTransform();
  assert.equal(wheelView.zoom, 2.5, 'manual percentage entry updates the renderer immediately');
  assert.equal(Number(wheelView.field), 250);
  await clickAt('.canvas-zoom-controls button[aria-label="Réduire le zoom"]');
  assert.ok(Math.abs((await getCanvasTransform()).zoom - 2.5 / 1.2) < 0.0001);
  await clickAt('.canvas-zoom-controls button[aria-label="Augmenter le zoom"]');
  assert.ok(Math.abs((await getCanvasTransform()).zoom - 2.5) < 0.0001);
  await setCanvasZoomPercent(2000);
  await page.evaluate(`document.querySelector(${JSON.stringify(zoomInput)}).blur()`);
  assert.equal((await getCanvasTransform()).zoom, 16, 'manual zoom is capped at 1600 percent');
  await wheelAt(wheelAnchor.x, wheelAnchor.y, -100);
  assert.equal((await getCanvasTransform()).zoom, 16, 'wheel zoom respects the maximum');
  await setCanvasZoomPercent(1);
  await page.evaluate(`document.querySelector(${JSON.stringify(zoomInput)}).blur()`);
  assert.equal((await getCanvasTransform()).zoom, 0.1, 'manual zoom is clamped to 10 percent');
  await wheelAt(wheelAnchor.x, wheelAnchor.y, 100);
  assert.equal((await getCanvasTransform()).zoom, 0.1, 'wheel zoom respects the minimum');
  await clickAt('.canvas-zoom-controls button[title="Afficher à 100 %"]');
  assert.equal((await getCanvasTransform()).zoom, 1, '100 percent control resets the scene zoom');
  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  wheelView = await getCanvasTransform();
  assert.ok(wheelView.zoom < 1);
  assert.ok(Math.abs(wheelView.view.x + 960 * wheelView.zoom - wheelView.canvas.width / 2) < 0.1);
  assert.ok(Math.abs(wheelView.view.y + 540 * wheelView.zoom - wheelView.canvas.height / 2) < 0.1);
  assert.deepEqual(
    await projectNavigationSnapshot(),
    navigationProjectBefore,
    'zoom controls do not edit project data or history',
  );

  const viewBeforeMiddlePan = await getCanvasTransform();
  const panStart = { x: viewBeforeMiddlePan.canvas.left + 80, y: viewBeforeMiddlePan.canvas.top + 70 };
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: panStart.x,
    y: panStart.y,
    buttons: 0,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: panStart.x,
    y: panStart.y,
    button: 'middle',
    buttons: 4,
    clickCount: 1,
  });
  for (let step = 1; step <= 8; step += 1) {
    await page.command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: panStart.x + (43 * step) / 8,
      y: panStart.y + (27 * step) / 8,
      buttons: 4,
    });
  }
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: panStart.x + 43,
    y: panStart.y + 27,
    button: 'middle',
    buttons: 0,
    clickCount: 1,
  });
  let pannedView = await getCanvasTransform();
  assert.ok(
    Math.abs(pannedView.view.x - viewBeforeMiddlePan.view.x - 43) < 0.1,
    `middle-button pan moves the view horizontally: ${JSON.stringify({ before: viewBeforeMiddlePan.view, after: pannedView.view })}`,
  );
  assert.ok(
    Math.abs(pannedView.view.y - viewBeforeMiddlePan.view.y - 27) < 0.1,
    `middle-button pan moves the view vertically: ${JSON.stringify({ before: viewBeforeMiddlePan.view, after: pannedView.view })}`,
  );
  assert.deepEqual(
    await projectNavigationSnapshot(),
    navigationProjectBefore,
    'middle-button panning does not edit objects or undo history',
  );

  const spacePanStart = { x: pannedView.canvas.left + 100, y: pannedView.canvas.top + 80 };
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: spacePanStart.x,
    y: spacePanStart.y,
    buttons: 0,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: ' ',
    code: 'Space',
    windowsVirtualKeyCode: 32,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: spacePanStart.x,
    y: spacePanStart.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: spacePanStart.x - 31,
    y: spacePanStart.y + 19,
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: spacePanStart.x - 31,
    y: spacePanStart.y + 19,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: ' ',
    code: 'Space',
    windowsVirtualKeyCode: 32,
  });
  pannedView = await getCanvasTransform();
  assert.ok(Math.abs(pannedView.view.x - viewBeforeMiddlePan.view.x - 12) < 0.1);
  assert.ok(Math.abs(pannedView.view.y - viewBeforeMiddlePan.view.y - 46) < 0.1);
  assert.equal(pannedView.playing, false, 'space-drag navigation does not start timeline playback');
  assert.deepEqual(
    await projectNavigationSnapshot(),
    navigationProjectBefore,
    'space-drag panning does not edit project data or undo history',
  );
  assert.equal(
    pannedView.timelineZoom,
    initialView.timelineZoom,
    'canvas navigation does not change timeline zoom',
  );

  const exportAfterNavigation = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.exportFrames(app.project, 1).then(frames => frames[0]); })()`,
  );
  assert.equal(exportAfterNavigation, initialExport, 'view navigation does not alter rendered export frames');

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  await clickAt('.canvas-zoom-controls button[title="Afficher à 100 %"]');
  const sceneCenter = await sceneAtScreen(
    (await getCanvasTransform()).canvas.left + (await getCanvasTransform()).canvas.width / 2,
    (await getCanvasTransform()).canvas.top + (await getCanvasTransform()).canvas.height / 2,
  );
  await click(shapeButton);
  await delay(50);
  await clickAt('.shape-tool-menu button:nth-child(4)');
  const lineStartPoint = { x: sceneCenter.x - 30, y: sceneCenter.y - 20 };
  await clickAtPoint(await sceneToScreen(lineStartPoint.x, lineStartPoint.y));
  const zoomBetweenPoint = await sceneToScreen(lineStartPoint.x, lineStartPoint.y);
  await wheelAt(zoomBetweenPoint.x, zoomBetweenPoint.y, -100);
  await clickAtPoint(await sceneToScreen(lineStartPoint.x + 60, lineStartPoint.y + 40));
  state = await appState();
  const lineDrawnAcrossZoom = state.objects.at(-1);
  assert.equal(lineDrawnAcrossZoom.kind, 'line');
  assert.ok(
    Math.abs(lineDrawnAcrossZoom.width - 60) < 0.1 && Math.abs(lineDrawnAcrossZoom.height - 40) < 0.1,
    'a pending line keeps its scene start point while zoom changes',
  );

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  await clickAt('.canvas-zoom-controls button[title="Afficher à 100 %"]');
  const viewForPanDrawing = await getCanvasTransform();
  const panDrawingCenter = await sceneAtScreen(
    viewForPanDrawing.canvas.left + viewForPanDrawing.canvas.width / 2,
    viewForPanDrawing.canvas.top + viewForPanDrawing.canvas.height / 2,
  );
  await click(shapeButton);
  await delay(50);
  await clickAt('.shape-tool-menu button:nth-child(5)');
  const horizontalStart = { x: panDrawingCenter.x - 50, y: panDrawingCenter.y };
  await clickAtPoint(await sceneToScreen(horizontalStart.x, horizontalStart.y));
  const panDrawOrigin = await getCanvasTransform();
  const panDrawAt = {
    x: panDrawOrigin.canvas.left + panDrawOrigin.canvas.width / 2,
    y: panDrawOrigin.canvas.top + panDrawOrigin.canvas.height / 2,
  };
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: panDrawAt.x,
    y: panDrawAt.y,
    button: 'middle',
    buttons: 4,
    clickCount: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: panDrawAt.x + 38,
    y: panDrawAt.y + 12,
    buttons: 4,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: panDrawAt.x + 38,
    y: panDrawAt.y + 12,
    button: 'middle',
    buttons: 0,
    clickCount: 1,
  });
  await clickAtPoint(await sceneToScreen(horizontalStart.x + 80, horizontalStart.y + 70));
  state = await appState();
  const lineDrawnAcrossPan = state.objects.at(-1);
  assert.equal(lineDrawnAcrossPan.kind, 'line');
  assert.ok(
    Math.abs(lineDrawnAcrossPan.width - 80) < 0.1 && lineDrawnAcrossPan.height === 0,
    'a pending horizontal line keeps its scene start through view panning',
  );

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  await clickAt('.canvas-zoom-controls button[title="Afficher à 100 %"]');
  const creationView = await getCanvasTransform();
  const creationCenter = await sceneAtScreen(
    creationView.canvas.left + creationView.canvas.width / 2,
    creationView.canvas.top + creationView.canvas.height / 2,
  );
  await click(shapeButton);
  await delay(50);
  await clickAt('.shape-tool-menu button:nth-child(1)');
  await clickAtPoint(await sceneToScreen(creationCenter.x - 40, creationCenter.y - 30));
  await clickAtPoint(await sceneToScreen(creationCenter.x + 40, creationCenter.y + 30));
  const selectableShape = (await appState()).objects.at(-1);
  assert.equal(selectableShape.kind, 'rect');
  await clickAt('.topbar button[title="Mode sélection"]');
  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  await setCanvasZoomPercent(50);
  await delay(50);
  const selectAtFifty = await safeObjectPoint(selectableShape.id);
  await clickAtPoint(selectAtFifty);
  state = await appState();
  assert.equal(state.selectedId, selectableShape.id, 'objects remain selectable at 50 percent zoom');
  await delay(50);
  const handleSizeAtFifty = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const handles = app.renderer.getSelectionHandles(app.evaluatedSelected); return Math.hypot(handles.rotate.x - handles.top.x, handles.rotate.y - handles.top.y); })()`,
  );
  assert.ok(
    Math.abs(handleSizeAtFifty - 24) < 0.01,
    'selection rotation handle remains screen-sized at 50 percent',
  );
  const objectBeforeScaledMove = state.objects.find((object) => object.id === selectableShape.id);
  const moveStartAtFifty = await safeObjectPoint(selectableShape.id);
  await dragCanvasPoint(moveStartAtFifty, { x: moveStartAtFifty.x + 10, y: moveStartAtFifty.y });
  state = await appState();
  const scaledMoveDelta =
    state.objects.find((object) => object.id === selectableShape.id).x - objectBeforeScaledMove.x;
  assert.ok(
    Math.abs(scaledMoveDelta - 20) < 0.1,
    `object movement maps screen pixels to scene coordinates at 50 percent (delta=${scaledMoveDelta})`,
  );

  await setCanvasZoomPercent(400);
  await delay(50);
  const handleSizeAtFourHundred = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const handles = app.renderer.getSelectionHandles(app.evaluatedSelected); return Math.hypot(handles.rotate.x - handles.top.x, handles.rotate.y - handles.top.y); })()`,
  );
  assert.ok(
    Math.abs(handleSizeAtFourHundred - handleSizeAtFifty) < 0.01,
    'selection handles keep the same apparent size at 400 percent',
  );
  const moveStartAtFourHundred = await safeObjectPoint(selectableShape.id);
  await dragCanvasPoint(moveStartAtFourHundred, {
    x: moveStartAtFourHundred.x + 20,
    y: moveStartAtFourHundred.y - 20,
  });
  state = await appState();
  assert.ok(
    Math.abs(
      state.objects.find((object) => object.id === selectableShape.id).x - objectBeforeScaledMove.x - 25,
    ) < 0.1,
    'object movement maps screen pixels to scene coordinates at 400 percent',
  );

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  const existingObjectIds = new Set((await appState()).objects.map((object) => object.id));
  await click(shapeButton);
  await delay(50);
  const manyPointToolIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Polyligne')))`,
  );
  assert.ok(manyPointToolIndex >= 0);
  await clickAt(`.shape-tool-menu button:nth-child(${manyPointToolIndex + 1})`);
  assert.equal((await appState()).drawingTool, 'polyline');
  const manyPointPolylineVertices = Array.from({ length: 10 }, (_, index) => [
    1400 + index * 35,
    540 + (index % 2) * 55,
  ]);
  for (const [x, y] of manyPointPolylineVertices) await clickAtPoint(await compositionPoint(x, y));
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  state = await appState();
  const manyPointPolyline = state.objects.find(
    (object) => object.kind === 'polyline' && !existingObjectIds.has(object.id),
  );
  assert.ok(manyPointPolyline, 'the temporary polyline was created in the scene');
  assert.equal(
    manyPointPolyline.geometryPoints.length,
    10,
    'the layout test uses a real ten-vertex polyline',
  );
  await click('.topbar button[title="Mode sélection"]');
  await clickAtPoint(await compositionPoint(1415, 565));
  assert.equal((await appState()).selectedId, manyPointPolyline.id);
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  const pointColorAt = async (index) =>
    renderedCanvasPixelAt(await compositionPoint(...manyPointPolylineVertices[index]));
  await delay(50);
  assertHandleColor(await pointColorAt(0), turquoiseHandle, 'the initially selected vertex is turquoise');
  assertHandleColor(await pointColorAt(5), orangeHandle, 'an unselected vertex keeps its normal color');
  const sixthPointId = manyPointPolyline.geometryPoints[5].id;
  const sixthPointSelector = 'lae-inspector-panel button[data-geometry-point-index="5"]';
  await page.evaluate(
    `document.querySelector(${JSON.stringify(sixthPointSelector)})?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt(sixthPointSelector);
  await delay(50);
  assert.equal((await appState()).selectedGeometryPointId, sixthPointId);
  assertHandleColor(
    await pointColorAt(5),
    turquoiseHandle,
    'the inspector selection highlights vertex 6 in Pixi',
  );
  assertHandleColor(await pointColorAt(0), orangeHandle, 'the previous vertex loses its highlight');
  const tenthPointId = manyPointPolyline.geometryPoints[9].id;
  await clickAtPoint(await compositionPoint(...manyPointPolylineVertices[9]));
  await delay(50);
  assert.equal((await appState()).selectedGeometryPointId, tenthPointId);
  assertHandleColor(await pointColorAt(9), turquoiseHandle, 'canvas selection highlights vertex 10 in Pixi');
  assertHandleColor(
    await pointColorAt(5),
    orangeHandle,
    'the previous canvas vertex returns to its normal color',
  );
  const assertPointInspectorLayout = async (width, height, expectTwoCoordinateColumns) => {
    await page.command('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(100);
    const layout = await page.evaluate(
      `(() => { const inspector = document.querySelector('.inspector'); const coordinates = document.querySelector('.geometry-point-coordinates'); const styles = getComputedStyle(coordinates); return { inspectorWidth: inspector.clientWidth, inspectorScrollWidth: inspector.scrollWidth, inspectorHeight: inspector.clientHeight, inspectorScrollHeight: inspector.scrollHeight, pointButtons: document.querySelectorAll('.point-choice-list button').length, coordinateColumns: styles.gridTemplateColumns.split(' ').length, coordinateScrollWidth: coordinates.scrollWidth, coordinateClientWidth: coordinates.clientWidth }; })()`,
    );
    assert.equal(layout.pointButtons, 10);
    assert.ok(
      layout.inspectorScrollWidth <= layout.inspectorWidth + 1,
      `ten point controls have no horizontal inspector overflow at ${width}px (${JSON.stringify(layout)})`,
    );
    assert.ok(layout.inspectorScrollHeight > layout.inspectorHeight, 'point controls use vertical scrolling');
    assert.equal(
      layout.coordinateColumns,
      expectTwoCoordinateColumns ? 2 : 1,
      `X/Y fields adapt to the inspector width at ${width}px (${JSON.stringify(layout)})`,
    );
    assert.ok(layout.coordinateScrollWidth <= layout.coordinateClientWidth + 1);
  };
  await assertPointInspectorLayout(600, 700, false);
  await assertPointInspectorLayout(1280, 800, true);
  await page.command('Emulation.clearDeviceMetricsOverride');
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[aria-label="Terminer l’édition des points"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');
  await delay(50);
  assert.equal((await appState()).pointEditing, false);
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[aria-label="Supprimer l’objet"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[aria-label="Supprimer l’objet"]');
  await delay(50);
  assert.equal(
    (await appState()).objects.some((object) => object.id === manyPointPolyline.id),
    false,
    'temporary ten-vertex layout fixture is removed through the inspector',
  );

  await page.command('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(100);
  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');

  const previewBezierAnchors = [
    [820, 600],
    [900, 540],
    [1000, 620],
  ];
  const previewBezierCursor = [1110, 560];
  for (const zoomPercent of [25, 50, 54.26, 100, 150, 200]) {
    await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
    await setCanvasZoomPercent(zoomPercent);
    await delay(250);
    await click(shapeButton);
    await delay(50);
    const previewToolIndex = await page.evaluate(
      `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Courbe de Bézier')))`,
    );
    assert.ok(previewToolIndex >= 0, `Bezier preview tool is available at ${zoomPercent}%`);
    await clickAt(`.shape-tool-menu button:nth-child(${previewToolIndex + 1})`);
    await clickAtPoint(await compositionPoint(...previewBezierAnchors[0]));

    if (zoomPercent === 54.26) {
      const view = await getCanvasTransform();
      const panStart = {
        x: view.canvas.left + view.canvas.width / 2,
        y: view.canvas.top + view.canvas.height / 2,
      };
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: panStart.x,
        y: panStart.y,
        buttons: 0,
      });
      await page.command('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: panStart.x,
        y: panStart.y,
        button: 'middle',
        buttons: 4,
        clickCount: 1,
      });
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: panStart.x + 37,
        y: panStart.y + 23,
        buttons: 4,
      });
      await page.command('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: panStart.x + 37,
        y: panStart.y + 23,
        button: 'middle',
        buttons: 0,
        clickCount: 1,
      });
      assert.deepEqual(
        await getCanvasTransform().then(({ view: { x, y } }) => [x - view.view.x, y - view.view.y]),
        [37, 23],
        'the view can be panned while a Bezier curve is under construction',
      );
    }

    const previewBeforeNextAnchor = await captureViewportPixels(page);
    for (const point of previewBezierAnchors.slice(1)) {
      await clickAtPoint(await compositionPoint(...point));
    }
    await moveMouse(await compositionPoint(...previewBezierCursor));
    const expectedPreviewAnchor = await compositionPoint(...previewBezierAnchors[1]);
    const renderedPreview = await captureViewportPixels(page);
    assert.equal(
      screenNeighborhoodChanged(previewBeforeNextAnchor, renderedPreview, expectedPreviewAnchor),
      true,
      `actual Chromium pixels change at the clicked Bezier anchor when its preview is rendered at ${zoomPercent}%`,
    );
    const pendingPreview = await appState();
    assert.equal(pendingPreview.constructionPointCount, previewBezierAnchors.length);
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
    await delay(50);
    assert.equal((await appState()).constructionPointCount, 0, 'Escape cancels Bezier preview construction');
    assert.equal(
      screenNeighborhoodChanged(renderedPreview, await captureViewportPixels(page), expectedPreviewAnchor),
      true,
      `Escape removes the preview pixels at ${zoomPercent}%`,
    );
  }

  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');

  const bezierPoints = [
    [1200, 360],
    [1310, 300],
    [1420, 370],
    [1530, 310],
  ];
  const bezierFrameBefore = await frameHash();
  const bezierScreenBefore = await captureViewportPixels(page);
  await click(shapeButton);
  await delay(50);
  const bezierToolIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Courbe de Bézier')))`,
  );
  assert.ok(bezierToolIndex >= 0, 'shape menu exposes the Bezier tool');
  await clickAt(`.shape-tool-menu button:nth-child(${bezierToolIndex + 1})`);
  await moveMouse(await compositionPoint(...bezierPoints[0]));
  for (const point of bezierPoints) await clickAtPoint(await compositionPoint(...point));
  state = await appState();
  assert.equal(
    state.constructionPointCount,
    bezierPoints.length,
    `all canvas clicks reach Bezier construction: ${JSON.stringify(state)}`,
  );
  assert.equal(
    state.objects.some((object) => object.kind === 'bezier'),
    false,
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await delay(50);
  state = await appState();
  const drawnBezier = state.objects.find((object) => object.kind === 'bezier');
  assert.ok(
    drawnBezier,
    `Enter creates the Bezier curve from real canvas clicks (tool=${state.drawingTool}, objects=${state.objects.length})`,
  );
  assert.equal(drawnBezier.geometryPoints.length, 4);
  for (const [index, point] of bezierPoints.entries()) {
    const geometryPoint = drawnBezier.geometryPoints[index];
    assert.ok(
      Math.abs(drawnBezier.x - drawnBezier.width / 2 + geometryPoint.x - point[0]) < 0.001 &&
        Math.abs(drawnBezier.y - drawnBezier.height / 2 + geometryPoint.y - point[1]) < 0.001,
      `final Bezier anchor ${index + 1} matches its clicked composition coordinate`,
    );
  }
  assert.equal(
    new Set(
      drawnBezier.geometryPoints
        .flatMap((point) => [point.id, point.incomingTangent?.id, point.outgoingTangent?.id])
        .filter(Boolean),
    ).size,
    10,
  );
  assert.notEqual(
    await frameHash(),
    bezierFrameBefore,
    'the cubic path is visible in the rendered export frame',
  );
  assert.equal(
    screenNeighborhoodChanged(
      bezierScreenBefore,
      await captureViewportPixels(page),
      await compositionPoint(...bezierPoints[0]),
    ),
    true,
    'the final curve is visible on the screen at the same clicked anchor',
  );

  await click('.topbar button[title="Mode sélection"]');
  await clickAtPoint(await compositionPoint(...bezierPoints[1]));
  assert.equal((await appState()).selectedId, drawnBezier.id, 'the rendered Bezier path can be selected');
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  const bezierMiddleId = drawnBezier.geometryPoints[1].id;
  await clickAt('lae-inspector-panel button[data-geometry-point-index="1"]');
  state = await appState();
  assert.equal(state.selectedGeometryPointId, bezierMiddleId);
  assert.ok(state.evaluated.geometryPoints[1].incomingTangent);
  assert.ok(state.evaluated.geometryPoints[1].outgoingTangent);
  const bezierAnchorPixel = await renderedCanvasPixelAt(await compositionPoint(...bezierPoints[1]));
  assertHandleColor(bezierAnchorPixel, turquoiseHandle, 'the selected Bezier anchor is rendered turquoise');

  const firstBezierSegment = drawnBezier.geometryPoints.slice(0, 2);
  const insertionT = 0.6;
  const bezierAt = (start, end, progress) => {
    const inverse = 1 - progress;
    const p0 = { x: start.x, y: start.y };
    const p1 = {
      x: start.x + (start.outgoingTangent?.x ?? 0),
      y: start.y + (start.outgoingTangent?.y ?? 0),
    };
    const p2 = {
      x: end.x + (end.incomingTangent?.x ?? 0),
      y: end.y + (end.incomingTangent?.y ?? 0),
    };
    const p3 = { x: end.x, y: end.y };
    return {
      x:
        inverse ** 3 * p0.x +
        3 * inverse ** 2 * progress * p1.x +
        3 * inverse * progress ** 2 * p2.x +
        progress ** 3 * p3.x,
      y:
        inverse ** 3 * p0.y +
        3 * inverse ** 2 * progress * p1.y +
        3 * inverse * progress ** 2 * p2.y +
        progress ** 3 * p3.y,
    };
  };
  const bezierInsertionLocal = bezierAt(firstBezierSegment[0], firstBezierSegment[1], insertionT);
  assert.equal(
    state.actions.some((action) => action.target === drawnBezier.id),
    false,
    'the fresh curve has no point animation that could alter its base anchors during insertion',
  );
  const insertionScreenPoint = await compositionPoint(
    drawnBezier.x - drawnBezier.width / 2 + bezierInsertionLocal.x,
    drawnBezier.y - drawnBezier.height / 2 + bezierInsertionLocal.y,
  );
  const insertionSegment = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); return app.renderer.geometrySegmentAt(app.project, app.time, ${JSON.stringify(drawnBezier.id)}, ${insertionScreenPoint.x} - canvas.left, ${insertionScreenPoint.y} - canvas.top); })()`,
  );
  assert.ok(insertionSegment, 'the selected curve segment can be hit for De Casteljau insertion');
  const insertionStart = drawnBezier.geometryPoints.find(
    (point) => point.id === insertionSegment.startPointId,
  );
  const insertionEnd = drawnBezier.geometryPoints.find((point) => point.id === insertionSegment.endPointId);
  assert.ok(insertionStart && insertionEnd, 'the hit segment references the original stable anchors');
  await rightClickAtPoint(insertionScreenPoint);
  const insertionSegmentUsed = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { kind: app.pointContextMenu?.kind, segment: app.pointContextMenu?.segment }; })()`,
  );
  assert.equal(
    insertionSegmentUsed.kind,
    'segment',
    'a point on the rendered curve opens the segment insertion command, not the nearby selected-anchor command',
  );
  assert.equal(insertionSegmentUsed.segment.startPointId, insertionSegment.startPointId);
  assert.equal(insertionSegmentUsed.segment.endPointId, insertionSegment.endPointId);
  const insertionProbe = {
    startPointId: insertionSegmentUsed.segment.startPointId,
    endPointId: insertionSegmentUsed.segment.endPointId,
    ...bezierAt(insertionStart, insertionEnd, insertionSegmentUsed.segment.progress),
  };
  await clickAt('.point-context-menu [role="menuitem"]');
  state = await appState();
  const insertedBezierPoint = state.objects
    .find((object) => object.id === drawnBezier.id)
    .geometryPoints.find(
      (point) =>
        point.id !== insertionProbe.startPointId &&
        point.id !== insertionProbe.endPointId &&
        Math.abs(point.x - insertionProbe.x) < 0.1 &&
        Math.abs(point.y - insertionProbe.y) < 0.1,
    );
  assert.ok(insertedBezierPoint, 'De Casteljau insertion places an anchor on the original rendered curve');
  assert.equal(state.objects.find((object) => object.id === drawnBezier.id).geometryPoints.length, 5);
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[data-geometry-point-index="2"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[data-geometry-point-index="2"]');
  state = await appState();
  assert.equal(state.selectedGeometryPointId, bezierMiddleId, 'insertion preserves the existing anchor ID');
  await delay(50);

  const selectedBezierPoint = state.evaluated.geometryPoints.find((point) => point.id === bezierMiddleId);
  const outgoingBefore = { ...selectedBezierPoint.outgoingTangent };
  const incomingBefore = { ...selectedBezierPoint.incomingTangent };
  const outgoingHandle = await compositionPoint(
    drawnBezier.x - drawnBezier.width / 2 + selectedBezierPoint.x + outgoingBefore.x,
    drawnBezier.y - drawnBezier.height / 2 + selectedBezierPoint.y + outgoingBefore.y,
  );
  await dragCanvasPoint(outgoingHandle, { x: outgoingHandle.x + 34, y: outgoingHandle.y + 18 });
  state = await appState();
  const movedMiddle = state.objects
    .find((object) => object.id === drawnBezier.id)
    .geometryPoints.find((point) => point.id === bezierMiddleId);
  assert.notDeepEqual(
    [movedMiddle.outgoingTangent.x, movedMiddle.outgoingTangent.y],
    [outgoingBefore.x, outgoingBefore.y],
    'dragging a rendered tangent handle changes its local vector',
  );
  const incomingLength = Math.hypot(movedMiddle.incomingTangent.x, movedMiddle.incomingTangent.y);
  assert.ok(Math.abs(incomingLength - Math.hypot(incomingBefore.x, incomingBefore.y)) < 0.1);
  assert.ok(
    movedMiddle.incomingTangent.x * movedMiddle.outgoingTangent.x +
      movedMiddle.incomingTangent.y * movedMiddle.outgoingTangent.y <
      0,
    'aligned tangent handles remain collinear and point in opposite directions after dragging',
  );
  const tangentAnimationButton = await page.evaluate(
    `(() => { const button = [...document.querySelectorAll('lae-inspector-panel button')].find(item => item.getAttribute('aria-label')?.includes('tangente sortante')); button?.scrollIntoView({ block: 'center' }); return Boolean(button && !button.disabled); })()`,
  );
  assert.equal(tangentAnimationButton, true, 'the selected outgoing tangent can get its own animation');
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation à la tangente sortante"]');
  await delay(50);
  state = await appState();
  const tangentAction = state.actions.find(
    (action) =>
      action.kind === 'point' &&
      action.target === drawnBezier.id &&
      action.pointId === bezierMiddleId &&
      action.property === 'outgoingTangent',
  );
  assert.ok(tangentAction, 'the outgoing tangent animation uses the shared point animation model');
  assert.equal(
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const action = app.project.actions.find(item => item.id === ${JSON.stringify(tangentAction.id)}); return app.timelinePanel.actionLabel(action); })()`,
    ),
    'Point 3 · Tangente sortante',
    'timeline explicitly identifies the animated tangent',
  );
  const refusedInsertionScreenPoint = await compositionPoint(1365, 335);
  await rightClickAtPoint(refusedInsertionScreenPoint);
  await clickAt('.point-context-menu [role="menuitem"]');
  state = await appState();
  assert.equal(state.objects.find((object) => object.id === drawnBezier.id).geometryPoints.length, 5);
  assert.equal(
    state.pointEditMessage,
    'Impossible d’insérer un point sur un segment dont les propriétés géométriques sont animées.',
    'subdivision refuses a segment affected by a tangent animation',
  );
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');
  await click('.topbar button[title="Dupliquer le calque sélectionné"]');
  state = await appState();
  const duplicateBezier = state.objects.find(
    (object) => object.kind === 'bezier' && object.id !== drawnBezier.id,
  );
  const duplicateTangentAction = state.actions.find(
    (action) => action.kind === 'point' && action.target === duplicateBezier?.id,
  );
  assert.ok(duplicateBezier && duplicateTangentAction, 'Bezier duplication includes its tangent animation');
  const duplicateMiddle = duplicateBezier.geometryPoints.find(
    (point) => point.id === duplicateTangentAction.pointId,
  );
  assert.notEqual(duplicateMiddle?.id, bezierMiddleId);
  assert.equal(
    duplicateTangentAction.handleId,
    duplicateMiddle?.outgoingTangent.id,
    'duplicated animation refers to the duplicated stable tangent ID',
  );

  const polygonPoints = [
    [520, 610],
    [620, 570],
    [700, 620],
    [680, 720],
    [590, 760],
    [500, 700],
    [460, 630],
    [480, 580],
    [530, 560],
    [560, 600],
  ];
  const polygonFrameBefore = await frameHash();
  await click(shapeButton);
  await delay(50);
  const polygonToolIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Polygone')))`,
  );
  assert.ok(polygonToolIndex >= 0, 'shape menu exposes the custom polygon tool');
  await clickAt(`.shape-tool-menu button:nth-child(${polygonToolIndex + 1})`);
  await moveMouse(await compositionPoint(...polygonPoints[0]));
  for (const point of polygonPoints) await clickAtPoint(await compositionPoint(...point));
  state = await appState();
  assert.equal(state.constructionPointCount, polygonPoints.length);
  assert.equal(
    state.objects.some((object) => object.kind === 'polygon'),
    false,
  );
  await clickAtPoint(await compositionPoint(...polygonPoints[0]));
  state = await appState();
  const drawnPolygon = state.objects.find((object) => object.kind === 'polygon');
  assert.ok(drawnPolygon, 'clicking the first anchor finishes a polygon built with real canvas clicks');
  assert.equal(drawnPolygon.geometryPoints.length, polygonPoints.length);
  assert.equal(
    new Set(drawnPolygon.geometryPoints.map((point) => point.id)).size,
    polygonPoints.length,
    'polygon closure does not duplicate its first stable point',
  );
  assert.notEqual(
    await frameHash(),
    polygonFrameBefore,
    'the filled polygon is visible in the rendered export frame',
  );
  await click('.topbar button[title="Mode sélection"]');
  await clickAtPoint(await compositionPoint(...polygonPoints[5]));
  assert.equal((await appState()).selectedId, drawnPolygon.id, 'the rendered polygon can be selected');
  await page.evaluate(
    `(() => { const toggle = [...document.querySelectorAll('lae-inspector-panel label.style-toggle')].find(label => label.textContent.includes('Contour')); const input = toggle?.querySelector('input'); if (input && !input.checked) input.click(); })()`,
  );
  const fullPolygonFrame = await frameHash();
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Progression du tracé en pourcentage"]'); input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  assert.equal(state.evaluated.strokeProgress, 0);
  const zeroProgressPolygonFrame = await frameHash();
  assert.notEqual(
    zeroProgressPolygonFrame,
    fullPolygonFrame,
    'zero progress removes the outline while retaining the polygon fill',
  );
  const fillPixelAtZero = await renderedCanvasPixelAt(await compositionPoint(580, 650));
  assert.ok(fillPixelAtZero[3] > 0, 'the closed polygon fill remains visible at zero outline progress');
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Progression du tracé en pourcentage"]'); input.value = '75'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  assert.equal(
    (await appState()).evaluated.strokeProgress,
    75,
    'numeric progress changes render immediately',
  );
  assert.equal(
    await page.evaluate(
      'document.querySelector("lae-inspector-panel input[aria-label=\\"Curseur de progression du tracé\\"]").value',
    ),
    '75',
    'the percentage field and slider remain synchronized',
  );
  await page.evaluate(
    `(() => { const select = document.querySelector('lae-inspector-panel select[aria-label="Sens du dessin"]'); select.value = 'reverse'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  const reversePolygonFrame = await frameHash();
  assert.notEqual(
    reversePolygonFrame,
    zeroProgressPolygonFrame,
    'reverse direction displays the requested partial outline',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Progression du tracé en pourcentage"]'); input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); const select = document.querySelector('lae-inspector-panel select[aria-label="Sens du dessin"]'); select.value = 'normal'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[aria-label="Ajouter une animation de progression du tracé"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation de progression du tracé"]');
  await delay(100);
  await setProperty('Valeur initiale (%)', 0);
  await setProperty('Valeur finale (%)', 100);
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel .anim-card.selected .grid2 label input'); input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await page.evaluate(
    `(() => { const selects = document.querySelectorAll('lae-inspector-panel .anim-card.selected .anim-row select'); const easing = selects[selects.length - 1]; easing.value = 'linear'; easing.dispatchEvent(new Event('input', { bubbles: true })); easing.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  const strokeAction = state.actions.find(
    (action) => action.kind === 'stroke' && action.target === drawnPolygon.id,
  );
  assert.ok(strokeAction, 'the inspector creates a stroke progress animation');
  assert.equal(strokeAction.ease, 'linear', 'the test selects linear interpolation in the inspector');
  assert.equal(
    await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.timelinePanel.actionLabel(app.project.actions.find(action => action.id === ${JSON.stringify(strokeAction.id)})); })()`,
    ),
    'Dessin progressif du contour 1',
    'the timeline labels the property-specific animation',
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = String(${strokeAction.start + strokeAction.duration / 2}); slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  state = await appState();
  const expectedStrokeProgress = (100 * (state.time - strokeAction.start)) / strokeAction.duration;
  assert.ok(
    Math.abs(state.evaluated.strokeProgress - expectedStrokeProgress) < 0.001 &&
      Math.abs(state.evaluated.strokeProgress - 50) <= 100 / 30,
    `stroke progress interpolates at the middle of its timeline interval (${state.evaluated.strokeProgress}% at ${state.time}s)`,
  );
  const halfProgressPolygonFrame = await frameHash();
  assert.notEqual(
    halfProgressPolygonFrame,
    fullPolygonFrame,
    'the animated partial outline appears in the rendered frame',
  );
  await page.evaluate(
    `(() => { const slider = document.querySelector('.scrubber'); slider.value = String(${strokeAction.start + strokeAction.duration}); slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  assert.ok(
    Math.abs((await appState()).evaluated.strokeProgress - 100) < 1e-8,
    'the animated outline reaches full progress',
  );
  await clickAtPoint(await compositionPoint(...polygonPoints[5]));
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[aria-label="Modifier les points"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  await delay(100);
  const polygonSelectedId = drawnPolygon.geometryPoints[5].id;
  const polygonPointEditor = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { selectedId: app.selectedId, expectedId: ${JSON.stringify(drawnPolygon.id)}, pointEditing: app.pointEditing, objectKind: app.selected?.kind, pointCount: app.selected?.geometryPoints?.length, pointControls: [...document.querySelectorAll('lae-inspector-panel .point-choice-list button')].map(button => button.getAttribute('aria-label')) }; })()`,
  );
  assert.equal(polygonPointEditor.selectedId, drawnPolygon.id, JSON.stringify(polygonPointEditor));
  assert.equal(polygonPointEditor.pointEditing, true, JSON.stringify(polygonPointEditor));
  await page.evaluate(
    `document.querySelector('lae-inspector-panel button[data-geometry-point-index="5"]')?.scrollIntoView({ block: 'center' })`,
  );
  await clickAt('lae-inspector-panel button[data-geometry-point-index="5"]');
  state = await appState();
  assert.equal(state.selectedGeometryPointId, polygonSelectedId);
  assertHandleColor(
    await renderedCanvasPixelAt(await compositionPoint(...polygonPoints[5])),
    turquoiseHandle,
    'the selected polygon vertex is rendered turquoise',
  );
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation au point"]');
  state = await appState();
  assert.ok(
    state.actions.some(
      (action) =>
        action.kind === 'point' && action.target === drawnPolygon.id && action.pointId === polygonSelectedId,
    ),
    'a polygon vertex uses the shared point animation model',
  );
  const polygonClosingAnchor = await compositionPoint(540, 605);
  await wheelAt(polygonClosingAnchor.x, polygonClosingAnchor.y, -500);
  const polygonClosingSegmentPoint = await compositionPoint(540, 605);
  const polygonClosingSegment = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); return app.renderer.geometrySegmentAt(app.project, app.time, ${JSON.stringify(drawnPolygon.id)}, ${polygonClosingSegmentPoint.x} - canvas.left, ${polygonClosingSegmentPoint.y} - canvas.top); })()`,
  );
  assert.equal(polygonClosingSegment.startPointId, drawnPolygon.geometryPoints.at(-1).id);
  assert.equal(polygonClosingSegment.endPointId, drawnPolygon.geometryPoints[0].id);
  await rightClickAtPoint(polygonClosingSegmentPoint);
  await clickAt('.point-context-menu [role="menuitem"]');
  state = await appState();
  const polygonAfterClosingInsertion = state.objects.find((object) => object.id === drawnPolygon.id);
  assert.equal(polygonAfterClosingInsertion.geometryPoints.length, polygonPoints.length + 1);
  assert.equal(
    polygonAfterClosingInsertion.geometryPoints.at(-1).id,
    state.selectedGeometryPointId,
    'closing-segment insertion appends one stable point between the last and first vertices',
  );
  await clickAt('.canvas-zoom-controls button[title="Ajuster et centrer la composition"]');
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');

  await click(shapeButton);
  await delay(40);
  await clickAt(`.shape-tool-menu button:nth-child(${polygonToolIndex + 1})`);
  const selfIntersectingPoints = [
    [1120, 590],
    [1260, 740],
    [1120, 740],
    [1260, 590],
  ];
  for (const point of selfIntersectingPoints) await clickAtPoint(await compositionPoint(...point));
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  state = await appState();
  const selfIntersectingPolygon = state.objects.at(-1);
  assert.equal(selfIntersectingPolygon.kind, 'polygon');
  assert.equal(selfIntersectingPolygon.geometryPoints.length, 4);
  assert.ok(await frameHash(), 'self-intersecting polygon geometry renders without a PixiJS exception');
  await click('.topbar button[title="Mode sélection"]');

  const trianglePoints = [
    [900, 600],
    [1020, 740],
    [840, 740],
  ];
  await click(shapeButton);
  await delay(40);
  const triangleToolIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Triangle')))`,
  );
  assert.ok(triangleToolIndex >= 0, 'shape menu retains the triangle tool');
  await clickAt(`.shape-tool-menu button:nth-child(${triangleToolIndex + 1})`);
  for (const point of trianglePoints) await clickAtPoint(await compositionPoint(...point));
  state = await appState();
  const editableTriangle = state.objects.at(-1);
  assert.ok(editableTriangle, 'the existing triangle drawing tool still creates a triangle');
  assert.equal(editableTriangle.geometryPoints.length, 3);
  await click('.topbar button[title="Mode sélection"]');
  await clickAtPoint(await compositionPoint(920, 680));
  assert.equal(
    (await appState()).selectedId,
    editableTriangle.id,
    'the new triangle is selectable in the canvas',
  );
  await clickAt('lae-inspector-panel button[aria-label="Modifier les points"]');
  assert.equal((await appState()).selectedGeometryPointId, editableTriangle.geometryPoints[0].id);
  assert.equal(
    await page.evaluate(
      `([...document.querySelectorAll('lae-inspector-panel button')].some(button => /Ajouter un point|Supprimer le point/.test(button.textContent)))`,
    ),
    false,
    'triangle point editing does not expose insertion or deletion',
  );
  await clickAt('lae-inspector-panel button[aria-label="Ajouter une animation au point"]');
  state = await appState();
  assert.ok(
    state.actions.some(
      (action) =>
        action.kind === 'point' &&
        action.target === editableTriangle.id &&
        action.pointId === editableTriangle.geometryPoints[0].id,
    ),
    'a triangle vertex can receive an independent point animation',
  );
  await clickAt('lae-inspector-panel button[aria-label="Terminer l’édition des points"]');

  const lifetimeBeforeEdit = await appState();
  const triangleActionsBeforeLifetimeEdit = structuredClone(
    lifetimeBeforeEdit.actions.filter((action) => action.target === editableTriangle.id),
  );
  await page.evaluate(`(() => {
    const inputs = document.querySelectorAll('lae-inspector-panel .object-lifetime-properties input[type="number"]');
    inputs[0].value = '0.5'; inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    inputs[1].value = '4'; inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  state = await appState();
  const lifetimeTriangle = state.objects.find((object) => object.id === editableTriangle.id);
  assert.equal(lifetimeTriangle.lifetimeStart, 0.5, 'inspector changes object appearance time');
  assert.equal(lifetimeTriangle.lifetimeEnd, 4, 'editing end explicitly stores the selected end');
  assert.equal(lifetimeTriangle.lifetimeEndLinked, false, 'editing end disables composition-end linking');
  assert.deepEqual(
    state.actions.filter((action) => action.target === editableTriangle.id),
    triangleActionsBeforeLifetimeEdit,
    'lifetime resize in the inspector leaves all object animation data unchanged',
  );
  await page.evaluate(`(() => window.ng.getComponent(document.querySelector('lae-root')).seek(0.25))()`);
  assert.equal(
    (await appState()).evaluated?.visible,
    false,
    'the selected object is hidden before its lifetime',
  );
  await page.evaluate(`(() => window.ng.getComponent(document.querySelector('lae-root')).seek(2))()`);
  assert.equal(
    (await appState()).evaluated?.visible,
    true,
    'the selected object renders during its lifetime',
  );
  await page.evaluate(`(() => window.ng.getComponent(document.querySelector('lae-root')).seek(4))()`);
  assert.equal(
    (await appState()).evaluated?.visible,
    false,
    'the selected object is hidden at the exclusive end',
  );
  const lifetimeBar = await page.evaluate(`(() => {
    const bar = document.querySelector('.object-lifetime[data-object-id="${editableTriangle.id}"]');
    bar?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const axis = bar?.parentElement?.getBoundingClientRect();
    const handle = bar?.querySelector('.lifetime-start-grip');
    const handleRect = handle?.getBoundingClientRect();
    return bar && axis && handleRect ? { x: handleRect.left + handleRect.width / 2, y: handleRect.top + handleRect.height / 2, targetX: axis.left + (1.5 / window.ng.getComponent(document.querySelector('lae-root')).project.duration) * axis.width } : null;
  })()`);
  assert.ok(lifetimeBar, 'the lifetime bar is visibly rendered on the object main row');
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: lifetimeBar.x,
    y: lifetimeBar.y,
    button: 'left',
    buttons: 1,
  });
  const lifetimePointerMode = await page.evaluate(`(() => {
    const component = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
    const hit = document.elementFromPoint(${lifetimeBar.x}, ${lifetimeBar.y});
    return { mode: component.lifetimeEdit?.mode ?? null, hit: hit?.outerHTML.slice(0, 180) ?? null };
  })()`);
  assert.equal(
    lifetimePointerMode.mode,
    'start',
    `the left lifetime grip receives pointer input (${JSON.stringify(lifetimePointerMode)})`,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: lifetimeBar.targetX,
    y: lifetimeBar.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: lifetimeBar.targetX,
    y: lifetimeBar.y,
    button: 'left',
    buttons: 0,
  });
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === editableTriangle.id).lifetimeStart,
    1.5,
    'timeline handle drag resizes the lifetime in frame increments',
  );
  const endGrip = await page.evaluate(`(() => {
    const bar = document.querySelector('.object-lifetime[data-object-id="${editableTriangle.id}"]');
    const axis = bar.parentElement.getBoundingClientRect();
    const handleElement = bar.querySelector('.lifetime-end-grip');
    handleElement.scrollIntoView({ block: 'nearest', inline: 'center' });
    const handle = handleElement.getBoundingClientRect();
    const timeline = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
    const startX = handle.left + handle.width / 2;
    const object = window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(editableTriangle.id)});
    const currentEnd = object.lifetimeEndLinked === false ? (object.lifetimeEnd ?? timeline.durationScale) : timeline.durationScale;
    return { x: startX, y: handle.top + handle.height / 2, targetX: startX + ((3.5 - currentEnd) / timeline.durationScale) * axis.width };
  })()`);
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: endGrip.x,
    y: endGrip.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: endGrip.targetX,
    y: endGrip.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: endGrip.targetX,
    y: endGrip.y,
    button: 'left',
    buttons: 0,
  });
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === editableTriangle.id).lifetimeEnd,
    3.5,
    'the right timeline handle resizes disappearance',
  );
  const actionsBeforeLifetimeShift = structuredClone(
    state.actions.filter((action) => action.target === editableTriangle.id),
  );
  const lifetimeShift = await page.evaluate(`(() => {
    const bar = document.querySelector('.object-lifetime[data-object-id="${editableTriangle.id}"]');
    bar.scrollIntoView({ block: 'center', inline: 'nearest' });
    const axis = bar.parentElement.getBoundingClientRect();
    const rect = bar.getBoundingClientRect();
    const duration = window.ng.getComponent(document.querySelector('lae-root')).project.duration;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, targetX: axis.left + (3 / duration) * axis.width };
  })()`);
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: lifetimeShift.x,
    y: lifetimeShift.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: lifetimeShift.targetX,
    y: lifetimeShift.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: lifetimeShift.targetX,
    y: lifetimeShift.y,
    button: 'left',
    buttons: 0,
  });
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === editableTriangle.id).lifetimeStart,
    2,
    'dragging the bar body shifts its lifetime',
  );
  const shiftedActions = state.actions.filter((action) => action.target === editableTriangle.id);
  assert.equal(
    shiftedActions.length,
    actionsBeforeLifetimeShift.length,
    'global lifetime movement retains each animation',
  );
  assert.deepEqual(
    shiftedActions.map((action) => action.keyframes?.map((keyframe) => keyframe.time)),
    actionsBeforeLifetimeShift.map((action) => action.keyframes?.map((keyframe) => keyframe.time + 0.5)),
    'global lifetime movement shifts every keyframe by the same amount',
  );
  const keyframedTriangleAction = shiftedActions.find((action) => action.keyframes?.length);
  assert.ok(keyframedTriangleAction, 'the lifetime shift scenario includes a keyframed object animation');
  await clickAt(`.track-lock[data-action-id="${keyframedTriangleAction.id}"]`);
  const lockedLifetimeBefore = await appState();
  assert.ok(
    lockedLifetimeBefore.actions.find((action) => action.id === keyframedTriangleAction.id)?.locked,
    'the timeline lock control locks the selected action before the blocked shift',
  );
  const blockedShift = await page.evaluate(`(() => {
    const bar = document.querySelector('.object-lifetime[data-object-id="${editableTriangle.id}"]');
    bar.scrollIntoView({ block: 'center', inline: 'center' });
    const axis = bar.parentElement.getBoundingClientRect();
    const rect = bar.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, targetX: axis.left + (3.5 / window.ng.getComponent(document.querySelector('lae-root')).project.duration) * axis.width };
  })()`);
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: blockedShift.x,
    y: blockedShift.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: blockedShift.targetX,
    y: blockedShift.y,
    button: 'left',
    buttons: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: blockedShift.targetX,
    y: blockedShift.y,
    button: 'left',
    buttons: 0,
  });
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === editableTriangle.id).lifetimeStart,
    2,
    'a locked keyframed animation blocks the whole-bar shift',
  );
  assert.match(state.message, /verrouillée/i, 'a blocked shift explains the animation lock');
  assert.deepEqual(
    state.actions,
    lockedLifetimeBefore.actions,
    'a blocked shift does not partially move keyframes',
  );

  await verifyRealVideoEncoding(page, profile);

  state = await appState();
  const adjacentRoots = state.objects
    .map((object, index) => ({ object, index }))
    .filter(({ object }) => !object.parentId && object.kind !== 'empty');
  let groupPair;
  for (let index = adjacentRoots.length - 1; index > 0; index -= 1) {
    const previous = adjacentRoots[index - 1];
    const current = adjacentRoots[index];
    if (previous && current && current.index === previous.index + 1) {
      groupPair = [previous.object, current.object];
      break;
    }
  }
  assert.ok(groupPair, 'the UI group test has two adjacent top-level scene objects');
  const appPngBeforeGrouping = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  const firstTimelinePoint = await page.evaluate(
    `(() => { const element = document.querySelector('.track-object-label[data-object-id="${groupPair[0].id}"]'); element.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(firstTimelinePoint);
  const secondLayerPoint = await page.evaluate(
    `(() => { const element = document.querySelector('.track-object-label[data-object-id="${groupPair[1].id}"]'); element.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint({ ...secondLayerPoint, control: true });
  assert.equal((await appState()).selectedIds.length, 2, 'Ctrl-click selects two timeline object rows');
  const contextRowPoint = await page.evaluate(
    `(() => { const element = document.querySelector('.layer[data-object-id="${groupPair[1].id}"] .layer-name'); element.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await rightClickAtPoint(contextRowPoint);
  await delay(50);
  assert.equal(
    await page.evaluate('Boolean(document.querySelector(".layer-context-menu"))'),
    true,
    'right-click opens the layer context menu',
  );
  await click('.layer-context-menu button:first-child');
  state = await appState();
  const createdGroup = state.objects.find((object) => object.id === state.selectedId);
  assert.equal(createdGroup?.kind, 'group', 'the toolbar creates and selects a permanent group');
  assert.ok(
    groupPair.every(
      (object) => state.objects.find((item) => item.id === object.id)?.parentId === createdGroup?.id,
    ),
    'the selected objects become direct group members',
  );
  const appPngAfterGrouping = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  assert.equal(appPngAfterGrouping, appPngBeforeGrouping, 'grouping preserves the rendered composition');
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.ok(
    groupPair.every((object) => !state.objects.find((item) => item.id === object.id)?.parentId),
    'Undo restores the original ungrouped hierarchy',
  );
  await click('.topbar button[title="Rétablir"]');
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === state.selectedId)?.kind,
    'group',
    'Redo restores the same group',
  );
  const groupedLayerRow = `.layer[data-object-id="${groupPair[1].id}"] .layer-name`;
  if (!(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(groupedLayerRow)}))`))) {
    await clickAt(`.layer[data-object-id="${createdGroup.id}"] .group-expander`);
  }
  const groupedTimelinePoint = await page.evaluate(
    `(() => { const element = document.querySelector('.track-object-label[data-object-id="${groupPair[1].id}"]'); if (!element) throw new Error('Expanded group member is missing from the timeline'); element.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(groupedTimelinePoint);
  const groupedPngBeforeRemoval = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  await click('.topbar button[title="Retirer l’objet de son groupe"]');
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === groupPair[1].id)?.parentId ?? null,
    null,
    'the selected member can be removed from an identity group',
  );
  const groupedPngAfterRemoval = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  assert.equal(
    groupedPngAfterRemoval,
    groupedPngBeforeRemoval,
    'removing a member preserves the rendered composition',
  );
  await click('.topbar button[title="Annuler"]');
  state = await appState();
  assert.equal(
    state.objects.find((object) => object.id === groupPair[1].id)?.parentId,
    createdGroup.id,
    'Undo restores the removed member parent',
  );

  await page.evaluate(
    `(() => { window.confirm = () => true; const app = window.ng.getComponent(document.querySelector('lae-root')); app.newProject(); app.selectMode(); app.render(); app.changeDetector.detectChanges(); })()`,
  );

  const precisionExportBeforeGrid = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  const resetPrecisionButtons = await page.evaluate(
    `([...document.querySelectorAll('.precision-controls button')].map(button => button.getAttribute('aria-pressed') === 'true'))`,
  );
  for (const [index, isPressed] of resetPrecisionButtons.entries()) {
    if (isPressed) await click(`.precision-controls button:nth-of-type(${index + 1})`);
  }
  await click('.precision-controls button:nth-of-type(1)');
  await setSelect('.precision-controls select', '20');
  await click('.precision-controls button:nth-of-type(2)');
  await click('.precision-controls button:nth-of-type(3)');
  const precisionSettings = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { gridVisible: app.gridVisible, snappingEnabled: app.snappingEnabled, spacing: app.gridSpacing, preference: JSON.parse(localStorage.getItem('lae.precisionPreferences') ?? '{}') }; })()`,
  );
  assert.deepEqual(
    {
      gridVisible: precisionSettings.gridVisible,
      snappingEnabled: precisionSettings.snappingEnabled,
      spacing: precisionSettings.spacing,
    },
    { gridVisible: true, snappingEnabled: true, spacing: 20 },
    'grid, snap and spacing controls immediately update the precision state',
  );
  assert.equal(
    precisionSettings.preference.gridVisible,
    true,
    'precision preferences persist outside the project',
  );
  const precisionButtonState = await page.evaluate(
    `(() => [...document.querySelectorAll('.precision-controls button')].map(button => ({ pressed: button.getAttribute('aria-pressed'), background: getComputedStyle(button).backgroundColor })))()`,
  );
  assert.equal(precisionButtonState[1].pressed, 'true', 'the Snap button exposes its selected state');
  assert.equal(precisionButtonState[2].pressed, 'true', 'the Smart Guide button exposes its selected state');
  assert.notEqual(
    precisionButtonState[1].background,
    precisionButtonState[0].background,
    'the selected Snap button has a visibly different background',
  );
  assert.notEqual(
    precisionButtonState[2].background,
    precisionButtonState[0].background,
    'the selected Smart Guide button has a visibly different background',
  );

  await page.evaluate(
    `(() => { const input = document.querySelector('.canvas-zoom-controls input'); input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('blur')); })()`,
  );
  await delay(50);
  const viewportGridGeometry = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); return { x: canvas.left + app.renderer.viewOffset.x - app.gridSpacing * app.zoom, y: canvas.top + app.renderer.viewOffset.y - app.gridSpacing * app.zoom }; })()`,
  );
  const viewportWithGrid = await captureViewportPixels(page);
  await click('.precision-controls button:nth-of-type(1)');
  const viewportWithoutGrid = await captureViewportPixels(page);
  assert.ok(
    screenNeighborhoodChanged(viewportWithGrid, viewportWithoutGrid, viewportGridGeometry, 8),
    'the rendered grid covers the viewport outside the composition at 25% zoom',
  );
  await click('.precision-controls button:nth-of-type(1)');

  const guideEdgeGeometry = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const canvas = document.querySelector('canvas').getBoundingClientRect(); return { left: canvas.left, top: canvas.top, height: canvas.height, offsetX: app.renderer.viewOffset.x, offsetY: app.renderer.viewOffset.y, zoom: app.zoom }; })()`,
  );
  await dragCanvasPoint(
    { x: guideEdgeGeometry.left + 100, y: guideEdgeGeometry.top + 6 },
    {
      x: guideEdgeGeometry.left + guideEdgeGeometry.offsetX + 250 * guideEdgeGeometry.zoom,
      y: guideEdgeGeometry.top + guideEdgeGeometry.offsetY + 80 * guideEdgeGeometry.zoom,
    },
  );
  const horizontalGuide = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).manualGuides.map(guide => ({ orientation: guide.orientation, position: guide.position })))()`,
  );
  assert.ok(
    horizontalGuide.some((guide) => guide.orientation === 'horizontal' && Math.abs(guide.position - 80) < 1),
    `dragging from the top edge creates a horizontal guide at the scene coordinate (${JSON.stringify(horizontalGuide)})`,
  );
  await dragCanvasPoint(
    { x: guideEdgeGeometry.left + 6, y: guideEdgeGeometry.top + guideEdgeGeometry.height / 2 },
    {
      x: guideEdgeGeometry.left + guideEdgeGeometry.offsetX + 200 * guideEdgeGeometry.zoom,
      y: guideEdgeGeometry.top + guideEdgeGeometry.offsetY + 250 * guideEdgeGeometry.zoom,
    },
  );
  const createdManualGuides = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).manualGuides.map(guide => ({ orientation: guide.orientation, position: guide.position })))()`,
  );
  assert.ok(
    createdManualGuides.some(
      (guide) => guide.orientation === 'vertical' && Math.abs(guide.position - 200) < 1,
    ),
    `dragging from the left edge creates a vertical guide at the scene coordinate (${JSON.stringify(createdManualGuides)})`,
  );
  await setSelect('.precision-controls select', 'custom');
  await waitForEditorState(
    `Boolean(document.querySelector('.precision-controls input[aria-label]'))`,
    'the custom grid spacing field renders after selecting Custom',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('.precision-controls input'); input.value = '17.5'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  const customSpacing = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).gridSpacing`,
  );
  assert.equal(customSpacing, 17.5, 'a positive custom grid interval is applied immediately');
  await setSelect('.precision-controls select', '20');
  const precisionExportWithGrid = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); return (await app.renderer.exportFrames(app.project, 1))[0]; })()`,
  );
  assert.equal(
    precisionExportWithGrid,
    precisionExportBeforeGrid,
    'the editor grid is absent from exported frames',
  );

  await clickAt('.shape-tool-control button');
  await clickAt('.shape-tool-menu button');
  const drawingSurface = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const rect = document.querySelector('canvas').getBoundingClientRect(); return { x: rect.x, y: rect.y, offsetX: app.renderer.viewOffset.x, offsetY: app.renderer.viewOffset.y, zoom: app.zoom }; })()`,
  );
  const screenPoint = (x, y) => ({
    x: drawingSurface.x + drawingSurface.offsetX + x * drawingSurface.zoom,
    y: drawingSurface.y + drawingSurface.offsetY + y * drawingSurface.zoom,
  });
  await clickAtPoint(screenPoint(203, 83));
  await clickAtPoint(screenPoint(243, 123));
  const guideSnappedRectangle = await page.evaluate(
    `(() => { const object = window.ng.getComponent(document.querySelector('lae-root')).project.objects.at(-1); return { left: object.x - object.width / 2, top: object.y - object.height / 2, width: object.width, height: object.height }; })()`,
  );
  assert.ok(
    Math.abs(guideSnappedRectangle.left - 200) < 1 &&
      Math.abs(guideSnappedRectangle.top - 80) < 1 &&
      Math.abs(guideSnappedRectangle.width - 40) < 1 &&
      Math.abs(guideSnappedRectangle.height - 40) < 1,
    `new objects snap to user guides at non-100% zoom (${JSON.stringify(guideSnappedRectangle)})`,
  );
  await clickAtPoint(screenPoint(102, 102));
  await clickAtPoint(screenPoint(142, 142));
  const snappedRectangle = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.at(-1); return { kind: object.kind, width: object.width, height: object.height, x: object.x, y: object.y, selected: app.selectedId === object.id }; })()`,
  );
  assert.deepEqual(
    {
      kind: snappedRectangle.kind,
      width: snappedRectangle.width,
      height: snappedRectangle.height,
      selected: snappedRectangle.selected,
    },
    { kind: 'rect', width: 40, height: 40, selected: true },
    `canvas clicks snap to the composition grid and create the expected square (${JSON.stringify(snappedRectangle)})`,
  );
  const rectangleXBeforeNudge = snappedRectangle.x;
  await click('.topbar button[title="Mode sélection"]');
  const undoDepthBeforeNudge = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).undoHistory.length`,
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'ArrowRight',
    code: 'ArrowRight',
    windowsVirtualKeyCode: 39,
    nativeVirtualKeyCode: 39,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'ArrowRight',
    code: 'ArrowRight',
    windowsVirtualKeyCode: 39,
    nativeVirtualKeyCode: 39,
  });
  const nudgeState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { x: app.project.objects.at(-1).x, zoom: app.zoom, undoDepth: app.undoHistory.length }; })()`,
  );
  assert.ok(
    Math.abs(nudgeState.x - rectangleXBeforeNudge - 1 / nudgeState.zoom) < 1e-6,
    'one right-arrow nudge moves one screen pixel at the current zoom',
  );
  assert.equal(nudgeState.undoDepth, undoDepthBeforeNudge + 1, 'one key press creates one undo transaction');

  await clickAt('.shape-tool-control button');
  await clickAt('.shape-tool-menu button');
  await clickAtPoint(screenPoint(302, 202));
  await clickAtPoint(screenPoint(362, 242));
  await clickAtPoint(screenPoint(502, 302));
  await clickAtPoint(screenPoint(582, 382));
  await click('.topbar button[title="Mode sélection"]');
  const alignTargets = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const roots = app.project.objects.filter(object => !object.parentId && object.kind !== 'group' && object.visible && !object.locked && !app.project.actions.some(action => action.target === object.id && action.locked && ['move', 'bounce', 'shake'].includes(action.kind))).slice(-3); if (roots.length < 3) throw new Error('Need three unlocked root objects for precision alignment tests'); app.setObjectSelection(roots.map(object => object.id), roots.at(-1).id); app.render(); app.changeDetector.detectChanges(); const bounds = roots.map(object => { const screen = app.renderer.getObjectScreenBounds(app.project.objects.find(item => item.id === object.id)); const a = app.screenToComposition(screen.left, screen.top); const b = app.screenToComposition(screen.right, screen.bottom); return { id: object.id, left: a.x, right: b.x, top: a.y, bottom: b.y }; }); return { ids: roots.map(object => object.id), bounds }; })()`,
  );
  assert.equal(alignTargets.ids.length, 3, 'three real project objects are selected for alignment');
  const precisionIconLayout = await page.evaluate(
    `(() => { const inspector = document.querySelector('.inspector'); const buttons = [...document.querySelectorAll('.precision-align-buttons button')]; return { count: buttons.length, icons: buttons.map(button => { const rect = button.querySelector('svg').getBoundingClientRect(); return { width: rect.width, height: rect.height, visible: rect.width > 0 && rect.height > 0 }; }), overflow: inspector.scrollWidth > inspector.clientWidth }; })()`,
  );
  assert.equal(precisionIconLayout.count, 8, 'all eight alignment and distribution commands are rendered');
  assert.ok(
    precisionIconLayout.icons.every(
      (icon) =>
        icon.visible && icon.width >= 20 && icon.width <= 24 && icon.height >= 20 && icon.height <= 24,
    ),
    `precision command icons remain legible at 20–24 CSS pixels: ${JSON.stringify(precisionIconLayout.icons)}`,
  );
  assert.equal(
    precisionIconLayout.overflow,
    false,
    'precision controls do not create horizontal inspector overflow',
  );
  const distributionOrder = [...alignTargets.bounds].sort((a, b) => a.left - b.left);
  await clickAt('.distribution-commands button:first-of-type');
  const distributedBounds = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selectedTransformObjects.map(object => { const screen = app.renderer.getObjectScreenBounds(app.project.objects.find(item => item.id === object.id)); return { id: object.id, left: app.screenToComposition(screen.left, screen.top).x, right: app.screenToComposition(screen.right, screen.bottom).x }; }); })()`,
  );
  const gapOne = distributedBounds[1].left - distributedBounds[0].right;
  const gapTwo = distributedBounds[2].left - distributedBounds[1].right;
  assert.ok(
    Math.abs(gapOne - gapTwo) < 1e-5,
    'the inspector distribution command creates equal horizontal gaps',
  );
  assert.ok(
    Math.abs(
      distributedBounds.find((bounds) => bounds.id === distributionOrder[0].id).left -
        distributionOrder[0].left,
    ) < 1e-5 &&
      Math.abs(
        distributedBounds.find((bounds) => bounds.id === distributionOrder.at(-1).id).right -
          distributionOrder.at(-1).right,
      ) < 1e-5,
    'horizontal distribution keeps both endpoint objects fixed',
  );
  await clickAt('.alignment-commands button:first-of-type');
  const alignedBounds = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selectedTransformObjects.map(object => { const screen = app.renderer.getObjectScreenBounds(app.project.objects.find(item => item.id === object.id)); return { left: app.screenToComposition(screen.left, screen.top).x, right: app.screenToComposition(screen.right, screen.bottom).x }; }); })()`,
  );
  assert.ok(
    alignedBounds.every((bounds) => Math.abs(bounds.left - alignedBounds[0].left) < 1e-5),
    'the inspector alignment command aligns selected object bounds on the same axis',
  );

  await page.evaluate('window.confirm = () => true');
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const zFileChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  await zFileChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [
    join(root, 'tests/fixtures/z-index-alternating.json'),
  ]);
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.name === 'Z-index alternating overlap'",
    'the dedicated Z-index animation scene opens through the project file picker',
  );
  const zFrameColor = async (time) =>
    page.evaluate(
      '(async function() { const app = window.ng.getComponent(document.querySelector("lae-root")); const session = await app.renderer.createVideoFrameSession(app.project, app.project.width, app.project.height, null); try { const pixels = await session.render(' +
        time +
        '); const offset = (150 * app.project.width + 300) * 4; return [...pixels.slice(offset, offset + 4)]; } finally { session.destroy(); } })()',
    );
  assert.deepEqual(
    await zFrameColor(0),
    [0, 0, 255, 255],
    'the higher blue Z-index renders in front at zero seconds',
  );
  assert.deepEqual(
    await zFrameColor(4),
    [255, 0, 0, 255],
    'the stepped Z-index renders red in front at four seconds',
  );

  await clickAt('[data-object-id="red-square"]');
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).selectedObjectIds.includes('red-square')",
    'the first object is selected from the layer list',
  );
  await clickAtPoint({ ...(await compositionPoint(40, 40)), control: true });
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).selectedObjectIds.includes('green-square')",
    'the control-click adds the second object to the layer selection',
  );
  const zSelection = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).selectedObjectIds",
  );
  assert.deepEqual(new Set(zSelection), new Set(['red-square', 'green-square']));
  const beforeStackCommand = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).project.objects.map(object => object.id)",
  );
  await clickAt('.collective-inspector .stacking-commands button[aria-label^="Monter"]');
  const movedStack = await page.evaluate(
    '(() => { const app = window.ng.getComponent(document.querySelector("lae-root")); return { order: app.renderer.currentScene?.map(object => object.id), layerOrder: app.project.objects.map(object => object.id), z: app.project.objects.map(object => [object.id, object.zIndex, object.stackOrder]) }; })()',
  );
  assert.deepEqual(movedStack.order, ['blue-square', 'red-square', 'yellow-square', 'green-square']);
  assert.deepEqual(
    movedStack.layerOrder,
    beforeStackCommand,
    'stacking commands leave layer and timeline object order intact',
  );
  assert.deepEqual(
    await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === 'blue-z-index').keyframes.map(frame => frame.value[0])",
    ),
    [1, -1, 1],
    'stacking selected siblings does not rewrite another object’s Z-index animation',
  );
  assert.deepEqual(
    await zFrameColor(0),
    [255, 0, 0, 255],
    'the selected red object moves above blue without changing blue animation',
  );
  await clickAt('.collective-inspector .stacking-commands button[aria-label^="Descendre"]');
  let stackingOrder = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.map(object => object.id)",
  );
  assert.deepEqual(stackingOrder, ['red-square', 'blue-square', 'green-square', 'yellow-square']);
  await clickAt('.collective-inspector .stacking-commands button[aria-label$="premier plan"]');
  stackingOrder = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.map(object => object.id)",
  );
  assert.deepEqual(stackingOrder, ['blue-square', 'yellow-square', 'red-square', 'green-square']);
  await clickAt('.collective-inspector .stacking-commands button[aria-label$="arrière-plan"]');
  stackingOrder = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.map(object => object.id)",
  );
  assert.deepEqual(stackingOrder, ['red-square', 'green-square', 'blue-square', 'yellow-square']);
  assert.deepEqual(
    await zFrameColor(4),
    [0, 0, 255, 255],
    'the back command preserves blue in front at the tied keyframe',
  );

  await clickAt('.layers .layer[data-object-id="blue-square"] .layer-name');
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).selectedObjectIds.length === 1 && window.ng.getComponent(document.querySelector('lae-root')).selectedId === 'blue-square'",
    'the blue animation target is selected from its layer label',
  );
  await page.evaluate(
    '(() => { const input = document.querySelector(".scrubber"); input.value = "4"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); })()',
  );
  await waitForEditorState(
    "Math.abs(window.ng.getComponent(document.querySelector('lae-root')).time - 4) < 1e-5",
    'scrubbing reaches the Z-index keyframe time',
  );
  await page.evaluate(
    '(() => { const input = document.querySelector(".inspector input[aria-label=\\"Z-index\\"]"); input.value = "-5"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); })()',
  );
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === 'blue-z-index').keyframes.find(frame => frame.time === 4).value[0] === -5",
    'editing the inspector changes only the Z-index keyframe at the current time',
  );
  assert.deepEqual(
    await zFrameColor(4),
    [255, 0, 0, 255],
    'the edited Z-index keyframe moves blue behind red in the exported frame',
  );

  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === 'blue-z-index').keyframes.find(frame => frame.time === 4).value[0] === -1",
    'Undo restores the previous animated Z-index value',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'y', code: 'KeyY', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', modifiers: 2 });
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === 'blue-z-index').keyframes.find(frame => frame.time === 4).value[0] === -5",
    'Redo reapplies the animated Z-index value',
  );
  await clickAt('.anim-card button[title="Verrouiller l’animation"]');
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === 'blue-z-index').locked === true",
    'the Z-index animation can be locked individually',
  );
  assert.equal(
    await page.evaluate('document.querySelector(".inspector input[aria-label=\\"Z-index\\"]")?.disabled'),
    true,
    'a locked Z-index animation disables editing at the current time',
  );

  await click('.topbar button[title="Nouveau projet"]');
  await page.evaluate(
    `(() => { const input = document.querySelector('[aria-label="Durée totale du projet en secondes"]'); input.value = '5'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new FocusEvent('blur')); })()`,
  );
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.duration === 5",
    'the interface sets the composition duration to five seconds',
  );
  const createdLowerEllipse = await createByClicks('Ellipse', [
    [520, 180],
    [680, 340],
  ]);
  const createdAnimatedEllipse = await createByClicks('Ellipse', [
    [520, 180],
    [680, 340],
  ]);
  await click(`.layers [data-object-id="${createdAnimatedEllipse.id}"]`);
  await setSelect('[aria-label="Type de la nouvelle animation"]', 'zIndex');
  await click('.anim-title button');
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const action = app.project.actions.find(item => item.target === ${JSON.stringify(createdAnimatedEllipse.id)} && item.kind === 'zIndex'); return Boolean(action && !action.locked && action.keyframes.length === 2 && action.keyframes[0].value[0] === app.project.objects.find(object => object.id === ${JSON.stringify(createdAnimatedEllipse.id)}).zIndex); })()`,
    'creating a Z-index animation makes an unlocked track with its actual initial Z value',
  );
  const createdZAction = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.target === ${JSON.stringify(createdAnimatedEllipse.id)} && item.kind === 'zIndex'))()`,
  );
  assert.equal(createdZAction.locked, false, 'new Z-index animations are editable');

  const setTimeFromTimeline = async (time) => {
    await page.evaluate(
      `(() => { const input = document.querySelector('.scrubber'); input.value = ${JSON.stringify(String(time))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
    await waitForEditorState(
      `Math.abs(window.ng.getComponent(document.querySelector('lae-root')).time - ${time}) < 1e-5`,
      `timeline playhead moves to ${time} seconds`,
    );
  };
  const setZIndexFromInspector = async (value) => {
    await page.evaluate(
      `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Z-index"]'); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
  };
  const renderStackAt = async (time) => {
    await setTimeFromTimeline(time);
    return page.evaluate(
      `window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.map(object => object.id)`,
    );
  };

  const initialAIndex = createdAnimatedEllipse.zIndex ?? 1;
  await setTimeFromTimeline(0);
  await setZIndexFromInspector(initialAIndex);
  await waitForEditorState(
    `(() => { const action = window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}); return action.keyframes.some(frame => frame.time === 0 && frame.value[0] === ${initialAIndex}); })()`,
    'the initial front value remains represented at the first keyframe',
  );
  await setTimeFromTimeline(2);
  const behindIndex = Math.min(createdLowerEllipse.zIndex ?? 0, initialAIndex) - 1;
  await setZIndexFromInspector(behindIndex);
  await waitForEditorState(
    `(() => { const action = window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}); return action.keyframes.some(frame => Math.abs(frame.time - 2) < 1e-8 && frame.value[0] === ${behindIndex}); })()`,
    'editing the Z-index at two seconds creates a visible-time keyframe',
  );
  const keyAtTwoSeconds = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}).keyframes.find(frame => Math.abs(frame.time - 2) < 1e-8).id)()`,
  );
  await setZIndexFromInspector(behindIndex - 1);
  await waitForEditorState(
    `(() => { const action = window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}); const matching = action.keyframes.filter(frame => Math.abs(frame.time - 2) < 1e-8); return matching.length === 1 && matching[0].id === ${JSON.stringify(keyAtTwoSeconds)} && matching[0].value[0] === ${behindIndex - 1}; })()`,
    'editing the same time updates its existing keyframe without duplicating it',
  );
  assert.equal((await renderStackAt(1)).at(-1), createdAnimatedEllipse.id);
  assert.equal((await renderStackAt(2)).at(0), createdAnimatedEllipse.id);
  assert.equal(
    await page.evaluate(
      'document.querySelector("lae-inspector-panel input[aria-label=\\"Z-index\\"]").value',
    ),
    String(behindIndex - 1),
    'the inspector displays the evaluated Z-index at the two-second keyframe',
  );
  await setTimeFromTimeline(4);
  await click('lae-inspector-panel .stacking-commands button[aria-label$="premier plan"]');
  await waitForEditorState(
    `(() => { const action = window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}); return action.keyframes.some(frame => Math.abs(frame.time - 4) < 1e-8); })()`,
    'the front command at four seconds creates a Z-index keyframe',
  );
  assert.equal((await renderStackAt(4)).at(-1), createdAnimatedEllipse.id);
  assert.equal((await renderStackAt(2)).at(0), createdAnimatedEllipse.id);
  assert.equal((await renderStackAt(0)).at(-1), createdAnimatedEllipse.id);
  const createdKeyframes = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}).keyframes.map(frame => ({ time: frame.time, value: frame.value[0] })))()`,
  );
  assert.ok(createdKeyframes.some((frame) => frame.time === 0));
  assert.ok(createdKeyframes.some((frame) => Math.abs(frame.time - 2) < 1e-8));
  assert.ok(createdKeyframes.some((frame) => Math.abs(frame.time - 4) < 1e-8));
  const visibleKeyframes = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const action = app.project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}); return action.keyframes.filter(frame => [0, 2, 4].some(time => Math.abs(frame.time - time) < 1e-8)).map(frame => { const marker = document.querySelector('[data-keyframe-id="' + frame.id + '"]'); const rect = marker?.getBoundingClientRect(); return { time: frame.time, exists: Boolean(marker), width: rect?.width ?? 0, height: rect?.height ?? 0, visibility: marker ? getComputedStyle(marker).visibility : 'missing', display: marker ? getComputedStyle(marker).display : 'missing', timelineText: marker?.parentElement?.textContent?.trim() ?? '' }; }); })()`,
  );
  for (const keyframe of visibleKeyframes) {
    assert.ok(
      keyframe.exists &&
        keyframe.width > 0 &&
        keyframe.height > 0 &&
        keyframe.visibility === 'visible' &&
        keyframe.display !== 'none',
      `the ${keyframe.time}s Z-index keyframe is visible in the timeline (${JSON.stringify(visibleKeyframes)})`,
    );
  }
  assert.deepEqual(
    visibleKeyframes.map((keyframe) => Math.round(keyframe.time)),
    [0, 2, 4],
    'timeline markers exist at all three edited times',
  );

  await setTimeFromTimeline(0);
  await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).loop = false");
  await click('.play');
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const time = await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).time");
    if (time >= 4.9) break;
    await delay(50);
  }
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).time >= 4.9 && !window.ng.getComponent(document.querySelector('lae-root')).playing",
    'playback reaches the final animated Z-index value',
  );
  assert.equal(
    (
      await page.evaluate(
        "window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.map(object => object.id)",
      )
    ).at(-1),
    createdAnimatedEllipse.id,
    'playback shows the animated ellipse in front after four seconds',
  );

  const zLockButton = `button.track-lock[data-action-id="${createdZAction.id}"]`;
  await click(zLockButton);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}).locked === true`,
    'the new Z-index track locks from its timeline row',
  );
  assert.equal(
    await page.evaluate(
      'document.querySelector("lae-inspector-panel input[aria-label=\\"Z-index\\"]").disabled',
    ),
    true,
    'locking the Z-index track disables edits in the inspector',
  );
  await click(zLockButton);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)}).locked === false`,
    'the Z-index track can be unlocked again',
  );
  assert.equal(
    await page.evaluate(
      'document.querySelector("lae-inspector-panel input[aria-label=\\"Z-index\\"]").disabled',
    ),
    false,
    'unlocking restores inspector editing',
  );

  await click('.topbar button[title="Enregistrer le projet"]');
  let savedZIndexFile;
  let persistedZAction;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
      const action = saved.actions.find((item) => item.id === createdZAction.id);
      if (action) {
        savedZIndexFile = file;
        persistedZAction = action;
        break;
      }
    }
    if (savedZIndexFile) break;
    await delay(50);
  }
  assert.ok(savedZIndexFile, 'the UI saves the Z-index animation in the project JSON');
  assert.deepEqual(
    persistedZAction.keyframes.map((frame) => [frame.time, frame.value[0]]),
    createdKeyframes.map((frame) => [frame.time, frame.value]),
    'saving retains every Z-index keyframe and value',
  );
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const zAnimationChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  await zAnimationChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, savedZIndexFile)]);
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.actions.find(item => item.id === ${JSON.stringify(createdZAction.id)})?.keyframes.length === ${createdKeyframes.length}; })()`,
    'reopening restores the complete Z-index animation',
  );

  await click('.topbar button[title="Nouveau projet"]');
  await page.evaluate(
    `(() => { const input = document.querySelector('.duration-control input'); input.value = '10'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); input.dispatchEvent(new FocusEvent('blur')); })()`,
  );
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.duration === 10",
    'the interface sets the follow-path composition to ten seconds',
  );
  const orbit = await createByClicks('Ellipse', [
    [300, 240],
    [700, 640],
  ]);
  const planet = await createByClicks('Ellipse', [
    [760, 300],
    [820, 360],
  ]);
  await click('.topbar button[title="Mode sélection"]');
  await click(`.layers [data-object-id="${planet.id}"] .layer-name`);
  await click('lae-inspector-panel details.follow-path > summary');
  await click('lae-inspector-panel .follow-path-controls button:first-of-type');
  await clickAtPoint(await compositionPoint(500, 240));
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(planet.id)})?.pathTargetId === ${JSON.stringify(orbit.id)}`,
    'a real canvas click associates the selected planet with the ellipse path',
  );
  assert.equal(
    await page.evaluate(
      'document.querySelector(".follow-path-controls .follow-path-name")?.textContent.trim()',
    ),
    orbit.name,
    'the inspector displays the associated path name',
  );
  await setSelect('[aria-label="Orientation"]', 'tangent');
  const tangentRotation = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)})?.rotation`,
  );
  assert.ok(
    Math.abs(tangentRotation - 90) < 1,
    'tangent orientation follows the ellipse direction at its origin',
  );
  await setSelect('[aria-label="Sens de déplacement"]', 'reverse');
  const reverseTangentRotation = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)})?.rotation`,
  );
  assert.ok(Math.abs(reverseTangentRotation + 90) < 1, 'reverse direction reverses the tangent orientation');
  await setSelect('[aria-label="Sens de déplacement"]', 'normal');
  const setPathCreationValue = async (label, value) => {
    await page.evaluate(
      `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label=${JSON.stringify(label)}]'); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
  };
  await setPathCreationValue('Nombre de tours', 2);
  await setPathCreationValue('Durée (s)', 10);
  await setSelect('[aria-label="Interpolation"]', 'linear');
  await click('lae-inspector-panel .follow-path-create button');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.some(action => action.target === ${JSON.stringify(planet.id)} && action.kind === 'pathProgress' && action.duration === 10)`,
    'the inspector creates a two-turn path-progress animation directly from the form',
  );
  const pathAction = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.target === ${JSON.stringify(planet.id)} && action.kind === 'pathProgress'))()`,
  );
  assert.equal(pathAction.locked, false, 'new path-progress animation is unlocked');
  assert.equal(pathAction.ease, 'linear', 'the form applies constant-speed interpolation');
  assert.deepEqual(
    pathAction.keyframes.map((frame) => [frame.time, frame.value[0]]),
    [
      [0, 0],
      [10, 200],
    ],
    'creation generates exactly the initial and final two-turn keyframes',
  );
  assert.equal(
    await page.evaluate('document.querySelectorAll("lae-inspector-panel .follow-path-create").length'),
    0,
    'the creation form is replaced after the animation exists',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  await waitForEditorState(
    `!window.ng.getComponent(document.querySelector('lae-root')).project.actions.some(action => action.target === ${JSON.stringify(planet.id)} && action.kind === 'pathProgress')`,
    'one Undo removes the newly created path animation',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'y', code: 'KeyY', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', modifiers: 2 });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.some(action => action.id === ${JSON.stringify(pathAction.id)})`,
    'Redo restores the generated path animation',
  );
  const setPathProgressFromInspector = async (value) => {
    await page.evaluate(
      `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Position sur la trajectoire (%)"]'); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
  };
  await setTimeFromTimeline(0);
  const pathKeyframes = await page.evaluate(
    `(() => { const action = window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(pathAction.id)}); return action.keyframes.map(frame => ({ time: frame.time, value: frame.value[0] })); })()`,
  );
  assert.deepEqual(
    pathKeyframes.map((frame) => [frame.time, frame.value]),
    [
      [0, 0],
      [10, 200],
    ],
    'the generated two-turn action begins and ends at the expected progress',
  );
  const planetAnchorAt = async (time) => {
    await setTimeFromTimeline(time);
    return page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); return { x: object.x + (object.pivotOffsetX ?? 0), y: object.y + (object.pivotOffsetY ?? 0), visible: object.visible, progress: object.pathProgress }; })()`,
    );
  };
  const orbitStart = await planetAnchorAt(0);
  const orbitQuarter = await planetAnchorAt(2.5);
  const orbitHalf = await planetAnchorAt(5);
  const orbitThreeQuarter = await planetAnchorAt(7.5);
  const orbitEnd = await planetAnchorAt(10);
  assert.ok(orbitQuarter.progress > 45 && orbitQuarter.progress < 55);
  assert.ok(orbitThreeQuarter.progress > 145 && orbitThreeQuarter.progress < 155);
  assert.equal(
    orbitEnd.progress,
    200,
    'the terminal project time evaluates the full cumulative two-turn value',
  );
  assert.ok(Math.hypot(orbitStart.x - orbitHalf.x, orbitStart.y - orbitHalf.y) < 1e-6);
  assert.ok(Math.hypot(orbitQuarter.x - orbitThreeQuarter.x, orbitQuarter.y - orbitThreeQuarter.y) < 1e-6);
  assert.ok(Math.hypot(orbitStart.x - orbitEnd.x, orbitStart.y - orbitEnd.y) < 1e-6);
  await setTimeFromTimeline(0);
  await click('.transport .play');
  await delay(5000);
  const liveHalfwayPathProgress = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { time: app.time, progress: app.renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)})?.pathProgress }; })()`,
  );
  assert.ok(liveHalfwayPathProgress.time > 4 && liveHalfwayPathProgress.time < 6);
  assert.ok(liveHalfwayPathProgress.progress > 80 && liveHalfwayPathProgress.progress < 120);
  let liveCompletedPath;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const sample = await page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); return { time: app.time, progress: object?.pathProgress, x: object?.x, y: object?.y }; })()`,
    );
    if (sample.time > 9 && sample.progress > 180) {
      liveCompletedPath = sample;
      break;
    }
    await delay(100);
  }
  await click('.transport .play');
  assert.ok(liveCompletedPath, 'live playback reaches the end of the two-turn animation');
  assert.ok(liveCompletedPath.time > 9 && liveCompletedPath.progress > 180);
  await setTimeFromTimeline(5);
  await setPathProgressFromInspector(125);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(item => item.id === ${JSON.stringify(pathAction.id)})?.keyframes.some(frame => frame.time === 5 && frame.value[0] === 125)`,
    'a manually edited intermediate path key is added after creation',
  );
  await setTimeFromTimeline(0);
  const renderedOrbitStart = await frameHash();
  const renderedPlanetAtStart = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); const bounds = app.renderer.getObjectScreenBounds(object); const center = [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2]; const canvas = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); const pixel = canvas.getContext('2d').getImageData(Math.round(center[0] + (bounds.right - bounds.left) * 0.25), Math.round(center[1]), 1, 1).data; return { center, pixel: [...pixel] }; })()`,
  );
  await setTimeFromTimeline(2.5);
  const renderedOrbitQuarter = await frameHash();
  await setTimeFromTimeline(9.966666666666667);
  const renderedPlanetAtEnd = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); const bounds = app.renderer.getObjectScreenBounds(object); const center = [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2]; const canvas = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); const pixel = canvas.getContext('2d').getImageData(Math.round(center[0] + (bounds.right - bounds.left) * 0.25), Math.round(center[1]), 1, 1).data; return { center, pixel: [...pixel] }; })()`,
  );
  assert.notEqual(
    renderedOrbitQuarter,
    renderedOrbitStart,
    'the Pixi canvas visibly renders the moving planet',
  );
  assert.ok(
    Math.hypot(
      renderedPlanetAtEnd.center[0] - renderedPlanetAtStart.center[0],
      renderedPlanetAtEnd.center[1] - renderedPlanetAtStart.center[1],
    ) < 6,
    'the last visible frame places the planet back at the orbit start after two revolutions',
  );
  assert.deepEqual(
    renderedPlanetAtEnd.pixel,
    renderedPlanetAtStart.pixel,
    'the sampled pixel in the rendered planet matches after two revolutions',
  );
  const exportedPathMotionPixels = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); const session = await app.renderer.createVideoFrameSession(app.project, app.project.width, app.project.height, null); try { const first = await session.render(0); const moving = await session.render(2.5); let changed = 0; for (let index = 0; index < first.length; index += 4) { const difference = Math.abs(first[index] - moving[index]) + Math.abs(first[index + 1] - moving[index + 1]) + Math.abs(first[index + 2] - moving[index + 2]) + Math.abs(first[index + 3] - moving[index + 3]); if (difference > 24) changed++; } return changed; } finally { session.destroy(); } })()`,
  );
  assert.ok(exportedPathMotionPixels > 100, 'an isolated export frame renders the animated path motion');
  const pathMarkers = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const action = app.project.actions.find(item => item.id === ${JSON.stringify(pathAction.id)}); return action.keyframes.map(frame => { const marker = document.querySelector('[data-keyframe-id="' + frame.id + '"]'); const rect = marker?.getBoundingClientRect(); return Boolean(marker && rect.width > 0 && rect.height > 0 && getComputedStyle(marker).visibility === 'visible'); }); })()`,
  );
  assert.deepEqual(
    pathMarkers,
    [true, true, true],
    'all path-progress keyframes are visible in the timeline',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  await waitForEditorState(
    `!window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === ${JSON.stringify(pathAction.id)})?.keyframes.some(frame => frame.time === 5)`,
    'Undo removes the path-progress keyframe edit',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'y', code: 'KeyY', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', modifiers: 2 });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === ${JSON.stringify(pathAction.id)})?.keyframes.some(frame => frame.time === 5 && frame.value[0] === 125)`,
    'Redo restores the path-progress keyframe',
  );
  const pathTrackLock = `button.track-lock[data-action-id="${pathAction.id}"]`;
  await click(pathTrackLock);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === ${JSON.stringify(pathAction.id)})?.locked === true`,
    'the path-progress animation can be locked individually',
  );
  assert.equal(
    await page.evaluate(
      'document.querySelector("lae-inspector-panel input[aria-label=\\"Position sur la trajectoire (%)\\"]").disabled',
    ),
    true,
    'locking the path-progress track disables inspector edits',
  );
  await click(pathTrackLock);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === ${JSON.stringify(pathAction.id)})?.locked === false`,
    'the path-progress animation unlocks again',
  );
  const orbitQuarterAfterManualKey = await planetAnchorAt(2.5);
  await click(`.layers [data-object-id="${orbit.id}"] .visibility-toggle`);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(orbit.id)})?.visible === false`,
    'the orbit support is hidden using its ordinary layer visibility control',
  );
  const hiddenOrbitQuarter = await planetAnchorAt(2.5);
  assert.ok(hiddenOrbitQuarter.visible, 'the follower remains visible after hiding its path support');
  assert.ok(
    Math.hypot(
      hiddenOrbitQuarter.x - orbitQuarterAfterManualKey.x,
      hiddenOrbitQuarter.y - orbitQuarterAfterManualKey.y,
    ) < 1e-6,
  );

  await click(`.layers [data-object-id="${orbit.id}"] .visibility-toggle`);
  await click(`.layers [data-object-id="${orbit.id}"] .layer-name`);
  const pathBeforeEdit = await planetAnchorAt(2.5);
  await page.evaluate(
    `(() => { const label = [...document.querySelectorAll('lae-inspector-panel label')].find(item => item.textContent.includes('Position X')); const input = label.querySelector('input'); input.value = String(Number(input.value) + 60); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  const pathAfterEdit = await planetAnchorAt(2.5);
  assert.ok(
    Math.hypot(pathBeforeEdit.x - pathAfterEdit.x, pathBeforeEdit.y - pathAfterEdit.y) > 40,
    'editing the support position in the inspector updates the follower immediately',
  );

  await click(`.layers [data-object-id="${planet.id}"] .layer-name`);
  await setSelect('[aria-label="Type de la nouvelle animation"]', 'zIndex');
  await click('.anim-title button');
  const pathZAction = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.target === ${JSON.stringify(planet.id)} && action.kind === 'zIndex'))()`,
  );
  assert.ok(pathZAction && !pathZAction.locked, 'Z-index animation remains available on a path follower');
  await setTimeFromTimeline(5);
  const anchorBeforeZEdit = await page.evaluate(
    `(() => { const object = window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); return [object.x + (object.pivotOffsetX ?? 0), object.y + (object.pivotOffsetY ?? 0)]; })()`,
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label="Z-index"]'); input.value = '42'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.id === ${JSON.stringify(pathZAction.id)})?.keyframes.some(frame => frame.time === 5 && frame.value[0] === 42)`,
    'Z-index keyframing remains editable while path progress is evaluated',
  );
  const anchorAfterZEdit = await page.evaluate(
    `(() => { const object = window.ng.getComponent(document.querySelector('lae-root')).renderer.currentScene.find(item => item.id === ${JSON.stringify(planet.id)}); return [object.x + (object.pivotOffsetX ?? 0), object.y + (object.pivotOffsetY ?? 0)]; })()`,
  );
  assert.deepEqual(
    anchorAfterZEdit,
    anchorBeforeZEdit,
    'a Z-index keyframe does not alter the path-follow position',
  );

  await click('.topbar button[title="Enregistrer le projet"]');
  let savedPathFile;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    for (const file of (await readdir(downloads)).filter((item) => item.endsWith('.json'))) {
      const saved = JSON.parse(await readFile(join(downloads, file), 'utf8'));
      if (saved.objects?.find((object) => object.id === planet.id)?.pathTargetId === orbit.id) {
        savedPathFile = file;
        break;
      }
    }
    if (savedPathFile) break;
    await delay(50);
  }
  assert.ok(savedPathFile, 'the UI saves the stable path association');
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const pathProjectChooser = page.waitForEvent('Page.fileChooserOpened');
  await click('.topbar button[title="Ouvrir un projet JSON"]');
  await pathProjectChooser;
  await setFileInputFiles('input[type="file"][accept=".json"]', [join(downloads, savedPathFile)]);
  await waitForEditorState(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.find(object => object.id === ${JSON.stringify(planet.id)})?.pathTargetId === ${JSON.stringify(orbit.id)} && app.project.actions.some(action => action.target === ${JSON.stringify(planet.id)} && action.kind === 'pathProgress'); })()`,
    'reopening restores the association and its path-progress animation',
  );

  await page.evaluate('window.confirm = () => true');
  await click('.topbar button[title="Nouveau projet"]');
  const textPathCurvePoints = [
    [250, 640],
    [600, 200],
    [1050, 640],
  ];
  await click(shapeButton);
  const textPathBezierIndex = await page.evaluate(
    `([...document.querySelectorAll('.shape-tool-menu button')].findIndex(button => button.textContent.includes('Bézier')))`,
  );
  assert.ok(textPathBezierIndex >= 0, 'shape menu exposes Bezier for text-path E2E');
  await clickAt(`.shape-tool-menu button:nth-child(${textPathBezierIndex + 1})`);
  for (const point of textPathCurvePoints) await clickAtPoint(await compositionPoint(...point));
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' });
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.objects.some(object => object.kind === 'bezier')",
    'real canvas clicks create the Text on Path Bezier support',
  );
  const textPathCurve = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.find(object => object.kind === 'bezier'); })()`,
  );
  const textPathToolbarPoint = await page.evaluate(
    `(() => { const button = [...document.querySelectorAll('.topbar button')].find(item => item.textContent.trim() === 'T Texte'); const rect = button.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(textPathToolbarPoint);
  const textPathText = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.selected; })()`,
  );
  const contentsInput = await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel textarea'); const rect = input.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(contentsInput);
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel textarea'); input.value = 'Le Haricot Spatial'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).selected?.text === 'Le Haricot Spatial'`,
    'the text content is edited through its inspector textarea',
  );
  await click('lae-inspector-panel details.text-path > summary');
  await click('lae-inspector-panel .text-path .follow-path-controls button:first-of-type');
  await waitForEditorState(
    `Boolean(document.querySelector('[aria-label="Choisir un tracé depuis les calques"]'))`,
    'the inspector opens path association choices from the layer list',
  );
  await setSelect('[aria-label="Choisir un tracé depuis les calques"]', textPathCurve.id);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(textPathText.id)})?.textPathTargetId === ${JSON.stringify(textPathCurve.id)}`,
    'the text is associated with its Bezier through the inspector layer list',
  );
  const textPathRenderState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(textPathText.id)}); const record = app.renderer.displayObjects.get(object.id); const pixels = app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }); return { textVisible: record.text.visible, glyphCount: record.textPathGlyphs?.length ?? 0, glyphsVisible: record.textPathGlyphs?.filter(glyph => glyph.container.visible).length ?? 0, glyphPositions: record.textPathGlyphs?.map(glyph => [glyph.container.x, glyph.container.y]), rasterWidth: pixels.width, rasterHeight: pixels.height }; })()`,
  );
  assert.equal(
    textPathRenderState.textVisible,
    false,
    'Pixi renders path text with positioned glyphs, not the unwrapped text object',
  );
  assert.equal(
    textPathRenderState.glyphCount,
    [...'Le Haricot Spatial'].length,
    'all Unicode graphemes get a reusable glyph display',
  );
  assert.equal(
    textPathRenderState.glyphsVisible,
    textPathRenderState.glyphCount,
    'every character is visible on the curve',
  );
  assert.ok(
    textPathRenderState.glyphPositions.some(
      (position, index, positions) =>
        index > 0 &&
        Math.hypot(position[0] - positions[index - 1][0], position[1] - positions[index - 1][1]) > 1,
    ),
    'actual Pixi glyph containers follow distinct positions along the Bezier',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel .text-animation-settings input[type="range"]'); input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  const partialReveal = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const record = app.renderer.displayObjects.get(${JSON.stringify(textPathText.id)}); return { visible: record.textPathGlyphs.filter(glyph => glyph.container.visible).length, positions: record.textPathGlyphs.map(glyph => [glyph.container.x, glyph.container.y]) }; })()`,
  );
  assert.ok(
    partialReveal.visible > 0 && partialReveal.visible < textPathRenderState.glyphCount,
    'progressive text reveals only the completed first characters while attached to the path',
  );
  assert.deepEqual(
    partialReveal.positions,
    textPathRenderState.glyphPositions,
    'progressive reveal leaves every glyph in its final path position',
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel .text-animation-settings input[type="range"]'); input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await page.evaluate(
    `document.querySelector('lae-inspector-panel .text-path-reverse')?.scrollIntoView({ block: 'center' })`,
  );
  await mouseClick('lae-inspector-panel .text-path-reverse input');
  const reversedTextPath = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(textPathText.id)}); const record = app.renderer.displayObjects.get(object.id); return { reverse: object.textPathReverse, positions: record.textPathGlyphs.map(glyph => [glyph.container.x, glyph.container.y]) }; })()`,
  );
  assert.equal(reversedTextPath.reverse, true, 'the reverse-direction checkbox updates the text object');
  assert.notDeepEqual(
    reversedTextPath.positions,
    textPathRenderState.glyphPositions,
    'reverse direction changes the rendered glyph progression',
  );
  await mouseClick('lae-inspector-panel .text-path-reverse input');
  const attachedGlyphPositions = textPathRenderState.glyphPositions;
  await page.evaluate(
    `document.querySelector('lae-inspector-panel .text-path-alignment button[aria-label="Début"]')?.scrollIntoView({ block: 'center' })`,
  );
  await mouseClick('lae-inspector-panel .text-path-alignment button[aria-label="Début"]');
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).selected?.textPathAlignment === 'start'`,
    'the inspector applies start alignment to the text path',
  );
  const startAlignedPositions = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.renderer.displayObjects.get(${JSON.stringify(textPathText.id)}).textPathGlyphs.map(glyph => [glyph.container.x, glyph.container.y]); })()`,
  );
  assert.notDeepEqual(
    startAlignedPositions,
    attachedGlyphPositions,
    'alignment changes the actual Pixi glyph locations',
  );
  await mouseClick('lae-inspector-panel .text-path-alignment button[aria-label="Centre"]');
  const setTextPathNumber = async (label, value) => {
    await page.evaluate(
      `(() => { const input = document.querySelector('lae-inspector-panel input[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']'); input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
    );
  };
  await setTextPathNumber('Distance au tracé', 18);
  await setTextPathNumber('Espacement des caractères', 3);
  const manuallyEditedTextPath = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.objects.find(object => object.id === ${JSON.stringify(textPathText.id)}); })()`,
  );
  assert.equal(manuallyEditedTextPath.textPathDistance, 18);
  assert.equal(manuallyEditedTextPath.textPathSpacing, 3);
  await click(`.layers [data-object-id="${textPathCurve.id}"] .visibility-toggle`);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(textPathCurve.id)})?.visible === false`,
    'hiding the Bezier support does not hide the associated text',
  );
  const hiddenSupportFrame = await frameHash();
  assert.notEqual(hiddenSupportFrame, '', 'the canvas remains rendered with a hidden support path');
  const textPathDuration = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).project.duration`,
  );
  await setTextPathNumber('Décalage de départ (%)', 0);
  await setTextPathNumber('Décalage d’arrivée (%)', 200);
  await setTextPathNumber('Durée (s)', textPathDuration);
  await setTextPathNumber('Début', 0);
  await click('lae-inspector-panel .text-path .follow-path-create button');
  const textScrollAction = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.target === ${JSON.stringify(textPathText.id)} && action.kind === 'textPathOffset'))()`,
  );
  assert.ok(textScrollAction, 'the inspector creates a standard Text on Path offset animation');
  assert.equal(textScrollAction.locked, false);
  assert.deepEqual(
    textScrollAction.keyframes.map((frame) => [frame.time, frame.value[0]]),
    [
      [0, 0],
      [textPathDuration, 200],
    ],
    'the scroll form generates initial and final keyframes in the ordinary animation track',
  );
  for (const kind of ['textPathDistance', 'textPathSpacing']) {
    await setSelect('[aria-label="Type de la nouvelle animation"]', kind);
    await click('.anim-title button');
    await waitForEditorState(
      `window.ng.getComponent(document.querySelector('lae-root')).project.actions.some(action => action.target === ${JSON.stringify(textPathText.id)} && action.kind === ${JSON.stringify(kind)})`,
      `${kind} is available as its own standard keyframed animation`,
    );
  }
  await setTimeFromTimeline(5);
  await setTextPathNumber('Distance au tracé', 30);
  await setTextPathNumber('Espacement des caractères', 4);
  await setTextPathNumber('Décalage sur la trajectoire', 100);
  const independentTextPathActions = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return app.project.actions.filter(action => action.target === ${JSON.stringify(textPathText.id)} && ['textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(action.kind)).map(action => ({ kind: action.kind, keyframes: action.keyframes.map(frame => [frame.time, frame.value[0]]) })); })()`,
  );
  assert.deepEqual(
    independentTextPathActions.map((action) => action.kind).sort(),
    ['textPathDistance', 'textPathOffset', 'textPathSpacing'],
    'offset, distance, and spacing remain separate animation tracks',
  );
  for (const action of independentTextPathActions) {
    assert.ok(
      action.keyframes.some((frame) => frame[0] === 5),
      `${action.kind} accepts its own intermediate keyframe`,
    );
  }
  const textPathAt = async (time) => {
    await setTimeFromTimeline(time);
    return page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(textPathText.id)}); const record = app.renderer.displayObjects.get(object.id); return { offset: object.textPathOffset, glyphs: record.textPathGlyphs?.map(glyph => [glyph.container.x, glyph.container.y]), visible: record.textPathGlyphs?.filter(glyph => glyph.container.visible).length ?? 0, image: app.renderer.app.renderer.extract.canvas({ target: app.renderer.app.stage }).toDataURL() }; })()`,
    );
  };
  const textPathAtStart = await textPathAt(0);
  const textPathAtMiddle = await textPathAt(textPathDuration / 2);
  const textPathAtEnd = await textPathAt(textPathDuration);
  assert.equal(textPathAtMiddle.offset, 100, 'the offset is evaluated at the absolute midpoint');
  assert.equal(textPathAtEnd.offset, 200, 'the full cumulative offset is retained at the end');
  assert.ok(
    textPathAtMiddle.visible < textPathAtStart.visible,
    'the animated offset moves glyphs beyond the open curve and masks them instead of accumulating at its end',
  );
  assert.ok(
    textPathAtStart.image.startsWith('data:image/'),
    'Pixi produces a rendered canvas frame for export comparison',
  );
  const textPathExportFrames = await page.evaluate(
    `(async () => { const app = window.ng.getComponent(document.querySelector('lae-root')); const session = await app.renderer.createVideoFrameSession(app.project, app.project.width, app.project.height, null); try { const first = await session.render(0); const middle = await session.render(${textPathDuration / 2}); let changed = 0; for (let index = 0; index < first.length; index += 4) if (Math.abs(first[index] - middle[index]) + Math.abs(first[index + 1] - middle[index + 1]) + Math.abs(first[index + 2] - middle[index + 2]) + Math.abs(first[index + 3] - middle[index + 3]) > 24) changed++; return changed; } finally { session.destroy(); } })()`,
  );
  assert.ok(
    textPathExportFrames > 100,
    'export frames use the same path-glyph placement and change during the scroll',
  );

  await page.evaluate(
    `(() => { const input = document.querySelector('.duration-control input'); input.value = '11'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await waitForEditorState(
    "window.ng.getComponent(document.querySelector('lae-root')).project.duration === 11",
    'the project extends beyond the closed-path animation so its final visible glyphs can be inspected',
  );
  const textPathEllipse = await createByClicks('Ellipse', [
    [520, 300],
    [820, 600],
  ]);
  const orbitTextButton = await page.evaluate(
    `(() => { const button = [...document.querySelectorAll('.topbar button')].find(item => item.textContent.trim() === 'T Texte'); const rect = button.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`,
  );
  await clickAtPoint(orbitTextButton);
  const orbitText = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).selected)()`,
  );
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel textarea'); input.value = 'Orbit'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await click('lae-inspector-panel details.text-path > summary');
  await click('lae-inspector-panel .text-path .follow-path-controls button:first-of-type');
  await waitForEditorState(
    `Boolean(document.querySelector('[aria-label="Choisir un tracé depuis les calques"]'))`,
    'the second text opens its path choices in the inspector',
  );
  await setSelect('[aria-label="Choisir un tracé depuis les calques"]', textPathEllipse.id);
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(object => object.id === ${JSON.stringify(orbitText.id)})?.textPathTargetId === ${JSON.stringify(textPathEllipse.id)}`,
    'the second text associates with the closed ellipse path from the layer list',
  );
  await setTimeFromTimeline(0);
  await setTextPathNumber('Décalage de départ (%)', 0);
  await setTextPathNumber('Décalage d’arrivée (%)', 200);
  await setTextPathNumber('Durée (s)', textPathDuration);
  await setTextPathNumber('Début', 0);
  await click('lae-inspector-panel .text-path .follow-path-create button');
  const orbitScrollAction = await page.evaluate(
    `(() => window.ng.getComponent(document.querySelector('lae-root')).project.actions.find(action => action.target === ${JSON.stringify(orbitText.id)} && action.kind === 'textPathOffset'))()`,
  );
  assert.deepEqual(
    orbitScrollAction.keyframes.map((frame) => [frame.time, frame.value[0]]),
    [
      [0, 0],
      [textPathDuration, 200],
    ],
    'closed-path scrolling creates a two-revolution offset animation from the inspector',
  );
  const orbitTextAt = async (time) => {
    await setTimeFromTimeline(time);
    return page.evaluate(
      `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.renderer.currentScene.find(item => item.id === ${JSON.stringify(orbitText.id)}); const record = app.renderer.displayObjects.get(object.id); return { offset: object.textPathOffset, glyphs: record.textPathGlyphs.map(glyph => [glyph.container.x, glyph.container.y]) }; })()`,
    );
  };
  const orbitAtStart = await orbitTextAt(0);
  const orbitAtQuarter = await orbitTextAt(textPathDuration * 0.25);
  const orbitAtHalf = await orbitTextAt(textPathDuration * 0.5);
  const orbitAtThreeQuarter = await orbitTextAt(textPathDuration * 0.75);
  const orbitAtEnd = await orbitTextAt(textPathDuration);
  assert.deepEqual(
    [orbitAtQuarter.offset, orbitAtHalf.offset, orbitAtThreeQuarter.offset, orbitAtEnd.offset],
    [50, 100, 150, 200],
    'absolute-time evaluation retains cumulative progress through two revolutions',
  );
  assert.notDeepEqual(
    orbitAtQuarter.glyphs,
    orbitAtStart.glyphs,
    'the first half-turn advances closed-path glyphs',
  );
  const glyphPositionsMatch = (first, second) =>
    first.length === second.length &&
    first.every(
      (position, index) => Math.hypot(position[0] - second[index][0], position[1] - second[index][1]) < 1e-6,
    );
  assert.ok(
    glyphPositionsMatch(orbitAtHalf.glyphs, orbitAtStart.glyphs),
    'one complete revolution returns glyphs to the seam continuously within render precision',
  );
  assert.ok(
    glyphPositionsMatch(orbitAtEnd.glyphs, orbitAtStart.glyphs),
    'two complete revolutions return glyphs to their initial positions within render precision',
  );
  await setTimeFromTimeline(0);
  await click('.transport .play');
  await delay(5000);
  const orbitLivePlayback = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { time: app.time, offset: app.renderer.currentScene.find(object => object.id === ${JSON.stringify(orbitText.id)})?.textPathOffset }; })()`,
  );
  await click('.transport .play');
  assert.ok(orbitLivePlayback.time > 4 && orbitLivePlayback.time < 6);
  assert.ok(
    orbitLivePlayback.offset > 80 && orbitLivePlayback.offset < 120,
    'live playback evaluates the one-turn midpoint',
  );

  await click('.topbar .toolbar button[title="Mode sélection"]');
  await setTimeFromTimeline(0);
  const pathTextPoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const bounds = app.renderer.textPathScreenBounds(${JSON.stringify(orbitText.id)}); const canvas = document.querySelector('canvas').getBoundingClientRect(); const size = app.renderer.canvasLogicalSize(); return { x: canvas.left + (bounds.left + bounds.right) / 2 * canvas.width / size.width, y: canvas.top + (bounds.top + bounds.bottom) / 2 * canvas.height / size.height }; })()`,
  );
  const beforePathTextEdit = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(orbitText.id)}); return { text: object.text, target: object.textPathTargetId, offset: object.textPathOffset, actions: app.project.actions.filter(action => action.target === object.id).length }; })()`,
  );
  await doubleClickAt(pathTextPoint);
  await waitForEditorState(
    `Boolean(document.querySelector('.inline-text-editor'))`,
    'double-clicking rendered Text on Path opens a straight inline field near its glyphs',
  );
  const pathEditingState = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(orbitText.id)}); const record = app.renderer.displayObjects.get(object.id); const field = document.querySelector('.inline-text-editor').getBoundingClientRect(); return { selected: app.selectedId === object.id, pathText: Boolean(object.textPathTargetId), visibleGlyphs: record.textPathGlyphs.filter(glyph => glyph.container.visible).length, field: [field.width, field.height] }; })()`,
  );
  assert.equal(pathEditingState.selected, true, 'Text on Path remains the selected object while editing');
  assert.equal(pathEditingState.pathText, true, 'inline text editing retains its path association');
  assert.ok(
    pathEditingState.visibleGlyphs > 0,
    'Text on Path continues rendering on its curve during editing',
  );
  assert.ok(
    pathEditingState.field[0] > 0 && pathEditingState.field[1] > 0,
    'the straight Text on Path field is visible',
  );
  await page.command('Input.insertText', { text: ' edited' });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).project.objects.find(item => item.id === ${JSON.stringify(orbitText.id)})?.text === ${JSON.stringify(`${beforePathTextEdit.text} edited`)}`,
    'typing refreshes curved text while the straight field is active',
  );
  await clickAt('.project-name');
  await waitForEditorState(
    `!document.querySelector('.inline-text-editor')`,
    'Text on Path edit commits and removes the temporary field',
  );
  const afterPathTextEdit = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.project.objects.find(item => item.id === ${JSON.stringify(orbitText.id)}); return { text: object.text, target: object.textPathTargetId, offset: object.textPathOffset, actions: app.project.actions.filter(action => action.target === object.id).length }; })()`,
  );
  assert.equal(
    afterPathTextEdit.target,
    beforePathTextEdit.target,
    'Text on Path keeps its associated curve',
  );
  assert.equal(afterPathTextEdit.offset, beforePathTextEdit.offset, 'Text on Path parameters are unchanged');
  assert.equal(
    afterPathTextEdit.actions,
    beforePathTextEdit.actions,
    'Text on Path animations are unchanged',
  );

  await click('.topbar button[title="Nouveau projet"]');
  const textToolbarIndex = await page.evaluate(
    `([...document.querySelectorAll('.topbar .toolbar button')].findIndex(button => button.textContent.trim().startsWith('T ')))`,
  );
  assert.ok(textToolbarIndex >= 0, 'text creation is available from the toolbar');
  await clickAt(`.topbar .toolbar button:nth-child(${textToolbarIndex + 1})`);
  await page.evaluate(
    `(() => { const input = document.querySelector('lae-inspector-panel textarea'); input.value = 'Le Haricot'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await click('.topbar .toolbar button[title="Mode sélection"]');
  const transformedTextSetup = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); app.selected.rotation = 27; app.selected.scaleX = 1.25; app.selected.scaleY = 0.82; app.selected.textProgress = 40; app.changed(); const zoom = document.querySelector('.canvas-zoom-controls input'); zoom.value = '130'; zoom.dispatchEvent(new Event('input', { bubbles: true })); return { rotation: app.selected.rotation, scaleX: app.selected.scaleX, scaleY: app.selected.scaleY, textProgress: app.selected.textProgress, zoom: app.zoom, offset: { ...app.renderer.viewOffset } }; })()`,
  );
  const inlinePanStart = await page.evaluate(
    `(() => { const rect = document.querySelector('canvas').getBoundingClientRect(); return { x: rect.left + 35, y: rect.top + 35 }; })()`,
  );
  await page.command('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: inlinePanStart.x,
    y: inlinePanStart.y,
    button: 'middle',
    buttons: 4,
    clickCount: 1,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: inlinePanStart.x + 23,
    y: inlinePanStart.y + 17,
    button: 'middle',
    buttons: 4,
  });
  await page.command('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: inlinePanStart.x + 23,
    y: inlinePanStart.y + 17,
    button: 'middle',
    buttons: 0,
    clickCount: 1,
  });
  const inlineTextId = await page.evaluate(
    `window.ng.getComponent(document.querySelector('lae-root')).selected.id`,
  );
  const inlinePoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const object = app.selected; const bounds = app.renderer.getObjectScreenBounds(app.evaluatedSelected); const canvas = document.querySelector('canvas').getBoundingClientRect(); const size = app.renderer.canvasLogicalSize(); return { x: canvas.left + (bounds.left + bounds.right) / 2 * canvas.width / size.width, y: canvas.top + (bounds.top + bounds.bottom) / 2 * canvas.height / size.height }; })()`,
  );
  await doubleClickAt(inlinePoint);
  await waitForEditorState(
    `Boolean(document.querySelector('.inline-text-editor'))`,
    'double-clicking canvas text opens its native inline editor',
  );
  const inlineInitialHistory = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const record = app.renderer.displayObjects.get(${JSON.stringify(inlineTextId)}); const field = document.querySelector('.inline-text-editor').getBoundingClientRect(); return { undo: app.undoHistory.length, hiddenPixiText: !record.text.visible, field: [field.width, field.height], model: app.selected.text, inputText: document.querySelector('.inline-text-editor').value, baseProgress: app.selected.textProgress, displayedUnitCount: record.textUnits?.filter(unit => unit.container.visible).length ?? 0 }; })()`,
  );
  assert.equal(
    inlineInitialHistory.hiddenPixiText,
    true,
    'classic Pixi text is hidden only while its HTML editor is active',
  );
  assert.equal(
    inlineInitialHistory.inputText,
    'Le Haricot',
    'the entire text remains editable during partial reveal',
  );
  assert.equal(inlineInitialHistory.baseProgress, 40, 'inline editing does not change the text reveal value');
  assert.ok(
    inlineInitialHistory.field[0] > 0 && inlineInitialHistory.field[1] > 0,
    'the inline field is visibly laid over the canvas',
  );
  const inlineTransformAlignment = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const objectBounds = app.renderer.getObjectScreenBounds(app.evaluatedSelected); const canvas = document.querySelector('canvas').getBoundingClientRect(); const size = app.renderer.canvasLogicalSize(); const field = document.querySelector('.inline-text-editor').getBoundingClientRect(); const expected = { left: canvas.left + objectBounds.left * canvas.width / size.width, right: canvas.left + objectBounds.right * canvas.width / size.width, top: canvas.top + objectBounds.top * canvas.height / size.height, bottom: canvas.top + objectBounds.bottom * canvas.height / size.height }; return { errors: [Math.abs(field.left - expected.left), Math.abs(field.right - expected.right), Math.abs(field.top - expected.top), Math.abs(field.bottom - expected.bottom)], zoom: app.zoom, viewOffset: app.renderer.viewOffset, rotation: app.selected.rotation, scaleX: app.selected.scaleX, scaleY: app.selected.scaleY }; })()`,
  );
  assert.ok(inlineTransformAlignment.zoom > 1.2, 'the inline editor remains synchronized at high zoom');
  assert.notDeepEqual(
    [inlineTransformAlignment.viewOffset.x, inlineTransformAlignment.viewOffset.y],
    [transformedTextSetup.offset.x, transformedTextSetup.offset.y],
    'the inline editor remains synchronized after panning the work area',
  );
  assert.ok(
    Math.max(...inlineTransformAlignment.errors) < 3,
    `the editor follows the rotated and scaled Pixi object bounds: ${JSON.stringify(inlineTransformAlignment.errors)}`,
  );
  await page.command('Input.insertText', { text: ' Spatial' });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).selected.text === 'Le Haricot Spatial'`,
    'typing updates the model and inspector source immediately',
  );
  assert.equal(
    await page.evaluate(`document.querySelector('lae-inspector-panel textarea')?.value`),
    'Le Haricot Spatial',
    'the inspector textarea reflects the live inline edit',
  );
  await clickAt('.project-name');
  await waitForEditorState(
    `!document.querySelector('.inline-text-editor')`,
    'clicking outside commits and removes the temporary field',
  );
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).selected.text`),
    'Le Haricot Spatial',
  );
  const revealAfterInlineEdit = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const record = app.renderer.displayObjects.get(app.selected.id); return { progress: app.evaluatedSelected.textProgress, visibleUnits: record.textUnits.filter(unit => unit.container.visible).length }; })()`,
  );
  assert.equal(
    revealAfterInlineEdit.progress,
    40,
    'the current reveal state is restored after inline editing',
  );
  assert.ok(
    revealAfterInlineEdit.visibleUnits > 0,
    'Pixi resumes the partial text render at the current time',
  );
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).undoHistory.length`),
    inlineInitialHistory.undo + 1,
    'one complete inline edit creates exactly one global undo item',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
  });
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft' });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).selected.text === 'Le Haricot'`,
    'global Undo restores a committed inline edit',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
  });
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'y', code: 'KeyY', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', modifiers: 2 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft' });
  await waitForEditorState(
    `window.ng.getComponent(document.querySelector('lae-root')).selected.text === 'Le Haricot Spatial'`,
    'global Redo restores the committed inline edit',
  );

  const beforeCanceledEdit = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { text: app.selected.text, undo: app.undoHistory.length, x: app.selected.x, y: app.selected.y, rotation: app.selected.rotation, scaleX: app.selected.scaleX, scaleY: app.selected.scaleY, count: app.project.objects.length }; })()`,
  );
  const currentInlinePoint = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); const bounds = app.renderer.getObjectScreenBounds(app.evaluatedSelected); const canvas = document.querySelector('canvas').getBoundingClientRect(); const size = app.renderer.canvasLogicalSize(); return { x: canvas.left + (bounds.left + bounds.right) / 2 * canvas.width / size.width, y: canvas.top + (bounds.top + bounds.bottom) / 2 * canvas.height / size.height }; })()`,
  );
  await doubleClickAt(currentInlinePoint);
  await waitForEditorState(
    `Boolean(document.querySelector('.inline-text-editor'))`,
    'a second text double-click opens editing',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
    windowsVirtualKeyCode: 17,
    nativeVirtualKeyCode: 17,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'a',
    code: 'KeyA',
    modifiers: 2,
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    modifiers: 2,
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
  });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft' });
  assert.deepEqual(
    await page.evaluate(
      `(() => { const input = document.querySelector('.inline-text-editor'); return [document.activeElement === input, input.selectionStart, input.selectionEnd, input.value.length]; })()`,
    ),
    [true, 0, beforeCanceledEdit.text.length, beforeCanceledEdit.text.length],
    'Ctrl+A selects all characters inside the native editor',
  );
  await page.command('Input.insertText', { text: 'Discard me' });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
    windowsVirtualKeyCode: 17,
    nativeVirtualKeyCode: 17,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'z',
    code: 'KeyZ',
    modifiers: 2,
    windowsVirtualKeyCode: 90,
    nativeVirtualKeyCode: 90,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'z',
    code: 'KeyZ',
    modifiers: 2,
    windowsVirtualKeyCode: 90,
    nativeVirtualKeyCode: 90,
  });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft' });
  assert.equal(
    await page.evaluate(`document.querySelector('.inline-text-editor')?.value`),
    beforeCanceledEdit.text,
    'Ctrl+Z uses the textarea local editing history while an edit is active',
  );
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Control',
    code: 'ControlLeft',
    modifiers: 2,
    windowsVirtualKeyCode: 17,
    nativeVirtualKeyCode: 17,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'y',
    code: 'KeyY',
    modifiers: 2,
    windowsVirtualKeyCode: 89,
    nativeVirtualKeyCode: 89,
  });
  await page.command('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'y',
    code: 'KeyY',
    modifiers: 2,
    windowsVirtualKeyCode: 89,
    nativeVirtualKeyCode: 89,
  });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft' });
  assert.equal(
    await page.evaluate(`document.querySelector('.inline-text-editor')?.value`),
    'Discard me',
    'Ctrl+Y restores the local text edit without invoking global Redo',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight' });
  const duringCanceledEdit = await page.evaluate(
    `(() => { const app = window.ng.getComponent(document.querySelector('lae-root')); return { playing: app.playing, count: app.project.objects.length, x: app.selected.x, y: app.selected.y, rotation: app.selected.rotation, scaleX: app.selected.scaleX, scaleY: app.selected.scaleY }; })()`,
  );
  assert.equal(duringCanceledEdit.playing, false, 'Space remains text input and does not start playback');
  assert.equal(
    duringCanceledEdit.count,
    beforeCanceledEdit.count,
    'text input shortcuts do not delete objects',
  );
  assert.deepEqual(
    [duringCanceledEdit.x, duringCanceledEdit.y],
    [beforeCanceledEdit.x, beforeCanceledEdit.y],
    'arrow input does not move the object',
  );
  assert.deepEqual(
    [duringCanceledEdit.rotation, duringCanceledEdit.scaleX, duringCanceledEdit.scaleY],
    [beforeCanceledEdit.rotation, beforeCanceledEdit.scaleX, beforeCanceledEdit.scaleY],
    'inline text editing shortcuts do not change rotation or scale',
  );
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await waitForEditorState(
    `!document.querySelector('.inline-text-editor') && window.ng.getComponent(document.querySelector('lae-root')).selected.text === ${JSON.stringify(beforeCanceledEdit.text)}`,
    'Escape restores the exact content and removes the inline editor',
  );
  assert.equal(
    await page.evaluate(`window.ng.getComponent(document.querySelector('lae-root')).undoHistory.length`),
    beforeCanceledEdit.undo,
    'canceling an inline edit creates no history entry',
  );

  console.log(
    'E2E passed: permanent group creation, render-preserving grouping, Undo/Redo; lifetime inspector and timeline handles, grouped animation shifts and lock rejection; Z-index UI track creation, unlocked initial state, inspector and stacking command keyframes, visible timeline markers, stepped playback and rendering; Follow Path association by canvas, 0 to 200 percent UI keyframes, rendered orbit positions, hidden support, live support edits, Z-index compatibility and project persistence; Text on Path Bezier creation and inspector association, glyph positioning, alignment, typography edits, hidden support, independent animations, stable progressive reveal, open-path clipping, closed-path two-turn playback, and export rendering; selection stacking controls, current-time keyframe editing and Undo/Redo; timeline, rotation, pivot, vector, polyline, Bezier, polygon and canvas navigation; transparent MOV and opaque MP4 exports.',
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

async function verifyRealVideoEncoding(page, profile) {
  const demoMode = Boolean(process.env.LAE_VIDEO_DEMO_DIR);
  const outputWidth = demoMode ? 640 : 120;
  const outputHeight = demoMode ? 360 : 100;
  const outputFps = demoMode ? 24 : 10;
  const outputFrameCount = demoMode ? 24 : 3;
  const projectDuration = demoMode ? 1 : 0.3;
  const animationDuration = demoMode ? 0.8 : 0.2;
  const frameSet = await page.evaluate(`(async () => {
    const outputWidth = ${outputWidth};
    const outputHeight = ${outputHeight};
    const outputFps = ${outputFps};
    const outputFrameCount = ${outputFrameCount};
    const projectDuration = ${projectDuration};
    const animationDuration = ${animationDuration};
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    const pngCanvas = document.createElement('canvas');
    pngCanvas.width = 8; pngCanvas.height = 8;
    const pngContext = pngCanvas.getContext('2d');
    pngContext.fillStyle = '#22aa55'; pngContext.fillRect(0, 0, 8, 8);
    pngContext.clearRect(0, 0, 2, 8);
    pngContext.globalAlpha = 0.5; pngContext.fillStyle = '#ffffff'; pngContext.fillRect(2, 0, 2, 8);
    const imageSrc = pngCanvas.toDataURL('image/png');
    const object = (id, kind, x, y, width, height, color) => ({
      id, name: id, kind, x, y, width, height, scaleX: 1, scaleY: 1, rotation: 0,
      pivotX: 50, pivotY: 50, pivotOffsetX: 0, pivotOffsetY: 0, pivotLocked: false,
      opacity: 1, color, text: '', visible: true, locked: false, fillEnabled: true,
      strokeEnabled: false, strokeColor: '#ffffff', strokeWidth: 2, strokeStyle: 'solid',
    });
    const solid = object('solid', 'rect', 10, 10, 30, 30, '#e02814');
    solid.rotation = 0.12;
    const semi = object('semi', 'circle', 60, 12, 30, 30, '#30c0e0');
    semi.opacity = 0.5; semi.pivotX = 25; semi.pivotY = 70; semi.pivotLocked = false;
    const image = object('png', 'image', 88, 8, 24, 24, '#ffffff'); image.src = imageSrc;
    const text = object('text', 'text', 12, 50, 55, 24, '#ffffff'); text.text = 'Export'; text.fontFamily = 'Arial';
    const line = object('line', 'line', 10, 82, 45, 0, '#f2b77f');
    line.fillEnabled = false; line.strokeEnabled = true;
    line.geometryPoints = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 45, y: 0 }];
    const project = {
      version: 3, name: 'video reference', width: 120, height: 100, fps: outputFps, duration: projectDuration,
      backgroundColor: null, objects: [solid, semi, image, text, line], actions: [
        { id: 'move', kind: 'move', target: 'solid', start: 0, duration: animationDuration, locked: false,
          keyframes: [{ id: 'm0', time: 0, value: [10, 10] }, { id: 'm1', time: animationDuration, value: [15, 10] }] },
        { id: 'rotate', kind: 'rotate', target: 'semi', start: 0, duration: animationDuration,
          from: [0], to: [0.7], ease: 'linear' },
        { id: 'fade', kind: 'fade', target: 'text', start: 0, duration: animationDuration,
          from: [1], to: [0.5], ease: 'linear' },
        { id: 'point-b', kind: 'point', target: 'line', pointId: 'b', start: 0, duration: animationDuration,
          locked: false, keyframes: [{ id: 'p0', time: 0, value: [45, 0] }, { id: 'p1', time: animationDuration, value: [45, 12] }] },
      ],
    };
    const render = async (backgroundColor) => {
      const session = await app.renderer.createVideoFrameSession(project, outputWidth, outputHeight, backgroundColor);
      try {
        const frames = [];
        for (let index = 0; index < outputFrameCount; index += 1) {
          const bytes = await session.render(index / outputFps);
          let binary = '';
          for (let offset = 0; offset < bytes.length; offset += 32_768) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
          }
          frames.push(btoa(binary));
        }
        return frames;
      } finally { session.destroy(); }
    };
    const emptyProject = { ...project, objects: [], actions: [] };
    const emptySession = await app.renderer.createVideoFrameSession(emptyProject, outputWidth, outputHeight, null);
    let emptyPixel;
    try { emptyPixel = Array.from((await emptySession.render(0)).subarray(0, 4)); }
    finally { emptySession.destroy(); }
    return { mov: await render(null), mp4: await render('#203040'), emptyPixel,
      width: outputWidth, height: outputHeight, fps: outputFps, frameCount: outputFrameCount };
  })()`);
  assert.equal(frameSet.mov.length, frameSet.frameCount, 'deterministic composition frames are rendered');
  const firstFramePixels = Buffer.from(frameSet.mov[0], 'base64');
  assert.equal(
    firstFramePixels[(frameSet.height - 1) * frameSet.width * 4 + (frameSet.width - 1) * 4 + 3],
    0,
    `Pixi video frames keep transparent background pixels (empty RGBA=${frameSet.emptyPixel})`,
  );
  const directory = process.env.LAE_VIDEO_DEMO_DIR ?? join(profile, 'video-reference');
  await mkdir(directory, { recursive: true });
  const movPath = join(directory, 'référence alpha.mov');
  const mp4Path = join(directory, 'référence opaque.mp4');
  await encodeRawFrames(frameSet.mov, movPath, 'mov', frameSet.width, frameSet.height, frameSet.fps);
  await encodeRawFrames(frameSet.mp4, mp4Path, 'mp4', frameSet.width, frameSet.height, frameSet.fps);

  const movProbe = JSON.parse(
    await runCapture('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', movPath]),
  );
  const movVideo = movProbe.streams.find((stream) => stream.codec_type === 'video');
  assert.equal(movVideo.codec_name, 'qtrle');
  assert.equal(movVideo.pix_fmt, 'argb');
  assert.equal(movVideo.width, frameSet.width);
  assert.equal(movVideo.height, frameSet.height);
  assert.equal(movVideo.avg_frame_rate, `${frameSet.fps}/1`);
  assert.equal(movVideo.nb_frames, String(frameSet.frameCount));
  assert.deepEqual(
    movProbe.streams.map((stream) => stream.codec_type),
    ['video'],
  );
  const movPixels = await runCaptureBuffer('ffmpeg', [
    '-v',
    'error',
    '-i',
    movPath,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    'pipe:1',
  ]);
  const pixel = (buffer, x, y, channels = 4) => [
    ...buffer.subarray((y * frameSet.width + x) * channels, (y * frameSet.width + x + 1) * channels),
  ];
  const pixelInComposition = (buffer, x, y, channels = 4) => {
    const scale = Math.min(frameSet.width / 120, frameSet.height / 100);
    const offsetX = (frameSet.width - 120 * scale) / 2;
    const offsetY = (frameSet.height - 100 * scale) / 2;
    return pixel(buffer, Math.round(offsetX + x * scale), Math.round(offsetY + y * scale), channels);
  };
  assert.equal(
    pixelInComposition(movPixels, 119, 99)[3],
    0,
    'transparent composition background is preserved',
  );
  assert.equal(pixelInComposition(movPixels, 15, 15)[3], 255, 'opaque vector content stays opaque');
  const pngRegionAlpha = [];
  for (let y = 0; y < 22; y += 1) {
    for (let x = 74; x < 104; x += 1) pngRegionAlpha.push(pixelInComposition(movPixels, x, y)[3]);
  }
  assert.ok(pngRegionAlpha.includes(0), 'transparent pixels in the imported PNG remain transparent');
  assert.ok(
    pngRegionAlpha.some((alpha) => alpha > 110 && alpha < 145),
    'partially transparent pixels in the imported PNG remain partially transparent',
  );
  const semiAlpha = pixelInComposition(movPixels, 60, 12)[3];
  const semiPixel = pixelInComposition(movPixels, 60, 12);
  assert.ok(
    semiAlpha > 110 &&
      semiAlpha < 145 &&
      Math.abs(semiPixel[0] - 48) < 10 &&
      Math.abs(semiPixel[1] - 192) < 10 &&
      Math.abs(semiPixel[2] - 224) < 10,
    `semi-transparent vector content retains straight RGB and alpha (${semiPixel})`,
  );
  const opacity = semiPixel[3] / 255;
  for (const background of [16, 240]) {
    const expected = [48, 192, 224].map((component) => component * opacity + background * (1 - opacity));
    const composed = semiPixel
      .slice(0, 3)
      .map((component) => component * opacity + background * (1 - opacity));
    assert.ok(
      composed.every((component, index) => Math.abs(component - expected[index]) < 8),
      `MOV partially transparent pixels composite cleanly over ${background < 100 ? 'dark' : 'light'} backgrounds`,
    );
  }
  const edgeAlphas = [];
  for (let y = 0; y < 34; y += 1)
    for (let x = 0; x < 34; x += 1) {
      const alpha = pixelInComposition(movPixels, x, y)[3];
      if (alpha > 0 && alpha < 255) edgeAlphas.push(alpha);
    }
  assert.ok(edgeAlphas.length > 0, 'antialiased vector edges retain partial alpha');

  const mp4Probe = JSON.parse(
    await runCapture('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4Path]),
  );
  const mp4Video = mp4Probe.streams.find((stream) => stream.codec_type === 'video');
  assert.equal(mp4Video.codec_name, 'h264');
  assert.equal(mp4Video.pix_fmt, 'yuv420p');
  assert.equal(mp4Video.width, frameSet.width);
  assert.equal(mp4Video.height, frameSet.height);
  assert.equal(mp4Video.avg_frame_rate, `${frameSet.fps}/1`);
  assert.equal(mp4Video.nb_frames, String(frameSet.frameCount));
  assert.deepEqual(
    mp4Probe.streams.map((stream) => stream.codec_type),
    ['video'],
  );
  const mp4Pixels = await runCaptureBuffer('ffmpeg', [
    '-v',
    'error',
    '-i',
    mp4Path,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ]);
  const background = pixelInComposition(mp4Pixels, 119, 99, 3);
  assert.ok(
    Math.abs(background[0] - 32) < 8 && Math.abs(background[1] - 48) < 8 && Math.abs(background[2] - 64) < 8,
    `transparent pixels are composed onto the selected MP4 color (${background})`,
  );
  assert.equal(frameSet.mov[0].length > 0, true);
}

async function encodeRawFrames(encodedFrames, outputPath, format, width, height, fps) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    `${width}x${height}`,
    '-framerate',
    String(fps),
    '-i',
    'pipe:0',
    '-frames:v',
    String(encodedFrames.length),
    '-an',
  ];
  if (format === 'mov') args.push('-c:v', 'qtrle', '-pix_fmt', 'argb', '-f', 'mov');
  else
    args.push(
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '18',
      '-preset',
      'medium',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
    );
  args.push(outputPath);
  const child = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg failed: ${stderr}`))));
  });
  for (const encodedFrame of encodedFrames) {
    if (!child.stdin.write(Buffer.from(encodedFrame, 'base64')))
      await new Promise((resolve) => child.stdin.once('drain', resolve));
  }
  child.stdin.end();
  await closed;
}

function runCapture(command, args) {
  return runCaptureBuffer(command, args).then((output) => output.toString('utf8'));
}

function runCaptureBuffer(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(`${command} failed: ${stderr}`)),
    );
  });
}
