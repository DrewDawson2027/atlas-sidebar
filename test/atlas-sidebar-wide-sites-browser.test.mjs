// Audit 2026-12-01 (BLD-107): a few wide sites still scrolled sideways beside Atlas, and CNN's consent
// box sat partly under it. Each root cause, rebuilt on a local page and checked in a real Chromium with
// the extension, in the open list (240) and the list with a note (the list tucks: 52 + 300 = 352):
//  - Wikipedia with Appearance open: its script keeps Contents and Appearance pinned in columns, so an
//    880px table runs out of a column the room beside Atlas makes too narrow. Raising its media queries
//    would stack both panels above the article, so the raise is put back and the table is scaled to fit.
//  - Amazon: a 1000px minimum width on its header and page, with no layout for less. Both are scaled to
//    fit, and its search suggestions (pinned under the header, moved by Atlas) still start at the edge.
//  - ESPN: a 1280px ad frame centred in its slot hung off both sides; bleed() then pushed it further
//    right (40px past the edge became 120). It is scaled to fit the slot.
//  - LinkedIn: its 1128px column comes from another origin's stylesheet, which no script can read, and
//    body hides sideways overflow; the column is scaled so nothing is cut off, and a raise of the query
//    that can be read, which does not help, is put back (review S4).
//  - CNN: a consent box a script centres on the window and a backdrop with min-width: 100% now centre
//    in, and span, the room beside Atlas, as do dialogs centred by auto margins or a transform.
//  - CSS-in-JS: rules inserted every frame into a raised site re-measured the page every frame; now at
//    most a few times a second, and the new rules are still raised.
// Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const head = title => `<!doctype html><html><head><title>${title}</title>`;
const PAGES = {
  wiki: () => `${head('Wiki')}<style id="site">
    body { margin: 0; font: 16px sans-serif; }
    .page { display: block; }
    @media (min-width: 1120px) { .page { display: grid; grid-template-columns: 208px minmax(0, 1fr) 196px; gap: 20px; padding: 0 24px; } }
    .toc { height: 500px; } .tools { height: 400px; }
    .content { min-width: 0; }
    h1 { margin: 0; height: 40px; }
    #t { width: 880px; border-collapse: collapse; } #t td { border: 1px solid #888; }
  </style></head><body><div class="page"><nav class="toc" id="toc">Contents</nav>
    <main class="content"><h1 id="h">Lisbon</h1><table id="t"><tr><td>A table as wide as the window allows</td><td id="last">Last</td></tr></table><p>Text</p></main>
    <aside class="tools" id="tools">Appearance</aside></div></body></html>`,
  shop: () => `${head('Shop')}<style id="site">
    body { margin: 0; font: 14px sans-serif; }
    #navbar { min-width: 1000px; height: 60px; display: flex; justify-content: space-between; align-items: center; background: #131921; color: #fff; }
    #iss { position: absolute; left: 0; right: 0; top: 60px; height: 30px; background: #ffd; }
    #deck { min-width: 1000px; height: 300px; display: flex; justify-content: space-between; }
    @media (max-width: 1100px) { #deck { outline: 1px solid red; } }
  </style></head><body><div id="navbar"><a id="logo" href="#">Shop</a><div id="iss">Suggestions</div><a id="cart" href="#">Cart</a></div>
    <div id="deck"><span>Deals</span><span id="deal">Last deal</span></div></body></html>`,
  ad: () => `${head('Ad')}<style>
    body { margin: 0; }
    .slot { display: flex; justify-content: center; }
    #box { margin: auto; text-align: center; }
    #frame { border: 0; vertical-align: bottom; }
  </style></head><body><div class="slot"><div id="box"><iframe id="frame" width="1280" height="90" srcdoc="Ad"></iframe></div></div><p>Scores</p></body></html>`,
  li: port => `${head('Li')}<link rel="stylesheet" href="http://localhost:${port}/li.css">
    <style id="site">@media (max-width: 900px) { main { outline: 1px solid red; } }</style></head>
    <body><main id="main"><span>About</span><a id="far" href="#">Follow</a></main></body></html>`,
  consent: () => `${head('Consent')}<style>
    html, body { overflow: hidden; }
    body { margin: 0; }
    #backdrop { position: fixed; inset: 0; min-width: 100%; min-height: 100%; background: rgba(0, 0, 0, .4); z-index: 9; }
    #box { position: fixed; top: 200px; width: 700px; height: 200px; background: #fff; z-index: 10; }
    #dlg { position: fixed; inset: 0; margin: auto; width: 400px; height: 100px; background: #eee; z-index: 10; }
    #toast { position: fixed; left: 50%; bottom: 10px; width: 300px; height: 30px; transform: translateX(-50%); background: #ccc; z-index: 10; }
  </style></head><body><p>Story</p><div id="backdrop"><div id="box"><button id="agree">Agree</button></div></div>
    <div id="dlg">Dialog</div><div id="toast">Saved</div>
    <script>const box = document.getElementById('box'); box.style.left = (innerWidth - 700) / 2 + 'px';</script></body></html>`,
  cssinjs: () => `${head('CSS in JS')}<style id="site">
    html, body { overflow-x: hidden; }
    body { margin: 0; font: 16px sans-serif; }
    #mast { position: fixed; top: 0; left: 0; width: 100%; height: 40px; background: #eee; }
    .cols { display: grid; grid-template-columns: 1fr; padding-top: 40px; }
    @media (min-width: 1200px) { .cols { grid-template-columns: 340px minmax(520px, 1fr) 340px; } }
  </style><style id="js"></style></head><body><div id="mast">Header</div>
    <div class="cols"><nav>Left</nav><article>Story</article><aside id="right">Right</aside></div><div id="app"></div>
    <script>
      // Counts how often Atlas marks the header again (once per full re-measure).
      window.remarks = 0;
      new MutationObserver(records => { for (const r of records) if (r.oldValue === null) window.remarks += 1; })
        .observe(document.getElementById('mast'), { attributes: true, attributeOldValue: true, attributeFilter: ['data-atlas-shift'] });
      window.churn = ms => new Promise(done => {
        const sheet = document.getElementById('js').sheet;
        const app = document.getElementById('app');
        const end = performance.now() + ms;
        let i = 0;
        const frame = () => {
          sheet.insertRule('@media (min-width: ' + (900 + i) + 'px) { .x' + i + ' { color: red; } }', sheet.cssRules.length);
          app.append(document.createElement('i'));
          i += 1;
          if (performance.now() < end) setTimeout(frame, 8); else done(i);
        };
        setTimeout(frame, 8);
      });
    </script></body></html>`,
};
const LI_CSS = `body { margin: 0; overflow-x: hidden; font: 16px sans-serif; }
  main { display: flex; justify-content: space-between; height: 200px; background: #f3f2ef; }
  @media (min-width: 1200px) { main { width: 1128px; margin: 0 auto; } }`;

function serve(handler) {
  const server = http.createServer(handler);
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function sites() {
  // The stylesheet comes from another origin (localhost, not 127.0.0.1), so no script can read its rules.
  const css = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/css' }); res.end(LI_CSS); });
  const cssPort = css.address().port;
  const pages = await serve((req, res) => {
    const name = req.url.slice(1);
    res.writeHead(PAGES[name] ? 200 : 404, { 'content-type': 'text/html' });
    res.end(PAGES[name] ? PAGES[name](cssPort) : '');
  });
  const close = async () => {
    for (const s of [css, pages]) { s.closeAllConnections(); await new Promise(resolve => s.close(resolve)); }
  };
  return { base: `http://127.0.0.1:${pages.address().port}`, close };
}
async function until(check, ms = 7000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const LIST = { shown: true, folded: false, width: 240, note: null, noteWidth: 300, bare: false };
const LIST_NOTE = { ...LIST, note: 'n1' };
const HIDDEN = { shown: false };
const set = (seed, s) => seed.evaluate(v => chrome.storage.local.set({ 'atlas.sidebar': v }), s);
async function open(browser, url, width) {
  const tab = await browser.newPage();
  await tab.setViewport({ width, height: 900 });
  await tab.goto(url);
  await sleep(300);
  return tab;
}
// Sideways overflow, the page's left edge, and each named element's box.
const measure = (tab, ids) => tab.evaluate(list => {
  const html = document.documentElement;
  const box = id => {
    const el = document.getElementById(id);
    const b = el.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top + scrollY), width: Math.round(b.width), zoom: el.getAttribute('data-atlas-zoom') };
  };
  return {
    edge: parseFloat(getComputedStyle(html).marginLeft) || 0,
    width: html.clientWidth,
    sideways: Math.max(0, html.scrollWidth - html.clientWidth, document.body.scrollWidth - document.body.clientWidth),
    rules: [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch { return []; } }).filter(r => r.media).map(r => r.media.mediaText),
    ...Object.fromEntries(list.map(id => [id, box(id)])),
  };
}, ids);
const settled = (tab, ids, edge) => until(async () => {
  const m = await measure(tab, ids);
  return m.edge === edge && m.sideways === 0 ? m : null;
}).then(async m => m || measure(tab, ids));
async function seedNote(seed) {
  await seed.evaluate(async () => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ 'atlas.page.n1': Model.blankPage({ id: 'n1', title: 'Notes' }), 'atlas.sidebar': { shown: false } });
  });
}

test('Wikipedia-like: a raise that stacks pinned panels above the heading is put back, and the wide table is scaled to fit', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/wiki`, 1280);
      const ids = ['h', 't', 'last', 'toc'];
      const before = await measure(tab, ids);
      assert.equal(before.sideways, 0, 'the page fits the whole window');
      for (const [state, edge] of [[LIST, 240], [LIST_NOTE, 352]]) {
        await set(seed, state);
        const m = await settled(tab, ids, edge);
        assert.equal(m.edge, edge);
        assert.equal(m.sideways, 0, `${edge}: nothing scrolls sideways (${JSON.stringify(m)})`);
        assert.deepEqual(m.rules, ['(min-width: 1120px)'], `${edge}: the raise that stacked Contents above the heading was put back`);
        assert.equal(m.h.top, before.h.top, `${edge}: the heading stays where the site put it`);
        assert.ok(m.toc.left >= edge, `${edge}: Contents keeps its column beside Atlas (${m.toc.left})`);
        assert.ok(Number(m.t.zoom) >= 0.75 && Number(m.t.zoom) < 1, `${edge}: the table is scaled (${m.t.zoom})`);
        assert.ok(m.last.right <= m.width, `${edge}: its last column is inside the window (${m.last.right} > ${m.width})`);
      }
      await set(seed, HIDDEN);
      const off = await until(async () => { const v = await measure(tab, ids); return v.edge === 0 && !v.t.zoom ? v : null; }) || await measure(tab, ids);
      assert.equal(off.t.zoom, null, 'hidden: the table is its own size again');
      assert.equal(off.t.width, 880);
    });
  } finally { await site.close(); }
});

test('Amazon-like: minimum-width boxes are scaled to fit, and a pinned bar inside still starts at the edge', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/shop`, 1280);
      const ids = ['navbar', 'deck', 'iss', 'cart', 'deal'];
      await set(seed, LIST_NOTE);
      const m = await settled(tab, ids, 352);
      assert.equal(m.sideways, 0, `nothing scrolls sideways (${m.sideways})`);
      assert.equal(m.navbar.zoom, m.deck.zoom, 'the header and the page are scaled alike');
      assert.ok(Math.abs(Number(m.navbar.zoom) - 928 / 1000) < 0.01, `to the room beside Atlas (${m.navbar.zoom})`);
      assert.ok(m.cart.right <= m.width && m.deal.right <= m.width, `Cart and the last deal are inside the window (${m.cart.right}, ${m.deal.right})`);
      assert.ok(Math.abs(m.iss.left - 352) <= 1 && Math.abs(m.iss.right - m.width) <= 1, `the pinned suggestions bar spans the room (${m.iss.left}..${m.iss.right})`);
      assert.deepEqual(m.rules, ['(max-width: 1100px)'], 'its media query is left as the site wrote it');
      // Opening the list alone leaves 1040, which the 1000px page fits.
      await set(seed, LIST);
      const list = await until(async () => { const v = await measure(tab, ids); return v.edge === 240 && !v.navbar.zoom ? v : null; }) || await measure(tab, ids);
      assert.equal(list.navbar.zoom, null, 'with room for it, nothing is scaled');
      assert.equal(list.sideways, 0);
      assert.deepEqual([list.iss.left, list.iss.right], [240, list.width]);
    });
  } finally { await site.close(); }
});

test('ESPN-like: an ad frame wider than the slot that centres it is scaled to fit', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/ad`, 1440);
      const ids = ['box', 'frame'];
      assert.equal((await measure(tab, ids)).sideways, 0);
      // 1440 - 240 leaves 1200 and 1440 - 352 leaves 1088, both too narrow for the 1280px frame.
      for (const [state, edge] of [[LIST, 240], [LIST_NOTE, 352]]) {
        await set(seed, state);
        const m = await settled(tab, ids, edge);
        assert.equal(m.sideways, 0, `${edge}: nothing scrolls sideways (${m.sideways})`);
        assert.ok(m.frame.left >= edge && m.frame.right <= m.width, `${edge}: the whole ad is beside Atlas (${m.frame.left}..${m.frame.right})`);
        assert.ok(m.frame.left >= m.box.left - 1 && m.frame.right <= m.box.right + 1, `${edge}: inside its column (${m.frame.left}..${m.frame.right} in ${m.box.left}..${m.box.right})`);
        assert.ok(Math.abs((m.frame.left + m.frame.right) - (m.box.left + m.box.right)) <= 2, `${edge}: centred in it`);
        assert.ok(m.frame.width >= 0.75 * 1280, `${edge}: and still large (${m.frame.width})`);
      }
    });
  } finally { await site.close(); }
});

test('LinkedIn-like: a column set by an unreadable stylesheet on a page that hides overflow is scaled, so nothing is cut off', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/li`, 1440);
      const ids = ['main', 'far'];
      const before = await measure(tab, ids);
      assert.equal(before.main.width, 1128);
      assert.deepEqual(before.rules, ['(max-width: 900px)'], 'only the inline stylesheet can be read');
      await set(seed, LIST_NOTE);
      const m = await settled(tab, ids, 352);
      assert.equal(m.sideways, 0, `nothing runs past the edge (${m.sideways})`);
      assert.ok(m.far.right <= m.width, `Follow is inside the window (${m.far.right})`);
      assert.ok(m.main.zoom, 'the column is scaled');
      assert.deepEqual(m.rules, ['(max-width: 900px)'], 'raising the one readable query did not help, so it was put back (S4)');
    });
  } finally { await site.close(); }
});

test('CNN-like: a consent box, a backdrop and centred dialogs sit in the room beside Atlas, and go back on hide', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/consent`, 1280);
      const ids = ['backdrop', 'box', 'dlg', 'toast'];
      const before = await measure(tab, ids);
      assert.deepEqual([before.box.left, before.box.right], [290, 990], 'the script centres the box on the window');
      for (const [state, edge] of [[LIST, 240], [LIST_NOTE, 352]]) {
        await set(seed, state);
        const mid = (edge + 1280) / 2;
        const m = await until(async () => { const v = await measure(tab, ids); return v.edge === edge && v.box.left + v.box.right === 2 * mid ? v : null; }) || await measure(tab, ids);
        assert.deepEqual([m.backdrop.left, m.backdrop.right], [edge, 1280], `${edge}: the backdrop covers the site only`);
        for (const id of ['box', 'dlg', 'toast']) {
          assert.ok(m[id].left >= edge, `${edge}: ${id} is beside Atlas (${m[id].left})`);
          assert.ok(Math.abs(m[id].left + m[id].right - 2 * mid) <= 2, `${edge}: ${id} is centred in the room (${m[id].left}..${m[id].right})`);
          assert.equal(m[id].width, before[id].width, `${edge}: ${id} keeps its width`);
        }
        assert.equal(m.sideways, 0);
      }
      await set(seed, HIDDEN);
      const off = await until(async () => { const v = await measure(tab, ids); return v.edge === 0 && v.box.left === 290 ? v : null; }) || await measure(tab, ids);
      for (const id of ids) assert.deepEqual([off[id].left, off[id].right], [before[id].left, before[id].right], `hidden: ${id} is back`);
    });
  } finally { await site.close(); }
});

test('CSS-in-JS: rules inserted every frame re-measure a raised page at most a few times a second, and are still raised', { skip, timeout: 90_000 }, async () => {
  const site = await sites();
  try {
    await withExtension(async ({ browser, seed }) => {
      await seedNote(seed);
      const tab = await open(browser, `${site.base}/cssinjs`, 1440);
      await set(seed, LIST_NOTE);
      const ready = await until(() => tab.evaluate(() => /calc/.test([...document.getElementById("site").sheet.cssRules].find(r => r.media).media.mediaText)));
      assert.ok(ready, 'the site\'s own breakpoint is raised beside Atlas');
      await sleep(500);
      const start = await tab.evaluate(() => window.remarks);
      const frames = await tab.evaluate(() => window.churn(2000));
      await sleep(400); // the last change is caught once the wait is up
      const remarks = await tab.evaluate(() => window.remarks) - start;
      assert.ok(frames > 30, `the page inserted a rule on many frames (${frames})`);
      assert.ok(remarks >= 1 && remarks <= 10, `the page was measured again ${remarks} times in 2 seconds, not every frame`);
      const last = await until(() => tab.evaluate(() => { const s = document.getElementById('js').sheet; const r = s.cssRules[s.cssRules.length - 1]; return r.media.mediaText.includes('calc') ? r.media.mediaText : null; }), 2000);
      assert.ok(last, 'the last inserted rule is raised too');
    });
  } finally { await site.close(); }
});
