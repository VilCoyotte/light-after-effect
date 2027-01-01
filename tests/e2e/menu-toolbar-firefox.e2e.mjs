import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const firefoxPath = process.env.FIREFOX_PATH ?? '/usr/bin/firefox';
const appPort = 4350 + Math.floor(Math.random() * 400);
const marionettePort = 2828;
const appUrl = `http://127.0.0.1:${appPort}`;
let profile;
let server;
let browser;
let driver;

async function main() {
  profile = await mkdtemp(path.join(os.tmpdir(), 'lae-menus-firefox-'));
  try {
    await assertPortAvailable(marionettePort);
    server = spawn(
      process.execPath,
      ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
      {
        cwd: root,
        stdio: 'ignore',
      },
    );
    await waitFor(async () => (await fetch(appUrl).catch(() => undefined))?.ok === true, 'Angular server');
    browser = spawn(
      firefoxPath,
      ['--headless', '--no-remote', '--marionette', '--profile', profile, 'about:blank'],
      {
        cwd: root,
        env: { ...process.env, MOZ_WEBRENDER: '0' },
        stdio: 'ignore',
      },
    );
    driver = await MarionetteDriver.connect(marionettePort, browser);
    await driver.command('WebDriver:NewSession', {});
    await driver.command('WebDriver:Navigate', { url: appUrl });
    await waitFor(
      () => driver.execute('return !!window.ng?.getComponent(document.querySelector("lae-root"))'),
      'LAE editor',
    );
    await driver.execute(`(() => {
      const app = window.ng.getComponent(document.querySelector('lae-root'));
      app.tutorial.skipWelcome();
      app.changeDetector.detectChanges();
    })()`);

    const categories = await driver.execute(
      `return [...document.querySelectorAll('.app-menu-bar [data-menu-button]')].map((button) => button.dataset.menuButton)`,
    );
    assert.deepEqual(categories, [
      'file',
      'edit',
      'insert',
      'object',
      'animation',
      'clips',
      'view',
      'language',
      'help',
    ]);

    const toolbarIcons = await driver.execute(`return (() => {
      const buttons = [...document.querySelectorAll('.toolbar button.icon-button')];
      return buttons.map((button) => {
        const icon = button.querySelector(':scope > svg.toolbar-icon');
        const rect = icon?.getBoundingClientRect();
        const style = icon ? getComputedStyle(icon) : null;
        return {
          label: button.getAttribute('aria-label') || button.title,
          icon: !!icon,
          size: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
          stroke: style?.stroke,
          chevron: !!button.querySelector(':scope > svg.toolbar-chevron'),
          chevronOwner: button.closest('.shape-tool-control')
            ? 'shape'
            : button.closest('.app-menu-control')
              ? 'export'
              : null,
          disabled: button.disabled,
          active: button.classList.contains('active-tool'),
        };
      });
    })()`);
    assert.equal(toolbarIcons.length, 12, 'Every toolbar command is represented');
    assert.ok(
      toolbarIcons.every((button) => button.icon),
      'Every toolbar command uses an SVG icon',
    );
    assert.ok(
      toolbarIcons.every((button) => button.size?.[0] === 20 && button.size?.[1] === 20),
      'Toolbar icon geometry is 20 by 20 pixels',
    );
    assert.ok(
      toolbarIcons.every((button) => button.stroke && button.stroke !== 'none'),
      'Toolbar SVG strokes are rendered',
    );
    assert.deepEqual(
      toolbarIcons.filter((button) => button.chevron).map((button) => button.chevronOwner),
      ['shape', 'export'],
    );
    assert.ok(
      toolbarIcons.some((button) => button.disabled),
      'Disabled states remain visible',
    );
    assert.ok(
      toolbarIcons.some((button) => button.active),
      'The active selection state remains visible',
    );

    await driver.execute(
      `document.querySelector('[data-menu-button="file"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`,
    );
    assert.equal(
      await driver.execute('return document.querySelectorAll(".app-menu-bar [role=menu]").length'),
      1,
    );
    assert.equal(await driver.execute('return document.activeElement.getAttribute("role")'), 'menuitem');
    await click('[data-menu-button="edit"]');
    assert.equal(
      await driver.execute('return document.querySelectorAll(".app-menu-bar [role=menu]").length'),
      1,
    );
    await driver.execute(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
    );
    assert.equal(
      await driver.execute('return window.ng.getComponent(document.querySelector("lae-root")).openMenu'),
      null,
    );

    const initialGrid = await driver.execute(
      'return window.ng.getComponent(document.querySelector("lae-root")).gridVisible',
    );
    await click('[data-menu-button="view"]');
    await click('.app-menu [role="menuitem"]');
    assert.equal(
      await driver.execute('return window.ng.getComponent(document.querySelector("lae-root")).gridVisible'),
      !initialGrid,
    );
    assert.equal(
      await driver.execute('return window.ng.getComponent(document.querySelector("lae-root")).openMenu'),
      null,
    );

    await click('[data-menu-button="language"]');
    await click('.app-menu [role="menuitemradio"][aria-checked="false"]:last-child');
    await waitFor(
      () =>
        driver.execute(
          'return window.ng.getComponent(document.querySelector("lae-root")).i18n.language() === "es"',
        ),
      'Spanish locale',
    );
    await driver.execute(
      'return window.ng.getComponent(document.querySelector("lae-root")).setMenuLanguage("en")',
    );
    await waitFor(
      () =>
        driver.execute(
          'return window.ng.getComponent(document.querySelector("lae-root")).i18n.language() === "en"',
        ),
      'English locale',
    );

    await driver.command('WebDriver:SetWindowRect', { x: 0, y: 0, width: 1024, height: 900 });
    for (const [language, label] of [
      ['fr', 'Français'],
      ['es', 'Español'],
      ['en', 'English'],
    ]) {
      await click('[data-menu-button="language"]');
      await driver.execute(`(() => {
        const option = [...document.querySelectorAll('.app-menu [role="menuitemradio"]')]
          .find((button) => button.textContent.trim() === ${JSON.stringify(label)});
        if (!option) throw new Error('Missing language option: ' + ${JSON.stringify(label)});
        option.click();
      })()`);
      await waitFor(
        () =>
          driver.execute(
            `return window.ng.getComponent(document.querySelector("lae-root")).i18n.language() === ${JSON.stringify(language)}`,
          ),
        `${language} locale at compact width`,
      );
      const localizedToolbar = await driver.execute(`return (() => {
        const topbar = document.querySelector('.topbar');
        const toolbar = document.querySelector('.toolbar');
        return { topbar: topbar.scrollWidth <= topbar.clientWidth, toolbar: toolbar.scrollWidth <= toolbar.clientWidth };
      })()`);
      assert.equal(localizedToolbar.topbar, true, `Firefox topbar fits in ${language} at 1024px`);
      assert.equal(localizedToolbar.toolbar, true, `Firefox toolbar fits in ${language} at 1024px`);
    }

    const responsiveWidths = [];
    for (const width of [1024, 1280, 1366, 1920]) {
      await driver.command('WebDriver:SetWindowRect', { x: 0, y: 0, width, height: 900 });
      await delay(120);
      const layout = await driver.execute(`return (() => {
        const topbar = document.querySelector('.topbar');
        const toolbar = document.querySelector('.toolbar');
        return {
          width: window.innerWidth,
          topbarWidth: topbar.clientWidth,
          topbarScroll: topbar.scrollWidth,
          toolbarWidth: toolbar.clientWidth,
          toolbarScroll: toolbar.scrollWidth,
        };
      })()`);
      assert.ok(Math.abs(layout.width - width) < 80, `Firefox window resized near ${width}px`);
      assert.ok(
        layout.topbarScroll <= layout.topbarWidth,
        `Firefox topbar fits at ${width}px: ${JSON.stringify(layout)}`,
      );
      assert.ok(
        layout.toolbarScroll <= layout.toolbarWidth,
        `Firefox toolbar fits at ${width}px: ${JSON.stringify(layout)}`,
      );
      await click('[data-menu-button="object"]');
      const menuFits = await driver.execute(`return (() => {
        const menu = document.querySelector('.app-menu-bar [role=menu]');
        const rect = menu.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 20, rect.top + 20);
        return rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight && !!hit?.closest('[role=menu]');
      })()`);
      assert.equal(menuFits, true, `Firefox Object menu is visible and within bounds at ${width}px`);
      responsiveWidths.push(width);
      await driver.execute(
        `document.querySelector('.workspace').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`,
      );
      assert.equal(
        await driver.execute('return window.ng.getComponent(document.querySelector("lae-root")).openMenu'),
        null,
      );
    }

    await click('.export-tools button[aria-expanded]');
    assert.equal(
      await driver.execute('return document.querySelectorAll(".export-menu [role=menuitem]").length'),
      4,
    );
    await click('[data-menu-button="clips"]');
    assert.equal(
      await driver.execute('return Boolean(document.querySelector(".app-menu [role=menuitem]"))'),
      true,
    );

    process.stdout.write(
      `Firefox menu and toolbar E2E passed at ${responsiveWidths.join(', ')} px: menu switching, Escape, click outside, view action, language persistence, and export access.\n`,
    );
  } finally {
    await driver?.close();
    await stop(browser);
    await stop(server);
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function click(selector) {
  await driver.execute(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.disabled) throw new Error('Unavailable menu control: ' + ${JSON.stringify(selector)});
    element.click();
  })()`);
}

async function assertPortAvailable(port) {
  try {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', reject);
    });
    throw new Error(`Firefox Marionette port ${port} is already in use.`);
  } catch (error) {
    if (error instanceof Error && error.message.includes('already in use')) throw error;
  }
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (await predicate().catch(() => false)) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

class MarionetteDriver {
  buffer = Buffer.alloc(0);
  waiters = [];
  nextId = 0;

  constructor(socket) {
    this.socket = socket;
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.wakeReaders();
    });
    socket.on('error', (error) => this.wakeReaders(error));
    socket.on('close', () => this.wakeReaders(new Error('Firefox Marionette connection closed.')));
  }

  static async connect(port, process) {
    let socket;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (process.exitCode !== null) throw new Error('Firefox exited before Marionette started.');
      try {
        socket = net.createConnection({ host: '127.0.0.1', port });
        await new Promise((resolve, reject) => {
          socket.once('connect', resolve);
          socket.once('error', reject);
        });
        break;
      } catch {
        socket?.destroy();
        socket = undefined;
        await delay(100);
      }
    }
    if (!socket) throw new Error('Firefox Marionette did not start.');
    const driver = new MarionetteDriver(socket);
    const welcome = await driver.readFrame();
    assert.equal(welcome.applicationType, 'gecko');
    assert.equal(welcome.marionetteProtocol, 3);
    return driver;
  }

  async command(name, parameters) {
    const id = ++this.nextId;
    const packet = Buffer.from(JSON.stringify([0, id, name, parameters]));
    this.socket.write(Buffer.concat([Buffer.from(`${packet.length}:`), packet]));
    const response = await this.readFrame();
    assert.equal(response[1], id, `Unexpected Marionette response to ${name}`);
    if (response[2]) throw new Error(`${name}: ${response[2].message}\n${response[2].stacktrace ?? ''}`);
    return unwrapValue(response[3]);
  }

  async execute(script) {
    return this.command('WebDriver:ExecuteScript', { script, args: [] });
  }

  async readFrame() {
    while (true) {
      const colon = this.buffer.indexOf(58);
      if (colon >= 0) {
        const length = Number(this.buffer.subarray(0, colon).toString());
        if (this.buffer.length >= colon + 1 + length) {
          const value = this.buffer.subarray(colon + 1, colon + 1 + length);
          this.buffer = this.buffer.subarray(colon + 1 + length);
          return JSON.parse(value.toString());
        }
      }
      await new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
    }
  }

  wakeReaders(error) {
    for (const waiter of this.waiters.splice(0)) error ? waiter.reject(error) : waiter.resolve();
  }

  async close() {
    await this.command('WebDriver:DeleteSession', {}).catch(() => undefined);
    this.socket.destroy();
  }
}

function unwrapValue(result) {
  let value = result;
  while (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    'value' in value
  ) {
    value = value.value;
  }
  return value;
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
