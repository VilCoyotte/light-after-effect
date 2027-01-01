const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, dialog } = require('electron');
const { registerDesktopIpc } = require('../../electron/services/register-desktop-ipc.cjs');

app.commandLine.appendSwitch('disable-gpu');
const token = randomBytes(32).toString('hex');
const bridgePort = 40_000 + Math.floor(Math.random() * 10_000);
const appPort = 42_000 + Math.floor(Math.random() * 1_000);
const appOrigin = `http://127.0.0.1:${appPort}`;
const root = path.resolve(__dirname, '../..');
const tempDirectory = path.join(os.tmpdir(), `lae-electron-mcp-${randomBytes(8).toString('hex')}`);
const projectPath = path.join(tempDirectory, 'mcp-path-roundtrip.json');
const clipPath = path.join(tempDirectory, 'Haricot spatial.laeclip');
const compositionClipPath = path.join(tempDirectory, 'Composition test.laeclip');
const selectionClipPath = path.join(tempDirectory, 'Composition test selection.laeclip');
const saveDialogOptions = [];
const openDialogOptions = [];
let window;
let appServer;
let client;
let mcpTransport;
let openClipPath = clipPath;

async function main() {
  await fs.mkdir(tempDirectory, { recursive: true });
  app.setPath('userData', path.join(tempDirectory, 'userData'));
  const originalSaveDialog = dialog.showSaveDialog;
  const originalOpenDialog = dialog.showOpenDialog;
  dialog.showSaveDialog = async (_window, options) => {
    saveDialogOptions.push(options);
    const isClip = options.filters?.some((filter) => filter.extensions.includes('laeclip'));
    const filePath = isClip
      ? options.defaultPath === 'Haricot spatial.laeclip'
        ? clipPath
        : options.defaultPath.includes('selection')
          ? selectionClipPath
          : compositionClipPath
      : projectPath;
    return { canceled: false, filePath };
  };
  dialog.showOpenDialog = async (_window, options) => {
    openDialogOptions.push(options);
    const isClip = options.filters?.some((filter) => filter.extensions.includes('laeclip'));
    return {
      canceled: false,
      filePaths: [isClip ? openClipPath : projectPath],
    };
  };

  try {
    appServer = spawn(
      process.execPath,
      ['scripts/start-angular.cjs', '--host', '127.0.0.1', '--port', String(appPort)],
      { cwd: root, stdio: 'ignore' },
    );
    await waitFor(async () => {
      const response = await fetch(`${appOrigin}/`).catch(() => undefined);
      return response?.ok === true;
    }, 'Angular dev server');

    await app.whenReady();
    const { Client } = await import('@modelcontextprotocol/client');
    const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
    window = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: {
        preload: path.join(__dirname, 'mcp-test-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [`--lae-test-token=${token}`],
      },
    });
    registerDesktopIpc(window, {
      translate: (key) => key,
      getSystemLanguages: () => ['en'],
      setLanguagePreference: () => undefined,
    });
    window.setMenu(null);
    await window.loadURL(appOrigin);
    await window.webContents.executeJavaScript(`(() => {
      const nativeFetch = window.fetch.bind(window);
      const originalBridge = 'http://127.0.0.1:18765';
      const testBridge = ${JSON.stringify(`http://127.0.0.1:${bridgePort}`)};
      window.fetch = (input, init) => {
        const inputUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
        if (typeof inputUrl !== 'string' || !inputUrl.startsWith(originalBridge)) return nativeFetch(input, init);
        const updatedUrl = inputUrl.replace(originalBridge, testBridge);
        return nativeFetch(input instanceof Request ? new Request(updatedUrl, input) : updatedUrl, init);
      };
    })()`);
    window.show();
    window.focus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      editor.setMcpAccessPreference({ target: { checked: true } });
    })()`);
    const menuLayout = await window.webContents.executeJavaScript(`(() => {
      document.querySelector('.tutorial-layer')?.remove();
      return [...document.querySelectorAll('.app-menu-bar [data-menu-button]')].map((button) => button.dataset.menuButton);
    })()`);
    assert.deepEqual(menuLayout, [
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
    const toolbarIcons = await window.webContents.executeJavaScript(`(() => {
      const buttons = [...document.querySelectorAll('.toolbar button.icon-button')];
      return {
        count: buttons.length,
        rendered: buttons.every((button) => {
          const icon = button.querySelector(':scope > svg.toolbar-icon');
          const bounds = icon?.getBoundingClientRect();
          return bounds?.width === 20 && bounds?.height === 20 && getComputedStyle(icon).stroke !== 'none';
        }),
        dropdowns: buttons.filter((button) => button.querySelector(':scope > svg.toolbar-chevron')).length,
        clipImportPlus: !!document.querySelector('.export-tools > button .toolbar-badge'),
      };
    })()`);
    assert.deepEqual(toolbarIcons, { count: 12, rendered: true, dropdowns: 2, clipImportPlus: true });
    const menuClick = (selector) =>
      window.webContents.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled) throw new Error('Unavailable Electron menu item: ' + ${JSON.stringify(selector)});
      element.click();
    })()`);
    await menuClick('[data-menu-button="file"]');
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelectorAll(".app-menu-bar [role=menu]").length',
      ),
      1,
    );
    await menuClick('[data-menu-button="edit"]');
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelectorAll(".app-menu-bar [role=menu]").length',
      ),
      1,
    );
    await menuClick('[data-menu-button="edit"]');
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelectorAll(".app-menu-bar [role=menu]").length',
      ),
      0,
    );
    await menuClick('[data-menu-button="view"]');
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelectorAll(".app-menu [role=menuitem]").length',
      ),
      7,
    );
    await menuClick('.app-menu [role="menuitem"][aria-checked]');
    await menuClick('.export-tools button[aria-expanded]');
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelectorAll(".export-menu [role=menuitem]").length',
      ),
      4,
    );
    for (const width of [1050, 1280, 1366, 1920]) {
      window.setSize(width, 900);
      await delay(100);
      const bounds = await window.webContents.executeJavaScript(`(() => {
        const topbar = document.querySelector('.topbar');
        const toolbar = document.querySelector('.toolbar');
        return { width: topbar.clientWidth, scroll: topbar.scrollWidth, toolbarWidth: toolbar.clientWidth, toolbarScroll: toolbar.scrollWidth };
      })()`);
      assert.ok(bounds.scroll <= bounds.width, `Electron topbar fits at ${width}px`);
      assert.ok(bounds.toolbarScroll <= bounds.toolbarWidth, `Electron toolbar fits at ${width}px`);
    }
    await window.webContents.executeJavaScript(
      `document.querySelector('.workspace').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`,
    );

    mcpTransport = new StdioClientTransport({
      command: 'node',
      args: [path.join(root, 'dist/mcp/server.mjs')],
      env: {
        ...process.env,
        LAE_MCP_TOKEN: token,
        LAE_MCP_BRIDGE_PORT: String(bridgePort),
        LAE_MCP_ALLOWED_ORIGINS: appOrigin,
      },
      stderr: 'pipe',
    });
    mcpTransport.stderr?.on('data', (chunk) => process.stderr.write(chunk));
    client = new Client({ name: 'lae-electron-path-integration', version: '1.0.0' });
    await client.connect(mcpTransport);

    const connected = await waitForMcpInstance();
    const project = await toolJson('lae_create_project', {
      expectedRevision: connected.revision,
      name: 'MCP Electron Path Verification',
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 30,
      backgroundColor: '#080f20',
    });
    assert.equal(project.width, 1920);

    const batch = await toolJson('lae_execute_batch', {
      expectedRevision: project.revision,
      commands: [
        {
          type: 'create_object',
          alias: 'desktop-orbit',
          kind: 'circle',
          name: 'Ellipse de test',
          properties: {
            x: 960,
            y: 540,
            width: 540,
            height: 320,
            fillEnabled: false,
            strokeEnabled: true,
            strokeColor: '#385a83',
            visible: false,
            zIndex: 0,
          },
        },
        {
          type: 'create_object',
          alias: 'desktop-star',
          kind: 'circle',
          name: 'Étoile de test',
          properties: { x: 960, y: 540, width: 80, height: 80, fillColor: '#ffc76b', zIndex: 1 },
        },
        {
          type: 'create_object',
          alias: 'desktop-planet',
          kind: 'circle',
          name: 'Planète de test',
          properties: { x: 1230, y: 540, width: 44, height: 44, fillColor: '#668ee5', zIndex: 0 },
        },
        {
          type: 'update_object',
          object: 'desktop-planet',
          changes: {
            pathTargetId: 'desktop-orbit',
            pathProgress: 0,
            pathDirection: 'normal',
            pathOrientation: 'tangent',
          },
        },
        {
          type: 'create_object',
          alias: 'desktop-label',
          kind: 'text',
          name: 'Texte sur trajectoire',
          properties: { text: 'ORBITAL STUDY' },
        },
        {
          type: 'update_object',
          object: 'desktop-label',
          changes: {
            textPathTargetId: 'desktop-orbit',
            textPathAlignment: 'center',
            textPathOffset: 0,
            textPathDistance: -28,
            textPathSpacing: 1,
            textPathReverse: false,
          },
        },
        {
          type: 'create_animation',
          alias: 'desktop-orbit-progress',
          object: 'desktop-planet',
          kind: 'pathProgress',
          start: 0,
          duration: 10,
          ease: 'linear',
          keyframes: [
            { time: 0, value: [0] },
            { time: 10, value: [200] },
          ],
        },
        {
          type: 'create_animation',
          alias: 'desktop-planet-depth',
          object: 'desktop-planet',
          kind: 'zIndex',
          start: 0,
          duration: 8,
          keyframes: [
            { time: 0, value: [0] },
            { time: 4, value: [2] },
            { time: 8, value: [0] },
          ],
        },
        {
          type: 'create_animation',
          alias: 'desktop-text-scroll',
          object: 'desktop-label',
          kind: 'textPathOffset',
          start: 0,
          duration: 5,
          ease: 'linear',
          keyframes: [
            { time: 0, value: [0] },
            { time: 5, value: [100] },
          ],
        },
      ],
    });
    const planetId = batch.created.find((item) => item.alias === 'desktop-planet').id;
    const starId = batch.created.find((item) => item.alias === 'desktop-star').id;
    const labelId = batch.created.find((item) => item.alias === 'desktop-label').id;
    const orbitStart = await toolJson('lae_get_object', { objectId: planetId, time: 0 });
    const orbitHalf = await toolJson('lae_get_object', { objectId: planetId, time: 2.5 });
    const orbitFull = await toolJson('lae_get_object', { objectId: planetId, time: 5 });
    assert.ok(
      Math.hypot(
        orbitStart.evaluated.x - orbitHalf.evaluated.x,
        orbitStart.evaluated.y - orbitHalf.evaluated.y,
      ) > 400,
    );
    assert.ok(
      Math.hypot(
        orbitStart.evaluated.x - orbitFull.evaluated.x,
        orbitStart.evaluated.y - orbitFull.evaluated.y,
      ) < 1,
    );
    assert.equal(
      (await toolJson('lae_get_object', { objectId: labelId, time: 2.5 })).evaluated.textPathOffset,
      50,
    );
    const before = await toolJson('lae_get_scene', { time: 3.999 });
    const atStep = await toolJson('lae_get_scene', { time: 4 });
    assert.equal(before.objects.find((item) => item.id === planetId).zIndex, 0);
    assert.equal(atStep.objects.find((item) => item.id === planetId).zIndex, 2);
    assert.ok(
      before.objects.findIndex((item) => item.id === planetId) <
        before.objects.findIndex((item) => item.id === starId),
    );
    assert.ok(
      atStep.objects.findIndex((item) => item.id === planetId) >
        atStep.objects.findIndex((item) => item.id === starId),
    );

    for (const time of [0, 2.5, 5, 7.5]) {
      const preview = await client.callTool({
        name: 'lae_render_frame',
        arguments: { time, maxWidth: 640, maxHeight: 360 },
      });
      assert.equal(
        preview.isError,
        undefined,
        preview.content?.[0]?.text ?? `Electron preview at ${time}s failed`,
      );
      assert.equal(preview.content[0].type, 'image');
      assert.deepEqual(JSON.parse(preview.content[1].text), { width: 640, height: 360 });
      const status = parseText(await client.callTool({ name: 'lae_get_status', arguments: {} }));
      assert.ok(
        status.instances.some((instance) => instance.instanceId),
        `Electron MCP disconnected after ${time}s preview`,
      );
    }

    const flameImage = await toolJson('lae_import_image', {
      name: 'Flamme intégrée.svg',
      data: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="32"><path fill="#59d6ff" d="M12 0C18 10 24 16 12 32 0 16 6 10 12 0Z"/></svg>').toString('base64')}`,
    });
    const flameMiddle = await toolJson('lae_create_object', { kind: 'rect', name: 'Flamme milieu' });
    const flameCore = await toolJson('lae_create_object', { kind: 'circle', name: 'Flamme cœur' });
    const group = await toolJson('lae_scene_operation', {
      operation: 'group',
      groupOperation: 'create',
      objectIds: [flameImage.id, flameMiddle.id, flameCore.id],
    });
    const flameGroupId = group.selectedObjectIds[0];
    await toolJson('lae_update_object', { objectId: flameGroupId, changes: { name: 'Haricot spatial' } });
    await toolJson('lae_create_animation', {
      objectId: flameImage.id,
      kind: 'pulse',
      start: 0,
      duration: 2,
      from: [0.02],
      to: [0.08],
      ease: 'linear',
    });
    const createdClip = await toolJson('lae_create_clip', { groupId: flameGroupId });
    assert.equal(createdClip.objectCount, 3);
    assert.equal(createdClip.animationCount, 1);
    await toolJson('lae_scene_operation', { operation: 'select', objectIds: [createdClip.clipId] });

    const saveDialogCount = saveDialogOptions.length;
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const label = editor.i18n.translate('clips.export');
      const button = [...document.querySelectorAll('button')].find((item) => item.title === label);
      if (!button || button.disabled) throw new Error('Animated clip export button is unavailable.');
      button.click();
    })()`);
    await waitFor(
      async () =>
        saveDialogOptions.length === saveDialogCount + 1 &&
        (await fs
          .stat(clipPath)
          .then(() => true)
          .catch(() => false)),
      'native clip save dialog and file creation',
    );
    assert.equal(saveDialogOptions.at(-1).defaultPath, 'Haricot spatial.laeclip');
    assert.deepEqual(saveDialogOptions.at(-1).filters[0].extensions, ['laeclip']);
    const exportedClip = JSON.parse(await fs.readFile(clipPath, 'utf8'));
    assert.equal(exportedClip.format, 'laeclip');
    assert.equal(exportedClip.clip.objects.length, 3);
    assert.equal(exportedClip.clip.actions.length, 1);
    assert.equal(exportedClip.clip.actions[0].kind, 'pulse');
    const exportedResource = exportedClip.clip.objects.find((object) => object.kind === 'image');
    assert.ok(exportedResource?.src.startsWith('data:image/svg+xml;base64,'));
    await waitFor(
      () =>
        window.webContents.executeJavaScript(`(() => {
          const editor = window.ng.getComponent(document.querySelector('lae-root'));
          return editor.animationMessage === editor.i18n.translate('clips.exported');
        })()`),
      'visible clip export confirmation',
    );

    const objectCountBeforeImport = (await toolJson('lae_get_project', {})).objectCount;
    const openDialogCount = openDialogOptions.length;
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const label = editor.i18n.translate('clips.import');
      const button = [...document.querySelectorAll('button')].find((item) => item.title === label);
      if (!button || button.disabled) throw new Error('Animated clip import button is unavailable.');
      button.click();
    })()`);
    await waitFor(
      async () =>
        openDialogOptions.length === openDialogCount + 1 &&
        (await toolJson('lae_get_project', {})).objectCount === objectCountBeforeImport + 1,
      'native clip open dialog and imported clip',
    );
    assert.deepEqual(openDialogOptions.at(-1).filters[0].extensions, ['laeclip']);
    const importedClipId = await window.webContents.executeJavaScript(
      `window.ng.getComponent(document.querySelector('lae-root')).selectedId`,
    );
    const importedClip = await toolJson('lae_get_clip', { clipId: importedClipId });
    assert.equal(importedClip.objects.length, 3);
    assert.equal(importedClip.actions.length, 1);
    const importedResource = importedClip.objects.find((object) => object.kind === 'image');
    assert.equal(importedResource.src, exportedResource.src);
    assert.equal(importedClip.actions[0].target, importedResource.id);

    window.webContents.send('menu:action', 'saveAs');
    await waitFor(async () => {
      const saved = await toolJson('lae_get_project', {});
      return (
        saved.dirty === false &&
        (await fs
          .stat(projectPath)
          .then(() => true)
          .catch(() => false))
      );
    }, 'Electron Save As authorization');
    await toolJson('lae_update_object', { objectId: planetId, changes: { name: 'Planète persistée' } });
    assert.equal((await toolJson('lae_save_project', {})).status, 'saved');
    const reopened = await toolJson('lae_open_project', {});
    assert.equal(reopened.status, 'opened');
    const persistedPlanet = await toolJson('lae_get_object', { objectId: planetId, time: 5 });
    assert.equal(persistedPlanet.base.name, 'Planète persistée');
    assert.equal(
      persistedPlanet.base.pathTargetId,
      batch.created.find((item) => item.alias === 'desktop-orbit').id,
    );
    assert.equal(
      persistedPlanet.animations.some((action) => action.kind === 'pathProgress'),
      true,
    );
    assert.equal(
      (await toolJson('lae_get_object', { objectId: labelId })).base.textPathTargetId,
      batch.created.find((item) => item.alias === 'desktop-orbit').id,
    );

    const tools = await client.listTools();
    const toolNames = tools.tools.map((item) => item.name);
    assert.ok(toolNames.includes('lae_export_composition_clip'));
    assert.ok(toolNames.includes('lae_export_selection_clip'));
    const cleanProject = await toolJson('lae_get_project', {});
    const composition = await toolJson('lae_create_project', {
      expectedRevision: cleanProject.revision,
      name: 'Composition test',
      width: 640,
      height: 360,
      fps: 30,
      duration: 6,
      backgroundColor: '#111827',
    });
    const compositionObjectA = await toolJson('lae_create_object', {
      expectedRevision: composition.revision,
      kind: 'rect',
      name: 'Personnage',
      properties: { x: 180, y: 180, width: 100, height: 140, fillColor: '#4977aa' },
    });
    const compositionObjectB = await toolJson('lae_create_object', {
      kind: 'circle',
      name: 'Flamme',
      properties: { x: 350, y: 180, width: 36, height: 52, fillColor: '#ff904a' },
    });
    await toolJson('lae_create_animation', {
      objectId: compositionObjectB.id,
      kind: 'move',
      start: 0,
      duration: 6,
      keyframes: [
        { time: 0, value: [0, 0] },
        { time: 6, value: [0, -72] },
      ],
    });
    await toolJson('lae_scene_operation', {
      operation: 'select',
      objectIds: [compositionObjectB.id],
    });
    const compositionSaveCount = saveDialogOptions.length;
    await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const label = editor.i18n.translate('clips.exportComposition');
      const button = [...document.querySelectorAll('button')].find((item) => item.title === label);
      if (!button || button.disabled) throw new Error('Composition clip export command is unavailable.');
      button.click();
    })()`);
    await waitFor(
      async () =>
        saveDialogOptions.length === compositionSaveCount + 1 &&
        (await fs
          .stat(compositionClipPath)
          .then(() => true)
          .catch(() => false)),
      'composition clip dialog and file creation',
    );
    assert.equal(saveDialogOptions.at(-1).defaultPath, 'Composition test.laeclip');
    const compositionFile = JSON.parse(await fs.readFile(compositionClipPath, 'utf8'));
    assert.equal(compositionFile.clip.duration, 6);
    assert.equal(compositionFile.clip.objects.length, 2);
    assert.equal(compositionFile.clip.actions.length, 1);
    assert.equal(compositionFile.clip.actions[0].target, compositionObjectB.id);
    assert.equal((await toolJson('lae_get_project', {})).objectCount, 2);
    assert.equal((await toolJson('lae_export_composition_clip', {})).status, 'exported');

    const compositionGroup = await toolJson('lae_scene_operation', {
      operation: 'group',
      groupOperation: 'create',
      objectIds: [compositionObjectA.id, compositionObjectB.id],
    });
    const groupedSelectionId = compositionGroup.selectedObjectIds[0];
    const extraObject = await toolJson('lae_create_object', {
      kind: 'rect',
      name: 'Dépendance sélectionnée',
    });
    const selectExport = await toolJson('lae_export_selection_clip', {
      objectIds: [groupedSelectionId, extraObject.id],
    });
    assert.equal(selectExport.status, 'exported');
    const selectedFile = JSON.parse(await fs.readFile(selectionClipPath, 'utf8'));
    assert.equal(selectedFile.clip.objects.length, 4);
    assert.equal(selectedFile.clip.actions.length, 1);
    assert.ok(selectedFile.clip.objects.some((object) => object.parentId === groupedSelectionId));

    const beforeImport = await toolJson('lae_get_project', {});
    await toolJson('lae_create_project', {
      expectedRevision: beforeImport.revision,
      name: 'Composition importée',
      width: 640,
      height: 360,
      fps: 30,
      duration: 6,
    });
    openClipPath = compositionClipPath;
    const importButtonLabel = await window.webContents.executeJavaScript(
      `window.ng.getComponent(document.querySelector('lae-root')).i18n.translate('clips.import')`,
    );
    const importCount = openDialogOptions.length;
    await window.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.title === ${JSON.stringify(importButtonLabel)});
      if (!button || button.disabled) throw new Error('Animated clip import command is unavailable.');
      button.click();
    })()`);
    await waitFor(
      async () =>
        openDialogOptions.length === importCount + 1 &&
        (await toolJson('lae_get_project', {})).objectCount === 1,
      'composition clip import',
    );
    const importedCompositionId = await window.webContents.executeJavaScript(
      `window.ng.getComponent(document.querySelector('lae-root')).selectedId`,
    );
    const importedComposition = await toolJson('lae_get_clip', { clipId: importedCompositionId });
    assert.equal(importedComposition.duration, 6);
    assert.equal(importedComposition.objects.length, 2);
    assert.equal(importedComposition.actions.length, 1);
    const animatedObject = importedComposition.objects.find((object) => object.name === 'Flamme');
    assert.ok(animatedObject);
    const renderAt = async (time) => {
      const frame = await client.callTool({
        name: 'lae_render_frame',
        arguments: { time, maxWidth: 640, maxHeight: 360 },
      });
      assert.equal(frame.isError, undefined, frame.content?.[0]?.text ?? `Render at ${time}s failed`);
      return frame.content[0].data;
    };
    const initialFrame = await renderAt(0);
    const middleFrame = await renderAt(3);
    const wrappedFrame = await renderAt(6);
    assert.notEqual(initialFrame, middleFrame);
    assert.equal(wrappedFrame, initialFrame);

    const haricotFixture = path.join(root, 'tests/haricot.laeclip');
    if (
      await fs
        .stat(haricotFixture)
        .then(() => true)
        .catch(() => false)
    ) {
      openClipPath = haricotFixture;
      const projectCountBeforeHaricot = (await toolJson('lae_get_project', {})).objectCount;
      const haricotOpenCount = openDialogOptions.length;
      await window.webContents.executeJavaScript(`(() => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const label = editor.i18n.translate('clips.import');
      const button = [...document.querySelectorAll('button')].find((item) => item.title === label);
      if (!button || button.disabled) throw new Error('Haricot clip import command is unavailable.');
      button.click();
    })()`);
      await waitFor(
        async () =>
          openDialogOptions.length === haricotOpenCount + 1 &&
          (await toolJson('lae_get_project', {})).objectCount === projectCountBeforeHaricot + 1,
        'real haricot.laeclip import under Electron',
      );
      const haricotClipId = await window.webContents.executeJavaScript(
        `window.ng.getComponent(document.querySelector('lae-root')).selectedId`,
      );
      const haricotClip = await toolJson('lae_get_clip', { clipId: haricotClipId });
      assert.equal(haricotClip.duration, 1.2);
      assert.equal(haricotClip.objects.length, 5);
      assert.equal(haricotClip.actions.length, 3);
      const haricotPixels = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const clip = editor.project.objects.find((object) => object.id === ${JSON.stringify(haricotClipId)});
      const capture = async () => {
        const canvas = await editor.renderer.extractFrame();
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let visible = 0;
        let hash = 2166136261;
        for (let index = 0; index < data.length; index += 4) {
          if (data[index + 3] > 0) visible++;
          for (let channel = 0; channel < 4; channel++) hash = Math.imul(hash ^ data[index + channel], 16777619) >>> 0;
        }
        return { visible, hash };
      };
      const imageDifferences = [];
      const initial = await capture();
      for (const image of clip.clipContent.objects.filter((object) => object.kind === 'image')) {
        const previousVisible = image.visible;
        image.visible = false;
        editor.render();
        const hidden = await capture();
        image.visible = previousVisible;
        editor.render();
        imageDifferences.push(initial.hash === hidden.hash ? 0 : 1);
      }
      const frameHashes = [];
      for (const time of [0, 0.3, 0.6, 1.2]) {
        editor.time = time;
        editor.render();
        frameHashes.push((await capture()).hash);
      }
      return {
        hasRenderableObjects: editor.hasRenderableObjects,
        emptyHintVisible: !!document.querySelector('.empty-hint'),
        initial,
        imageDifferences,
        frameHashes,
      };
    })()`);
      assert.equal(haricotPixels.hasRenderableObjects, true);
      assert.equal(haricotPixels.emptyHintVisible, false);
      assert.ok(haricotPixels.initial.visible > 1000);
      assert.deepEqual(haricotPixels.imageDifferences, [1, 1, 1, 1]);
      assert.notEqual(haricotPixels.frameHashes[0], haricotPixels.frameHashes[1]);
      assert.notEqual(haricotPixels.frameHashes[1], haricotPixels.frameHashes[2]);
      assert.equal(haricotPixels.frameHashes[0], haricotPixels.frameHashes[3]);

      const libraryResult = await window.webContents.executeJavaScript(`(async () => {
      const editor = window.ng.getComponent(document.querySelector('lae-root'));
      const clip = editor.project.objects.find((object) => object.id === ${JSON.stringify(haricotClipId)});
      const entry = await editor.clipLibrary.addClip(clip.clipContent, 'Haricot spatial', null);
      await editor.generateLibraryThumbnail(entry.id);
      const panel = document.querySelector('lae-clip-library-panel');
      const card = [...panel.querySelectorAll('.clip-card')].find((item) => item.textContent.includes('Haricot spatial'));
      const image = card?.querySelector('img');
      const frame = await editor.clipLibraryRenderer.createPreviewSession(entry.id, clip.clipContent);
      const previews = await Promise.all([0, 0.6, 1.2].map((time) => frame.render(time)));
      await frame.destroy();
      return {
        name: entry.name,
        thumbnailState: editor.clipLibrary.thumbnailStates()[entry.id],
        imageReady: !!image?.complete && image.naturalWidth === 320 && image.naturalHeight === 240,
        imageSource: image?.src.startsWith('data:image/png;base64,') ?? false,
        previewChanged: previews[0] !== previews[1],
        previewLooped: previews[0] === previews[2],
      };
    })()`);
      assert.deepEqual(libraryResult, {
        name: 'Haricot spatial',
        thumbnailState: 'ready',
        imageReady: true,
        imageSource: true,
        previewChanged: true,
        previewLooped: true,
      });
      const screenshot = await window.webContents.capturePage();
      await fs.writeFile(path.join(os.tmpdir(), 'lae-clip-library-electron.png'), screenshot.toPNG());

      window.webContents.send('menu:action', 'saveAs');
      await waitFor(async () => {
        const saved = await toolJson('lae_get_project', {});
        return (
          saved.dirty === false &&
          (await fs
            .stat(projectPath)
            .then(() => true)
            .catch(() => false))
        );
      }, 'saved project containing haricot clip');
      assert.equal((await toolJson('lae_open_project', {})).status, 'opened');
      const reopenedHaricot = await toolJson('lae_get_clip', { clipId: haricotClipId });
      assert.equal(reopenedHaricot.objects.length, 5);
      assert.equal(reopenedHaricot.actions.length, 3);
      for (const time of [0, 0.3, 0.6, 1.2]) {
        const frame = await client.callTool({
          name: 'lae_render_frame',
          arguments: { time, maxWidth: 640, maxHeight: 360 },
        });
        assert.equal(frame.isError, undefined, frame.content?.[0]?.text ?? `MCP render at ${time}s failed`);
        assert.equal(frame.content[0].type, 'image');
        assert.deepEqual(JSON.parse(frame.content[1].text), { width: 640, height: 360 });
        const status = parseText(await client.callTool({ name: 'lae_get_status', arguments: {} }));
        assert.ok(status.instances.some((instance) => instance.instanceId));
      }
    } else {
      process.stdout.write('Skipped the haricot fixture portion because tests/haricot.laeclip is absent.\n');
    }

    process.stdout.write(
      'Electron MCP integration passed: shared menu interactions and responsive layout, composition/selection export, project save/reopen, MCP renders, path/Z behavior, and real clip library thumbnails/previews. Screenshot: /tmp/lae-clip-library-electron.png\n',
    );
  } finally {
    dialog.showSaveDialog = originalSaveDialog;
    dialog.showOpenDialog = originalOpenDialog;
    await client?.close().catch(() => undefined);
    await mcpTransport?.close().catch(() => undefined);
    await stopChild(appServer);
    await fs.rm(tempDirectory, { recursive: true, force: true });
    await new Promise((resolve) => process.stdout.write('', resolve));
  }
}

async function toolJson(name, args) {
  const response = await client.callTool({ name, arguments: args });
  assert.notEqual(response.isError, true, response.content?.[0]?.text ?? `${name} failed`);
  return parseText(response);
}

function parseText(response) {
  return JSON.parse(response.content[0].text);
}

async function waitForMcpInstance() {
  let latest;
  await waitFor(async () => {
    latest = await toolJson('lae_get_status', {});
    return latest.instances.length > 0;
  }, 'LAE Desktop MCP connection');
  return toolJson('lae_get_project', { instanceId: latest.instances[0].instanceId });
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if (await predicate()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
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
