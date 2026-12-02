// Audit 2026-12-01 (BLD-105): sites laid out for the whole window did not fit beside Atlas. CNN's
// 100vw header and its desktop layout ran past the right edge with html and body overflow hidden, so
// Sign in, Watch and the right column could not be reached at all. On pages built the same way, in a
// real Chromium with the extension:
//  - a window-wide box ends at the window's edge (a 100vw header, an ad frame centred in its slot like
//    ESPN's), and a clipped carousel track is left alone;
//  - where the site hides sideways overflow and would lose content, its media queries are raised by
//    Atlas's width, so it picks the layout for the room beside Atlas (a stylesheet added later too);
//  - where the page can still scroll sideways, they are raised too when that helps (MDN, BLD-107); the
//    Wikipedia case, where it would stack panels above the heading, is in the wide-sites test;
//  - hiding Atlas puts every query and width back.
// Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const page = overflow => `<!doctype html><html><head><title>Whole window - Site</title><style id="site">
  ${overflow === 'hidden' ? 'html, body { overflow-x: hidden; }' : ''}
  body { margin: 0; font: 16px sans-serif; }
  header { width: 100vw; height: 48px; display: flex; justify-content: space-between; align-items: center; background: #eee; }
  .cols { display: grid; grid-template-columns: 1fr; }
  .side { display: none; }
  @media (min-width: 1200px) { .cols { grid-template-columns: 340px minmax(520px, 1fr) 340px; } .side { display: block; } }
  @media screen and (max-width: 50em) { header { height: 64px; } }
  #car { overflow: hidden; }
  #track { width: 100vw; height: 20px; display: flex; }
  /* Like ESPN's banner: an ad frame as wide as the window, centred in its slot. */
  .slot { display: flex; justify-content: center; }
  #ad { border: 0; height: 40px; }
</style></head><body>
  <header id="top"><a id="logo" href="#">Logo</a><a id="signin" href="#">Sign in</a></header>
  <div class="cols"><nav class="side" id="toc">Contents</nav><article id="article">An article that wants room to read.</article><aside class="side" id="panel"><a id="right" href="#">Right column</a></aside></div>
  <div id="car"><div id="track"><span>One</span></div></div>
  <div class="slot"><div id="adbox"><iframe id="ad" width="1440" srcdoc="Ad"></iframe></div></div>
</body></html>`;

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page(req.url === '/hidden' ? 'hidden' : 'visible'));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const measure = tab => tab.evaluate(() => {
  const r = sel => { const b = document.querySelector(sel).getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; };
  const html = document.documentElement;
  return {
    edge: parseFloat(getComputedStyle(html).marginLeft) || 0,
    width: html.clientWidth, sideways: html.scrollWidth - html.clientWidth,
    top: r('#top'), signin: r('#signin'), article: r('#article'), right: r('#right'), track: r('#track'), ad: r('#ad'),
    toc: getComputedStyle(document.getElementById('toc')).display,
    rules: [...document.getElementById('site').sheet.cssRules].filter(x => x.media).map(x => x.media.mediaText),
    late: document.getElementById('late')?.sheet.cssRules[0]?.media.mediaText ?? null,
    lateColour: getComputedStyle(document.getElementById('logo')).color,
    wide: [...document.querySelectorAll('[data-atlas-wide]')].map(el => el.id).sort(),
  };
});
const NOTE = { shown: true, folded: true, width: 240, note: 'n1', noteWidth: 300, bare: false };
const OWN_RULES = ['(min-width: 1200px)', 'screen and (max-width: 50em)'];

async function open(browser, url) {
  const tab = await browser.newPage();
  await tab.setViewport({ width: 1440, height: 900 });
  await tab.goto(url);
  await sleep(300);
  return tab;
}

test('a site that hides sideways overflow gets the layout for the room beside Atlas, and it all goes back on hide', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/hidden`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({ 'atlas.page.n1': Model.blankPage({ id: 'n1', title: 'Notes' }), 'atlas.sidebar': { shown: false } });
      });
      const tab = await open(browser, url);
      const before = await measure(tab);
      assert.equal(before.toc, 'block', 'without Atlas, 1440 wide gets the three-column layout');
      assert.equal(before.sideways, 0, 'and it fits the window');

      // The strip and a note leave 1440 - 352 = 1088: the three columns need 1200, and the site hides the rest.
      await seed.evaluate(s => chrome.storage.local.set({ 'atlas.sidebar': s }), NOTE);
      let m = await until(async () => { const v = await measure(tab); return v.edge === 352 && v.toc === 'none' ? v : null; }) || await measure(tab);
      assert.equal(m.edge, 352, 'the page starts beside the strip and the note');
      assert.equal(m.toc, 'none', 'the site picks its layout for 1088, not for 1440');
      assert.equal(m.article.width, 1088, `the article gets the whole site area (${m.article.width})`);
      assert.deepEqual([m.top.left, m.top.right], [352, m.width], 'the 100vw header runs from the edge to the window\'s edge');
      assert.ok(m.signin.right <= m.width, `Sign in can be reached (${m.signin.right})`);
      assert.equal(m.sideways, 0, 'nothing is left past the right edge');
      assert.deepEqual(m.wide, ['ad', 'adbox', 'top'], 'the header, the ad frame and the box it sizes are narrowed; the clipped carousel track is left alone');
      assert.deepEqual([m.ad.left, m.ad.right], [352, m.width], 'the window-wide ad frame fills the room beside Atlas, centred by the site');
      assert.deepEqual(m.rules, ['(min-width: calc(1552px))', 'screen and (max-width: calc(50em + 352px))'], 'its breakpoints are raised by Atlas\'s width');

      // A stylesheet the site adds later is raised as well.
      await tab.evaluate(() => {
        const style = document.createElement('style');
        style.id = 'late';
        style.textContent = '@media (max-width: 1100px) { #logo { color: rgb(0, 128, 0); } }';
        document.head.append(style);
      });
      m = await until(async () => { const v = await measure(tab); return v.late?.includes('calc') ? v : null; }) || await measure(tab);
      assert.equal(m.late, '(max-width: calc(1452px))', 'the late stylesheet\'s query is raised');
      assert.equal(m.lateColour, 'rgb(0, 128, 0)', 'and applies at 1088 beside Atlas, though the window is 1440');

      // Closing the note leaves the strip: 1388 is room for the three columns again.
      await seed.evaluate(s => chrome.storage.local.set({ 'atlas.sidebar': { ...s, note: null } }), NOTE);
      m = await until(async () => { const v = await measure(tab); return v.edge === 52 && v.top.left === 52 && v.toc === 'block' ? v : null; }) || await measure(tab);
      assert.equal(m.rules[0], '(min-width: calc(1252px))', 'the breakpoint follows the strip\'s width');
      assert.equal(m.toc, 'block', 'the three columns are back');
      assert.ok(m.right.right <= m.width, `and the right column is in the window (${m.right.right})`);
      assert.deepEqual([m.top.left, m.top.right], [52, m.width], 'the header follows the new edge');
      assert.equal(m.sideways, 0);

      // Hidden: every query and width is the site's own again.
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false } }));
      const off = await until(async () => { const v = await measure(tab); return v.edge === 0 && !v.wide.length ? v : null; }) || await measure(tab);
      assert.deepEqual(off.rules, OWN_RULES, 'hidden: the site\'s media queries are its own text again');
      assert.equal(off.late, '(max-width: 1100px)', 'hidden: the late one too');
      assert.equal(off.toc, 'block');
      assert.deepEqual(off.top, before.top, 'hidden: the header is as wide as the window again');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('a site that can still scroll sideways gets the layout for the room beside Atlas too, when that makes it fit', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/visible`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async s => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({ 'atlas.page.n1': Model.blankPage({ id: 'n1', title: 'Notes' }), 'atlas.sidebar': s });
      }, NOTE);
      const tab = await open(browser, url);
      const m = await until(async () => { const v = await measure(tab); return v.edge === 352 && v.sideways === 0 ? v : null; }) || await measure(tab);
      assert.equal(m.rules[0], '(min-width: calc(1552px))', 'its breakpoints are raised by Atlas\'s width');
      assert.equal(m.toc, 'none', 'the site picks its layout for 1088');
      assert.deepEqual([m.top.left, m.top.right], [352, m.width], 'the 100vw header still ends at the window\'s edge');
      assert.deepEqual(m.wide, ['ad', 'adbox', 'top']);
      assert.deepEqual([m.ad.left, m.ad.right], [352, m.width], 'the ad frame, centred in its slot, no longer hangs off either side');
      assert.equal(m.sideways, 0, 'nothing scrolls sideways');
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false } }));
      const off = await until(async () => { const v = await measure(tab); return v.edge === 0 && !v.wide.length ? v : null; }) || await measure(tab);
      assert.deepEqual([off.top.left, off.top.right], [0, 1440], 'hidden: the header is window-wide again');
      assert.deepEqual(off.rules, OWN_RULES, 'hidden: its media queries are its own again');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
