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
  const projectDirectory = path.join(directory, 'project-files');
  await fs.mkdir(projectDirectory);
  const originalUserDataPath = app.getPath('userData');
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
    app.setPath('userData', directory);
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

    const firstPath = path.join(projectDirectory, 'Systeme-solaire.json');
    const secondPath = path.join(projectDirectory, 'Systeme-solaire-v2.json');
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
      `window.lae.saveProject(${JSON.stringify(path.join(projectDirectory, 'arbitrary.json'))}, ${JSON.stringify(firstProject)})`,
    );
    assert.deepEqual(arbitraryPath, { status: 'destination-required' });

    saveChoices.push({
      canceled: false,
      filePath: path.join(projectDirectory, 'missing-folder', 'failed.json'),
    });
    assert.deepEqual(await saveAs(firstProject, 'failed.json'), {
      status: 'error',
      reason: 'destination-lost',
    });
    assert.deepEqual((await fs.readdir(projectDirectory)).sort(), [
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
    const clipPath = path.join(projectDirectory, 'Haricot spatial.laeclip');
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
    const libraryRoot = path.join(directory, 'personal-clips');
    openChoices.push({ canceled: false, filePaths: [libraryRoot] });
    assert.equal(
      await testWindow.webContents.executeJavaScript('window.lae.clipLibraryChooseRoot()'),
      libraryRoot,
    );
    const libraryFolder = {
      id: '84c1cb20-64c1-43ea-9bb4-6121c18baf13',
      name: 'Characters',
      parentId: null,
      updatedAt: Date.now(),
    };
    await testWindow.webContents.executeJavaScript(
      `window.lae.clipLibraryCreateFolder(${JSON.stringify(libraryFolder)})`,
    );
    const libraryClip = {
      id: '0b1caa4a-fbb6-4bdb-bd14-c97473c9bad9',
      name: 'Rocket',
      folderId: libraryFolder.id,
      duration: 1,
      json: JSON.stringify({
        format: 'laeclip',
        version: 1,
        clip: {
          version: 1,
          name: 'Rocket',
          width: 1920,
          height: 1080,
          duration: 1,
          objects: [],
          actions: [],
        },
      }),
    };
    await testWindow.webContents.executeJavaScript(
      `window.lae.clipLibraryWriteClip(${JSON.stringify(libraryClip)})`,
    );
    assert.equal(
      await fs.readFile(path.join(libraryRoot, 'clips', `${libraryClip.id}.laeclip`), 'utf8'),
      libraryClip.json,
    );
    assert.equal(
      await testWindow.webContents.executeJavaScript(
        `window.lae.clipLibraryReadClip(${JSON.stringify(libraryClip.id)})`,
      ),
      libraryClip.json,
    );
    const libraryThumbnail = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
    await testWindow.webContents.executeJavaScript(
      `window.lae.clipLibraryWriteThumbnail(${JSON.stringify(libraryClip.id)}, ${JSON.stringify(libraryThumbnail)})`,
    );
    assert.equal(
      await fs.readFile(path.join(libraryRoot, 'thumbnails', `${libraryClip.id}.png`), 'utf8'),
      'png',
    );
    assert.equal(
      (await testWindow.webContents.executeJavaScript('window.lae.clipLibraryList()')).clips[0].name,
      'Rocket',
    );
    console.log(
      'Electron project, animated-clip and personal-library IPC integration passed with real filesystem writes; native picker selections were stubbed.',
    );
  } finally {
    dialog.showSaveDialog = originalSaveDialog;
    dialog.showOpenDialog = originalOpenDialog;
    app.setPath('userData', originalUserDataPath);
    await fs.rm(directory, { recursive: true, force: true });
    await new Promise((resolve) => process.stdout.write('', resolve));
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

main()
  .catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
    app.quit();
  });
