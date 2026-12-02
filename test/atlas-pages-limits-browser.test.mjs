// BLD-101: big pastes and imports are never cut silently. A Page holds up to Model.LIMITS.blocks
// blocks (5,000): a paste or import under that keeps everything, plain text too long for one line
// becomes paragraphs instead of being cut at the line limit, and anything past the Page limit is
// left out with a toast (paste) or a marked result row (Import) saying how much was kept.
// Skipped when puppeteer-core or the browser is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const seedBlank = (seed, id) => seed.evaluate(async id => {
  const Model = await import('/pages/pages-model.js');
  await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, emoji: '' }), blocks: [Model.newBlock('para', { block: 'b1' })] } });
}, id);
const stored = (seed, id) => seed.evaluate(async id => (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`], id);
const textOf = block => (block.runs || []).map(run => run.text).join('');
const paste = (page, plain) => page.evaluate(plain => {
  const line = document.querySelector('[data-rich="b1"]');
  line.focus();
  const data = new DataTransfer();
  data.setData('text/plain', plain);
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
  if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: data });
  line.dispatchEvent(event);
}, plain);
const toastText = page => page.$eval('#toast', node => (node.hidden ? '' : node.textContent));

test('a big paste keeps everything up to the Page limit and says how much it kept', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const open = async id => {
    await seedBlank(seed, id);
    await page.goto(`${base}?id=${id}`);
    await page.waitForSelector('[data-rich="b1"]');
  };

  // 2,000 Markdown bullets: the old limit kept 500. Now all of them, and no warning.
  await open('md2k');
  await paste(page, Array.from({ length: 2000 }, (_, i) => `- Item number ${i + 1}`).join('\n'));
  const md2k = await until(async () => { const doc = await stored(seed, 'md2k'); return doc?.blocks.length === 2000 && doc; });
  assert.ok(md2k, `all 2,000 lines are kept: ${(await stored(seed, 'md2k'))?.blocks.length}`);
  assert.equal(textOf(md2k.blocks.at(-1)), 'Item number 2000');
  assert.equal(await toastText(page), '', 'nothing was left out, so no warning');

  // 6,000 Markdown bullets: 5,000 kept, and the toast says so.
  await open('md6k');
  await paste(page, Array.from({ length: 6000 }, (_, i) => `- Item number ${i + 1}`).join('\n'));
  const md6k = await until(async () => { const doc = await stored(seed, 'md6k'); return doc?.blocks.length === 5000 && doc; });
  assert.ok(md6k, `the Page fills to its limit: ${(await stored(seed, 'md6k'))?.blocks.length}`);
  assert.equal(textOf(md6k.blocks.at(-1)), 'Item number 5000');
  assert.equal(await toastText(page), 'Pasted the first 5,000 of 6,000 lines. A Page holds up to 5,000 blocks, so the rest was left out.');

  // A full Page takes nothing more and says so instead of pasting into the line.
  await page.focus(`[data-rich="${md6k.blocks.at(-1).id}"]`);
  await page.evaluate(id => {
    const line = document.querySelector(`[data-rich="${id}"]`);
    const data = new DataTransfer();
    data.setData('text/plain', '- one more\n- and another');
    line.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, md6k.blocks.at(-1).id);
  assert.match(await until(async () => /This Page is full/.test(await toastText(page)) && toastText(page)), /This Page is full: it holds up to 5,000 blocks, so nothing was pasted/);
  await sleep(600);
  assert.equal((await stored(seed, 'md6k')).blocks.length, 5000);

  // 120,892 characters of plain text (a transcript with no Markdown): the old line limit kept
  // 20,000. Now it becomes paragraphs and every character is kept.
  await open('plain');
  const lines = Array.from({ length: 2400 }, (_, i) => `Line ${i + 1} the transcript goes on for a while here`);
  const transcript = lines.join('\n');
  assert.ok(transcript.length > 100_000);
  await paste(page, transcript);
  const plain = await until(async () => {
    const doc = await stored(seed, 'plain');
    return doc && doc.blocks.map(textOf).join('\n') === transcript && doc;
  });
  assert.ok(plain, `every character is kept: ${(await stored(seed, 'plain'))?.blocks.map(textOf).join('\n').length} of ${transcript.length}`);
  assert.ok(plain.blocks.length > 1, 'split into paragraphs');
  assert.ok(plain.blocks.every(block => textOf(block).length <= 20_000), 'each within one line\'s limit');
  assert.equal(await toastText(page), '', 'nothing was left out, so no warning');

  // A short multi-line plain paste still goes into the line at the caret, as before.
  await open('short');
  await paste(page, 'first line\nsecond line');
  assert.equal(await until(async () => textOf((await stored(seed, 'short'))?.blocks[0] || {}) === 'first line\nsecond line' && 'ok'), 'ok');
  assert.equal((await stored(seed, 'short')).blocks.length, 1);
  assert.deepEqual(errors, []);
}));

test('Import keeps long notes whole up to the Page limit and marks the ones it shortened', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-import-limits-'));
  const long = path.join(dir, 'Lecture log.md');
  const huge = path.join(dir, 'Whole semester.md');
  fs.writeFileSync(long, Array.from({ length: 3000 }, (_, i) => `- Note ${i + 1}`).join('\n') + '\n');
  fs.writeFileSync(huge, Array.from({ length: 6000 }, (_, i) => `- Note ${i + 1}`).join('\n') + '\n');
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(base.replace(/page\.html.*$/, 'import.html'));
    await page.waitForSelector('#note-files');
    await (await page.$('#note-files')).uploadFile(long, huge);
    const status = await until(async () => { const text = await page.$eval('#import-status', node => node.textContent); return /Imported/.test(text) && text; }, 60_000);
    assert.equal(status, 'Imported 2 notes; 1 too long to keep whole, marked below.');

    const docs = await seed.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('atlas.page.')).map(([, doc]) => doc));
    assert.equal(docs.find(doc => doc.title === 'Lecture log')?.blocks.length, 3000, 'a 3,000-line note comes in whole (it used to stop at 500)');
    assert.equal(docs.find(doc => doc.title === 'Whole semester')?.blocks.length, 5000);

    const rows = await page.$$eval('#imported .result-row', nodes => nodes.map(node => ({ title: node.querySelector('a').textContent, note: node.querySelector('.short')?.textContent || '' })));
    assert.deepEqual(rows.find(row => row.title === 'Lecture log'), { title: 'Lecture log', note: '' });
    assert.deepEqual(rows.find(row => row.title === 'Whole semester'), {
      title: 'Whole semester', note: 'Shortened: kept the first 5,000 of 6,000 lines (a Page holds up to 5,000 blocks)'
    });
    await page.screenshot({ path: path.join(process.env.ATLAS_SHOTS || os.tmpdir(), 'bld101-import-shortened.png') });
    assert.deepEqual(errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
