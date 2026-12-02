// Notes-folder records written by 0.4.1 (no hash, no owner) and outside edits Atlas cannot write
// back as they stand. Found by the 2026-12-01 review of the BLD-95..98 fixes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeChrome } from './atlas-sessions-fake-chrome.mjs';
import * as Folder from '../extension/pages/pages-folder.js';
import * as Store from '../extension/pages/pages-store.js';
import * as Model from '../extension/pages/pages-model.js';

let clock = 1_000_000;
function memoryDir() {
  const entries = new Map();
  return {
    name: 'notes', kind: 'directory', entries,
    async getFileHandle(file, { create } = {}) {
      if (!entries.has(file)) {
        if (!create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
        entries.set(file, { kind: 'file', data: null });
      }
      const entry = entries.get(file);
      return {
        kind: 'file',
        async getFile() { return Object.assign(new Blob(entry.data || []), { lastModified: entry.lastModified || 0 }); },
        async createWritable() {
          const parts = [];
          return { async write(d) { parts.push(d); }, async close() { entry.data = parts; entry.lastModified = (clock += 1000); }, async abort() {} };
        }
      };
    },
    async getDirectoryHandle(sub, { create } = {}) {
      if (!entries.has(sub)) { if (!create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); entries.set(sub, memoryDir()); }
      return entries.get(sub);
    },
    async removeEntry(file) { if (!entries.delete(file)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); }
  };
}
const put = (dir, name, text) => dir.entries.set(name, { kind: 'file', data: [text], lastModified: (clock += 1000) });
const read = async (dir, name) => { const e = dir.entries.get(name); return e ? new Blob(e.data).text() : null; };
const mdFiles = dir => [...dir.entries.keys()].filter(n => n.endsWith('.md')).sort();
const pages = async storage => Object.entries(await storage.get(null)).filter(([k]) => k.startsWith(Store.KEY_PREFIX)).map(([, v]) => v);
const addLine = (storage, id, text) => Store.mutate(storage, id, d => ({ ...d, blocks: [...d.blocks, Model.newBlock('para', { block: Model.makeId('block'), text })] }));
const bytes = text => new Blob([text]).size;

async function legacy(storage, dir, { id, title, text, file, fileText }) {
  const doc = Model.normalizeDoc({ schema: 2, id, rev: 3, title, emoji: '', blocks: [{ id: 'b1', kind: 'para', runs: [{ text }] }] });
  doc.updatedAt = 5000;
  doc.rev = 3;
  await storage.set({ [Store.keyOf(id)]: doc });
  put(dir, file, fileText);
  const seen = { lastModified: dir.entries.get(file).lastModified, size: bytes(fileText), time: 5000 };
  await storage.set({ [Folder.FILES_KEY]: { [id]: file }, [Folder.SEEN_KEY]: { [id]: seen } });
  return doc;
}

test('the first 0.4.2 scan never edits a Page whose 0.4.1 file is untouched', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  // 0.4.1 wrote this paragraph unescaped; 0.4.2 reads "1. " as a numbered list.
  const doc = await legacy(storage, dir, { id: 'p', title: 'Note', text: '1. Intro is a sentence', file: 'Note.md', fileText: '# Note\n\n1. Intro is a sentence\n' });
  const result = await Folder.scanFolder(dir, storage);
  assert.equal(result.updated, 0);
  assert.deepEqual((await Store.read(storage, 'p')).blocks, doc.blocks, 'the upgrade leaves the Page as it was');
  assert.equal((await pages(storage)).length, 1);
});

test('a 0.4.1 file changed outside Atlas is not overwritten by an Atlas edit made before any scan', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  await legacy(storage, dir, { id: 'p', title: 'Old', text: 'v1', file: 'Old.md', fileText: '# Old\n\nv1\n' });
  put(dir, 'Old.md', '# Old\n\nv1\n\nUSER OUTSIDE EDIT\n');
  await addLine(storage, 'p', 'atlas edit');
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  assert.match(await read(dir, 'Old.md'), /USER OUTSIDE EDIT/);
  assert.equal(mdFiles(dir).length, 2, 'the Page got a file of its own');
});

test('a file imported under 0.4.1 keeps its name when the Page is renamed', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  await legacy(storage, dir, { id: 'p', title: 'Diary', text: 'v1', file: 'my diary 2024.md', fileText: '# Diary\n\nv1\n' });
  await Folder.scanFolder(dir, storage);
  await Store.mutate(storage, 'p', d => ({ ...d, title: 'Journal' }));
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  assert.ok(dir.entries.has('my diary 2024.md'), 'the user file is never renamed away or deleted');
});

test('front matter added outside Atlas to an Atlas file survives the next Atlas edit', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = Model.normalizeDoc({ schema: 2, id: 'p', rev: 1, title: 'Plan', emoji: '', blocks: [{ id: 'b1', kind: 'para', runs: [{ text: 'hello' }] }] });
  doc.updatedAt = 1;
  await storage.set({ [Store.keyOf('p')]: doc });
  const name = await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  const outside = `---\ntags: [work]\naliases: [p]\n---\n${await read(dir, name)}\n- a\n  - nested\n`;
  put(dir, name, outside);
  await Folder.scanFolder(dir, storage);
  await addLine(storage, 'p', 'from atlas');
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  assert.equal(await read(dir, name), outside, 'the edited file is left byte for byte');
});

test('outside edits to a file a Page let go of do not pile up new Pages', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  // A nested list is what Atlas cannot carry here (front matter alone it can, since BLD-108).
  put(dir, 'Meeting.md', '---\ntags: [x]\n---\n# Meeting\n\nfirst line\n\n- a\n  - nested\n');
  for (let round = 1; round <= 3; round += 1) {
    await Folder.scanFolder(dir, storage);
    for (const page of await pages(storage)) {
      await addLine(storage, page.id, `atlas ${round}`);
      await Folder.writePage(dir, storage, await Store.read(storage, page.id));
    }
    put(dir, 'Meeting.md', `${await read(dir, 'Meeting.md')}\noutside ${round}\n`);
  }
  await Folder.scanFolder(dir, storage);
  assert.equal((await pages(storage)).length, 1);
  assert.equal(mdFiles(dir).length, 2);
  assert.match(await read(dir, 'Meeting.md'), /outside 3/);
});

// BLD-108: 0.4.1 read front matter into the Page body (a divider, a "tags:" line, the title again).
// Now that a front-matter file carries whole, that Page must still never be written over it.
test('a 0.4.1 Page read from a front-matter file is never written over that file', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const fileText = '---\ntags: [x]\n---\n# Meeting\n\nfirst line\n';
  const doc = Model.normalizeDoc({
    schema: 2, id: 'p', rev: 3, title: 'Meeting', emoji: '', blocks: [
      { id: 'd1', kind: 'divider' }, { id: 't', kind: 'para', runs: [{ text: 'tags: [x]' }] }, { id: 'd2', kind: 'divider' },
      { id: 'h', kind: 'heading', level: 1, runs: [{ text: 'Meeting' }] }, { id: 'b1', kind: 'para', runs: [{ text: 'first line' }] }
    ]
  });
  doc.updatedAt = 5000;
  await storage.set({ [Store.keyOf('p')]: doc });
  put(dir, 'Meeting.md', fileText);
  await storage.set({ [Folder.FILES_KEY]: { p: 'Meeting.md' }, [Folder.SEEN_KEY]: { p: { lastModified: dir.entries.get('Meeting.md').lastModified, size: bytes(fileText), time: 5000 } } });
  assert.equal((await Folder.scanFolder(dir, storage)).updated, 0);
  assert.deepEqual((await Store.read(storage, 'p')).blocks, doc.blocks, 'the upgrade scan leaves the Page as it was');
  await addLine(storage, 'p', 'atlas edit');
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  assert.equal(await read(dir, 'Meeting.md'), fileText, 'the front matter is never rewritten as Page text');
  assert.equal(mdFiles(dir).length, 2, 'the Page got a file of its own');
});

// BLD-108 decision: a file a Page let go of stays the user's even once Atlas could carry it whole.
// Its Page has changed since (that edit is why it let go), so taking the file back means a
// both-sides edit, which would only ever bring it in as yet another copy.
test('a let-go file edited outside so Atlas could carry it whole still stays in the file only', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  put(dir, 'Meeting.md', '# Meeting\n\nfirst line\n\n- a\n  - nested\n');
  await Folder.scanFolder(dir, storage);
  const [page] = await pages(storage);
  await addLine(storage, page.id, 'atlas edit');
  const own = await Folder.writePage(dir, storage, await Store.read(storage, page.id));
  assert.notEqual(own, 'Meeting.md');
  const ownText = await read(dir, own);
  const outside = '# Meeting\n\nfirst line\n\nrewritten outside\n';
  assert.equal(Folder.carriesWhole(outside, 'Meeting.md'), true);
  put(dir, 'Meeting.md', outside);
  const result = await Folder.scanFolder(dir, storage);
  assert.equal(result.added + result.updated + result.conflicts, 0);
  assert.equal((await pages(storage)).length, 1);
  assert.doesNotMatch(JSON.stringify(await Store.read(storage, page.id)), /rewritten outside/);
  await addLine(storage, page.id, 'atlas again');
  assert.equal(await Folder.writePage(dir, storage, await Store.read(storage, page.id)), own);
  assert.equal(await read(dir, 'Meeting.md'), outside, 'the user file is never written');
  assert.notEqual(await read(dir, own), ownText, 'Atlas edits keep going to the Page\'s own file');
});

test('a write whose record was cut off does not make a second Page', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const first = Model.normalizeDoc({ schema: 2, id: 'p', rev: 1, title: 'Note', emoji: '', blocks: [{ id: 'b1', kind: 'para', runs: [{ text: 'one' }] }] });
  first.updatedAt = 1;
  await storage.set({ [Store.keyOf('p')]: first });
  const name = await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  const before = (await storage.get(Folder.SEEN_KEY))[Folder.SEEN_KEY];
  await addLine(storage, 'p', 'two');
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  await storage.set({ [Folder.SEEN_KEY]: before });
  await Folder.writePage(dir, storage, await Store.read(storage, 'p'));
  assert.equal((await pages(storage)).length, 1);
  assert.deepEqual(mdFiles(dir), [name]);
});
