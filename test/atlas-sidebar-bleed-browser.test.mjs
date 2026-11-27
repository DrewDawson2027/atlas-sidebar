// Hands-on test, 2026-11-26: with the sidebar open, Google's logo was cut in half and Reddit's
// logo vanished under the sidebar (BLD-84). Both sites place things with the window's width
// (100vw, or a column that leaves its logo hanging left of it), and the window is still as wide
// as it was, so those parts land left of where the page now starts. In a real Chromium with the
// extension, on a page built the same way: the full-width header and the hanging logo sit right
// of the sidebar, nothing runs past the right edge, a clipped carousel and a screen-reader-only
// link are left alone, and hiding the sidebar puts every element back. Skipped when puppeteer-core
// or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PAGE = `<!doctype html><html><head><title>Bleed - Site</title><style>
  body { margin: 0; font: 16px sans-serif; }
  main { width: 60%; margin: 0 auto; }
  #bleed { width: 100vw; margin-left: calc(50% - 50vw); height: 48px; display: flex; justify-content: space-between; background: #eee; }
  /* Like Google's results: the column's place comes from the window width, and the logo hangs left of it. */
  #col { position: relative; margin-left: calc(50vw - 640px); height: 60px; }
  #hang { position: absolute; left: -200px; top: 0; width: 120px; }
  @media (max-width: 1400px) { #col { margin-left: 240px; } }
  #car { overflow: hidden; margin: 0 20px; }
  #track { display: flex; transform: translateX(-200px); }
  #track span { flex: none; width: 300px; }
  /* Like Reddit's: a fixed bar across the window, and inside it a 100vw header pulled out of the bar. */
  #topbar { position: fixed; bottom: 0; left: 0; right: 0; height: 40px; }
  #inbar { width: 100vw; margin-left: calc(50% - 50vw); }
  #sr { position: absolute; left: -1px; top: 0; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
</style></head><body>
  <a id="sr" href="#plain">Skip to content</a>
  <div id="topbar"><header id="inbar"><a id="barlogo" href="#">Bar logo</a></header></div>
  <div id="col"><div id="hang"><span id="hanglogo">Hanging logo</span></div><input id="box" style="width:300px"></div>
  <main>
    <header id="bleed"><a id="logo" href="#">Logo</a><a id="right" href="#">Sign up</a></header>
    <div id="car"><div id="track"><span>One</span><span>Two</span><span>Three</span><span>Four</span></div></div>
    <p id="plain">A plain paragraph in the page's own column.</p>
  </main>
</body></html>`;

function site() {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const box = (page, sel) => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; });
const measure = page => page.evaluate(() => {
  const r = sel => { const b = document.querySelector(sel).getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right) }; };
  return {
    edge: parseFloat(getComputedStyle(document.documentElement).marginLeft) || 0,
    width: document.documentElement.clientWidth,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    logo: r('#logo'), barlogo: r('#barlogo'), right: r('#right'), bleed: r('#bleed'), hang: r('#hanglogo'), box: r('#box'), plain: r('#plain'),
    marked: [...document.querySelectorAll('[data-atlas-shift]')].map(el => el.id || el.tagName.toLowerCase()),
    bled: [...document.querySelectorAll('[data-atlas-shift="bleed"]')].map(el => el.id || el.tagName.toLowerCase()),
  };
});

test('parts a site places by the window width are moved out from under the sidebar, and put back when it hides', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false, folded: false, width: 300, note: null, noteWidth: 400 } }));
      const page = await browser.newPage();
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(url);
      await sleep(300);
      const plainBefore = await box(page, '#plain');
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 300, note: null, noteWidth: 400 } }));

      for (const width of [1600, 1280]) {
        await page.setViewport({ width, height: 900 });
        const m = await until(async () => { const v = await measure(page); return v.edge === 300 && v.logo.left >= 300 && v.hang.left >= 300 ? v : null; })
          || await measure(page);
        assert.equal(m.edge, 300, `${width}: the page starts right of the sidebar`);
        assert.ok(m.logo.left >= 300, `${width}: the full-width header's logo is right of the sidebar (${m.logo.left})`);
        assert.ok(m.right.right <= m.width, `${width}: its right end stays in the window (${m.right.right} > ${m.width})`);
        assert.equal(m.bleed.left, 300, `${width}: the header starts at the sidebar's edge`);
        assert.equal(m.bleed.right, m.width, `${width}: and reaches the window's right edge`);
        assert.equal(m.barlogo.left, 300, `${width}: the logo in the fixed bar's 100vw header sits at the sidebar's edge, not past it (${m.barlogo.left})`);
        assert.ok(m.hang.left >= 300, `${width}: the hanging logo is right of the sidebar (${m.hang.left})`);
        assert.ok(m.box.left - m.hang.right >= 70, `${width}: the logo keeps the site's own space before the search box (${m.box.left - m.hang.right}px)`);
        assert.equal(m.sideways, 0, `${width}: the page does not scroll sideways`);
        // At 1280 the site's own media query moves the column right, so the logo no longer hangs under the sidebar.
        assert.deepEqual(m.bled.sort(), width === 1600 ? ['bleed', 'col', 'inbar'] : ['bleed', 'inbar'], `${width}: only the headers and the logo's column move; the clipped carousel, the screen-reader link and the column stay`);
      }

      await page.setViewport({ width: 1600, height: 900 });
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false, folded: false, width: 300, note: null, noteWidth: 400 } }));
      const off = await until(async () => { const v = await measure(page); return v.edge === 0 && !v.marked.length ? v : null; }) || await measure(page);
      assert.equal(off.edge, 0, 'hidden: no margin');
      assert.deepEqual(off.marked, [], 'hidden: every marker is gone');
      assert.equal(off.bleed.left, 0, 'hidden: the header is back at the window edge');
      assert.deepEqual(off.plain, plainBefore, 'hidden: the column is where the site put it');
    });
  } finally {
    server.close();
  }
});
