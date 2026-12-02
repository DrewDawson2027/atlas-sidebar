// Pages kept as .md files in a folder the user picked (BLD-65), in a real page. Headless Chrome
// cannot hand showDirectoryPicker a real folder (interception only aborts the picker), so the
// folder here is the browser's own private folder (navigator.storage.getDirectory()), which is
// the same FileSystemDirectoryHandle API. The restart case is played by making the handle
// answer "prompt", which is what Chrome does for a remembered folder after a restart until the
// user clicks once. Skipped when puppeteer-core or the browser is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const seedFolder = seed => seed.evaluate(async () => {
  const Folder = await import('/pages/pages-folder.js');
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('notes', { create: true });
  await Folder.rememberFolder(dir);
});
const readFile = (tab, ...parts) => tab.evaluate(async parts => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  try { return await (await (await dir.getFileHandle(parts.at(-1))).getFile()).text(); } catch { return null; }
}, parts);
const listFiles = (tab, sub) => tab.evaluate(async sub => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
  if (sub) { try { dir = await dir.getDirectoryHandle(sub); } catch { return []; } }
  const names = [];
  for await (const name of dir.keys()) names.push(name);
  return names.sort();
}, sub);
const seedPage = (seed, doc) => seed.evaluate(async doc => {
  const Model = await import('/pages/pages-model.js');
  await chrome.storage.local.set({ [`atlas.page.${doc.id}`]: { ...Model.blankPage({ id: doc.id, title: doc.title }), blocks: doc.blocks } });
}, doc);

test('editing a Page keeps its .md file in the folder current, renames move it, and pictures go to images/', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const errors = [];
  await seedFolder(seed);
  const ref = await seed.evaluate(async () => (await import('/pages/pages-images.js')).putImage(chrome.storage.local, 'data:image/png;base64,iVBORw0KGgo='));
  await seedPage(seed, { id: 'wk', title: 'Week 3', blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'hello' }] }, { id: 'img', kind: 'image', src: ref, caption: 'Diagram' }] });

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=wk`);
  await page.waitForSelector('[data-rich="a"]');
  await page.focus('[data-rich="a"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' world');
  await sleep(2500);
  const md = await readFile(seed, 'Week 3.md');
  assert.ok(md, 'the file is in the folder');
  assert.match(md, /^# 📄 Week 3\n/);
  assert.match(md, /hello world/);
  const hash = ref.slice('atlas-img:'.length);
  assert.match(md, new RegExp(`!\\[Diagram\\]\\(images/${hash}\\.png\\)`));
  assert.deepEqual(await listFiles(seed, 'images'), [`${hash}.png`]);

  await seed.evaluate(async () => {
    const Store = await import('/pages/pages-store.js');
    const Model = await import('/pages/pages-model.js');
    await Store.mutate(chrome.storage.local, 'wk', doc => Model.setTitle(doc, 'Week 3 final'));
  });
  await page.focus('[data-rich="a"]');
  await page.keyboard.type('!');
  await sleep(2500);
  assert.deepEqual(await listFiles(seed), ['Week 3 final.md', 'images'], 'the old name is gone, the new one is there');
  assert.deepEqual(errors, []);
}));

test('after a restart the folder asks once: a Reconnect bar, one click, and saving resumes', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const errors = [];
  await seedFolder(seed);
  await seedPage(seed, { id: 'rc', title: 'Reading', blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'chapter 1' }] }] });

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  // Chrome after a restart: the remembered folder answers "prompt" until the user allows it again.
  await page.evaluateOnNewDocument(() => {
    let allowed = false;
    FileSystemHandle.prototype.queryPermission = async function () { return allowed ? 'granted' : 'prompt'; };
    FileSystemHandle.prototype.requestPermission = async function () { allowed = true; return 'granted'; };
  });
  await page.goto(`${base}?id=rc`);
  await page.waitForSelector('[data-rich="a"]');
  await page.waitForSelector('[data-folder="reconnect"]');
  await page.focus('[data-rich="a"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' done');
  await sleep(2000);
  assert.equal(await readFile(seed, 'Reading.md'), null, 'nothing is written without permission');

  await page.click('[data-folder="reconnect"] button');
  await sleep(2000);
  assert.equal(await page.$('[data-folder="reconnect"]'), null, 'the bar goes away');
  assert.match(await readFile(seed, 'Reading.md') || '', /chapter 1 done/, 'the page is written as soon as access is back');
  assert.deepEqual(errors, []);
}));

test('Export as Markdown downloads one .md file of the page', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seedPage(seed, { id: 'ex', title: 'Trip plan', blocks: [{ id: 'a', kind: 'todo', done: false, runs: [{ text: 'book hotel' }] }] });
  const into = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-md-'));
  try {
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: into });
    await page.goto(`${base}?id=ex`);
    await page.waitForSelector('[data-action="page-menu"]');
    await page.click('[data-action="page-menu"]');
    const item = await page.waitForSelector('xpath/.//*[@role="menuitem" and contains(., "Export as Markdown")]');
    await item.click();
    let file = '';
    for (let tries = 0; tries < 40 && !file; tries += 1) {
      await sleep(250);
      file = fs.readdirSync(into).find(name => name.endsWith('.md')) || '';
    }
    assert.equal(file, 'Trip plan.md');
    assert.equal(fs.readFileSync(path.join(into, file), 'utf8'), '# 📄 Trip plan\n\n- [ ] book hotel\n');
  } finally {
    fs.rmSync(into, { recursive: true, force: true });
  }
}));

// BLD-70 on a real folder handle: a deleted page's file is moved, word for word, into Atlas trash.
test('a deleted page\'s file moves into Atlas trash on a real folder', { skip }, () => withExtension(async ({ seed }) => {
  await seedFolder(seed);
  const result = await seed.evaluate(async () => {
    const Folder = await import('/pages/pages-folder.js');
    const Model = await import('/pages/pages-model.js');
    const dir = await Folder.savedFolder();
    const doc = { ...Model.blankPage({ id: 'gone1', title: 'Old plan' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'keep these words' }] }] };
    await chrome.storage.local.set({ 'atlas.page.gone1': doc });
    await Folder.writePage(dir, chrome.storage.local, doc);
    await chrome.storage.local.remove('atlas.page.gone1');
    const now = Date.now();
    await Folder.tidyDeleted(dir, chrome.storage.local, { now });
    const { moved } = await Folder.tidyDeleted(dir, chrome.storage.local, { now: now + Folder.GONE_MS });
    return { moved };
  });
  assert.equal(result.moved, 1);
  assert.deepEqual(await listFiles(seed), ['Atlas trash']);
  assert.match(await readFile(seed, 'Atlas trash', 'Old plan.md'), /keep these words/);
}));

// Reading back on a real folder handle: a Markdown file dropped into the folder becomes a Page,
// and a relative images/ reference becomes a stored Page image.
test('a Markdown file dropped into the folder becomes a Page with its relative image', { skip }, () => withExtension(async ({ seed }) => {
  await seedFolder(seed);
  const result = await seed.evaluate(async () => {
    const Folder = await import('/pages/pages-folder.js');
    const dir = await Folder.savedFolder();
    const write = async (place, name, data) => {
      const file = await place.getFileHandle(name, { create: true });
      const out = await file.createWritable();
      await out.write(data);
      await out.close();
    };
    const images = await dir.getDirectoryHandle('images', { create: true });
    // The smallest valid PNG header bytes are enough here: Atlas stores bytes, it does not judge the picture.
    await write(images, 'tiny.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await write(dir, 'Dropped.md', '# Dropped note\n\n## From Claude\n- saved here\n\n![tiny](images/tiny.png)\n');
    const first = await Folder.scanFolder(dir, chrome.storage.local);
    const second = await Folder.scanFolder(dir, chrome.storage.local);
    const all = await chrome.storage.local.get(null);
    const docs = Object.keys(all).filter(key => key.startsWith('atlas.page.')).map(key => all[key]);
    const doc = docs.find(entry => entry.title === 'Dropped note');
    return { first, second, doc };
  });
  assert.equal(result.first.added, 1);
  assert.equal(result.second.added + result.second.updated + result.second.conflicts, 0, 'the second scan is a no-op');
  assert.ok(result.doc, 'the dropped file became a Page');
  assert.deepEqual(result.doc.blocks.map(block => block.kind), ['heading', 'bullet', 'image']);
  assert.match(result.doc.blocks[2].src, /^atlas-img:[0-9a-f]{32}$/);
}));

// Loop prevention with the real writer active: scan imports/updates, the open Page's autosave
// writes the file back, and later scans must treat that writeback as Atlas's own, never as a new
// outside edit or another conflict.
test('scan writeback cannot loop: new, outside edit, and both-changed conflict settle', { skip, timeout: 30_000 }, () => withExtension(async ({ browser, base, seed }) => {
  await seedFolder(seed);
  const writeNote = (name, text) => seed.evaluate(async ({ name, text }) => {
    const Folder = await import('/pages/pages-folder.js');
    const dir = await Folder.savedFolder();
    const file = await dir.getFileHandle(name, { create: true });
    const out = await file.createWritable();
    await out.write(text);
    await out.close();
  }, { name, text });
  const scan = () => seed.evaluate(async () => {
    const Folder = await import('/pages/pages-folder.js');
    return Folder.scanFolder(await Folder.savedFolder(), chrome.storage.local);
  });
  const state = () => seed.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return {
      docs: Object.keys(all).filter(key => key.startsWith('atlas.page.')).map(key => all[key]),
      files: all['atlas.pageFiles'] || {},
      seen: all['atlas.pageFilesSeen'] || {}
    };
  });
  const quiet = result => result && result.added === 0 && result.updated === 0 && result.conflicts === 0;
  const seenChange = async (id, before, ms = 7000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
      const now = (await state()).seen[id];
      if (now && (now.lastModified !== before.lastModified || now.size !== before.size || now.time !== before.time)) return now;
    }
    return (await state()).seen[id];
  };

  // (a) A dropped file becomes a Page; opening that Page turns its normal writer on.
  await writeNote('Loop note.md', '# Loop note\n\nfirst imported words\n');
  const first = await scan();
  assert.equal(first.added, 1);
  let now = await state();
  const id = Object.keys(now.files)[0];
  const importedSeen = now.seen[id];
  const page = await browser.newPage();
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-rich]');
  // BLD-95: this used to assert that the open page wrote the imported file back. Opening a Page
  // is not an edit, so the user's own file must stay exactly as they wrote it.
  const writtenSeen = await seenChange(id, importedSeen, 2500);
  assert.deepEqual(writtenSeen, importedSeen, 'opening the imported page writes nothing back');
  assert.equal(await readFile(seed, 'Loop note.md'), '# Loop note\n\nfirst imported words\n');
  assert.ok(quiet(await scan()), 'first scan after writeback is quiet');
  assert.ok(quiet(await scan()), 'second scan after writeback is quiet');
  now = await state();
  assert.equal(now.docs.length, 1, 'writeback did not add pages');
  assert.equal(now.docs.some(doc => doc.title.includes('(from folder)')), false);

  // (b) An outside edit with the Page unchanged updates the Page; its writeback is also quiet.
  await writeNote('Loop note.md', '# Loop note\n\noutside revision\n');
  const outside = await scan();
  assert.equal(outside.updated, 1);
  now = await state();
  assert.equal(now.docs[0].blocks.map(block => block.runs?.map(run => run.text).join('')).join('\n'), 'outside revision');
  const updatedSeen = now.seen[id];
  await seenChange(id, updatedSeen);
  assert.ok(quiet(await scan()), 'first scan after update writeback is quiet');
  assert.ok(quiet(await scan()), 'second scan after update writeback is quiet');
  now = await state();
  assert.equal(now.docs.length, 1);

  // (c) Both sides change: exactly one copy is made, and later scans do not make another.
  await seed.evaluate(async id => {
    const Store = await import('/pages/pages-store.js');
    await Store.mutate(chrome.storage.local, id, doc => ({ ...doc, blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'Atlas revision' }] }] }));
  }, id);
  // The writer debounces for most of a second; this outside write and scan land inside that window.
  await writeNote('Loop note.md', '# Loop note\n\noutside conflicting revision\n');
  const conflict = await scan();
  assert.equal(conflict.conflicts, 1);
  await sleep(1800);
  assert.ok(quiet(await scan()), 'first scan after conflict writeback is quiet');
  assert.ok(quiet(await scan()), 'second scan after conflict writeback is quiet');
  now = await state();
  const copies = now.docs.filter(doc => doc.title === 'Loop note (from folder)');
  assert.equal(copies.length, 1, 'exactly one conflict copy');
  assert.equal(now.docs.length, 2, 'no repeated conflict copies');
}));
