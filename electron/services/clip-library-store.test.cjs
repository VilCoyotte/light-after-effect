const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ClipLibraryStore } = require('./clip-library-store.cjs');

test('Electron clip library persists clip content, folder membership and thumbnail independently', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'lae-clip-library-'));
  try {
    const app = { getPath: () => temporary };
    const dialog = {
      showOpenDialog: async () => ({ canceled: false, filePaths: [path.join(temporary, 'chosen')] }),
    };
    const shell = { openPath: async () => '' };
    const store = new ClipLibraryStore(app, dialog, shell, {});
    const folder = {
      id: '84c1cb20-64c1-43ea-9bb4-6121c18baf13',
      name: 'Characters',
      parentId: null,
      updatedAt: Date.now(),
    };
    await store.createFolder(folder);
    const id = '0b1caa4a-fbb6-4bdb-bd14-c97473c9bad9';
    const json = JSON.stringify({
      format: 'laeclip',
      version: 1,
      clip: { version: 1, name: 'Rocket', width: 1920, height: 1080, duration: 1, objects: [], actions: [] },
    });
    await store.writeClip({ id, name: 'Rocket', folderId: folder.id, duration: 1, json });
    assert.equal(await store.readClip(id), json);
    await store.writeThumbnail(id, `data:image/png;base64,${Buffer.from('png-data').toString('base64')}`);
    assert.equal(
      await store.readThumbnail(id),
      `data:image/png;base64,${Buffer.from('png-data').toString('base64')}`,
    );
    assert.equal((await store.list()).clips[0].folderId, folder.id);
    await store.deleteFolder(folder.id);
    assert.equal((await store.list()).clips.length, 0);
    await assert.rejects(() => store.readClip(id));
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test('updating a library clip checks its revision and rolls back a failed manifest write', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'lae-clip-library-update-'));
  try {
    const store = new ClipLibraryStore({ getPath: () => temporary }, {}, {}, {});
    const id = '0b1caa4a-fbb6-4bdb-bd14-c97473c9bad9';
    const original = JSON.stringify({ format: 'laeclip', version: 1, clip: { version: 1, name: 'Rocket', width: 10, height: 10, duration: 1, objects: [], actions: [] } });
    const updated = JSON.stringify({ format: 'laeclip', version: 1, clip: { version: 1, name: 'Rocket', width: 20, height: 20, duration: 2, objects: [], actions: [] } });
    const entry = await store.writeClip({ id, name: 'Rocket', folderId: null, duration: 1, json: original });
    await store.writeThumbnail(id, `data:image/png;base64,${Buffer.from('old-thumb').toString('base64')}`);
    const save = store.save.bind(store);
    store.save = async () => { throw new Error('injected manifest failure'); };
    await assert.rejects(() => store.writeClip({ id, name: 'Rocket', folderId: null, duration: 2, json: updated, expectedUpdatedAt: entry.updatedAt, invalidateThumbnail: true }), /injected manifest failure/);
    store.save = save;
    assert.equal(await store.readClip(id), original);
    assert.ok(await store.readThumbnail(id));
    await assert.rejects(() => store.writeClip({ id, name: 'Rocket', folderId: null, duration: 2, json: updated, expectedUpdatedAt: entry.updatedAt + 1 }), /clip\.conflict/);
    const replaced = await store.writeClip({ id, name: 'Rocket', folderId: null, duration: 2, json: updated, expectedUpdatedAt: entry.updatedAt, invalidateThumbnail: true });
    assert.equal(await store.readClip(id), updated);
    assert.equal(replaced.duration, 2);
    assert.equal(await store.readThumbnail(id), null);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
