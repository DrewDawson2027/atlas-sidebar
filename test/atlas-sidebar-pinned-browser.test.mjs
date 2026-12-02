// Audit 2026-12-01. BLD-104: YouTube's top bar sits at left: auto inside an app shell laid over the
// whole window. After the first click from the strip, the shell got the old width's move the moment it
// was marked again, the bar was measured there and moved a second time: logo slid right, search cut,
// Sign in gone. BLD-106: OneTrust pins its cookie banner with #onetrust-banner-sdk{left:16px !important},
// which beat Atlas's move, so the banner stayed under the sidebar. On a page built the same way, in a
// real Chromium with the extension: every state, reached by clicks in any order, matches a fresh load,
// and the banner moves with the sidebar. Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PAGE = `<!doctype html><html><head><title>Pinned - Site</title><style>
  body { margin: 0; font: 16px sans-serif; }
  #app { position: absolute; top: 0; left: 0; width: 100%; min-height: 1200px; }
  #mast { position: fixed; top: 0; width: 100%; height: 56px; display: flex; justify-content: space-between; align-items: center; background: #fff; }
  #mast.scrolled { box-shadow: 0 1px 4px #0003; }
  #page { padding-top: 64px; }
  #onetrust-banner-sdk.otFlat { position: fixed; bottom: 0; left: 16px !important; width: 360px; height: 120px; background: #eee; }
</style></head><body>
  <div id="app">
    <div id="mast"><a id="logo" href="#">Logo</a><input id="search" style="width:400px"><a id="signin" href="#">Sign in</a></div>
    <div id="page"><p>Videos</p></div>
  </div>
  <div id="onetrust-banner-sdk" class="otFlat"><button id="necessary">Necessary cookies only</button></div>
</body></html>`;

function site() {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const STATES = {
  strip: { shown: true, folded: true, width: 240, note: null, noteWidth: 300, bare: false },
  list: { shown: true, folded: false, width: 240, note: null, noteWidth: 300, bare: false },
  note: { shown: true, folded: true, width: 240, note: 'n1', noteWidth: 300, bare: false },
  listnote: { shown: true, folded: false, width: 240, note: 'n1', noteWidth: 300, bare: false },
};
// At 1600 wide: strip 52, list 240, note 52 + 300, list + note 240 + 300 (1600 - 540 leaves the site 1060).
const EDGE = { strip: 52, list: 240, note: 352, listnote: 540 };
const measure = page => page.evaluate(() => {
  const r = sel => { const b = document.querySelector(sel).getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right) }; };
  return {
    edge: parseFloat(getComputedStyle(document.documentElement).marginLeft) || 0,
    width: document.documentElement.clientWidth,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    mast: r('#mast'), logo: r('#logo'), search: r('#search'), signin: r('#signin'), banner: r('#onetrust-banner-sdk'),
    marks: [...document.querySelectorAll('[data-atlas-shift]')].map(el => `${el.id}:${el.getAttribute('data-atlas-shift')}:${el.getAttribute('data-atlas-left') || ''}`).sort(),
  };
});
function expectPlaced(m, state) {
  const edge = EDGE[state];
  assert.equal(m.edge, edge, `${state}: the page starts at ${edge}`);
  assert.equal(m.mast.left, edge, `${state}: the top bar starts at the sidebar's edge (${m.mast.left})`);
  assert.equal(m.mast.right, m.width, `${state}: and ends at the window's right edge (${m.mast.right})`);
  assert.ok(m.signin.right <= m.width, `${state}: Sign in is inside the window (${m.signin.right} > ${m.width})`);
  assert.equal(m.banner.left, edge + 16, `${state}: the !important banner keeps its 16px beside the sidebar (${m.banner.left})`);
  assert.equal(m.sideways, 0, `${state}: no sideways scroll`);
}

test('pinned bars inside a moved app shell and !important banners sit beside the sidebar in every state, in any order', { skip, timeout: 120_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({ 'atlas.page.n1': Model.blankPage({ id: 'n1', title: 'Notes' }) });
      });
      const set = state => seed.evaluate(s => chrome.storage.local.set({ 'atlas.sidebar': s }), STATES[state]);
      const settled = (page, state) => until(async () => { const m = await measure(page); return m.edge === EDGE[state] && m.mast.left === EDGE[state] ? m : null; });

      // Fresh loads straight into each state are the reference.
      const fresh = {};
      for (const state of Object.keys(STATES)) {
        await set(state);
        const page = await browser.newPage();
        await page.setViewport({ width: 1600, height: 900 });
        await page.goto(url);
        fresh[state] = await settled(page, state) || await measure(page);
        expectPlaced(fresh[state], state);
        await page.close();
      }

      // One tab clicked through every state and back: each one ends identical to its fresh load.
      await set('strip');
      const page = await browser.newPage();
      await page.setViewport({ width: 1600, height: 900 });
      await page.goto(url);
      await settled(page, 'strip');
      for (const state of ['list', 'note', 'listnote', 'strip', 'note', 'list', 'strip']) {
        await set(state);
        const m = await settled(page, state) || await measure(page);
        expectPlaced(m, state);
        assert.deepEqual(m, fresh[state], `${state} after clicks is identical to a fresh load`);
      }

      // The site restyles its bar (a class change) while the list is open: it is checked again in place,
      // with the shell already moved, and still spans the site.
      await set('list');
      await settled(page, 'list');
      await page.evaluate(() => document.getElementById('mast').classList.add('scrolled'));
      await sleep(500);
      const restyled = await measure(page);
      expectPlaced(restyled, 'list');

      // Hidden, the site is exactly as it was.
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false } }));
      const off = await until(async () => { const m = await measure(page); return m.edge === 0 && !m.marks.length ? m : null; }) || await measure(page);
      assert.deepEqual(off.marks, [], 'hidden: no markers');
      assert.equal(off.mast.left, 0, 'hidden: the bar is back at the window edge');
      assert.equal(off.banner.left, 16, 'hidden: the banner is where the site put it');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
