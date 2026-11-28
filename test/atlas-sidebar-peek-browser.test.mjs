// Drew, 2026-11-28: the sidebar on every page "takes a lot of the screen", and the notes card looked
// heavy. A fresh install now shows the list as its strip; resting the pointer on the strip slides the
// full list out over the site without moving it, leaving puts it back, and the pin keeps it open.
// A note about the site is one marked icon on the strip. Skipped when puppeteer-core or the browser
// is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body style="margin:0"><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const marginOf = page => page.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
const sideFrame = page => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
// The sidebar iframe's width is inside a closed shadow root, so it is read from what is painted:
// the element at a point 150px in is the sidebar (<atlas-sidebar>) or the site.
const at = (page, x) => page.evaluate(x => (document.elementFromPoint(x, 300)?.localName === 'atlas-sidebar' ? 'atlas-sidebar' : 'site'), x);
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('the list starts as its strip, slides out on hover without moving the site, and pins open', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.remove('atlas.sidebar'));
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(url);
      assert.equal(await until(async () => (await marginOf(page)) === '52px' && '52px'), '52px', 'a fresh install shows only the strip');
      assert.equal(await at(page, 150), 'site', 'the site starts right after the strip');

      // Rest on the strip: the list slides out over the site, and the site stays where it is.
      await page.mouse.move(26, 400);
      await sleep(150);
      await page.mouse.move(26, 420);
      assert.equal(await until(async () => (await at(page, 150)) === 'atlas-sidebar' && 'atlas-sidebar'), 'atlas-sidebar', 'hovering slides the list out');
      assert.equal(await marginOf(page), '52px', 'the site does not move');
      assert.equal(await sideFrame(page).evaluate(() => document.body.classList.contains('folded')), false, 'the full list is drawn');

      // Leaving puts it back.
      await page.mouse.move(900, 400);
      assert.equal(await until(async () => (await at(page, 150)) === 'site' && 'site'), 'site', 'leaving puts the list back');
      // Chrome replays a move at the old spot when the strip redraws; that must not slide it out again.
      await sleep(1200);
      assert.equal(await at(page, 150), 'site', 'and it stays back');
      await page.mouse.move(26, 440);

      // Hover again and pin: the list stays open and the site moves over for it.
      await page.mouse.move(26, 400);
      await page.mouse.move(26, 420);
      await until(async () => (await at(page, 150)) === 'atlas-sidebar');
      await sideFrame(page).click('#fold');
      assert.equal(await until(async () => (await marginOf(page)) === '240px' && '240px'), '240px', 'pinned, the list pushes the site');
      await page.mouse.move(900, 400);
      await sleep(500);
      assert.equal(await marginOf(page), '240px', 'and stays open after the pointer leaves');
      assert.equal((await seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']))?.folded, false);
    });
  } finally { server.close(); }
});
