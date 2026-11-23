// Editor undo in a real page (BLD-69): on a heading, bold a word, link another, then turn the
// line into plain text (Backspace at its start); Cmd+Z three times gives back the original
// heading, on screen and in storage, and Shift+Cmd+Z three times brings the edits back. Runs
// headless in Chrome for Testing with the unpacked extension and a throwaway profile; skipped
// when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const text = runs => (runs || []).map(run => run.text).join('');

test('Cmd+Z undoes bold, a link and a turn-into one at a time, and Shift+Cmd+Z redoes', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const errors = [];
  const original = [{ text: 'read this book' }];
  await seed.evaluate(async runs => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ 'atlas.page.undo': { ...Model.blankPage({ id: 'undo', title: 'Undo' }), blocks: [{ id: 'a', kind: 'heading', level: 2, runs }] } });
  }, original);
  const stored = () => seed.evaluate(async () => (await chrome.storage.local.get('atlas.page.undo'))['atlas.page.undo'].blocks[0]);

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=undo`);
  await page.waitForSelector('[data-rich="a"]');
  const select = (from, to) => page.evaluate((from, to) => {
    const line = document.querySelector('[data-rich="a"]');
    line.focus();
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const point = offset => {
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (offset <= node.length) return [node, offset];
        offset -= node.length;
      }
      return [line, line.childNodes.length];
    };
    const range = document.createRange();
    range.setStart(...point(from));
    walker.currentNode = line;
    range.setEnd(...point(to));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, from, to);
  const chord = async (key, shift = false) => {
    await page.keyboard.down('Meta');
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.press(key);
    if (shift) await page.keyboard.up('Shift');
    await page.keyboard.up('Meta');
    await sleep(250);
  };

  await select(0, 4);
  await chord('b');
  await select(10, 14);
  await chord('k');
  await page.keyboard.type('https://example.com/');
  await page.keyboard.press('Enter');
  await sleep(250);
  await select(0, 0);
  await page.keyboard.press('Backspace');
  await sleep(600);
  let line = await stored();
  assert.equal(line.kind, 'para', 'the heading became plain text');
  assert.ok(line.runs.some(run => run.b) && line.runs.some(run => run.href), 'bold and link are on the line');

  await chord('z');
  await chord('z');
  await chord('z');
  await sleep(500);
  line = await stored();
  assert.equal(line.kind, 'heading');
  assert.equal(line.level, 2);
  assert.deepEqual(line.runs, original, 'three undos give back the original line in storage');
  assert.equal(await page.$eval('[data-rich="a"]', node => node.textContent), 'read this book');
  assert.equal(await page.$eval('[data-rich="a"]', node => node.querySelector('b, strong, a') === null), true, 'no formatting on screen');

  await chord('z', true);
  await chord('z', true);
  await chord('z', true);
  await sleep(500);
  line = await stored();
  assert.equal(line.kind, 'para', 'three redos bring the edits back');
  assert.equal(text(line.runs), 'read this book');
  assert.ok(line.runs.some(run => run.b) && line.runs.some(run => run.href));
  assert.deepEqual(errors, []);
}));
