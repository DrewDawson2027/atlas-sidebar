// Audit 2026-12-01 (BLD-107), on local pages in a real Chromium with the extension:
//  - CNN: a consent box its script centres on the window, and a backdrop with min-width: 100%, now centre
//    in, and span, the room beside Atlas, as do dialogs centred by auto margins or a transform. Text that
//    grows in one after it shows is not cut off.
//  - A page with no doctype keeps the window's width on body, so Atlas's width is taken off only once.
//  - Where a site hides sideways overflow, a raise of its media queries that does not help is put back
//    (review S4), without moving the reader; one on a page whose <html> is 100vw (CNN) is still kept.
//  - CSS-in-JS: rules inserted every frame into a raised site re-measured the page every frame; now a few
//    times a second, and the new rules are still raised.
// Skipped when puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const head = title => `<!doctype html><html><head><title>${title}</title>`;
const PAGES = {
  consent: `${head('Consent')}<style>
    html, body { overflow: hidden; } body { margin: 0; }
    #backdrop { position: fixed; inset: 0; min-width: 100%; min-height: 100%; background: rgba(0, 0, 0, .4); }
    #box { position: fixed; top: 200px; width: 700px; height: 200px; background: #fff; }
    #dlg { position: fixed; inset: 0; margin: auto; width: 400px; height: 100px; background: #eee; }
    #big { position: fixed; left: 50%; top: 20px; width: 1200px; padding: 0 10px; height: 20px; transform: translateX(-50%); background: #ddd; }
    #toast { position: fixed; left: 50%; bottom: 10px; padding: 8px; transform: translateX(-50%); white-space: nowrap; background: #ccc; }
    #fit { position: fixed; inset: 0; margin: auto; width: fit-content; height: 30px; background: #ccc; }
  </style></head><body><p>Story</p><div id="backdrop"><div id="box"><button id="agree">Agree</button></div></div>
    <div id="dlg">Dialog</div><div id="big">Wide notice</div><div id="toast">Saved</div><div id="fit">Step 1</div>
    <script>const box = document.getElementById('box'); box.style.left = (innerWidth - 700) / 2 + 'px';</script></body></html>`,
  quirks: `<title>Quirks</title><style>body { margin: 0; } #bar { position: fixed; top: 0; left: 0; width: 100%; height: 20px; background: #eee; }</style>
    <div id="bar">Bar</div><div id="block" style="background:#eee">Full width block</div><table id="list" width="85%" align="center"><tr><td>Stories</td></tr></table>`,
  // Raising the query hides 3000px of page and changes nothing about the 1270px table.
  trial: `${head('Trial')}<style id="site">body { margin: 0; overflow-x: hidden; } #pane { height: 100px; overflow: auto; }
    @media (max-width: 1200px) { .hero { display: none; } }</style></head>
    <body><div class="hero" id="pane"><div style="height: 900px">Pane</div></div><div class="hero" style="height: 3000px">Hero</div>
    <table id="t" style="width: 1270px"><tr><td>Wide</td></tr></table><div style="height: 600px">End</div><div id="app"></div>
    <script>
      window.add = () => { const s = document.createElement('style'); s.textContent = '.q {}'; document.head.append(s); document.getElementById('app').append(document.createElement('p')); };
      window.seen = []; addEventListener('scroll', () => window.seen.push(scrollY));
    </script></body></html>`,
  cssinjs: `${head('CSS in JS')}<style id="site">
    html { width: 100vw; } html, body { overflow-x: hidden; } body { margin: 0; font: 16px sans-serif; }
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
        const end = performance.now() + ms;
        let i = 0;
        const step = () => {
          sheet.insertRule('@media (min-width: ' + (900 + i) + 'px) { .x' + i + ' { color: red; } }', sheet.cssRules.length);
          document.getElementById('app').append(document.createElement('i'));
          i += 1;
          if (performance.now() < end) setTimeout(step, 8); else done(i);
        };
        step();
      });
    </script></body></html>`,
};
async function withSite(body) {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGES[req.url.slice(1)] || ''); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({ 'atlas.page.n1': Model.blankPage({ id: 'n1', title: 'Notes' }), 'atlas.sidebar': { shown: false } });
      });
      const open = async (name, width) => {
        const tab = await browser.newPage();
        await tab.setViewport({ width, height: 900 });
        await tab.goto(`http://127.0.0.1:${server.address().port}/${name}`);
        await sleep(300);
        return tab;
      };
      await body({ open, set: s => seed.evaluate(v => chrome.storage.local.set({ 'atlas.sidebar': v }), s) });
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const LIST = { shown: true, folded: false, width: 240, note: null, noteWidth: 300, bare: false };
const STRIP = { ...LIST, folded: true };
const LIST_NOTE = { ...LIST, note: 'n1' }; // the list tucks to its strip: 52 + 300
const HIDDEN = { shown: false };
const boxes = (tab, ids) => tab.evaluate(list => ({
  edge: parseFloat(getComputedStyle(document.documentElement).marginLeft) || 0,
  ...Object.fromEntries(list.map(id => { const b = document.getElementById(id).getBoundingClientRect(); return [id, { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }]; })),
}), ids);
const at = async (tab, ids, edge) => {
  await until(async () => (await boxes(tab, ids)).edge === edge);
  await sleep(400);
  return boxes(tab, ids);
};
const queries = tab => tab.evaluate(() => [...document.getElementById('site').sheet.cssRules].filter(r => r.media).map(r => r.media.mediaText));

test('dialogs the site centres on the window centre beside Atlas, can still grow, and go back on hide', { skip, timeout: 90_000 }, async () => {
  await withSite(async ({ open, set }) => {
    const tab = await open('consent', 1280);
    const ids = ['backdrop', 'box', 'dlg', 'toast', 'fit', 'big'];
    const before = await boxes(tab, ids);
    assert.deepEqual([before.box.left, before.box.right], [290, 990], 'the script centres the box on the window');
    const centred = (m, id, edge) => {
      assert.ok(m[id].left >= edge - 1 && m[id].right <= 1281, `${edge}: ${id} is wholly beside Atlas (${m[id].left}..${m[id].right})`);
      assert.ok(Math.abs(m[id].left + m[id].right - edge - 1280) <= 2, `${edge}: ${id} is centred in the room (${m[id].left}..${m[id].right})`);
    };
    for (const [state, edge] of [[LIST, 240], [LIST_NOTE, 352]]) {
      await set(state);
      const m = await at(tab, ids, edge);
      assert.deepEqual([m.backdrop.left, m.backdrop.right], [edge, 1280], `${edge}: the backdrop covers the site only`);
      for (const id of ids.slice(1)) centred(m, id, edge);
      for (const id of ['box', 'dlg', 'toast', 'fit']) assert.equal(m[id].width, before[id].width, `${edge}: ${id} keeps its width`);
      assert.equal(m.big.width, 1280 - edge, `${edge}: one wider than the room fills it`);
    }
    // The text grows with no change of class or style.
    await tab.evaluate(() => { for (const id of ['toast', 'fit']) document.getElementById(id).textContent = 'Saved, and this message is now a good deal longer than it was before'; });
    const grown = await at(tab, ids, 352);
    for (const id of ['toast', 'fit']) {
      assert.ok(grown[id].width > 300, `${id} grew with its text (${grown[id].width})`);
      centred(grown, id, 352);
      assert.ok(await tab.evaluate(x => { const el = document.getElementById(x); return el.scrollWidth <= el.clientWidth; }, id), `${id} shows all its text`);
    }
    await tab.evaluate(() => { document.getElementById('toast').textContent = 'Saved'; document.getElementById('fit').textContent = 'Step 1'; });
    await set(HIDDEN);
    const off = await at(tab, ids, 0);
    for (const id of ids) assert.deepEqual(off[id], before[id], `hidden: ${id} is back`);
  });
});

test('a page with no doctype loses Atlas\'s width once, not twice', { skip, timeout: 90_000 }, async () => {
  await withSite(async ({ open, set }) => {
    const tab = await open('quirks', 1440);
    assert.equal(await tab.evaluate(() => document.compatMode), 'BackCompat');
    const ids = ['block', 'list', 'bar'];
    for (const [state, edge] of [[STRIP, 52], [LIST, 240], [LIST_NOTE, 352]]) {
      await set(state);
      const m = await at(tab, ids, edge);
      const room = 1440 - edge;
      assert.deepEqual([m.block.left, m.block.right], [edge, 1440], `${edge}: the content fills the room beside Atlas`);
      assert.ok(Math.abs(m.list.width - room * 0.85) <= 1, `${edge}: its 85% list is 85% of the room (${m.list.width} of ${room})`);
      assert.deepEqual([m.bar.left, m.bar.right], [edge, 1440], `${edge}: its pinned bar spans the room`);
      assert.equal(await tab.evaluate(() => document.documentElement.getAttribute('data-atlas-wide')), null, `${edge}: <html> is not narrowed`);
    }
  });
});

test('a raise that does not help is put back, and never moves the reader', { skip, timeout: 90_000 }, async () => {
  await withSite(async ({ open, set }) => {
    const tab = await open('trial', 1280);
    await set(LIST_NOTE);
    await at(tab, ['t'], 352);
    assert.deepEqual(await queries(tab), ['(max-width: 1200px)'], 'the raise that did not help was put back (S4)');
    await tab.evaluate(() => { document.getElementById('pane').scrollTop = 250; scrollTo(0, 2500); });
    await sleep(300);
    for (let i = 0; i < 3; i += 1) {
      await tab.evaluate(() => { window.seen.length = 0; window.add(); });
      await sleep(1300); // a late raise is tried at most once a second
      const m = await tab.evaluate(() => ({ y: scrollY, pane: document.getElementById('pane').scrollTop, seen: window.seen.filter(y => y !== 2500) }));
      assert.deepEqual(m, { y: 2500, pane: 250, seen: [] }, `addition ${i + 1}: the page and its pane stay where the reader left them`);
      assert.deepEqual(await queries(tab), ['(max-width: 1200px)'], `addition ${i + 1}: the query is the site's own again`);
    }
  });
});

test('CSS-in-JS: rules inserted every frame re-measure a raised page a few times a second, and are still raised', { skip, timeout: 90_000 }, async () => {
  await withSite(async ({ open, set }) => {
    const tab = await open('cssinjs', 1440);
    await set(LIST_NOTE);
    const m = await at(tab, ['right', 'mast'], 352);
    assert.deepEqual(await queries(tab), ['(min-width: calc(1552px))'], 'with <html> at 100vw the raise is still seen to help, and kept');
    assert.ok(m.right.right <= 1440, `the right column is inside the window (${m.right.right})`);
    const start = await tab.evaluate(() => window.remarks);
    const steps = await tab.evaluate(() => window.churn(2000));
    await sleep(600); // the last change is caught once the wait is up
    const remarks = await tab.evaluate(() => window.remarks) - start;
    assert.ok(steps > 30, `the page inserted many rules (${steps})`);
    assert.ok(remarks >= 1 && remarks <= 10, `the page was measured again ${remarks} times, not every frame`);
    const last = await tab.evaluate(() => [...document.getElementById('js').sheet.cssRules].at(-1).media.mediaText);
    assert.match(last, /calc/, 'the last inserted rule is raised too');
  });
});
