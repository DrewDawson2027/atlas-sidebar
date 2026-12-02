// The two-way notes folder never harms a student's own files or strips their notes (BLD-95..98),
// in headless Chrome for Testing with the real extension. Folders are the browser's private
// folder (navigator.storage.getDirectory()), the same FileSystemDirectoryHandle API a picked
// folder has; the settings page's folder picker is stubbed to hand one of them back.
// Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const FILES = 'atlas.pageFiles';
const SEEN = 'atlas.pageFilesSeen';

// Each helper opens the named private folder itself: functions run in the extension page, where
// its security policy rules out building code from strings.
const writeFile = (tab, folder, name, text) => tab.evaluate(async (folder, name, text) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  const out = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await out.write(text);
  await out.close();
}, folder, name, text);
const readFile = (tab, folder, name) => tab.evaluate(async (folder, name) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  try { return await (await (await dir.getFileHandle(name)).getFile()).text(); } catch { return null; }
}, folder, name);
const listFiles = (tab, folder) => tab.evaluate(async folder => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  const names = [];
  for await (const name of dir.keys()) names.push(name);
  return names.sort();
}, folder);
const useFolder = (tab, folder) => tab.evaluate(async folder => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  const Folder = await import('/pages/pages-folder.js');
  await Folder.rememberFolder(dir);
}, folder);
const scan = (tab, folder) => tab.evaluate(async folder => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  const Folder = await import('/pages/pages-folder.js');
  return Folder.scanFolder(dir, chrome.storage.local);
}, folder);
const pages = tab => tab.evaluate(async () => {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter(key => key.startsWith('atlas.page.')).map(key => all[key]);
});
const records = tab => tab.evaluate(async keys => chrome.storage.local.get(keys), [FILES, SEEN, 'atlas.pageFilesGone', 'atlas.pageFilesIgnored']);
const text = doc => doc.blocks.map(block => (block.runs || []).map(run => run.text).join('')).join('\n');
const quiet = result => result.added === 0 && result.updated === 0 && result.conflicts === 0;
// No folder scan starts on its own while a test drives one by hand.
const holdScans = tab => tab.evaluate(() => chrome.storage.local.set({ 'atlas.pageFilesScan': Date.now() + 1e9 }));
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await check();
    if (value) return value;
  }
  return check();
}

const USER_NOTE = '---\ntags: [work]\n---\n# Weekly sync\n\n1. First\n2. Second\n   - nested\n\n```js\nconst a = 1;\n```\n';
const LONG = 'Quarterly planning notes for the platform team offsite in Lisbon, part two.md';

test('BLD-95: opening Pages imported from the folder leaves the user\'s files byte for byte, and an edit keeps the long name', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, base, seed }) => {
  await useFolder(seed, 'notes');
  await holdScans(seed);
  await writeFile(seed, 'notes', 'meeting.md', USER_NOTE);
  // Plain Markdown Atlas can carry whole, so an Atlas edit may write it back (in place).
  await writeFile(seed, 'notes', LONG, '# Lisbon offsite\n\nplain body\n');
  assert.equal((await scan(seed, 'notes')).added, 2);
  const { [FILES]: files } = await records(seed);
  const errors = [];
  for (const id of Object.keys(files)) {
    const tab = await browser.newPage();
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${base}?id=${id}`);
    await tab.waitForSelector('[data-rich]');
  }
  await sleep(2500);
  assert.deepEqual(await listFiles(seed, 'notes'), [LONG, 'meeting.md'].sort(), 'no file renamed, deleted or added');
  assert.equal(await readFile(seed, 'notes', 'meeting.md'), USER_NOTE, 'front matter, numbered and nested lists and the code fence are untouched');
  assert.equal(await readFile(seed, 'notes', LONG), '# Lisbon offsite\n\nplain body\n');

  // Editing the long-named Page in Atlas may rewrite that file (it still holds what Atlas saw and
  // Atlas carries it whole), but under its own name: never shortened, the original never removed.
  const longId = Object.keys(files).find(id => files[id] === LONG);
  const tab = await browser.newPage();
  await tab.goto(`${base}?id=${longId}`);
  await tab.waitForSelector('[data-rich]');
  await tab.click('[data-rich]');
  await tab.keyboard.press('End');
  await tab.keyboard.type(' and more');
  const written = await until(async () => /plain body and more/.test(await readFile(seed, 'notes', LONG) || ''));
  assert.ok(written, 'the edit went into the file under its long name');
  assert.deepEqual(await listFiles(seed, 'notes'), [LONG, 'meeting.md'].sort());
  assert.equal(await readFile(seed, 'notes', 'meeting.md'), USER_NOTE);
  assert.deepEqual(errors, []);
}));

test('a user file with front matter is left byte for byte when its Page is edited in Atlas; the Page gets its own file', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, base, seed }) => {
  await useFolder(seed, 'notes');
  await holdScans(seed);
  await writeFile(seed, 'notes', 'meeting.md', USER_NOTE);
  assert.equal((await scan(seed, 'notes')).added, 1);
  const [id] = Object.keys((await records(seed))[FILES]);
  // Named after the Page's title, the heading under the front matter (BLD-108).
  const own = 'Weekly sync.md';
  const errors = [];
  const tab = await browser.newPage();
  tab.on('pageerror', error => errors.push(error.message));
  await tab.goto(`${base}?id=${id}`);
  await tab.waitForSelector('[data-rich]');
  const last = (await tab.$$('[data-rich]')).at(-1);
  await last.click();
  await tab.keyboard.press('End');
  await tab.keyboard.type(' typed in Atlas');
  assert.ok(await until(async () => /typed in Atlas/.test(await readFile(seed, 'notes', own) || '')), 'the edit goes into the Page\'s own new file');
  assert.equal(await readFile(seed, 'notes', 'meeting.md'), USER_NOTE, 'front matter, lists and the code fence are byte for byte');
  await tab.keyboard.type(' again');
  assert.ok(await until(async () => /typed in Atlas again/.test(await readFile(seed, 'notes', own) || '')));
  assert.deepEqual(await listFiles(seed, 'notes'), [own, 'meeting.md'].sort());
  assert.equal(await readFile(seed, 'notes', 'meeting.md'), USER_NOTE);
  assert.ok(quiet(await scan(seed, 'notes')), 'the left-alone file is not imported again');
  assert.equal((await pages(seed)).length, 1);
  assert.deepEqual(errors, []);
}));

// BLD-108: properties, Windows line ends and a byte order mark all survive an Atlas edit written
// back in place, on the real File System Access API (whose File.text() drops the mark).
const readBytes = (tab, folder, name) => tab.evaluate(async (folder, name) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
  // While Chrome swaps a saved file in, a read of it can fail for a moment; until() asks again.
  try { return [...new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer())]; } catch { return null; }
}, folder, name);
const utf8 = value => [...new TextEncoder().encode(value)];

test('BLD-108: a note with front matter, CRLF line ends and a byte order mark is edited in place and keeps all three', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, base, seed }) => {
  const note = '\uFEFF---\r\ntags: [work]\r\n---\r\n# Plain note\r\n\r\nsome words\r\n';
  await useFolder(seed, 'notes');
  await holdScans(seed);
  await writeFile(seed, 'notes', 'plain.md', note);
  assert.deepEqual((await readBytes(seed, 'notes', 'plain.md')).slice(0, 3), [0xef, 0xbb, 0xbf]);
  assert.equal((await scan(seed, 'notes')).added, 1);
  const [doc] = await pages(seed);
  assert.equal(doc.title, 'Plain note');
  assert.equal(text(doc), 'some words', 'the properties are not in the Page body');
  assert.equal(doc.frontMatter, '---\ntags: [work]\n---\n');
  const errors = [];
  const tab = await browser.newPage();
  tab.on('pageerror', error => errors.push(error.message));
  await tab.goto(`${base}?id=${doc.id}`);
  await tab.waitForSelector('[data-rich]');
  await (await tab.$$('[data-rich]')).at(-1).click();
  await tab.keyboard.press('End');
  await tab.keyboard.type(' typed in Atlas');
  const want = utf8('\uFEFF---\r\ntags: [work]\r\n---\r\n# Plain note\r\n\r\nsome words typed in Atlas\r\n');
  assert.ok(await until(async () => JSON.stringify(await readBytes(seed, 'notes', 'plain.md')) === JSON.stringify(want)), 'rewritten in place with its properties, CRLF and byte order mark');
  assert.deepEqual(await listFiles(seed, 'notes'), ['plain.md'], 'no second file');
  assert.ok(quiet(await scan(seed, 'notes')), 'what Atlas wrote reads back in step');
  assert.equal((await pages(seed)).length, 1);
  assert.deepEqual(errors, []);
}));

test('BLD-96: Change folder and Stop saving start the new folder clean, so a same-named user file is never overwritten or read into the old Page', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, seed }) => {
  await holdScans(seed);
  const pageId = await seed.evaluate(async () => {
    const Store = await import('/pages/pages-store.js');
    const made = await Store.createPage(chrome.runtime, chrome.storage.local, 'blank', { title: 'Notes' });
    await Store.mutate(chrome.storage.local, made.doc.id, doc => ({ ...doc, blocks: [{ id: 'b1', kind: 'para', runs: [{ text: 'ATLAS PAGE TEXT' }] }] }));
    return made.doc.id;
  });
  const settings = await browser.newPage();
  await settings.evaluateOnNewDocument(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(window.pick || 'A', { create: true });
  });
  await settings.goto(new URL('../projects/settings.html', seed.url()).href);
  const pick = async folder => { await settings.evaluate(folder => { window.pick = folder; }, folder); await settings.click('#folder-pick'); };

  await pick('A');
  assert.ok(await until(async () => (await readFile(seed, 'A', 'Notes.md'))?.includes('ATLAS PAGE TEXT')), 'folder A gets the Page');

  // Folder B already has the student's own Notes.md.
  await writeFile(seed, 'B', 'Notes.md', '# Notes\n\nUSER OWN FILE IN NEW FOLDER\n');
  await pick('B');
  const suffixed = `Notes (${pageId.slice(0, 6)}).md`;
  assert.ok(await until(async () => (await listFiles(seed, 'B')).includes(suffixed)), 'the Page gets its own file beside it');
  assert.equal(await readFile(seed, 'B', 'Notes.md'), '# Notes\n\nUSER OWN FILE IN NEW FOLDER\n', 'writeAll never overwrote the user file');
  const result = await scan(seed, 'B');
  assert.equal(result.added, 1, 'the user file comes in as a Page of its own');
  assert.equal(result.updated + result.conflicts, 0);
  let all = await pages(seed);
  assert.equal(text(all.find(doc => doc.id === pageId)), 'ATLAS PAGE TEXT', 'the Atlas Page was not replaced by the file');
  assert.ok(all.some(doc => doc.id !== pageId && text(doc).includes('USER OWN FILE IN NEW FOLDER')));
  assert.ok(quiet(await scan(seed, 'B')));

  // The other order: the new folder is scanned before any Page is written into it.
  await writeFile(seed, 'C', 'Notes.md', '# Notes\n\nUSER FILE IN FOLDER C\n');
  await seed.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('C', { create: true });
    const Folder = await import('/pages/pages-folder.js');
    await Folder.pickFolder({ showDirectoryPicker: async () => dir });
  });
  const first = await scan(seed, 'C');
  assert.equal(first.updated + first.conflicts, 0, 'no old record matches a file in the new folder');
  all = await pages(seed);
  assert.equal(text(all.find(doc => doc.id === pageId)), 'ATLAS PAGE TEXT');
  assert.equal(await readFile(seed, 'C', 'Notes.md'), '# Notes\n\nUSER FILE IN FOLDER C\n');

  // Stop saving forgets every file record.
  await settings.evaluate(() => { window.pick = 'C'; });
  await settings.reload();
  await settings.waitForSelector('#folder-stop:not([hidden])');
  await settings.click('#folder-stop');
  assert.ok(await until(async () => Object.keys(await records(seed)).length === 0), 'file map, seen and gone records are cleared');

  // Picking that same folder again takes each Page's existing file back: no second copies.
  const pagesBefore = (await pages(seed)).length;
  await seed.evaluate(() => chrome.storage.local.remove('atlas.pageFilesScan'));
  await holdScans(seed);
  await pick('C');
  await until(async () => Object.keys((await records(seed))[FILES] || {}).length >= pagesBefore);
  await sleep(500);
  const filesInC = await listFiles(seed, 'C');
  assert.ok(quiet(await scan(seed, 'C')), 'nothing is imported a second time');
  assert.equal((await pages(seed)).length, pagesBefore);
  assert.deepEqual(await listFiles(seed, 'C'), filesInC);
  assert.equal(filesInC.filter(name => name.endsWith('.md')).length, pagesBefore, 'one file per Page, no duplicates');
}));

test('BLD-97: typing in Atlas after an outside edit, before any scan, keeps the outside edit in the file and brings it in', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, base, seed }) => {
  await useFolder(seed, 'notes');
  await holdScans(seed);
  await seed.evaluate(async () => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ 'atlas.page.w': { ...Model.blankPage({ id: 'w', title: 'Essay' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'Intro' }] }] } });
  });
  const tab = await browser.newPage();
  await tab.goto(`${base}?id=w`);
  await tab.waitForSelector('[data-rich="a"]');
  await tab.click('[data-rich="a"]');
  await tab.keyboard.press('End');
  await tab.keyboard.type(' one');
  assert.ok(await until(async () => /Intro one/.test(await readFile(seed, 'notes', 'Essay.md') || '')));
  await sleep(300);

  const outside = '# 📄 Essay\n\nIntro one\n\nParagraph written in VS Code\n';
  await writeFile(seed, 'notes', 'Essay.md', outside);
  await tab.keyboard.type(' two');
  assert.ok(await until(async () => (await listFiles(seed, 'notes')).includes('Essay (w).md')), 'the Atlas Page is written to a file of its own');
  assert.equal(await readFile(seed, 'notes', 'Essay.md'), outside, 'the outside edit is still in the file');
  assert.match(await readFile(seed, 'notes', 'Essay (w).md'), /Intro one two/);
  const all = await pages(seed);
  assert.equal(text(all.find(doc => doc.id === 'w')), 'Intro one two', 'the Atlas Page keeps the typing');
  const copy = all.find(doc => doc.title === 'Essay (from folder)');
  assert.ok(copy, 'the outside version is in Atlas');
  assert.match(text(copy), /Paragraph written in VS Code/);
  assert.ok(quiet(await scan(seed, 'notes')), 'a later scan has nothing more to do');
  assert.equal((await pages(seed)).length, 2);
}));

test('BLD-98: an outside edit merges block by block; same bytes are a no-op; a title edit sticks; an unsafe edit becomes a copy', { skip, timeout: 60_000 }, () => withExtension(async ({ browser, base, seed }) => {
  await useFolder(seed, 'notes');
  await holdScans(seed);
  const id = await seed.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
    const Store = await import('/pages/pages-store.js');
    const Folder = await import('/pages/pages-folder.js');
    const storage = chrome.storage.local;
    const made = await Store.createPage(chrome.runtime, storage, 'blank', { title: 'Week 3' });
    const doc = await Store.mutate(storage, made.doc.id, current => ({ ...current, blocks: [
      { id: 'h1', kind: 'heading', level: 2, runs: [{ text: 'Plan' }] },
      { id: 'p1', kind: 'para', runs: [{ text: 'Important', u: true, hl: true }, { text: ' term with a tpyo here' }] },
      { id: 't1', kind: 'table', title: 'Sources', collapsed: false, columns: [
        { id: 'c-title', name: 'Title', type: 'text' },
        { id: 'c-status', name: 'Status', type: 'status', options: [{ id: 'o-r', name: 'Reading', color: 'blue' }, { id: 'o-d', name: 'Done', color: 'green' }] },
        { id: 'c-year', name: 'Year', type: 'number' },
        { id: 'c-due', name: 'Due date', type: 'date', hidden: true }
      ], rows: [
        { id: 'r1', cells: { 'c-title': 'Chapter 1', 'c-status': 'o-r', 'c-year': 2020, 'c-due': '2026-12-15' } },
        { id: 'r2', cells: { 'c-title': 'Chapter 2', 'c-status': 'o-d', 'c-due': '2026-12-20' } }
      ], views: [{ id: 'v1', name: 'All' }, { id: 'v2', name: 'By status', group: 'c-status' }], view: 'v1' },
      { id: 'l1', kind: 'list', title: 'Weekly review', collapsed: false, items: [{ id: 'i1', text: 'Read one source', done: false }, { id: 'i2', text: 'Add notes', done: false }] },
      { id: 'x1', kind: 'text', title: 'Notes', collapsed: false, text: 'free text' }
    ] }));
    await Folder.writePage(dir, storage, doc);
    return doc.id;
  });
  const read = () => seed.evaluate(async id => (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`], id);
  const before = await read();
  const md = await readFile(seed, 'notes', 'Week 3.md');
  assert.match(md, /\| Chapter 2 \| Done \|  \|/);

  // (a) A typo fix, a status change, a ticked item and a new line, all from another app.
  await sleep(50);
  const edited = `${md.replace('tpyo', 'typo').replace('| Chapter 2 | Done |', '| Chapter 2 | Reading |').replace('- [ ] Read one source', '- [x] Read one source')}\nAdded in Obsidian\n`;
  await writeFile(seed, 'notes', 'Week 3.md', edited);
  const merged = await scan(seed, 'notes');
  assert.deepEqual([merged.updated, merged.conflicts, merged.added], [1, 0, 0]);
  const after = await read();
  assert.deepEqual(after.blocks.slice(0, 5).map(block => block.id), ['h1', 'p1', 't1', 'l1', 'x1'], 'every block keeps its id');
  assert.equal(after.blocks.length, 6);
  assert.equal(text({ blocks: [after.blocks[5]] }), 'Added in Obsidian');
  assert.deepEqual(after.blocks[1].runs[0], { text: 'Important', u: true, hl: true }, 'underline and highlight stay on unchanged words');
  assert.equal(text({ blocks: [after.blocks[1]] }), 'Important term with a typo here');
  const table = after.blocks[2];
  assert.deepEqual(table.columns, before.blocks[2].columns, 'column types, options and the hidden column stay');
  assert.deepEqual(table.views, before.blocks[2].views, 'both views stay');
  assert.deepEqual(table.rows[0], before.blocks[2].rows[0], 'an untouched row is kept whole');
  assert.deepEqual(table.rows[1], { id: 'r2', cells: { 'c-title': 'Chapter 2', 'c-status': 'o-r', 'c-due': '2026-12-20' } }, 'the edited row keeps its id and hidden date');
  assert.deepEqual(after.blocks[3].items, [{ id: 'i1', text: 'Read one source', done: true }, { id: 'i2', text: 'Add notes', done: false }]);
  assert.equal(after.blocks[4].text, 'free text');
  assert.equal(await readFile(seed, 'notes', 'Week 3.md'), edited, 'the scan wrote nothing');

  // (b) The same bytes saved again (a new timestamp) change nothing.
  await sleep(50);
  await writeFile(seed, 'notes', 'Week 3.md', edited);
  const again = await scan(seed, 'notes');
  assert.ok(quiet(again));
  assert.equal((await read()).rev, after.rev, 'the Page was not rebuilt');

  // (c) A title renamed in the file sticks, in the Page, its Pages row and on open.
  await sleep(50);
  await writeFile(seed, 'notes', 'Week 3.md', edited.replace(/^# Week 3$/m, '# Week 3 revised'));
  assert.equal((await scan(seed, 'notes')).updated, 1);
  assert.equal((await read()).title, 'Week 3 revised');
  const row = await seed.evaluate(async id => {
    const Store = await import('/pages/pages-store.js');
    return (await Store.findRailItem(chrome.storage.local, Store.pageUrl(chrome.runtime, id)))?.title;
  }, id);
  assert.equal(row, 'Week 3 revised');
  const tab = await browser.newPage();
  await tab.goto(`${base}?id=${id}`);
  await tab.waitForSelector('[data-rich]');
  await sleep(1500);
  assert.equal((await read()).title, 'Week 3 revised', 'opening the Page does not rename it back');
  await tab.close();

  // (d) Renaming a column of a table with a hidden column cannot be merged safely: the file comes
  // in as a copy, and the Page and the file are both left as they are.
  const kept = await read();
  await sleep(50);
  const unsafe = (await readFile(seed, 'notes', 'Week 3.md')).replace('| Title | Status | Year |', '| Name | Status | Year |');
  await writeFile(seed, 'notes', 'Week 3.md', unsafe);
  const copied = await scan(seed, 'notes');
  assert.deepEqual([copied.updated, copied.conflicts], [0, 1]);
  assert.deepEqual(await read(), kept, 'the original Page is untouched');
  const copy = (await pages(seed)).find(doc => doc.title === 'Week 3 revised (from folder)');
  assert.ok(copy, 'the outside version is a copy');
  assert.equal(await readFile(seed, 'notes', 'Week 3.md'), unsafe);
  assert.ok(quiet(await scan(seed, 'notes')));
}));
