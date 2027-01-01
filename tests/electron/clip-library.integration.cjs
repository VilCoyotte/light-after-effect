const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { registerDesktopIpc } = require('../../electron/services/register-desktop-ipc.cjs');

app.commandLine.appendSwitch('disable-gpu');
const root = path.resolve(__dirname, '../..');
const appPort = 43_000 + Math.floor(Math.random() * 1_000);
const appOrigin = `http://127.0.0.1:${appPort}`;
const temporaryDirectory = path.join(os.tmpdir(), `lae-electron-library-${process.pid}`);
const fixturePath = path.join(root, 'tests/haricot.laeclip');
let window;
let appServer;

async function main() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  const fixture = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
  try {
    appServer = spawn(
      process.execPath,
      ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
      { cwd: root, stdio: 'ignore' },
    );
    await waitFor(async () => (await fetch(appOrigin).catch(() => undefined))?.ok === true, 'Angular server');
    await app.whenReady();
    app.setPath('userData', temporaryDirectory);
    window = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: {
        preload: path.join(root, 'electron/preload/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    registerDesktopIpc(window, {
      translate: (key) => key,
      getSystemLanguages: () => ['en'],
      setLanguagePreference: () => undefined,
    });
    window.setMenu(null);
    await window.loadURL(appOrigin);
    window.show();
    await waitFor(
      () =>
        window.webContents.executeJavaScript('!!window.ng?.getComponent(document.querySelector("lae-root"))'),
      'Angular editor',
    );

    const result = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      editor.tutorial.setWelcomeEnabled(false);
      editor.tutorial.skipWelcome();
      editor.changeDetector.detectChanges();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const content = ${JSON.stringify(fixture.clip)};
      const entry = await editor.clipLibrary.addClip(content, 'Haricot spatial', null);
      await editor.generateLibraryThumbnail(entry.id);
      editor.changeDetector.detectChanges();
      const panel = document.querySelector('lae-clip-library-panel');
      const card = [...panel.querySelectorAll('.clip-card')].find((item) => item.textContent.includes(entry.name));
      const image = card?.querySelector('img');
      if (image && !image.complete) await new Promise((resolve, reject) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', () => reject(new Error('Thumbnail image failed to load.')), { once: true });
      });
      if (!image) throw new Error('The saved clip did not receive a visible image thumbnail.');
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1330, clientY: 850 }));
      editor.changeDetector.detectChanges();
      const menu = document.querySelector('.clip-context-menu');
      if (!menu) throw new Error('The custom clip menu did not open.');
      const menuItems = [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.firstChild.textContent.trim());
      const menuRect = menu.getBoundingClientRect();
      if (menuRect.right > innerWidth || menuRect.bottom > innerHeight || menuRect.left < 0 || menuRect.top < 0)
        throw new Error('The clip menu was not clamped to the viewport: ' + JSON.stringify(menuRect.toJSON()));
      menu.querySelectorAll('[role="menuitem"]')[3].click();
      await new Promise((resolve) => setTimeout(resolve, 30));
      editor.changeDetector.detectChanges();
      const duplicate = editor.clipLibrary.snapshot().clips.find((item) => item.name === 'Haricot spatial — copy');
      if (!duplicate) throw new Error('Duplicate did not create an independent library entry.');
      const duplicateContent = await editor.clipLibrary.readClip(duplicate.id);
      if (duplicateContent === content || duplicateContent.objects === content.objects || duplicateContent.objects.length !== content.objects.length)
        throw new Error('Duplicate content was not deep-copied.');
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[2].click();
      editor.changeDetector.detectChanges();
      const renameDialog = document.querySelector('.library-dialog');
      if (!renameDialog) throw new Error('Rename dialog did not open.');
      const panelComponent = window.ng.getComponent(document.querySelector('lae-clip-library-panel'));
      panelComponent.dialogName = 'Haricot renommé';
      await panelComponent.confirmDialog();
      editor.changeDetector.detectChanges();
      if (!editor.clipLibrary.snapshot().clips.some((item) => item.name === 'Haricot renommé')) throw new Error('Rename was not persisted.');
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[6].click();
      editor.changeDetector.detectChanges();
      if (!document.querySelector('.library-dialog .properties-content')) throw new Error('Properties dialog did not open.');
      document.querySelector('.library-dialog button').click();
      const rootFolder = await editor.clipLibrary.createFolder('Destination', null);
      const sourceId = editor.clipLibrary.snapshot().clips.find((item) => item.name === 'Haricot renommé').id;
      editor.openLibrary = true;
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[4].click();
      editor.changeDetector.detectChanges();
      const moveDialog = document.querySelector('.library-dialog');
      if (!moveDialog || !moveDialog.querySelector('select')) throw new Error('Move folder picker did not open.');
      panelComponent.dialogFolderId = rootFolder.id;
      await panelComponent.confirmDialog();
      editor.changeDetector.detectChanges();
      if (editor.clipLibrary.snapshot().clips.find((item) => item.id === sourceId).folderId !== rootFolder.id) throw new Error('Clip move was not persisted.');
      panelComponent.folderId = rootFolder.id;
      editor.changeDetector.detectChanges();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const visibleCard = [...panel.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot renommé'));
      if (!visibleCard) throw new Error('Moved clip was not visible in its destination folder.');
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let visible = 0, transparent = 0;
      for (let index = 3; index < pixels.length; index += 4) {
        if (pixels[index]) visible++; else transparent++;
      }
      const cardRect = visibleCard.getBoundingClientRect();
      const columns = getComputedStyle(panel.querySelector('.clip-grid')).gridTemplateColumns.split(' ').length;
      const session = await editor.clipLibraryRenderer.createPreviewSession(entry.id, content);
      const previews = await Promise.all([0, 0.6, 1.2].map((time) => session.render(time)));
      await session.destroy();
      return {
        name: entry.name,
        duration: entry.duration,
        objectCount: content.objects.length,
        actionCount: content.actions.length,
        thumbnailState: editor.clipLibrary.thumbnailStates()[entry.id],
        dimensions: [image.naturalWidth, image.naturalHeight],
        visible, transparent, cardWidth: cardRect.width, columns,
        previewChanged: previews[0] !== previews[1],
        previewLooped: previews[0] === previews[2], menuItems,
        sourceId, duplicateId: duplicate.id,
      };
    })()`);
    assert.equal(result.name, 'Haricot spatial', JSON.stringify(result));
    assert.equal(result.duration, 1.2, JSON.stringify(result));
    assert.equal(result.objectCount, 5, JSON.stringify(result));
    assert.equal(result.actionCount, 3, JSON.stringify(result));
    assert.equal(result.thumbnailState, 'ready', JSON.stringify(result));
    assert.deepEqual(result.dimensions, [320, 240], JSON.stringify(result));
    assert.equal(result.previewChanged, true, JSON.stringify(result));
    assert.equal(result.previewLooped, true, JSON.stringify(result));
    assert.deepEqual(result.menuItems, ['Insert', 'Preview', 'Rename', 'Duplicate', 'Move to', 'Export', 'Properties', 'Delete']);
    assert.ok(result.visible > 1_000 && result.transparent > 1_000, JSON.stringify(result));
    assert.ok(result.cardWidth >= 128 && result.columns >= 2, JSON.stringify(result));
    const captureDialog = async (name, kind) => {
      await window.webContents.executeJavaScript(`(() => {
        const editor = window.ng.getComponent(document.querySelector('lae-root'));
        const panel = window.ng.getComponent(document.querySelector('lae-clip-library-panel'));
        if ('${kind}' === 'properties') {
          const card = [...document.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot renommé'));
          card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
          editor.changeDetector.detectChanges();
          document.querySelectorAll('.clip-context-menu [role="menuitem"]')[6].click();
        } else panel.openDialog('${kind}', '${result.sourceId}');
        editor.changeDetector.detectChanges();
      })()`);
      await delay(80);
      if (kind === 'properties') {
        await delay(500);
        const propertyState = await window.webContents.executeJavaScript(`(() => { const panel = window.ng.getComponent(document.querySelector('lae-clip-library-panel')); return { width: panel.propertyContent?.width, error: panel.dialogError, id: panel.dialogClipId, dialog: panel.dialog, clip: panel.library.snapshot().clips.map((item) => item.id) }; })()`);
        if (!(propertyState.width > 0)) throw new Error('Properties did not load: ' + JSON.stringify(propertyState));
        await window.webContents.executeJavaScript(`window.ng.applyChanges(window.ng.getComponent(document.querySelector('lae-clip-library-panel')))`);
      }
      await fs.writeFile(path.join(os.tmpdir(), `lae-clip-library-${name}-electron.png`), (await window.webContents.capturePage()).toPNG());
      await window.webContents.executeJavaScript(`window.ng.getComponent(document.querySelector('lae-clip-library-panel')).closeDialog()`);
    };
    await captureDialog('rename', 'rename');
    await captureDialog('move', 'move');
    await captureDialog('properties', 'properties');
    await captureDialog('delete', 'delete');
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const panel = window.ng.getComponent(document.querySelector('lae-clip-library-panel'));
      panel.openDialog('delete', '${result.duplicateId}');
      editor.changeDetector.detectChanges();
      document.querySelector('.dialog-actions .danger-item').click();
    })()`);
    await waitFor(() => window.webContents.executeJavaScript(`!window.ng.getComponent(document.querySelector('lae-root')).clipLibrary.snapshot().clips.some((item) => item.id === '${result.duplicateId}')`), 'explicit clip deletion');
    await window.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('.clip-card');
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 8, clientY: innerHeight - 8 }));
      window.ng.getComponent(document.querySelector('lae-root')).changeDetector.detectChanges();
    })()`);
    await delay(50);
    await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-library-menu-electron.png'), (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript(`(() => {
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[6].click();
      window.ng.getComponent(document.querySelector('lae-root')).changeDetector.detectChanges();
    })()`);
    await delay(50);
    await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-library-properties-electron.png'), (await window.webContents.capturePage()).toPNG());
    const screenshot = await window.webContents.capturePage();
    await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-library-electron.png'), screenshot.toPNG());
    process.stdout.write(
      `Electron clip library passed: 5 objects, 3 looping scale actions, ${result.visible} visible and ${result.transparent} transparent thumbnail pixels, two-column layout. Screenshot: /tmp/lae-clip-library-electron.png\n`,
    );
  } finally {
    if (appServer && appServer.exitCode === null) {
      appServer.kill('SIGTERM');
      await new Promise((resolve) => appServer.once('exit', resolve));
    }
    await fs.rm(temporaryDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (await predicate().catch(() => false)) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

main()
  .catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    if (window && !window.isDestroyed()) window.destroy();
    app.quit();
  });
