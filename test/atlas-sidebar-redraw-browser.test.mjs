// Tabs loading elsewhere refresh the sidebar many times a second. A name being typed for a new
// project must survive those refreshes, and an unchanged list is not redrawn (a redraw would swallow
// a click landing in the middle of it). Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>Page ${req.url}</title></head><body><h1>A website</h1></body></html>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const sideFrame = page => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('typing a new project name survives tabs loading elsewhere, and an unchanged list is not redrawn', { skip }, async () => {
  const server = await site();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 240, note: null, noteWidth: 300 } }));
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${base}/a`);
      const frame = await until(() => sideFrame(page));
      await frame.waitForSelector('[data-act="new"]');
      // Mark a node: if the list is redrawn, the mark is gone.
      await frame.evaluate(() => { document.querySelector('[data-act="new"]').dataset.mark = '1'; });
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.unrelated': Date.now() }));
      await sleep(600);
      assert.equal(await frame.evaluate(() => document.querySelector('[data-act="new"]')?.dataset.mark), '1', 'nothing changed, so nothing was redrawn');

      await page.screenshot({ type: 'png' });
      await frame.click('[data-act="new"]');
      await frame.waitForSelector('input[data-edit="new"]');
      await frame.type('input[data-edit="new"]', 'Lisb');
      // Tabs open and load in the background: the list changes (Open tabs) while the name is typed.
      for (const path of ['/b', '/c']) await seed.evaluate(url => chrome.tabs.create({ url, active: false }), `${base}${path}`);
      await until(() => frame.evaluate(() => document.querySelectorAll('.trow.loose').length >= 3));
      await sleep(400);
      const box = await frame.evaluate(() => { const i = document.querySelector('input[data-edit="new"]'); return i && { value: i.value, focused: document.activeElement === i }; });
      assert.deepEqual(box, { value: 'Lisb', focused: true }, 'the name box keeps what was typed, and the focus');
      await frame.type('input[data-edit="new"]', 'on');
      await page.keyboard.press('Enter');
      const made = await until(() => seed.evaluate(async () => Object.values((await chrome.storage.local.get('atlas.projects'))['atlas.projects']?.projects || {}).some(p => p.title === 'Lisbon')));
      assert.ok(made, 'the project is made with the whole name');
    });
  } finally { server.close(); }
});
