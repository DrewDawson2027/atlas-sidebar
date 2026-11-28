// "Just the note" (Drew, 2026-11-28: "show it without the slim vertical icons and just the notes
// thing"): with a note open, a button in the note's bar hides the project strip so only the note sits
// beside the site. "Show projects" brings the strip back, and closing the note brings it back too.
// Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body style="margin:0"><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const noteFrame = page => page.frames().find(f => /\/pages\/page\.html\?/.test(f.url()) && /embed=1/.test(f.url()));
const marginOf = page => page.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const atMargin = (page, want) => until(async () => (await marginOf(page)) === want && want);
// What is drawn at x on the left edge: the sidebar's own frame, the note, or the site.
const at = (page, x) => page.evaluate(x => {
  const el = document.elementFromPoint(x, 400);
  return el?.tagName === 'ATLAS-SIDEBAR' ? 'atlas' : 'site';
}, x);

test('Just the note hides the project strip while a note is open, and Show projects brings it back', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({
          'atlas.page.n1': { ...Model.blankPage({ id: 'n1', title: 'Trip notes' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'pack' }] }] },
          'atlas.sidebar': { shown: true, folded: true, width: 240, note: 'n1', noteWidth: 300 }
        });
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(url);
      assert.equal(await atMargin(page, '352px'), '352px', 'strip plus note');
      const nf = await until(() => noteFrame(page));
      await nf.waitForSelector('[data-action="bare"]');
      assert.equal(await nf.$eval('[data-action="bare"]', b => b.textContent), 'Just the note');

      await page.screenshot({ type: 'png' });
      await nf.click('[data-action="bare"]');
      assert.equal(await atMargin(page, '300px'), '300px', 'only the note takes room');
      const saved = await seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']);
      assert.equal(saved.bare, true, 'saved, so every site shows just the note');
      assert.equal(await until(() => nf.$eval('[data-action="bare"]', b => b.textContent === 'Show projects')), true, 'the button now offers the list back');
      assert.equal(await at(page, 10), 'atlas', 'the note starts at the window edge');
      assert.equal(await at(page, 320), 'site', 'the site starts right after the note');

      // Another site shows just the note too.
      const other = await browser.newPage();
      await other.setViewport({ width: 1600, height: 900 });
      await other.goto(`${url}other`);
      assert.equal(await atMargin(other, '300px'), '300px', 'just the note on another site');
      await other.close();
      await page.bringToFront();
      await page.screenshot({ type: 'png' });

      await nf.click('[data-action="bare"]');
      assert.equal(await atMargin(page, '352px'), '352px', 'Show projects brings the strip back');

      // Closing the note brings the strip back even with Just the note on.
      await nf.click('[data-action="bare"]');
      assert.equal(await atMargin(page, '300px'), '300px');
      await page.screenshot({ type: 'png' });
      await nf.click('[data-action="close-note"]');
      assert.equal(await atMargin(page, '52px'), '52px', 'no note: the strip is back');
    });
  } finally { server.close(); }
});
