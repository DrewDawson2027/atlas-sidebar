// A table in the narrow note panel beside a site keeps readable columns and scrolls sideways,
// instead of squeezing text to one letter per line (found in the 2026-11-28 captures).
// Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const noteFrame = page => page.frames().find(f => /\/pages\/page\.html\?/.test(f.url()) && /embed=1/.test(f.url()));
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('a table in the note panel keeps readable columns and scrolls sideways', { skip }, async () => {
  const server = await site();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        const table = { id: 't1', kind: 'table', title: 'Itinerary', collapsed: false,
          columns: [{ id: 'c1', name: 'Day', type: 'date' }, { id: 'c2', name: 'Plan', type: 'text' }, { id: 'c3', name: 'Cost', type: 'number' }],
          rows: [{ id: 'r1', cells: { c1: '2027-05-14', c2: 'Land 9:40, Alfama hotel, Tram 28', c3: 6 } }],
          views: [{ id: 'v1', name: 'All' }], view: 'v1' };
        await chrome.storage.local.set({
          'atlas.page.n1': { ...Model.blankPage({ id: 'n1', title: 'Trip' }), blocks: [table] },
          'atlas.sidebar': { shown: true, folded: true, width: 240, note: 'n1', noteWidth: 300 }
        });
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const nf = await until(() => noteFrame(page));
      await nf.waitForSelector('.tbl td[data-type="text"]');
      const m = await nf.evaluate(() => {
        const frame = document.querySelector('.tframe');
        const text = document.querySelector('.tbl td[data-type="text"]');
        return { cell: text.getBoundingClientRect().width, scrolls: frame.scrollWidth > frame.clientWidth, lines: Math.round(text.getBoundingClientRect().height / 16) };
      });
      assert.ok(m.cell >= 150, `the text column stays readable (${m.cell}px)`);
      assert.ok(m.scrolls, 'the table scrolls sideways in the panel');
      assert.ok(m.lines <= 4, `the plan reads in a few lines, not one letter per line (${m.lines})`);
    });
  } finally { server.close(); }
});
