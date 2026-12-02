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
      return { kind: 'file', async getFile() { return Object.assign(new Blob(entry.data || []), { lastModified: entry.lastModified || 0 }); }, async createWritable() { const parts = []; return { async write(data) { parts.push(data); }, async close() { entry.data = parts; entry.writes += 1; entry.lastModified = entry.nextModified ?? Date.now(); }, async abort() {} }; } };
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

// Reading back (2026-12-01): files dropped into the folder become Pages, outside edits update an
// unchanged Page, edits on both sides make a copy, and nothing in the folder can delete a Page.
function putFile(dir, name, text, lastModified) {
  dir.entries.set(name, { kind: 'file', data: [text], writes: 0, lastModified });
}
const scanRuntime = { id: 'oecbidblpdbkelkkdkkfmpddmgfjeejo', getURL: path => `chrome-extension://oecbidblpdbkelkkdkkfmpddmgfjeejo/${path}` };
const scanPage = async (storage, id) => (await storage.get(`atlas.page.${id}`))[`atlas.page.${id}`];

test('a new Markdown file in the folder becomes a Page, and the second scan is a no-op', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  putFile(dir, 'Claude note.md', '# Claude note\n\n## Answer\n- one\n', 1000);
  const first = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 2000 });
  assert.deepEqual(first, { added: 1, updated: 0, conflicts: 0, unchanged: 0 });
  const files = (await storage.get(Folder.FILES_KEY))[Folder.FILES_KEY];
  const id = Object.keys(files)[0];
  assert.equal(files[id], 'Claude note.md');
  const doc = await scanPage(storage, id);
  assert.equal(doc.title, 'Claude note');
  assert.deepEqual(doc.blocks.map(block => block.kind), ['heading', 'bullet']);
  const second = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 3000 });
  assert.equal(second.added + second.updated + second.conflicts, 0, 'the seen record prevents an import loop');
});

test('an Atlas-written file that is untouched is left alone', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = { ...page('aaa111', 'Notes', [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas words' }] }]), updatedAt: 900 };
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  const result = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 2000 });
  assert.equal(result.unchanged, 1);
  assert.equal(result.added + result.updated + result.conflicts, 0);
});

test('an outside edit replaces an unchanged Page but keeps its id', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = { ...page('aaa111', 'Notes', [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas words' }] }]), updatedAt: 900 };
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  putFile(dir, 'Notes.md', '# Notes\n\nedited outside\n', 2000);
  const result = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 3000 });
  assert.equal(result.updated, 1);
  const after = await scanPage(storage, 'aaa111');
  assert.equal(after.blocks.length, 1);
  assert.equal(after.blocks[0].runs[0].text, 'edited outside');
  assert.equal(after.title, 'Notes');
});

test('when the Page and file both changed, the file version becomes a conflict copy', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = { ...page('aaa111', 'Notes', [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas words' }] }]), createdAt: 800, updatedAt: 900 };
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  const Store = await import('../extension/pages/pages-store.js');
  await Store.mutate(storage, 'aaa111', current => ({ ...current, blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas edit' }] }] }));
  putFile(dir, 'Notes.md', '# Notes\n\noutside edit\n', 2000);
  const result = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 3000 });
  assert.equal(result.conflicts, 1);
  const original = await scanPage(storage, 'aaa111');
  assert.equal(original.blocks[0].runs[0].text, 'Atlas edit', 'the Page is never overwritten');
  const all = await storage.get(null);
  const copy = Object.keys(all).filter(key => key.startsWith('atlas.page.') && key !== 'atlas.page.aaa111').map(key => all[key])[0];
  assert.equal(copy.title, 'Notes (from folder)');
  assert.equal(copy.blocks[0].runs[0].text, 'outside edit');
});

test('a file deleted from the folder never deletes its Page', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const doc = { ...page('aaa111', 'Notes'), updatedAt: 900 };
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  await dir.removeEntry('Notes.md');
  const result = await Folder.scanFolder(dir, storage, { runtime: scanRuntime, now: 2000 });
  assert.equal(result.added + result.updated + result.conflicts, 0);
  assert.ok(await scanPage(storage, 'aaa111'), 'the Page is still in Atlas');
});

// 2026-12-01 audit (BLD-95..98): files Atlas did not create are never renamed, moved or rewritten
// behind the user's back, and a scan cut short never imports the same file twice.
const allPages = async storage => Object.entries(await storage.get(null)).filter(([key]) => key.startsWith('atlas.page.')).map(([, doc]) => doc);

test('a scan cut short after the Page is stored never imports the file a second time', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  putFile(dir, 'Claude note.md', '# Claude note\n\nfrom Claude\n', 1000);
  const set = storage.set.bind(storage);
  let cut = true;
  // The frame goes away while the Pages row is being added, right after the Page was stored.
  storage.set = async change => {
    if (cut && Object.keys(change).some(key => key.startsWith('atlas.rail'))) { cut = false; throw new Error('frame closed'); }
    return set(change);
  };
  await assert.rejects(Folder.scanFolder(dir, storage, { runtime: scanRuntime }));
  assert.equal((await allPages(storage)).length, 1, 'the Page and its file record were stored together');
  const again = await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
  assert.equal(again.added, 0, 'the next scan does not import it again');
  assert.equal((await allPages(storage)).length, 1);
  const rail = (await storage.get('atlas.rail'))['atlas.rail'];
  assert.match(JSON.stringify(rail), /Claude note/, 'the next scan finishes adding its Pages row');
});

test('a user file keeps its name when its Page is renamed, and Atlas never moves it to trash', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  putFile(dir, 'my notes.md', '# my notes\n\nmine\n', 1000);
  await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
  const [doc] = await allPages(storage);
  const Store = await import('../extension/pages/pages-store.js');
  const Model = await import('../extension/pages/pages-model.js');
  const renamed = await Store.mutate(storage, doc.id, current => Model.setTitle(current, 'Renamed in Atlas'));
  assert.equal(await Folder.writePage(dir, storage, renamed), 'my notes.md', 'the edit goes into the same file');
  assert.deepEqual([...dir.entries.keys()], ['my notes.md']);
  assert.match(await readText(dir, 'my notes.md'), /^# 📄 Renamed in Atlas|^# Renamed in Atlas/);

  // The Page is deleted in Atlas: its file is the user's, so it stays put, and later scans do not
  // bring the deleted Page back while the file is unchanged.
  await storage.remove(`atlas.page.${doc.id}`);
  const now = Date.now();
  await Folder.tidyDeleted(dir, storage, { now });
  assert.equal((await Folder.tidyDeleted(dir, storage, { now: now + MIN })).moved, 0);
  assert.deepEqual([...dir.entries.keys()], ['my notes.md'], 'nothing moved into Atlas trash');
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).added, 0);
  assert.equal((await allPages(storage)).length, 0);
  // Edited again outside, it is a new note and comes in.
  putFile(dir, 'my notes.md', '# my notes\n\nwritten again\n', 5000);
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).added, 1);
});

test('writing a Page never overwrites its file once the file changed outside Atlas', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const Store = await import('../extension/pages/pages-store.js');
  const doc = { ...page('aaa111', 'Notes', [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas words' }] }]), updatedAt: 900 };
  await storage.set({ 'atlas.page.aaa111': doc });
  await Folder.writePage(dir, storage, doc);
  putFile(dir, 'Notes.md', '# Notes\n\nedited in VS Code\n', 5000);
  const edited = await Store.mutate(storage, 'aaa111', current => ({ ...current, blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas edit' }] }] }));
  assert.equal(await Folder.writePage(dir, storage, edited, { runtime: scanRuntime }), 'Notes (aaa111).md');
  assert.equal(await readText(dir, 'Notes.md'), '# Notes\n\nedited in VS Code\n', 'the outside edit is still on disk');
  assert.match(await readText(dir, 'Notes (aaa111).md'), /Atlas edit/);
  const copy = (await allPages(storage)).find(entry => entry.title === 'Notes (from folder)');
  assert.equal(copy.blocks[0].runs[0].text, 'edited in VS Code');
  assert.equal((await scanPage(storage, 'aaa111')).blocks[0].runs[0].text, 'Atlas edit');
  const later = await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
  assert.equal(later.added + later.updated + later.conflicts, 0);
});

// A Page from the user's own file, edited in Atlas: the file is rewritten in place only when
// Atlas can carry it whole; otherwise it is left byte for byte and the Page gets its own file.
const editImported = async (dir, storage, fileName, text) => {
  putFile(dir, fileName, text, 1000);
  await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
  const [doc] = await allPages(storage);
  const Store = await import('../extension/pages/pages-store.js');
  const edited = await Store.mutate(storage, doc.id, current => ({ ...current, blocks: [...current.blocks, { id: 'new', kind: 'para', runs: [{ text: 'typed in Atlas' }] }] }));
  return { doc: edited, name: await Folder.writePage(dir, storage, edited, { runtime: scanRuntime }) };
};

test('a plain user file Atlas can carry whole is rewritten in place after an Atlas edit', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  assert.equal(Folder.carriesWhole('# Plain note\r\n\r\nsome words'), true, 'line endings and the last newline do not count');
  const { name } = await editImported(dir, storage, 'plain.md', '# Plain note\n\nsome words\n');
  assert.equal(name, 'plain.md');
  assert.deepEqual([...dir.entries.keys()], ['plain.md']);
  assert.equal(await readText(dir, 'plain.md'), '# Plain note\n\nsome words\n\ntyped in Atlas\n');
});

test('a user file with front matter is never rewritten: it stays byte for byte and the Page gets its own file', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const original = '---\ntags: [work]\n---\n# Weekly sync\n\n1. First\n2. Second\n   - nested\n';
  assert.equal(Folder.carriesWhole(original, 'meeting.md'), false);
  const { doc, name } = await editImported(dir, storage, 'meeting.md', original);
  // Named after the Page's title, which since BLD-108 is the heading under the front matter.
  assert.equal(name, 'Weekly sync.md');
  assert.equal(await readText(dir, 'meeting.md'), original, 'the user file is untouched');
  assert.match(await readText(dir, name), /^---\ntags: \[work\]\n---\n# Weekly sync\n/, 'the Page\'s own file carries the properties too');
  assert.match(await readText(dir, name), /typed in Atlas/);
  assert.equal((await storage.get(Folder.FILES_KEY))[Folder.FILES_KEY][doc.id], name);
  const Store = await import('../extension/pages/pages-store.js');
  const again = await Store.mutate(storage, doc.id, current => ({ ...current, blocks: [...current.blocks, { id: 'more', kind: 'para', runs: [{ text: 'and more' }] }] }));
  assert.equal(await Folder.writePage(dir, storage, again), name, 'later edits keep going to the Page\'s own file');
  assert.equal(await readText(dir, 'meeting.md'), original);
  const later = await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
  assert.equal(later.added + later.updated + later.conflicts, 0, 'the left-alone file is not imported again');
  assert.equal((await allPages(storage)).length, 1);
});

// BLD-108: front matter is kept on the Page and written back, so a note whose only extra is its
// properties stays two-way; a file keeps its own line ends and byte order mark when rewritten.
test('a user file whose only extra is front matter stays two-way, properties and all (BLD-108)', async () => {
  const storage = createFakeChrome().storage.local;
  const dir = memoryDir();
  const original = '---\ntags: [work]\naliases: [sync]\n---\n# Weekly sync\n\nfirst line\n';
  assert.equal(Folder.carriesWhole(original, 'meeting.md'), true);
  const { doc, name } = await editImported(dir, storage, 'meeting.md', original);
  assert.equal(name, 'meeting.md', 'rewritten in place, no second file');
  assert.deepEqual([...dir.entries.keys()], ['meeting.md']);
  assert.equal(await readText(dir, 'meeting.md'), `${original}\ntyped in Atlas\n`);
  assert.equal(doc.title, 'Weekly sync');
  assert.deepEqual(doc.blocks.map(block => block.kind), ['para', 'para'], 'no divider, property line or second title in the Page');
  assert.equal(doc.frontMatter, '---\ntags: [work]\naliases: [sync]\n---\n');

  // An outside edit to the properties alone merges in, and every block keeps its id.
  const ids = doc.blocks.map(block => block.id);
  putFile(dir, 'meeting.md', (await readText(dir, 'meeting.md')).replace('tags: [work]', 'tags: [work, done]'), 9000);
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).updated, 1);
  const merged = await scanPage(storage, doc.id);
  assert.equal(merged.frontMatter, '---\ntags: [work, done]\naliases: [sync]\n---\n');
  assert.deepEqual(merged.blocks.map(block => block.id), ids);
  // The next Atlas edit writes the new properties back with it.
  const Store = await import('../extension/pages/pages-store.js');
  const again = await Store.mutate(storage, doc.id, current => ({ ...current, blocks: [...current.blocks, { id: 'more', kind: 'para', runs: [{ text: 'and more' }] }] }));
  assert.equal(await Folder.writePage(dir, storage, again), 'meeting.md');
  assert.equal(await readText(dir, 'meeting.md'), '---\ntags: [work, done]\naliases: [sync]\n---\n# Weekly sync\n\nfirst line\n\ntyped in Atlas\n\nand more\n');
  assert.equal((await allPages(storage)).length, 1);
});

const rawBytes = async (dir, name) => [...new Uint8Array(await new Blob(dir.entries.get(name).data).arrayBuffer())];
const utf8 = text => [...new TextEncoder().encode(text)];

test('a user file with CRLF line ends or a byte order mark keeps them when Atlas rewrites it (BLD-108)', async () => {
  const files = [
    ['CRLF', '# Plain note\r\n\r\nsome words\r\n'],
    ['BOM', '\uFEFF# Plain note\n\nsome words\n'],
    ['BOM, CRLF and front matter', '\uFEFF---\r\ntags: [x]\r\n---\r\n# Plain note\r\n\r\nsome words\r\n']
  ];
  for (const [label, text] of files) {
    const storage = createFakeChrome().storage.local;
    const dir = memoryDir();
    const { doc, name } = await editImported(dir, storage, 'plain.md', text);
    assert.equal(name, 'plain.md', label);
    assert.equal(doc.title, 'Plain note', label);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    assert.deepEqual(await rawBytes(dir, 'plain.md'), utf8(`${text}${eol}typed in Atlas${eol}`), `${label}: same line ends and byte order mark`);
    const later = await Folder.scanFolder(dir, storage, { runtime: scanRuntime });
    assert.equal(later.added + later.updated + later.conflicts, 0, `${label}: what Atlas wrote reads back in step`);
    const Store = await import('../extension/pages/pages-store.js');
    const again = await Store.mutate(storage, doc.id, current => ({ ...current, blocks: [...current.blocks, { id: 'more', kind: 'para', runs: [{ text: 'and more' }] }] }));
    assert.equal(await Folder.writePage(dir, storage, again), 'plain.md');
    assert.deepEqual(await rawBytes(dir, 'plain.md'), utf8(`${text}${eol}typed in Atlas${eol}${eol}and more${eol}`), `${label}: kept on every later write`);
  }
});

test('a user file Atlas cannot write back in its own bytes is left byte for byte: mixed line ends, not UTF-8 (BLD-108)', async () => {
  const latin1 = new Uint8Array([...'# Caf'].map(char => char.charCodeAt(0)).concat([0xe9], [...'\n\nsome words\n'].map(char => char.charCodeAt(0))));
  const mixed = '# Plain note\r\n\r\nsome words\nmore words\r\n';
  assert.equal(Folder.carriesWhole(mixed, 'plain.md'), false, 'mixed line ends cannot be written back as they are');
  assert.equal(Folder.carriesWhole('# Old Mac\r\rwords\r', 'plain.md'), false);
  for (const [label, data] of [['mixed line ends', mixed], ['Latin-1 bytes', latin1]]) {
    const storage = createFakeChrome().storage.local;
    const dir = memoryDir();
    const before = [...new Uint8Array(await new Blob([data]).arrayBuffer())];
    const { doc, name } = await editImported(dir, storage, 'plain.md', data);
    assert.notEqual(name, 'plain.md', `${label}: the Page gets a file of its own`);
    assert.equal((await storage.get(Folder.FILES_KEY))[Folder.FILES_KEY][doc.id], name);
    assert.deepEqual(await rawBytes(dir, 'plain.md'), before, `${label}: the user file is byte for byte`);
    assert.match(await readText(dir, name), /typed in Atlas/);
  }
});

// A folder set up before file records had hashes (0.4.1 kept only { pageId: name }).
test('files mapped before records had hashes: in step stays quiet, the newer side wins otherwise', async () => {
  const Store = await import('../extension/pages/pages-store.js');
  const setup = async (fileText, lastModified, updatedAt) => {
    const storage = createFakeChrome().storage.local;
    const dir = memoryDir();
    await storage.set({ 'atlas.page.aaa111': { ...page('aaa111', 'Notes', [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas words' }] }]), updatedAt }, [Folder.FILES_KEY]: { aaa111: 'Notes.md' } });
    putFile(dir, 'Notes.md', fileText, lastModified);
    return { storage, dir };
  };
  const inStep = '# 📄 Notes\n\nAtlas words\n';

  let { storage, dir } = await setup(inStep, 1000, 5000);
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).unchanged, 1);
  assert.equal(await Folder.writePage(dir, storage, await scanPage(storage, 'aaa111')), 'Notes.md');
  assert.equal(dir.entries.get('Notes.md').writes, 0, 'a Page in step with its file is not rewritten');

  ({ storage, dir } = await setup('# Notes\n\nnewer outside\n', 9000, 5000));
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).updated, 1, 'a newer file is merged in');
  assert.equal((await scanPage(storage, 'aaa111')).blocks[0].id, 'a');
  assert.equal((await scanPage(storage, 'aaa111')).blocks[0].runs[0].text, 'newer outside');

  ({ storage, dir } = await setup('# Notes\n\nolder file\n', 1000, 5000));
  assert.equal((await Folder.scanFolder(dir, storage, { runtime: scanRuntime })).unchanged, 1);
  await Folder.writePage(dir, storage, await Store.read(storage, 'aaa111'));
  assert.equal(await readText(dir, 'Notes.md'), inStep, 'a newer Page is written over its own older file');
});
