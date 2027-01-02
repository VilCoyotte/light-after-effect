import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const firefox = process.env.FIREFOX_PATH ?? '/usr/bin/firefox';
const fixture = path.join(root, 'tests/haricot.laeclip');
const appPort = 4300 + Math.floor(Math.random() * 500);
const appUrl = `http://127.0.0.1:${appPort}`;
const marionettePort = 2828;
let profilePath;
let appServer;
let browser;
let driver;
let browserLog = '';

async function main() {
  profilePath = await mkdtemp(path.join(os.tmpdir(), 'lae-firefox-profile-'));
  try {
    await assertPortAvailable(marionettePort);
    appServer = spawn(
      process.execPath,
      ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
      { cwd: root, stdio: 'ignore' },
    );
    await waitFor(async () => (await fetch(appUrl).catch(() => undefined))?.ok === true, 'Angular server');

    browser = spawn(
      firefox,
      ['--headless', '--no-remote', '--marionette', '--profile', profilePath, 'about:blank'],
      { cwd: root, env: { ...process.env, MOZ_WEBRENDER: '0' }, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    browser.stderr.on('data', (data) => {
      browserLog = `${browserLog}${data.toString()}`.slice(-8000);
    });
    driver = await MarionetteDriver.connect(marionettePort, browser);
    await driver.command('WebDriver:NewSession', {});
    await driver.command('WebDriver:Navigate', { url: appUrl });
    await waitFor(
      () => driver.execute('return !!window.ng?.getComponent(document.querySelector("lae-root"))'),
      'LAE editor',
    );

    await driver.execute(`(() => {
    window.confirm = () => true;
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    editor.tutorial.skipWelcome();
    editor.newProject();
    return editor.project.objects.length;
  })()`);
    const fixtureBase64 = (await readFile(fixture)).toString('base64');
    await driver.execute(
      `const base64 = arguments[0];
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const file = new File([bytes], 'haricot.laeclip', { type: 'application/json' });
    window.showOpenFilePicker = async () => [{ name: file.name, getFile: async () => file }];`,
      [fixtureBase64],
    );
    await driver.execute(`(() => {
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const label = editor.i18n.translate('clips.import');
    const button = [...document.querySelectorAll('button')].find((item) => item.title === label);
    if (!button || button.disabled) throw new Error('Clip import command is unavailable.');
    button.click();
  })()`);

    try {
      await waitFor(
        () =>
          driver.execute(`return (() => {
          const editor = window.ng.getComponent(document.querySelector('lae-root'));
          return editor.project.objects.some((object) => object.clipContent?.objects.length === 5);
        })()`),
        'real haricot.laeclip import',
        40,
      );
    } catch (error) {
      const importState = await driver.execute(`return (() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const input = document.querySelector('input[type=file]');
      return { objectCount: editor.project.objects.length, message: editor.animationMessage, value: input?.value, files: input?.files?.length };
    })()`);
      throw new Error(`${error.message}; Firefox import state: ${JSON.stringify(importState)}`);
    }
    const imported = await driver.execute(`return (() => {
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const clip = editor.project.objects.find((object) => object.clipContent?.objects.length === 5);
    editor.time = 0;
    editor.render();
    editor.changeDetector.detectChanges();
    return {
      hasRenderableObjects: editor.hasRenderableObjects,
      clipId: clip?.id ?? null,
      objectCount: clip?.clipContent?.objects.length ?? 0,
      imageCount: clip?.clipContent?.objects.filter((object) => object.kind === 'image').length ?? 0,
      animationCount: clip?.clipContent?.actions.length ?? 0,
      emptyHintVisible: !!document.querySelector('.empty-hint'),
    };
  })()`);
    assert.deepEqual(
      {
        hasRenderableObjects: imported.hasRenderableObjects,
        objectCount: imported.objectCount,
        imageCount: imported.imageCount,
        animationCount: imported.animationCount,
        emptyHintVisible: imported.emptyHintVisible,
      },
      {
        hasRenderableObjects: true,
        objectCount: 5,
        imageCount: 4,
        animationCount: 3,
        emptyHintVisible: false,
      },
    );

    const pixelSummary = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    editor.renderer.extractFrame().then((canvas) => {
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let nonTransparent = 0;
      let semiTransparent = 0;
      let hash = 2166136261;
      for (let index = 0; index < data.length; index += 4) {
        const alpha = data[index + 3];
        if (alpha > 0) nonTransparent++;
        if (alpha > 0 && alpha < 255) semiTransparent++;
        hash = Math.imul(hash ^ data[index], 16777619);
        hash = Math.imul(hash ^ data[index + 1], 16777619);
        hash = Math.imul(hash ^ data[index + 2], 16777619);
        hash = Math.imul(hash ^ alpha, 16777619);
      }
      done({ width: canvas.width, height: canvas.height, nonTransparent, semiTransparent, hash: hash >>> 0 });
    }).catch((error) => done({ error: String(error) }));
  `);
    assert.ok(pixelSummary.width > 0 && pixelSummary.height > 0, JSON.stringify(pixelSummary));
    assert.ok(pixelSummary.nonTransparent > 1000, JSON.stringify(pixelSummary));
    assert.ok(pixelSummary.semiTransparent > 10, JSON.stringify(pixelSummary));

    const imageContributions = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const clip = editor.project.objects.find((object) => object.clipContent?.objects.length === 5);
    const images = clip.clipContent.objects.filter((object) => object.kind === 'image');
    const capture = async () => {
      const canvas = await editor.renderer.extractFrame();
      return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const countDifferences = (left, right) => {
      let changed = 0;
      for (let index = 0; index < left.length; index += 4) {
        if (left[index] !== right[index] || left[index + 1] !== right[index + 1] ||
            left[index + 2] !== right[index + 2] || left[index + 3] !== right[index + 3]) changed++;
      }
      return changed;
    };
    (async () => {
      const visiblePixels = await capture();
      const differences = [];
      for (const image of images) {
        const visible = image.visible;
        image.visible = false;
        editor.render();
        await new Promise(requestAnimationFrame);
        differences.push({ name: image.name, changedPixels: countDifferences(visiblePixels, await capture()) });
        image.visible = visible;
        editor.render();
      }
      done(differences);
    })().catch((error) => done({ error: String(error) }));
  `);
    assert.equal(imageContributions.length, 4, JSON.stringify(imageContributions));
    assert.ok(
      imageContributions.every((image) => image.changedPixels > 20),
      JSON.stringify(imageContributions),
    );

    const animationFrames = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const capture = async (time) => {
      editor.time = time;
      editor.render();
      await new Promise(requestAnimationFrame);
      const canvas = await editor.renderer.extractFrame();
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let hash = 2166136261;
      for (const value of data) hash = Math.imul(hash ^ value, 16777619);
      return hash >>> 0;
    };
    (async () => {
      const times = [0, 0.3, 0.6, 1.2];
      const hashes = [];
      for (const time of times) hashes.push(await capture(time));
      editor.time = 0;
      editor.render();
      done({ times, hashes });
    })().catch((error) => done({ error: String(error) }));
  `);
    assert.ok(animationFrames.hashes[0] !== animationFrames.hashes[1], JSON.stringify(animationFrames));
    assert.ok(animationFrames.hashes[1] !== animationFrames.hashes[2], JSON.stringify(animationFrames));
    assert.equal(animationFrames.hashes[0], animationFrames.hashes[3], JSON.stringify(animationFrames));

    const manipulation = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const clip = editor.project.objects.find((object) => object.clipContent?.objects.length === 5);
    const originalX = clip.x;
    const capture = async () => {
      const canvas = await editor.renderer.extractFrame();
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let hash = 2166136261;
      for (const value of data) hash = Math.imul(hash ^ value, 16777619);
      return hash >>> 0;
    };
    (async () => {
      const before = await capture();
      editor.updateMcpObject(clip.id, { x: originalX + 28 });
      editor.render();
      const after = await capture();
      editor.updateMcpObject(clip.id, { x: originalX });
      editor.render();
      done({ before, after, restoredX: clip.x === originalX });
    })().catch((error) => done({ error: String(error) }));
  `);
    assert.notEqual(manipulation.before, manipulation.after, JSON.stringify(manipulation));
    assert.equal(manipulation.restoredX, true, JSON.stringify(manipulation));

    const roundTrip = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    const editor = window.ng.getComponent(document.querySelector('lae-root'));
    const originalCreate = URL.createObjectURL.bind(URL);
    const originalAnchorClick = HTMLAnchorElement.prototype.click;
    let projectBlob;
    URL.createObjectURL = (blob) => {
      if (blob.type === 'application/json') projectBlob = blob;
      return originalCreate(blob);
    };
    HTMLAnchorElement.prototype.click = () => undefined;
    (async () => {
      const downloadResult = await editor.saveAs();
      if (!projectBlob) throw new Error('Project Save As did not create its JSON download.');
      const json = await projectBlob.text();
      window.showOpenFilePicker = async () => [{
        name: 'haricot-roundtrip.json',
        getFile: async () => new File([json], 'haricot-roundtrip.json', { type: 'application/json' }),
      }];
      let opened = await editor.open();
      if (!opened && editor.unsavedTransitionDialogOpen) {
        await editor.resolveUnsavedTransition('discard');
        opened = editor.project.objects.some((object) => object.clipContent?.objects.length === 5);
      }
      const clip = editor.project.objects.find((object) => object.clipContent?.objects.length === 5);
      editor.time = 0;
      editor.render();
      const canvas = await editor.renderer.extractFrame();
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let nonTransparent = 0;
      for (let index = 3; index < data.length; index += 4) if (data[index] > 0) nonTransparent++;
      done({ downloadResult, opened, clipPresent: !!clip, objectCount: clip?.clipContent.objects.length, nonTransparent });
    })().catch((error) => done({ error: String(error) })).finally(() => {
      URL.createObjectURL = originalCreate;
      HTMLAnchorElement.prototype.click = originalAnchorClick;
    });
  `);
    assert.equal(roundTrip.opened, true, JSON.stringify(roundTrip));
    assert.equal(roundTrip.clipPresent, true, JSON.stringify(roundTrip));
    assert.equal(roundTrip.objectCount, 5, JSON.stringify(roundTrip));
    assert.ok(roundTrip.nonTransparent > 1000, JSON.stringify(roundTrip));

    const libraryCard = await driver.executeAsync(`const done = arguments[arguments.length - 1];
    let opacitySnapshot = null;
    (async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const clip = editor.project.objects.find((object) => object.clipContent?.objects.length === 5);
      const entry = await editor.clipLibrary.addClip(clip.clipContent, 'Haricot spatial', null);
      editor.renderer.setEditingGroup('haricot-group');
      editor.dirty = false;
      editor.newProject();
      await editor.insertLibraryClip(entry.id);
      editor.selectedObjectIds = [];
      editor.render();
      const staleContextAlphas = [...editor.renderer.displayObjects.values()].map((record) => record.container.alpha);
      const staleContextFrame = await editor.renderer.extractFrame();
      const staleContextPixels = staleContextFrame.getContext('2d').getImageData(0, 0, staleContextFrame.width, staleContextFrame.height).data;
      let staleContextVisiblePixels = 0;
      for (let index = 3; index < staleContextPixels.length; index += 4) if (staleContextPixels[index] > 0) staleContextVisiblePixels++;
      if (editor.renderer.editingGroupId !== null || !staleContextAlphas.every((value) => value === 1) || staleContextVisiblePixels < 1000)
        throw new Error('Firefox retained stale group opacity after inserting a library clip: ' + JSON.stringify({ rendererGroup: editor.renderer.editingGroupId, staleContextAlphas, staleContextVisiblePixels }));
      opacitySnapshot = { staleContextAlphas, staleContextVisiblePixels, frame: staleContextFrame.toDataURL() };
      editor.dirty = false;
      await editor.generateLibraryThumbnail(entry.id);
      editor.changeDetector.detectChanges();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const panel = document.querySelector('lae-clip-library-panel');
      const card = [...panel.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot spatial'));
      if (!card) throw new Error('The saved Haricot entry was not shown in the clip library.');
      const currentSourceCard = [...panel.querySelectorAll('.clip-card')].find((item) => item.querySelector('.clip-name')?.textContent.trim() === 'Haricot spatial');
      currentSourceCard.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 8, clientY: innerHeight - 8 }));
      editor.changeDetector.detectChanges();
      const contextMenu = document.querySelector('.clip-context-menu');
      if (!contextMenu) throw new Error('The custom clip menu did not open in Firefox.');
      const menuRect = contextMenu.getBoundingClientRect();
      if (menuRect.right > innerWidth || menuRect.bottom > innerHeight || menuRect.left < 0 || menuRect.top < 0)
        throw new Error('The Firefox context menu exceeded the viewport: ' + JSON.stringify(menuRect.toJSON()));
      const menuItems = [...contextMenu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim().replace(/(?:F2|Del)$/, '').trim());
      contextMenu.querySelectorAll('[role="menuitem"]')[5].click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const duplicate = editor.clipLibrary.snapshot().clips.find((item) => item.name === 'Haricot spatial — copy');
      if (!duplicate) throw new Error('Duplicate did not create an independent library entry in Firefox.');
      const duplicateContent = await editor.clipLibrary.readClip(duplicate.id);
      if (duplicateContent.objects === clip.clipContent.objects || duplicateContent.objects.length !== clip.clipContent.objects.length)
        throw new Error('Duplicate content shares object references or lost objects.');
      const sourceBeforeOpen = await editor.clipLibrary.readClip(entry.id);
      const sourceRevision = editor.clipLibrary.snapshot().clips.find((item) => item.id === entry.id).updatedAt;
      [...panel.querySelectorAll('.clip-card')].find((item) => item.querySelector('.clip-name')?.textContent.trim() === 'Haricot spatial').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 8, clientY: innerHeight - 8 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[2].click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (editor.project.objects.length !== 5 || editor.project.actions.length !== 3 || editor.libraryClipEditingContext?.clipId !== entry.id)
        throw new Error('Firefox did not open the actual clip members and animations for editing: ' + JSON.stringify({ objects: editor.project.objects.length, actions: editor.project.actions.length, clipContext: editor.libraryClipEditingContext?.clipId, expected: entry.id, dirty: editor.dirty, dialog: editor.unsavedTransitionDialogOpen, feedback: editor.projectFileFeedback }));
      const firstRoot = editor.project.objects.find((object) => !object.parentId);
      editor.updateMcpObject(firstRoot.id, { x: firstRoot.x + 55 });
      if (JSON.stringify(await editor.clipLibrary.readClip(entry.id)) !== JSON.stringify(sourceBeforeOpen))
        throw new Error('Firefox changed the stored source before explicit update.');
      await editor.save();
      editor.changeDetector.detectChanges();
      if (!document.querySelector('[aria-labelledby="clip-update-title"]')) throw new Error('Firefox update dialog did not open.');
      document.querySelector('[aria-labelledby="clip-update-title"] .primary').click();
      await new Promise((resolve) => setTimeout(resolve, 600));
      editor.changeDetector.detectChanges();
      const updatedEntry = editor.clipLibrary.snapshot().clips.find((item) => item.id === entry.id);
      if (updatedEntry.updatedAt <= sourceRevision) throw new Error('Firefox did not advance the clip revision after update.');
      const updatedSource = await editor.clipLibrary.readClip(entry.id);
      if (updatedSource.objects.find((object) => !object.parentId).x !== sourceBeforeOpen.objects.find((object) => !object.parentId).x + 55)
        throw new Error('Firefox did not persist the updated object content.');
      await editor.editClipFromLibrary(entry.id);
      const unchangedSource = await editor.clipLibrary.readClip(entry.id);
      const variantRoot = editor.project.objects.find((object) => !object.parentId);
      editor.updateMcpObject(variantRoot.id, { x: variantRoot.x + 35 });
      await editor.saveEditedClipAsNew();
      editor.clipVariantName = 'Haricot variante Firefox';
      await editor.confirmSaveEditedClipAsNew();
      const variantId = editor.libraryClipEditingContext?.clipId;
      if (!variantId || variantId === entry.id) throw new Error('Firefox variant has no independent id.');
      if (JSON.stringify(await editor.clipLibrary.readClip(entry.id)) !== JSON.stringify(unchangedSource))
        throw new Error('Firefox variant creation changed the source clip.');
      const variantBeforeSave = await editor.clipLibrary.readClip(variantId);
      const attachedRoot = editor.project.objects.find((object) => !object.parentId);
      editor.updateMcpObject(attachedRoot.id, { x: attachedRoot.x + 20 });
      await editor.save();
      editor.changeDetector.detectChanges();
      if (!document.querySelector('[aria-labelledby="clip-update-title"]')) throw new Error('Firefox variant update dialog did not open.');
      document.querySelector('[aria-labelledby="clip-update-title"] .primary').click();
      await new Promise((resolve) => setTimeout(resolve, 600));
      const variantAfterSave = await editor.clipLibrary.readClip(variantId);
      if (variantAfterSave.objects.find((object) => !object.parentId).x === variantBeforeSave.objects.find((object) => !object.parentId).x)
        throw new Error('Firefox Ctrl+S did not update the attached variant.');
      await editor.openLibraryClipAsComposition(entry.id);
      editor.changeDetector.detectChanges();
      if (editor.libraryClipEditingContext || editor.project.objects.length !== 5)
        throw new Error('Firefox open-as-composition did not create an ordinary independent project.');
      const image = [...panel.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot spatial'))?.querySelector('img');
      if (!image?.complete || image.naturalWidth !== 320 || image.naturalHeight !== 240)
        throw new Error('The library did not render its 4:3 PNG thumbnail: ' + JSON.stringify({state: editor.clipLibrary.thumbnailStates()[entry.id], source: !!editor.clipLibrary.thumbnails()[entry.id], image: !!image, complete: image?.complete, width: image?.naturalWidth, height: image?.naturalHeight}));
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 320; thumbCanvas.height = 240;
      const thumbContext = thumbCanvas.getContext('2d');
      thumbContext.drawImage(image, 0, 0);
      const alpha = thumbContext.getImageData(0, 0, 320, 240).data;
      let visible = 0, transparent = 0;
      for (let index = 3; index < alpha.length; index += 4) {
        if (alpha[index]) visible++; else transparent++;
      }
      const rect = card.getBoundingClientRect();
      editor.clearProjectFileFeedback();
      const gridColumns = getComputedStyle(panel.querySelector('.clip-grid')).gridTemplateColumns.split(' ').length;
      const frame = await editor.clipLibraryRenderer.createPreviewSession(entry.id, clip.clipContent);
      const frames = await Promise.all([0, 0.6, 1.2].map((time) => frame.render(time)));
      await frame.destroy();
      return {
        id: entry.id, name: entry.name, visible, transparent,
        cardWidth: rect.width, previewWidth: image.getBoundingClientRect().width,
        previewHeight: image.getBoundingClientRect().height,
        gridColumns, menuItems, opacitySnapshot,
        staleContextAlphas, staleContextVisiblePixels,
        looped: frames[0] === frames[2], changed: frames[0] !== frames[1],
      };
    })().then(done).catch((error) => done({ error: String(error), opacitySnapshot }));
  `);
    if (libraryCard.opacitySnapshot?.frame) {
      await writeFile(
        path.join(os.tmpdir(), 'lae-clip-opacity-after-firefox.png'),
        Buffer.from(libraryCard.opacitySnapshot.frame.split(',')[1], 'base64'),
      );
    }
    assert.equal(libraryCard.name, 'Haricot spatial', JSON.stringify(libraryCard));
    assert.ok(libraryCard.visible > 1000, JSON.stringify(libraryCard));
    assert.ok(libraryCard.transparent > 1000, JSON.stringify(libraryCard));
    assert.ok(libraryCard.cardWidth >= 128 && libraryCard.gridColumns >= 2, JSON.stringify(libraryCard));
    assert.ok(
      Math.abs(libraryCard.previewWidth / libraryCard.previewHeight - 4 / 3) < 0.03,
      JSON.stringify(libraryCard),
    );
    assert.equal(libraryCard.looped, true, JSON.stringify(libraryCard));
    assert.equal(libraryCard.changed, true, JSON.stringify(libraryCard));
    assert.deepEqual(libraryCard.menuItems, ['Insert', 'Preview', 'Edit clip…', 'Open as new composition…', 'Rename', 'Duplicate', 'Move to', 'Export', 'Properties', 'Delete']);
    await driver.execute(`(() => {
      const card = [...document.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot spatial'));
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 8, clientY: innerHeight - 8 }));
      window.ng.getComponent(document.querySelector('lae-root')).changeDetector.detectChanges();
    })()`);
    const menuScreenshot = await driver.command('WebDriver:TakeScreenshot', {});
    const menuScreenshotData = typeof menuScreenshot === 'string' ? menuScreenshot : menuScreenshot?.value;
    await writeFile(path.join(os.tmpdir(), 'lae-clip-library-menu-firefox.png'), Buffer.from(menuScreenshotData, 'base64'));
    const screenshot = await driver.command('WebDriver:TakeScreenshot', {});
    const screenshotData = typeof screenshot === 'string' ? screenshot : screenshot?.value;
    assert.ok(
      typeof screenshotData === 'string' && screenshotData.length > 1000,
      'Firefox screenshot is available.',
    );
    await writeFile(
      path.join(os.tmpdir(), 'lae-clip-library-firefox.png'),
      Buffer.from(screenshotData, 'base64'),
    );

    process.stdout.write(
      `Firefox clip regression passed: ${pixelSummary.nonTransparent} visible pixels, 4 image contributions, loop hashes ${animationFrames.hashes.join('/')}, project save/reopen, real library thumbnail ${libraryCard.visible}/${libraryCard.transparent} alpha pixels and stable preview loop. Screenshot: /tmp/lae-clip-library-firefox.png\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.stack ?? error}\n${browserLog}\n`);
    process.exitCode = 1;
  } finally {
    await driver?.close().catch(() => undefined);
    if (browser && browser.exitCode === null) browser.kill('SIGTERM');
    if (appServer && appServer.exitCode === null) appServer.kill('SIGTERM');
    await rm(profilePath, { recursive: true, force: true });
  }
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

async function waitFor(predicate, label, maxAttempts = 160) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (await predicate().catch(() => false)) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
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
    for (let attempt = 0; attempt < 120; attempt++) {
      if (process.exitCode !== null)
        throw new Error(`Firefox exited before Marionette started. ${process.stderr}`);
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
    return response[3];
  }

  async execute(script, args = []) {
    const result = await this.command('WebDriver:ExecuteScript', { script, args });
    return unwrapValue(result);
  }

  async executeAsync(script) {
    const result = await this.command('WebDriver:ExecuteAsyncScript', {
      script,
      args: [],
      scriptTimeout: 30000,
    });
    return unwrapValue(result);
  }

  async findElement(selector) {
    const result = await this.command('WebDriver:FindElement', { using: 'css selector', value: selector });
    return unwrapValue(result)?.['element-6066-11e4-a52e-4f735466cecf'];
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
