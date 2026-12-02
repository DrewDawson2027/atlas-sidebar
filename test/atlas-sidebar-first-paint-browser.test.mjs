// BLD-109: the sidebar's first paint must not wait on reading every Page. With 200 stored Pages the
// project list is drawn first and the "Pages" index (Pages in no project, and the search over them)
// follows. Timings (ms from navigation start, in the sidebar's own page) are printed so before and
// after can be compared. Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const COUNT = 200;
const LINES = Number(process.env.ATLAS_BULK_LINES) || 40;

test(`the sidebar draws its list before it has read ${COUNT} Pages, then adds the Pages index`, { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seed.evaluate(async (count, lines) => {
    const Model = await import('/pages/pages-model.js');
    const entries = {};
    for (let i = 0; i < count; i += 1) {
      const id = `bulk${i}`;
      const blocks = Array.from({ length: lines }, (_, line) => ({ id: `b${line}`, kind: 'para', runs: [{ text: `Page ${i} line ${line} ${'lorem ipsum dolor sit amet '.repeat(10)}` }] }));
      entries[`atlas.page.${id}`] = { ...Model.blankPage({ id, title: `Bulk note ${i}` }), blocks, updatedAt: 1000 + i };
    }
    await chrome.storage.local.set(entries);
    await chrome.runtime.sendMessage({ type: 'atlas.projects.create', title: 'Chem', open: false });
  }, COUNT, LINES);

  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.__paint = { first: null, firstHadPages: null, pages: null };
    const watch = () => {
      const list = document.getElementById('list');
      if (!list) return;
      new MutationObserver(() => {
        const t = performance.now();
        if (window.__paint.first === null && list.querySelector('.newproj')) {
          window.__paint.first = t;
          window.__paint.firstHadPages = Boolean(list.querySelector('.notesec .pgrow'));
        }
        const count = list.querySelector('[data-act="morenotes"]')?.textContent.match(/\d+/)?.[0];
        if (window.__paint.pages === null && count === '200') window.__paint.pages = t;
      }).observe(list, { childList: true, subtree: true });
    };
    document.addEventListener('DOMContentLoaded', watch);
  });
  await page.goto(base.replace('/pages/page.html', '/onpage/sidebar.html'));
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(50)) {
    if ((await page.evaluate(() => window.__paint.pages)) !== null) break;
  }
  const paint = await page.evaluate(() => window.__paint);
  console.log(`# first paint ${Math.round(paint.first)} ms (Pages index in it: ${paint.firstHadPages}), Pages index drawn at ${Math.round(paint.pages)} ms`);
  assert.notEqual(paint.first, null, 'the project list is drawn');
  assert.notEqual(paint.pages, null, `the Pages index lists all ${COUNT} Pages`);
  assert.equal(paint.firstHadPages, false, 'the first paint does not wait for the Pages index');
  assert.ok(paint.first < paint.pages, 'the list comes before the index');
}));
