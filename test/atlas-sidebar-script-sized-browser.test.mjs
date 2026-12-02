// Drew on Gmail, 2026-12-01: Gmail writes width: <window width>px onto a root container, so the
// sidebar's margin pushed its dates and account button off the right edge. Atlas narrows only those
// script-sized roots beside it and leaves them exactly as they were when hidden. Skipped when
// puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>Script-sized site</title><style>
      body { margin: 0; }
      #root { position: relative; height: 600px; background: #f6f6f6; }
      #right { position: absolute; right: 0; top: 20px; width: 120px; height: 30px; background: #ddd; text-align: right; }
    </style></head><body><div id="root"><div id="right">dates</div></div><script>
      const root = document.getElementById('root');
      const size = () => { root.style.width = innerWidth + 'px'; };
      size();
      addEventListener('resize', size);
    </script></body></html>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const marginOf = page => page.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
async function until(check, ms = 7000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const measure = page => page.evaluate(() => {
  const root = document.getElementById('root');
  const right = document.getElementById('right');
  const html = document.documentElement;
  return {
    margin: getComputedStyle(html).marginLeft,
    innerWidth,
    rootWidth: root.getBoundingClientRect().width,
    rootInline: root.style.width,
    rightEdge: right.getBoundingClientRect().right,
    scrollWidth: html.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    markers: document.querySelectorAll('[data-atlas-fit]').length,
    clipped: getComputedStyle(document.body).overflowX,
  };
});
function expectFitted(m, margin) {
  assert.equal(m.margin, margin, 'the page is pushed by the expected width');
  assert.equal(m.markers, 1, 'the script-sized root is marked');
  assert.ok(m.rightEdge <= m.innerWidth + 1, `right edge ${m.rightEdge} is inside ${m.innerWidth}`);
  assert.ok(m.scrollWidth <= m.innerWidth + 1, `no sideways scroll (${m.scrollWidth} vs ${m.innerWidth})`);
  assert.ok(m.bodyScrollWidth <= m.innerWidth + 1, `body does not scroll sideways (${m.bodyScrollWidth} vs ${m.innerWidth})`);
}

test('a script-sized root fits beside the open list, strip and note, and is restored when Atlas hides', { skip, timeout: 60_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({
          'atlas.page.n1': { ...Model.blankPage({ id: 'n1', title: 'Trip notes' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'pack' }] }] },
          'atlas.sidebar': { shown: true, folded: false, width: 240, note: null, noteWidth: 300, bare: false }
        });
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1400, height: 900 });
      await page.goto(url);
      let m = await until(async () => {
        const now = await measure(page);
        return now.margin === '240px' && now.markers === 1 ? now : false;
      });
      assert.ok(m, 'the open list marks the root');
      expectFitted(m, '240px');

      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', folded: true }));
      m = await until(async () => {
        const now = await measure(page);
        return now.margin === '52px' && now.markers === 1 ? now : false;
      });
      expectFitted(m, '52px');

      await page.setViewport({ width: 1800, height: 900 });
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: 'n1' }));
      m = await until(async () => {
        const now = await measure(page);
        return now.margin === '352px' && now.innerWidth === 1800 && now.markers === 1 ? now : false;
      });
      expectFitted(m, '352px');

      // The site writes the new innerWidth onto the root on resize; the observer still keeps it fitted.
      await page.setViewport({ width: 1400, height: 900 });
      m = await until(async () => {
        const now = await measure(page);
        return now.margin === '352px' && now.innerWidth === 1400 && now.rootInline === '1400px' && now.markers === 1 ? now : false;
      });
      expectFitted(m, '352px');
      assert.ok(Math.abs(m.rootWidth - (1400 - 352)) < 2, `the root is narrowed to the remaining width (${m.rootWidth})`);

      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: false }));
      m = await until(async () => {
        const now = await measure(page);
        return now.margin === '0px' && now.markers === 0 ? now : false;
      });
      assert.ok(m, 'hiding Atlas removes the marker');
      assert.equal(m.rootInline, '1400px', 'the site keeps its own inline width');
      assert.ok(Math.abs(m.rootWidth - 1400) < 1, 'and it is drawn at the window width again');
      assert.ok(m.scrollWidth <= m.innerWidth + 1, 'hidden, there is still no sideways scroll');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
