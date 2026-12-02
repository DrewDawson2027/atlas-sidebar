// Audit 2026-12-01 (BLD-103): on a page Atlas cannot draw on (a PDF, a JSON or plain-text page, a
// network error page, the Web Store) the toolbar button showed nothing but flipped atlas.sidebar.shown,
// so one click there turned Atlas off on every site. Now the button opens the latest Page there, as it
// does on Chrome's own pages, and never hides the sidebar; on a website it still shows and hides it.
// Skipped when puppeteer-core or Chrome for Testing is not installed.
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PDF = '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
  + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
const BODIES = {
  '/site': ['text/html', '<!doctype html><html><head><title>Site</title></head><body><h1>A website</h1></body></html>'],
  '/data.json': ['application/json', '{"a": 1, "b": [2, 3]}'],
  '/notes.txt': ['text/plain', 'Just some plain text.'],
  '/doc.pdf': ['application/pdf', PDF],
};
function site() {
  const server = http.createServer((req, res) => {
    const [type, body] = BODIES[req.url] || ['text/plain', 'missing'];
    res.writeHead(BODIES[req.url] ? 200 : 404, { 'content-type': type });
    res.end(body);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
// A port nothing listens on, for Chrome's own connection-refused error page.
function closedPort() {
  return new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('the toolbar button never turns Atlas off from a page it cannot draw on', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const dead = `http://127.0.0.1:${await closedPort()}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      const extension = [...(await browser.extensions()).values()][0];
      assert.ok(extension, 'the test browser exposes the loaded extension');
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({
          'atlas.page.latest': { ...Model.blankPage({ id: 'latest', title: 'Latest' }), updatedAt: Date.now() },
          'atlas.sidebar': { shown: true, folded: true, width: 240, note: null, noteWidth: 300, bare: false },
        });
      });
      const shown = () => seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']?.shown);
      const pageTabs = async () => (await browser.pages()).filter(p => /\/pages\/page\.html\?id=latest$/.test(p.url())).length;

      for (const [name, url] of [['JSON', `${origin}/data.json`], ['plain text', `${origin}/notes.txt`], ['PDF', `${origin}/doc.pdf`], ['network error', dead]]) {
        const page = await browser.newPage();
        await page.goto(url, { waitUntil: 'load' }).catch(() => {}); // the error page rejects goto
        await sleep(400);
        const before = await pageTabs();
        await extension.triggerAction(page);
        const opened = await until(async () => (await pageTabs()) === before + 1);
        assert.ok(opened, `${name}: the button opened the latest Page in its own tab`);
        await sleep(300);
        assert.equal(await shown(), true, `${name}: Atlas is still on everywhere`);
        assert.equal(await page.evaluate(() => document.querySelectorAll('atlas-sidebar, atlas-peek').length).catch(() => 0), 0,
          `${name}: nothing was drawn on the page itself`);
        await page.close();
      }

      // Hidden, the same click there brings Atlas back with the Page, as on Chrome's own pages.
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: false }));
      const json = await browser.newPage();
      await json.goto(`${origin}/data.json`, { waitUntil: 'load' });
      await sleep(300);
      await extension.triggerAction(json);
      assert.ok(await until(async () => (await shown()) === true), 'from a JSON page while hidden, the button shows Atlas again');
      await json.close();

      // On a website the button still shows and hides the sidebar.
      const html = await browser.newPage();
      await html.goto(`${origin}/site`, { waitUntil: 'load' });
      const margin = () => html.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
      assert.ok(await until(async () => (await margin()) === '52px'), 'the website has the strip');
      const before = await pageTabs();
      await extension.triggerAction(html);
      assert.ok(await until(async () => (await margin()) === '0px'), 'a click on a website hides the sidebar');
      assert.equal(await shown(), false);
      await extension.triggerAction(html);
      assert.ok(await until(async () => (await margin()) === '52px'), 'and the next click shows it');
      assert.equal(await pageTabs(), before, 'a website never opens a Page tab');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
