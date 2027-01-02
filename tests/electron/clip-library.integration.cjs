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
      const menuItems = [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim().replace(/(?:F2|Del)$/, '').trim());
      const menuRect = menu.getBoundingClientRect();
      if (menuRect.right > innerWidth || menuRect.bottom > innerHeight || menuRect.left < 0 || menuRect.top < 0)
        throw new Error('The clip menu was not clamped to the viewport: ' + JSON.stringify(menuRect.toJSON()));
      menu.querySelectorAll('[role="menuitem"]')[5].click();
      await new Promise((resolve) => setTimeout(resolve, 30));
      editor.changeDetector.detectChanges();
      const duplicate = editor.clipLibrary.snapshot().clips.find((item) => item.name === 'Haricot spatial — copy');
      if (!duplicate) throw new Error('Duplicate did not create an independent library entry.');
      const duplicateContent = await editor.clipLibrary.readClip(duplicate.id);
      if (duplicateContent === content || duplicateContent.objects === content.objects || duplicateContent.objects.length !== content.objects.length)
        throw new Error('Duplicate content was not deep-copied.');
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[4].click();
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
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[8].click();
      editor.changeDetector.detectChanges();
      if (!document.querySelector('.library-dialog .properties-content')) throw new Error('Properties dialog did not open.');
      document.querySelector('.library-dialog button').click();
      const rootFolder = await editor.clipLibrary.createFolder('Destination', null);
      const sourceId = editor.clipLibrary.snapshot().clips.find((item) => item.name === 'Haricot renommé').id;
      editor.openLibrary = true;
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 840 }));
      editor.changeDetector.detectChanges();
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[6].click();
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
    assert.deepEqual(result.menuItems, ['Insert', 'Preview', 'Edit clip…', 'Open as new composition…', 'Rename', 'Duplicate', 'Move to', 'Export', 'Properties', 'Delete']);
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
          document.querySelectorAll('.clip-context-menu [role="menuitem"]')[8].click();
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
    const opacityLifecycle = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      editor.dirty = false;
      await editor.newProject();
      editor.renderer.setEditingGroup('haricot-group');
      editor.dirty = false;
      await editor.newProject();
      editor.gridVisible = false;
      await editor.insertLibraryClip('${result.sourceId}');
      editor.selectedObjectIds = [];
      editor.render();
      const wrapper = editor.project.objects[0];
      const frame = await editor.renderer.extractFrame();
      const framePixels = frame.getContext('2d').getImageData(0, 0, frame.width, frame.height).data;
      let visiblePixels = 0;
      for (let index = 3; index < framePixels.length; index += 4) if (framePixels[index] > 0) visiblePixels++;
      editor.dirty = false;
      return {
        rendererGroup: editor.renderer.editingGroupId,
        wrapperOpacity: wrapper.opacity,
        alpha: [...editor.renderer.displayObjects.values()].map((record) => record.container.alpha),
        visiblePixels,
        frame: frame.toDataURL(),
      };
    })()`);
    assert.equal(opacityLifecycle.rendererGroup, null, JSON.stringify(opacityLifecycle));
    assert.equal(opacityLifecycle.wrapperOpacity, 1, JSON.stringify(opacityLifecycle));
    assert.ok(opacityLifecycle.alpha.every((alpha) => alpha === 1), JSON.stringify(opacityLifecycle));
    assert.ok(opacityLifecycle.visiblePixels > 1_000, JSON.stringify(opacityLifecycle));
    await fs.writeFile('/tmp/lae-clip-opacity-after-electron.png', Buffer.from(opacityLifecycle.frame.split(',')[1], 'base64'));
    const editingResult = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const sourceId = '${result.sourceId}';
      const sourceBeforeOpen = await editor.clipLibrary.readClip(sourceId);
      const entryBeforeOpen = editor.clipLibrary.snapshot().clips.find((item) => item.id === sourceId);
      editor.updateTestSourceFolderId = entryBeforeOpen.folderId;
      const editSucceeded = await editor.editClipFromLibrary(sourceId);
      editor.changeDetector.detectChanges();
      const opened = {
        objectCount: editor.project.objects.length,
        actionCount: editor.project.actions.length,
        dimensions: [editor.project.width, editor.project.height],
        duration: editor.project.duration,
        fps: editor.project.fps,
        editContext: editor.libraryClipEditingContext?.clipId,
      };
      if (!editSucceeded || opened.objectCount !== 5 || opened.actionCount !== 3 || opened.editContext !== sourceId)
        throw new Error('Clip did not open as an editable composition: ' + JSON.stringify(opened));
      const object = editor.project.objects.find((item) => !item.parentId);
      const originalX = object.x;
      editor.updateMcpObject(object.id, { x: originalX + 80 });
      if (JSON.stringify(await editor.clipLibrary.readClip(sourceId)) !== JSON.stringify(sourceBeforeOpen))
        throw new Error('Opening/editing changed the source before confirmation.');
      editor.updateTestSourceX = originalX;
      return opened;
    })()`);
    assert.equal(editingResult.objectCount, 5);
    assert.equal(editingResult.actionCount, 3);
    assert.deepEqual(editingResult.dimensions, [512, 512]);
    assert.equal(editingResult.duration, 1.2);
    assert.equal(editingResult.fps, 30);
    await fs.writeFile('/tmp/lae-clip-library-edit-electron.png', (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      editor.changeDetector.detectChanges();
      if (!document.querySelector('[aria-labelledby="clip-update-title"]')) throw new Error('Update confirmation did not open.');
    })()`);
    await fs.writeFile('/tmp/lae-clip-library-update-electron.png', (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      document.querySelector('[aria-labelledby="clip-update-title"] .primary').click();
      await new Promise((resolve) => setTimeout(resolve, 600));
      editor.changeDetector.detectChanges();
      const sourceId = '${result.sourceId}';
      const updatedEntry = editor.clipLibrary.snapshot().clips.find((item) => item.id === sourceId);
      const updatedContent = await editor.clipLibrary.readClip(sourceId);
      const updatedThumbnail = await editor.clipLibrary.readThumbnail(sourceId);
      if (!updatedEntry || updatedEntry.name !== 'Haricot renommé' || updatedEntry.folderId === null)
        throw new Error('Update did not preserve the source identity/name/folder.');
      if (updatedContent.objects.find((item) => !item.parentId).x !== editor.updateTestSourceX + 80 - editor.project.width / 2)
        throw new Error('Confirmed update did not persist the edited object.');
      if (!updatedThumbnail || editor.clipLibrary.thumbnailStates()[sourceId] !== 'ready')
        throw new Error('Confirmed update did not rebuild the stale clip thumbnail.');
      await editor.editClipFromLibrary(sourceId);
      const sourceBeforeVariant = await editor.clipLibrary.readClip(sourceId);
      const variantObject = editor.project.objects.find((item) => !item.parentId);
      editor.updateMcpObject(variantObject.id, { x: variantObject.x + 40 });
      await editor.saveEditedClipAsNew();
      editor.clipVariantName = 'Haricot variante';
      editor.changeDetector.detectChanges();
      editor.updateTestOriginalSource = sourceBeforeVariant;
      return { variantObjectId: variantObject.id };
    })()`);
    await fs.writeFile('/tmp/lae-clip-library-variant-electron.png', (await window.webContents.capturePage()).toPNG());
    const variantPhase = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      await editor.confirmSaveEditedClipAsNew();
      const sourceId = '${result.sourceId}';
      const sourceBeforeVariant = editor.updateTestOriginalSource;
      const variantContextId = editor.libraryClipEditingContext?.clipId;
      if (!variantContextId || variantContextId === sourceId) throw new Error('Variant did not receive an independent clip id.');
      const variantBeforeSave = await editor.clipLibrary.readClip(variantContextId);
      if (JSON.stringify(await editor.clipLibrary.readClip(sourceId)) !== JSON.stringify(sourceBeforeVariant))
        throw new Error('Creating a variant modified the source clip.');
      const secondObject = editor.project.objects.find((item) => !item.parentId);
      editor.updateMcpObject(secondObject.id, { x: secondObject.x + 25 });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      editor.changeDetector.detectChanges();
      document.querySelector('[aria-labelledby="clip-update-title"] .primary').click();
      await new Promise((resolve) => setTimeout(resolve, 600));
      editor.changeDetector.detectChanges();
      const variantAfterSave = await editor.clipLibrary.readClip(variantContextId);
      if (variantAfterSave.objects.find((item) => item.id === secondObject.id).x === variantBeforeSave.objects.find((item) => item.id === secondObject.id).x)
        throw new Error('Save shortcut path did not update the attached variant.');
      const colorTarget = editor.project.objects.find((item) => item.kind === 'image');
      editor.updateMcpObject(colorTarget.id, { color: '#ff8b38' });
      await editor.saveEditedClipAsNew();
      editor.clipVariantName = 'Haricot deuxième variante';
      await editor.confirmSaveEditedClipAsNew();
      const secondVariantId = editor.libraryClipEditingContext?.clipId;
      if (!secondVariantId || secondVariantId === sourceId || secondVariantId === variantContextId)
        throw new Error('The second independent clip variant was not created.');
      editor.enterGroup('haricot-group');
      if (editor.renderer.editingGroupId !== 'haricot-group') throw new Error('Group isolation was not active before closing the edited clip.');
      await editor.newProject();
      editor.gridVisible = false;
      await editor.insertLibraryClip(sourceId);
      editor.selectedObjectIds = [];
      editor.render();
      const originalCanvas = await editor.renderer.extractFrame();
      const originalPixels = originalCanvas.getContext('2d').getImageData(0, 0, originalCanvas.width, originalCanvas.height).data;
      let originalHash = 2166136261;
      for (const byte of originalPixels) originalHash = Math.imul(originalHash ^ byte, 16777619);
      const alphaAfterOriginal = [...editor.renderer.displayObjects.values()].map((record) => record.container.alpha);
      const originalWrapper = editor.project.objects.find((item) => item.clipContent?.name === 'Haricot renommé');
      editor.updateMcpObject(originalWrapper.id, { x: 420 });
      await editor.insertLibraryClip(variantContextId);
      const firstVariant = editor.project.objects.at(-1);
      editor.updateMcpObject(firstVariant.id, { x: 960 });
      await editor.insertLibraryClip(secondVariantId);
      const secondVariant = editor.project.objects.at(-1);
      editor.updateMcpObject(secondVariant.id, { x: 1500 });
      editor.selectedObjectIds = [];
      editor.render();
      const allAlpha = [...editor.renderer.displayObjects.values()].map((record) => record.container.alpha);
      const finalCanvas = await editor.renderer.extractFrame();
      const finalPixels = finalCanvas.getContext('2d').getImageData(0, 0, finalCanvas.width, finalCanvas.height).data;
      let finalHash = 2166136261;
      for (const byte of finalPixels) finalHash = Math.imul(finalHash ^ byte, 16777619);
      return {
        sourceId,
        variantId: variantContextId,
        secondVariantId,
        folderId: editor.updateTestSourceFolderId,
        originalHash: originalHash >>> 0,
        finalHash: finalHash >>> 0,
        alphaAfterOriginal,
        allAlpha,
        editorGroup: editor.editingGroupId,
        modelClipOpacities: editor.project.objects.flatMap((object) => object.clipContent?.objects.map((member) => member.opacity) ?? []),
      };
    })()`);
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const panel = window.ng.getComponent(document.querySelector('lae-clip-library-panel'));
      panel.folderId = '${variantPhase.folderId}';
      editor.changeDetector.detectChanges();
    })()`);
    await delay(100);
    await fs.writeFile('/tmp/lae-clip-library-original-and-variant-electron.png', (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      editor.openMenu = 'clips';
      editor.changeDetector.detectChanges();
    })()`);
    await delay(50);
    await fs.writeFile('/tmp/lae-clip-menu-electron.png', (await window.webContents.capturePage()).toPNG());
    await fs.writeFile('/tmp/lae-clip-library-composition-electron.png', (await window.webContents.capturePage()).toPNG());
    assert.notEqual(variantPhase.sourceId, variantPhase.variantId);
    assert.ok(variantPhase.alphaAfterOriginal.every((alpha) => alpha === 1), JSON.stringify(variantPhase));
    assert.ok(variantPhase.allAlpha.every((alpha) => alpha === 1), JSON.stringify(variantPhase));
    assert.ok(variantPhase.modelClipOpacities.every((opacity) => opacity === 1), JSON.stringify(variantPhase));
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
      document.querySelectorAll('.clip-context-menu [role="menuitem"]')[8].click();
      window.ng.getComponent(document.querySelector('lae-root')).changeDetector.detectChanges();
    })()`);
    await delay(50);
    await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-library-properties-electron.png'), (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const object = editor.project.objects[0];
      editor.updateMcpObject(object.id, { x: object.x + 17 });
      return editor.onDesktopCloseRequest();
    })()`);
    await delay(50);
    await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-unsaved-close-electron.png'), (await window.webContents.capturePage()).toPNG());
    const closeGuard = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const wasDirty = editor.dirty;
      const dialogVisible = !!document.querySelector('[aria-labelledby="unsaved-project-title"]');
      await editor.resolveUnsavedTransition('cancel');
      return { wasDirty, dialogVisible, dirtyAfterCancel: editor.dirty };
    })()`);
    assert.deepEqual(closeGuard, { wasDirty: true, dialogVisible: true, dirtyAfterCancel: true });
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
