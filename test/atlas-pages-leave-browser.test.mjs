// BLD-100: typing is saved a moment after the last key, so a Page that is closed, reloaded or
// navigated away right after typing must still keep the last words. The Page hands what is not
// written yet to the service worker as it goes away. Covers the full-tab Page and the note panel
// beside a site. Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const seedPage = (seed, id, text) => seed.evaluate(async (id, text) => {
  const Model = await import('/pages/pages-model.js');
  await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, title: 'Notes' }), blocks: [{ id: 'l1', kind: 'para', runs: [{ text }] }] } });
}, id, text);
const stored = (seed, id) => seed.evaluate(async id => (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`], id);
const storedText = async (seed, id) => (await stored(seed, id))?.blocks?.[0]?.runs?.map(run => run.text).join('') ?? null;
const toEnd = (frame, id) => frame.evaluate(id => {
  const node = document.querySelector(`[data-rich="${id}"]`);
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}, id);
async function openPage(browser, base, id) {
  const page = await browser.newPage();
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-rich="l1"]');
  await toEnd(page, 'l1');
  return page;
}

test('words typed just before a Page tab closes, reloads or moves on are kept', { skip }, async () => {
  await withExtension(async ({ browser, base, seed }) => {
    await seedPage(seed, 'gone', 'Start');

    const closed = await openPage(browser, base, 'gone');
    await closed.keyboard.type(' closed-fast');
    await closed.close();
    assert.equal(await until(async () => (await storedText(seed, 'gone')).endsWith('closed-fast') && 'ok'), 'ok', `closing at once keeps the words: ${await storedText(seed, 'gone')}`);

    const later = await openPage(browser, base, 'gone');
    await later.keyboard.type(' closed-200ms');
    await sleep(200);
    await later.close();
    assert.equal(await until(async () => (await storedText(seed, 'gone')).endsWith('closed-200ms') && 'ok'), 'ok', `closing 200 ms later keeps the words: ${await storedText(seed, 'gone')}`);

    const moved = await openPage(browser, base, 'gone');
    await moved.keyboard.type(' nav-fast');
    await moved.goto('about:blank');
    assert.equal(await until(async () => (await storedText(seed, 'gone')).endsWith('nav-fast') && 'ok'), 'ok', `moving the tab on keeps the words: ${await storedText(seed, 'gone')}`);

    const reloaded = await openPage(browser, base, 'gone');
    await reloaded.keyboard.type(' reloaded');
    await reloaded.reload();
    await reloaded.waitForSelector('[data-rich="l1"]');
    assert.equal(await until(async () => (await storedText(seed, 'gone')).endsWith('reloaded') && 'ok'), 'ok', `a reload keeps the words: ${await storedText(seed, 'gone')}`);
    assert.equal(await until(() => reloaded.$eval('[data-rich="l1"]', node => node.textContent.endsWith('reloaded') && 'ok')), 'ok', 'and the reloaded Page shows them');
    await reloaded.close();

    // A title typed and left without pressing Enter is kept too.
    const titled = await browser.newPage();
    await titled.goto(`${base}?id=gone`);
    await titled.waitForSelector('[data-fk="title"]');
    await titled.click('[data-fk="title"]');
    await titled.keyboard.press('End');
    await titled.keyboard.type(' for Friday');
    await titled.close();
    assert.equal(await until(async () => (await stored(seed, 'gone'))?.title === 'Notes for Friday' && 'ok'), 'ok', `the title is kept: ${(await stored(seed, 'gone'))?.title}`);

    const text = await storedText(seed, 'gone');
    assert.equal(text, 'Start closed-fast closed-200ms nav-fast reloaded', 'every word, once, in order');
  });
});

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body style="margin:0"><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const noteFrame = page => page.frames().find(frame => /\/pages\/page\.html\?/.test(frame.url()) && /embed=1/.test(frame.url()));

test('words typed just before the note panel or its site tab closes are kept', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedPage(seed, 'panel', 'Lab');
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 260, note: null, noteWidth: 400 } }));
      const openPanel = async () => {
        const page = await browser.newPage();
        await page.setViewport({ width: 1600, height: 900 });
        await page.goto(url);
        await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: 'panel' }));
        const frame = await until(() => noteFrame(page), 10_000);
        assert.ok(frame, 'the note panel opens');
        await frame.waitForSelector('[data-rich="l1"]');
        await toEnd(frame, 'l1');
        return { page, frame };
      };

      // The note panel closes (its x sends this) right after typing.
      const first = await openPanel();
      await first.page.keyboard.type(' panel-closed');
      await first.frame.evaluate(() => document.querySelector('[data-action="close-note"]').click());
      assert.equal(await until(async () => (await storedText(seed, 'panel')).endsWith('panel-closed') && 'ok'), 'ok', `closing the panel keeps the words: ${await storedText(seed, 'panel')}`);
      await first.page.close();

      // The site's tab closes right after typing in its note panel.
      const second = await openPanel();
      await second.page.keyboard.type(' tab-closed');
      await second.page.close();
      assert.equal(await until(async () => (await storedText(seed, 'panel')).endsWith('tab-closed') && 'ok'), 'ok', `closing the site tab keeps the words: ${await storedText(seed, 'panel')}`);
      assert.equal(await storedText(seed, 'panel'), 'Lab panel-closed tab-closed');
    });
  } finally {
    server.close();
  }
});
