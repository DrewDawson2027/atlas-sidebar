// Hands-on test, 2026-11-27: Drew saw the sidebar vanish when a Page opened in its own tab, and a
// note panel cover the new tab's list. On Atlas's own pages (a Page tab, the new tab) the sidebar
// stays, the note sits beside the page and never floats over it, and a Page never opens a second
// copy of itself in the panel. Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const sidebarFrame = page => page.frames().find(frame => /\/onpage\/sidebar\.html/.test(frame.url()));
const noteFrame = page => page.frames().find(frame => /\/pages\/page\.html\?/.test(frame.url()) && /embed=1/.test(frame.url()));
const marginOf = page => page.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('a Page in its own tab keeps the sidebar, and a note beside an Atlas page never floats', { skip }, async () => {
  await withExtension(async ({ browser, base, seed }) => {
    await seed.evaluate(async () => {
      const Model = await import('/pages/pages-model.js');
      await chrome.storage.local.set({
        'atlas.page.p1': { ...Model.blankPage({ id: 'p1', title: 'Trip plan' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'pack' }] }] },
        'atlas.page.p2': { ...Model.blankPage({ id: 'p2', title: 'Packing' }), blocks: [{ id: 'b', kind: 'para', runs: [{ text: 'socks' }] }] },
        'atlas.sidebar': { shown: true, folded: false, width: 300, note: null, noteWidth: 400 }
      });
    });

    // A Page in its own tab: the sidebar is there and the Page moves over for it.
    const own = await browser.newPage();
    await own.setViewport({ width: 1280, height: 900 });
    await own.goto(`${base}?id=p1`);
    assert.ok(await until(() => sidebarFrame(own)), 'the sidebar is on a Page in its own tab');
    assert.equal(await until(async () => (await marginOf(own)) === '300px' && '300px'), '300px', 'the Page sits beside the sidebar');

    // Opening the same Page in the panel does nothing on its own tab: no second copy beside it.
    await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: 'p1' }));
    await sleep(800);
    assert.equal(noteFrame(own), undefined, 'a Page never opens beside itself');
    assert.equal(await marginOf(own), '300px');

    // Another Page in the panel at a laptop width (1280 leaves the page only 580): on Atlas's own
    // page it sits beside, never over it.
    await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: 'p2' }));
    assert.ok(await until(() => noteFrame(own)), 'another Page opens beside it');
    assert.equal(await until(async () => (await marginOf(own)) === '700px' && '700px'), '700px', 'the note pushes the Page over, it does not float');

    // The new tab keeps the sidebar but not the open note (Drew, 2026-11-29: an empty note beside a
    // new tab looked wrong); the note comes back beside the next site.
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1280, height: 900 });
    await tab.goto(base.replace('/pages/page.html', '/newtab/newtab.html'));
    assert.ok(await until(() => sidebarFrame(tab)), 'the sidebar is on the new tab');
    assert.equal(await until(async () => (await marginOf(tab)) === '300px' && '300px'), '300px', 'only the list takes room on the new tab');
    assert.ok(!noteFrame(tab), 'no note beside the new tab');
  });
});
