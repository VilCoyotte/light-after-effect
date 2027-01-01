const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, dialog } = require('electron');
const { registerDesktopIpc } = require('../../electron/services/register-desktop-ipc.cjs');

app.commandLine.appendSwitch('disable-gpu');
let testWindow;
const saveChoices = [];
const openChoices = [];
const suggestedNames = [];
const saveDialogOptions = [];

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lae-electron-project-save-'));
  const originalSaveDialog = dialog.showSaveDialog;
  const originalOpenDialog = dialog.showOpenDialog;
  dialog.showSaveDialog = async (_window, options) => {
    suggestedNames.push(options.defaultPath);
    saveDialogOptions.push(options);
    return saveChoices.shift() ?? { canceled: true };
  };
  dialog.showOpenDialog = async () => openChoices.shift() ?? { canceled: true, filePaths: [] };

  try {
    await app.whenReady();
    testWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../../electron/preload/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    registerDesktopIpc(testWindow, { translate: (key) => key, getSystemLanguages: () => ['en'] });
    await testWindow.loadURL('data:text/html,<html><body>LAE project IPC integration</body></html>');
    assert.equal(
      await testWindow.webContents.executeJavaScript('typeof window.lae.saveProjectAs'),
      'function',
    );
    assert.equal(
      await testWindow.webContents.executeJavaScript('typeof window.lae.saveAnimatedClipAs'),
      'function',
    );
    assert.equal(
      await testWindow.webContents.executeJavaScript('typeof window.lae.openAnimatedClip'),
      'function',
    );

    const firstPath = path.join(directory, 'Systeme-solaire.json');
    const secondPath = path.join(directory, 'Systeme-solaire-v2.json');
    const firstProject = JSON.stringify({
      version: 4,
      name: 'Systeme-solaire',
      objects: [{ id: 'one', x: 10 }],
    });
    const firstSaved = await saveAs(firstProject, 'Systeme-solaire.json', firstPath);
    assert.equal(firstSaved.status, 'saved');
    assert.equal(await fs.readFile(firstPath, 'utf8'), firstProject);

    const updatedFirstProject = JSON.stringify({
      version: 4,
      name: 'Systeme-solaire',
      objects: [{ id: 'one', x: 20 }],
    });
    const savedFirstAgain = await saveTo(firstSaved.destinationId, updatedFirstProject);
    assert.equal(savedFirstAgain.status, 'saved');
    assert.equal(await fs.readFile(firstPath, 'utf8'), updatedFirstProject);

    const secondProject = JSON.stringify({
      version: 4,
      name: 'Systeme-solaire-v2',
      objects: [{ id: 'one', x: 20 }],
    });
    const secondSaved = await saveAs(secondProject, 'Systeme-solaire-v2.json', secondPath);
    assert.equal(secondSaved.status, 'saved');
    const updatedSecondProject = JSON.stringify({
      version: 4,
      name: 'Systeme-solaire-v2',
      objects: [{ id: 'one', x: 30 }],
    });
    assert.equal((await saveTo(secondSaved.destinationId, updatedSecondProject)).status, 'saved');
    assert.equal(await fs.readFile(firstPath, 'utf8'), updatedFirstProject);
    assert.equal(await fs.readFile(secondPath, 'utf8'), updatedSecondProject);
    assert.deepEqual(suggestedNames.slice(0, 2), ['Systeme-solaire.json', 'Systeme-solaire-v2.json']);

    openChoices.push({ canceled: false, filePaths: [firstPath] });
    const openedFirst = await testWindow.webContents.executeJavaScript('window.lae.openProject()');
    assert.equal(openedFirst.status, 'opened');
    assert.equal(openedFirst.json, updatedFirstProject);
    openChoices.push({ canceled: false, filePaths: [secondPath] });
    const openedSecond = await testWindow.webContents.executeJavaScript('window.lae.openProject()');
    assert.equal(openedSecond.status, 'opened');
    assert.equal(openedSecond.json, updatedSecondProject);

    const externalContents = JSON.stringify({ version: 4, name: 'External edit', objects: [] });
    await fs.writeFile(secondPath, externalContents, 'utf8');
    const externalConflict = await saveTo(secondSaved.destinationId, updatedSecondProject);
    assert.deepEqual(externalConflict, { status: 'error', reason: 'external-change' });
    assert.equal(await fs.readFile(secondPath, 'utf8'), externalContents);

    saveChoices.push({ canceled: true });
    assert.deepEqual(await saveAs(firstProject, 'Canceled.json'), { status: 'cancelled' });
    const arbitraryPath = await testWindow.webContents.executeJavaScript(
      `window.lae.saveProject(${JSON.stringify(path.join(directory, 'arbitrary.json'))}, ${JSON.stringify(firstProject)})`,
    );
    assert.deepEqual(arbitraryPath, { status: 'destination-required' });

    saveChoices.push({ canceled: false, filePath: path.join(directory, 'missing-folder', 'failed.json') });
    assert.deepEqual(await saveAs(firstProject, 'failed.json'), {
      status: 'error',
      reason: 'destination-lost',
    });
    assert.deepEqual((await fs.readdir(directory)).sort(), [
      'Systeme-solaire-v2.json',
      'Systeme-solaire.json',
    ]);

    const clipFile = JSON.stringify({
      format: 'laeclip',
      version: 1,
      clip: {
        version: 1,
        name: 'Haricot spatial',
        width: 320,
        height: 240,
        duration: 2,
        objects: [
          {
            id: 'flame-resource',
            kind: 'image',
            name: 'Flamme intégrée',
            x: 10,
            y: 20,
            width: 32,
            height: 32,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            opacity: 1,
            color: '#ffffff',
            text: '',
            visible: true,
            locked: false,
            src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
          },
        ],
        actions: [
          {
            id: 'flame-pulse',
            target: 'flame-resource',
            kind: 'pulse',
            start: 0,
            duration: 2,
            from: [0.02],
            to: [0.08],
            ease: 'linear',
          },
        ],
      },
    });
    const clipPath = path.join(directory, 'Haricot spatial.laeclip');
    saveChoices.push({ canceled: false, filePath: clipPath });
    const clipSave = await testWindow.webContents.executeJavaScript(
      `window.lae.saveAnimatedClipAs(${JSON.stringify(clipFile)}, ${JSON.stringify('Haricot spatial.laeclip')})`,
    );
    assert.deepEqual(clipSave, { status: 'saved', fileName: 'Haricot spatial.laeclip' });
    assert.equal(suggestedNames.at(-1), 'Haricot spatial.laeclip');
    assert.deepEqual(saveDialogOptions.at(-1).filters[0].extensions, ['laeclip']);
    assert.equal(await fs.readFile(clipPath, 'utf8'), clipFile);

    openChoices.push({ canceled: false, filePaths: [clipPath] });
    const reopenedClip = await testWindow.webContents.executeJavaScript('window.lae.openAnimatedClip()');
    assert.equal(reopenedClip.status, 'opened');
    assert.equal(reopenedClip.fileName, 'Haricot spatial.laeclip');
    const reopenedClipData = JSON.parse(reopenedClip.json);
    assert.equal(
      reopenedClipData.clip.objects[0].src,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    );
    assert.equal(reopenedClipData.clip.actions[0].kind, 'pulse');
    assert.equal(reopenedClipData.clip.actions[0].target, reopenedClipData.clip.objects[0].id);

    saveChoices.push({ canceled: true });
    assert.deepEqual(
      await testWindow.webContents.executeJavaScript(
        `window.lae.saveAnimatedClipAs(${JSON.stringify(clipFile)}, ${JSON.stringify('Canceled.laeclip')})`,
      ),
      { status: 'cancelled' },
    );
    console.log(
      'Electron IPC project and animated-clip file integration passed with real IPC and filesystem; native picker selection was stubbed.',
    );
  } finally {
    if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
    dialog.showSaveDialog = originalSaveDialog;
    dialog.showOpenDialog = originalOpenDialog;
    await fs.rm(directory, { recursive: true, force: true });
    app.quit();
  }
}

async function saveAs(json, name, filePath) {
  if (filePath) saveChoices.push({ canceled: false, filePath });
  const encoded = JSON.stringify(json);
  const encodedName = JSON.stringify(name);
  return testWindow.webContents.executeJavaScript(`window.lae.saveProjectAs(${encoded}, ${encodedName})`);
}

async function saveTo(destinationId, json) {
  return testWindow.webContents.executeJavaScript(
    `window.lae.saveProject(${JSON.stringify(destinationId)}, ${JSON.stringify(json)})`,
  );
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
