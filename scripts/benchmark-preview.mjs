import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'undici';

const root = fileURLToPath(new URL('../', import.meta.url));
const chromium = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const runCount = Math.max(3, Number(process.env.PERFORMANCE_RUNS ?? 3));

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
    await delay(500);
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
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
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
const profile = await mkdtemp(join(tmpdir(), 'lae-preview-benchmark-'));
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
  assert.ok(pageInfo?.webSocketDebuggerUrl, 'Chromium exposes a page for measurement');
  const page = new DevToolsPage(new WebSocket(pageInfo.webSocketDebuggerUrl));
  await new Promise((resolve, reject) => {
    page.socket.addEventListener('open', resolve, { once: true });
    page.socket.addEventListener('error', reject, { once: true });
  });
  await page.command('Runtime.enable');
  await page.command('Page.enable');
  await page.command('Page.addScriptToEvaluateOnNewDocument', {
    source:
      "localStorage.setItem('lae.languagePreference', 'en'); localStorage.setItem('lae.tutorialWelcomeEnabled', 'false'); localStorage.setItem('lae.loadShowcaseAtStartup', 'true')",
  });
  await page.command('Page.navigate', { url: `http://127.0.0.1:${serverPort}` });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    ready = await page
      .evaluate(
        "(() => { const editor = window.ng?.getComponent(document.querySelector('lae-root')); return Boolean(editor && editor.project?.name === 'Journey Through a Planetary System' && editor.renderer?.backend !== 'unavailable'); })()",
      )
      .catch(() => false);
    if (ready && (await page.evaluate("Boolean(document.querySelector('.play'))"))) break;
    await delay(250);
  }
  assert.ok(ready, 'Angular editor is ready in the development build');
  await page.evaluate(`(() => {
    const timeline = window.ng.getComponent(document.querySelector('lae-timeline-panel'));
    const counts = { timeAxisWidth: 0, formatTick: 0 };
    const originalFormatTick = timeline.formatTick.bind(timeline);
    timeline.formatTick = (time) => { counts.formatTick += 1; return originalFormatTick(time); };
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(timeline), 'timeAxisWidth');
    Object.defineProperty(timeline, 'timeAxisWidth', {
      configurable: true,
      get() { counts.timeAxisWidth += 1; return descriptor.get.call(timeline); },
    });
    window.__laeTimelineCallCounts = counts;
  })()`);
  const project = await page.evaluate(`(() => {
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    return { name: editor.project.name, duration: editor.project.duration, fps: editor.project.fps, width: editor.project.width, height: editor.project.height };
  })()`);
  assert.match(project.name, /Journey Through a Planetary System/i);
  await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).fit()");
  await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).loop = false");

  const waitForPlayback = async () => {
    for (let attempt = 0; attempt < Math.ceil(project.duration * 10) + 100; attempt++) {
      const playing = await page.evaluate(
        "window.ng.getComponent(document.querySelector('lae-root')).playing",
      );
      if (!playing) return;
      await delay(100);
    }
    throw new Error('Showcase playback did not reach its end.');
  };
  const playOnce = async () => {
    await page.evaluate("window.ng.getComponent(document.querySelector('lae-root')).seek(0)");
    await page.evaluate("document.querySelector('.play').click()");
    await waitForPlayback();
  };

  await playOnce();
  const results = [];
  for (let index = 0; index < runCount; index++) {
    await page.evaluate(
      `(() => { const counts = window.__laeTimelineCallCounts; counts.timeAxisWidth = 0; counts.formatTick = 0; })()`,
    );
    await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-root')).startPerformanceMeasurement()",
    );
    await playOnce();
    await page.evaluate(
      "window.ng.getComponent(document.querySelector('lae-root')).stopPerformanceMeasurement()",
    );
    results.push(
      await page.evaluate(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      return { snapshot: editor.performanceSnapshot, pixiTickerCallbacks: editor.renderer.pixiTickerCallbackCount, backend: editor.renderer.backend, bufferSize: editor.renderer.bufferSize, zoom: editor.zoom, timelineCallCounts: window.__laeTimelineCallCounts };
    })()`),
    );
  }
  await page.command('Profiler.enable');
  await page.command('Profiler.setSamplingInterval', { interval: 1000 });
  await page.command('Profiler.start');
  await playOnce();
  const { profile: cpuProfile } = await page.command('Profiler.stop');
  await page.command('Profiler.disable');
  const profileNodes = new Map(cpuProfile.nodes.map((node) => [node.id, node.callFrame]));
  const sampledTimeByFunction = new Map();
  for (let index = 0; index < cpuProfile.samples.length; index++) {
    const callFrame = profileNodes.get(cpuProfile.samples[index]);
    if (!callFrame) continue;
    const sourceFile = callFrame.url ? callFrame.url.split('/').at(-1) : 'native';
    const label = `${callFrame.functionName || '(anonymous)'} (${sourceFile})`;
    sampledTimeByFunction.set(
      label,
      (sampledTimeByFunction.get(label) ?? 0) + (cpuProfile.timeDeltas?.[index] ?? 1000),
    );
  }
  const sampledFunctions = [...sampledTimeByFunction]
    .map(([functionName, microseconds]) => ({ functionName, sampledMs: microseconds / 1000 }))
    .sort((first, second) => second.sampledMs - first.sampledMs)
    .slice(0, 20);
  process.stdout.write(
    `${JSON.stringify({ environment: 'Chromium headless development build; GPU flags not overridden', project, results, cpuProfile: { note: 'Separate profiled pass; sampled leaf attribution, not self-time or GPU time.', topSampledFunctions: sampledFunctions } }, null, 2)}\n`,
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
