// The notes-folder writer (BLD-65) against an in-memory folder, in Node: file names follow the
// title, a rename removes the old file, a clash with another page gets the id, and each picture
// is written once.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createFakeChrome } from './atlas-sessions-fake-chrome.mjs';
import * as Folder from '../extension/pages/pages-folder.js';
import * as Images from '../extension/pages/pages-images.js';

function memoryDir(name = 'notes') {
  const entries = new Map();
  return {
    name, entries, kind: 'directory',
    async getFileHandle(file, { create } = {}) {
      if (!entries.has(file)) { if (!create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); entries.set(file, { kind: 'file', data: null, writes: 0 }); }
      const entry = entries.get(file);
      return { kind: 'file', async getFile() { return new Blob(entry.data || []); }, async createWritable() { const parts = []; return { async write(data) { parts.push(data); }, async close() { entry.data = parts; entry.writes += 1; }, async abort() {} }; } };
    },
    async getDirectoryHandle(sub, { create } = {}) {
      if (!entries.has(sub)) { if (!create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); entries.set(sub, memoryDir(sub)); }
      return entries.get(sub);
    },
    async removeEntry(file) { if (!entries.delete(file)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); }
  };
}
const page = (id, title, blocks = []) => ({ schema: 2, id, rev: 1, title, emoji: '📄', blocks });

test('a rename moves the file, and another page with the same title gets its id in the name', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  assert.equal(await Folder.writePage(dir, storage, page('aaa111', 'Notes')), 'Notes.md');
  assert.equal(await Folder.writePage(dir, storage, page('bbb222', 'Notes')), 'Notes (bbb222).md');
  assert.equal(await Folder.writePage(dir, storage, page('aaa111', 'Lecture notes')), 'Lecture notes.md');
  assert.deepEqual([...dir.entries.keys()].sort(), ['Lecture notes.md', 'Notes (bbb222).md']);
});

test('a picture used twice is written once into images/, as real bytes', async () => {
  const storage = createFakeChrome().storage.local;
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const ref = await Images.putImage(storage, src);
  const dir = memoryDir();
  const blocks = [{ id: 'i', kind: 'image', src: ref, caption: '' }, { id: 'j', kind: 'image', src: ref, caption: 'again' }];
  await Folder.writePage(dir, storage, page('p1', 'Pics', blocks));
  await Folder.writePage(dir, storage, page('p1', 'Pics', blocks));
  const images = dir.entries.get('images');
  const name = `${ref.slice(Images.REF_PREFIX.length)}.png`;
  assert.deepEqual([...images.entries.keys()], [name]);
  assert.equal(images.entries.get(name).writes, 1, 'an existing picture is not rewritten');
  const bytes = new Uint8Array(await images.entries.get(name).data[0].arrayBuffer());
  assert.deepEqual([...bytes], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test('Export as Markdown puts each picture in the one file as a data URL', async () => {
  const storage = createFakeChrome().storage.local;
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const ref = await Images.putImage(storage, src);
  let got = null;
  await Folder.exportMarkdown(storage, page('p1', 'Trip', [{ id: 'i', kind: 'image', src: ref, caption: 'map' }]), { download: (name, text) => { got = { name, text }; } });
  assert.equal(got.name, 'Trip.md');
  assert.match(got.text, /!\[map\]\(data:image\/png;base64,iVBORw0KGgo=\)/);
});

test('picking a folder writes every page, and nothing else in storage', async () => {
  const storage = createFakeChrome().storage.local;
  await storage.set({ 'atlas.page.p1': page('p1', 'One'), 'atlas.page.p2': page('p2', 'Two'), 'atlas.rail': { items: [] } });
  const dir = memoryDir();
  const count = await Folder.writeAll(dir, storage, async id => (await storage.get(`atlas.page.${id}`))[`atlas.page.${id}`]);
  assert.equal(count, 2);
  assert.deepEqual([...dir.entries.keys()].sort(), ['One.md', 'Two.md']);
});

test('a file already in the folder that Atlas did not write is never overwritten', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  dir.entries.set('Reading list.md', { kind: 'file', data: ['my own note'], writes: 0 });
  assert.equal(await Folder.writePage(dir, storage, page('ccc333', 'Reading list')), 'Reading list (ccc333).md');
  assert.deepEqual(dir.entries.get('Reading list.md').data, ['my own note']);
  assert.equal(await Folder.writePage(dir, storage, page('ccc333', 'Reading list')), 'Reading list (ccc333).md', 'the next save keeps its own file');
  assert.deepEqual(dir.entries.get('Reading list.md').data, ['my own note']);
});

// A folder that ignores letter case, as on macOS and Windows: "notes.md" opens "Notes.md".
function caseBlindDir() {
  const dir = memoryDir();
  const real = file => [...dir.entries.keys()].find(key => key.toLowerCase() === file.toLowerCase()) ?? file;
  const get = dir.getFileHandle.bind(dir);
  const remove = dir.removeEntry.bind(dir);
  dir.getFileHandle = (file, options) => get(real(file), options);
  dir.removeEntry = file => remove(real(file));
  return dir;
}

test('renaming a page by letter case only keeps its file', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = caseBlindDir();
  await Folder.writePage(dir, storage, page('ddd444', 'Notes'));
  await Folder.writePage(dir, storage, page('ddd444', 'notes'));
  assert.equal(dir.entries.size, 1, 'the one file is still there');
  assert.ok([...dir.entries.values()][0].writes >= 2);
});

// BLD-70: a deleted page's file leaves the folder for an "Atlas trash" folder inside it, after a
// minute (the rail's Undo lasts 15 seconds), and its name is free for a new page again.
const MIN = 60 * 1000;
const readText = async (dir, name) => new Blob(dir.entries.get(name).data).text();

test('a deleted page\'s file moves to Atlas trash after a minute, and its name is free again', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  await storage.set({ 'atlas.page.aaa111': page('aaa111', 'Notes') });
  await Folder.writePage(dir, storage, page('aaa111', 'Notes'));
  const written = await readText(dir, 'Notes.md');
  await storage.remove('atlas.page.aaa111');
  const now = Date.now();
  assert.equal((await Folder.tidyDeleted(dir, storage, { now })).moved, 0, 'just deleted: Undo may still bring it back');
  assert.ok(dir.entries.has('Notes.md'));
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: now + MIN })).moved, 1);
  assert.equal(dir.entries.has('Notes.md'), false);
  const trash = dir.entries.get(Folder.TRASH);
  assert.equal(await readText(trash, 'Notes.md'), written, 'the file is kept, word for word, in Atlas trash');
  assert.equal(((await storage.get(Folder.FILES_KEY))[Folder.FILES_KEY] || {}).aaa111, undefined);
  assert.equal(await Folder.writePage(dir, storage, page('bbb222', 'Notes')), 'Notes.md', 'a new page takes the freed name');
});

test('a page restored inside the minute keeps its file where it is', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = page('aaa111', 'Notes');
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  await storage.remove('atlas.page.aaa111');
  const now = Date.now();
  await Folder.tidyDeleted(dir, storage, { now });
  await storage.set({ 'atlas.page.aaa111': doc });
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: now + 2 * MIN })).moved, 0);
  await storage.remove('atlas.page.aaa111');
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: now + 2 * MIN + 1000 })).moved, 0, 'deleted again: the minute starts over');
  assert.ok(dir.entries.has('Notes.md'));
});

test('Atlas trash never overwrites an earlier file, and a file the user removed is just forgotten', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  await Folder.writePage(dir, storage, page('aaa111', 'Notes'));
  await Folder.writePage(dir, storage, page('ccc333', 'Gone'));
  const trash = await dir.getDirectoryHandle(Folder.TRASH, { create: true });
  trash.entries.set('Notes.md', { kind: 'file', data: ['older'], writes: 1 });
  await dir.removeEntry('Gone.md');
  const now = Date.now();
  await Folder.tidyDeleted(dir, storage, { now });
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: now + MIN })).moved, 1);
  assert.deepEqual(trash.entries.get('Notes.md').data, ['older']);
  assert.deepEqual([...trash.entries.keys()].sort(), ['Notes (2).md', 'Notes.md']);
  assert.deepEqual((await storage.get(Folder.FILES_KEY))[Folder.FILES_KEY], {});
});

test('a file Atlas cannot read for a moment is kept and tried again, not forgotten', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = page('aaa111', 'Notes');
  await Folder.writePage(dir, storage, doc);
  await storage.set({ [Folder.GONE_KEY]: { aaa111: 0 } });
  const get = dir.getFileHandle.bind(dir);
  let fail = true;
  dir.getFileHandle = async (...args) => {
    if (fail) throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
    return get(...args);
  };
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: MIN })).moved, 0);
  fail = false;
  await storage.set({ 'atlas.page.aaa111': doc });
  assert.equal(await Folder.writePage(dir, storage, doc), 'Notes.md', 'the restored page keeps its own file, no duplicate');
  assert.deepEqual([...dir.entries.keys()], ['Notes.md']);
});

test('a page restored while the tidy is running keeps its file', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = page('aaa111', 'Notes');
  await Folder.writePage(dir, storage, doc);
  await storage.set({ [Folder.GONE_KEY]: { aaa111: 0 } });
  const get = storage.get.bind(storage);
  let restored = false;
  storage.get = async keys => {
    const result = await get(keys);
    if (Array.isArray(keys) && keys.includes('atlas.page.aaa111') && !restored) {
      restored = true;
      await storage.set({ 'atlas.page.aaa111': doc });
    }
    return result;
  };
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: MIN })).moved, 0);
  assert.ok(dir.entries.has('Notes.md'));
  assert.equal(((await get(Folder.FILES_KEY))[Folder.FILES_KEY] || {}).aaa111, 'Notes.md');
});
