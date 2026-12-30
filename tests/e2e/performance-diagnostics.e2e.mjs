import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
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

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error(`Process exited before ${url} became available.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}.`);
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

  command(method, params = {}) {
    const id = ++this.nextId;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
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
const profile = await mkdtemp(join(tmpdir(), 'lae-diagnostics-e2e-'));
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
      '--window-size=1280,900',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const pages = await (await waitFor(`http://127.0.0.1:${debugPort}/json/list`, browser)).json();
  const pageInfo = pages.find((item) => item.type === 'page');
  assert.ok(pageInfo?.webSocketDebuggerUrl);
  const socket = new WebSocket(pageInfo.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const page = new DevToolsPage(socket);
  await page.command('Runtime.enable');
  await page.command('Page.enable');
  await page.command('Page.navigate', { url: `http://127.0.0.1:${serverPort}` });
  for (let attempt = 0; attempt < 120; attempt++) {
    const ready = await page
      .evaluate("Boolean(window.ng?.getComponent(document.querySelector('lae-root'))?.project)")
      .catch(() => false);
    if (ready) break;
    await delay(100);
  }
  assert.equal(
    await page.evaluate("Boolean(window.ng?.getComponent(document.querySelector('lae-root'))?.project)"),
    true,
  );

  const click = async (selector) =>
    page.evaluate(
      `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing ${selector}'); element.click(); })()`,
    );

  const initialTimeline = await page.evaluate(`(() => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    const timeline = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
    window.__laeInitialTicks = timeline.ticks;
    return { duration: app.project.duration, width: timeline.timelineContentWidth, scale: timeline.durationScale, ticks: timeline.ticks };
  })()`);
  await page.evaluate(`(() => {
    const input = document.querySelector('.transport .duration-control input');
    input.value = String(${initialTimeline.duration + 1});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.equal(
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).project.duration"),
    initialTimeline.duration + 1,
    'duration control updates the composition duration',
  );
  assert.ok(
    (await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-timeline-panel')).durationScale",
    )) >=
      initialTimeline.duration + 1,
    'duration change invalidates the cached timeline extent',
  );
  assert.equal(
    await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-timeline-panel')).ticks !== window.__laeInitialTicks",
    ),
    true,
  );
  await page.evaluate(`(() => {
    const input = document.querySelector('.transport .duration-control input');
    input.value = String(${initialTimeline.duration});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await click('.time-zoom button:nth-of-type(2)');
  await click('.time-zoom button:nth-of-type(2)');
  assert.ok(
    (await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-timeline-panel')).timelineContentWidth",
    )) > initialTimeline.width,
    'timeline zoom invalidates the cached content width',
  );
  await click('.time-zoom button:last-of-type');
  await page.command('Emulation.setDeviceMetricsOverride', {
    width: 1000,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(80);
  const resizedTimelineWidth = await page.evaluate(
    "window.ng.getComponent(document.querySelector('lae-timeline-panel')).timelineContentWidth",
  );
  assert.notEqual(
    resizedTimelineWidth,
    initialTimeline.width,
    'window resize invalidates timeline width and layout-dependent graduations',
  );
  await page.command('Emulation.clearDeviceMetricsOverride');
  await delay(80);
  await page.evaluate(`(() => {
    const timeline = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
    window.__laeTimelineStaticRefs = { ticks: timeline.ticks, rows: timeline.visibleObjects, width: timeline.timelineContentWidth, scale: timeline.durationScale };
    return true;
  })()`);
  await click('[data-view-menu-button]');
  assert.equal(
    await page.evaluate('Boolean(document.querySelector(\'[data-view-action="performance"]\'))'),
    false,
    'performance diagnostics are not offered in View',
  );
  await click('[data-help-menu-button]');
  assert.equal(
    await page.evaluate('Boolean(document.querySelector(\'[data-help-action="tutorial"]\'))'),
    true,
  );
  assert.equal(await page.evaluate('Boolean(document.querySelector(\'[data-help-action="demo"]\'))'), true);
  assert.equal(
    await page.evaluate('Boolean(document.querySelector(\'[data-help-action="performance"]\'))'),
    true,
  );
  await click('[data-help-action="performance"]');
  const bounds = await page.evaluate(
    "(() => { const panel = document.querySelector('.performance-panel'); const rect = panel?.getBoundingClientRect(); return rect ? { width: rect.width, height: rect.height, display: getComputedStyle(panel).display } : null; })()",
  );
  assert.ok(
    bounds?.width > 0 && bounds?.height > 0 && bounds.display !== 'none',
    'diagnostic panel is visible',
  );

  await click('.performance-panel footer button');
  await click('.play');
  await delay(1800);
  await click('.play');
  await click('.performance-panel footer button');
  const snapshot = await page.evaluate(
    "(() => { const editor = window.ng.getComponent(document.querySelector('lae-root')); return editor.performanceSnapshot; })()",
  );
  assert.equal(
    await page.evaluate(`(() => {
      const timeline = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
      const cached = window.__laeTimelineStaticRefs;
      return timeline.ticks === cached.ticks && timeline.visibleObjects === cached.rows && timeline.timelineContentWidth === cached.width && timeline.durationScale === cached.scale;
    })()`),
    true,
    'playback preserves cached timeline graduations, rows, width, and time extent',
  );
  assert.equal(snapshot.running, false);
  assert.ok(snapshot.renderedFrames > 0, 'playback produces measured explicit renders');
  assert.ok(snapshot.p95IntervalMs > 0, 'frame interval percentiles are populated');

  await page.evaluate(`(() => {
    window.__laeCopiedPerformanceReport = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__laeCopiedPerformanceReport = text; } },
    });
  })()`);
  await click('.performance-panel footer button:last-child');
  const report = await page.evaluate('window.__laeCopiedPerformanceReport');
  assert.ok(report.includes('Light After Effect performance report'));
  assert.ok(report.includes('measured preview FPS'));
  assert.ok(!report.includes('/home/'), 'copied report excludes personal paths');

  const formattedCounts = await page.evaluate(`(async () => {
    const app = window.ng.getComponent(document.querySelector('lae-root'));
    const values = {};
    for (const language of ['en', 'fr', 'es']) {
      await app.i18n.setPreference(language);
      app.performanceSnapshot = { ...app.performanceSnapshot, visibleCount: 45.2203947368421 };
      app.changeDetector.detectChanges();
      values[language] = document.querySelector('.performance-grid span:nth-of-type(7) b')?.textContent?.trim();
    }
    return values;
  })()`);
  assert.equal(formattedCounts.en, '45.22 / 57');
  assert.equal(formattedCounts.fr, '45,22 / 57');
  assert.equal(formattedCounts.es, '45,22 / 57');

  await click('.performance-panel footer button:nth-child(2)');
  assert.equal(
    await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-root')).performanceSnapshot?.renderedFrames",
    ),
    0,
    'statistics can be reset',
  );
  await click('.performance-panel header button');
  process.stdout.write(
    'Performance diagnostics E2E passed: visible panel, playback sampling, stop, reset, and report copy.\n',
  );
} finally {
  const stop = async (child) => {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, delay(3000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  await stop(browser);
  await stop(app);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
