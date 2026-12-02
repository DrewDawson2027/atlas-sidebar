// Drew, 2026-11-28: the sidebar on every page "takes a lot of the screen", then the hover slide-out
// was "literally covering the main page", and "we need to be able to hide this or turn this side tab
// off". A fresh install shows the list as its 52px strip. Hovering does nothing; a click opens the
// list and the site moves over beside it, nothing covered; fold puts the strip back; hide takes Atlas
// off the site, says how to bring it back, and the shortcut's toggle brings it back. Skipped when
// puppeteer-core or the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { clickInFrame, pointerReaches, skip, sleep, withExtension } from './atlas-pages-headless.mjs';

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

test('the strip never covers the site: a click opens the list beside it, and hide turns it off', { skip }, async () => {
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

      // The strip shows each open project's tabs by their own site icon (Drew, 2026-11-28), and the
      // tab you are on is marked.
      const tabId = await seed.evaluate(async u => (await chrome.tabs.query({})).find(t => t.url === u)?.id, url);
      const made = await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.projects.create', title: 'Trip', open: false }));
      await seed.evaluate((id, tabId) => chrome.runtime.sendMessage({ type: 'atlas.projects.addTab', id, tabId }), made.id, tabId);
      await page.bringToFront();
      const icon = await until(() => sideFrame(page).evaluate(t => {
        const b = document.querySelector(`.strip .ticon[data-tab="${t}"]`);
        return b && { here: b.classList.contains('here'), src: b.querySelector('img')?.getAttribute('src') || '' };
      }, tabId));
      assert.ok(icon, 'the tab shows on the strip as its icon');
      assert.equal(icon.here, true, 'the tab you are on is marked');
      assert.match(icon.src, /_favicon\/\?pageUrl=|^https:|^data:image/, 'the icon is the tab\'s own, or Chrome\'s stored one for its address');
      assert.equal(await marginOf(page), '52px', 'still only the strip');

      // Resting on the strip does nothing: nothing slides out over the site.
      await page.mouse.move(26, 400);
      await page.mouse.move(26, 420, { steps: 3 });
      await sleep(900);
      assert.equal(await at(page, 150), 'site', 'hovering covers nothing');
      assert.equal(await marginOf(page), '52px');

      // A click on an empty part of the strip opens the list, and the site moves over for it.
      await pointerReaches(page, sideFrame(page), '.strip', { point: { x: 26, y: 600 } });
      await page.mouse.click(26, 600);
      assert.equal(await until(async () => (await marginOf(page)) === '240px' && '240px'), '240px', 'a click opens the list beside the site');
      assert.equal(await sideFrame(page).evaluate(() => document.body.classList.contains('folded')), false, 'the full list is drawn');
      assert.equal(await at(page, 250), 'site', 'the site starts right after the list, not under it');
      await page.mouse.move(900, 400);
      await sleep(500);
      assert.equal(await marginOf(page), '240px', 'and stays open after the pointer leaves');

      // Fold gives the room back.
      await clickInFrame(page, sideFrame(page), '#fold');
      assert.equal(await until(async () => (await marginOf(page)) === '52px' && '52px'), '52px', 'fold puts the strip back');

      // Hide from the strip: Atlas leaves the site and a short note says how to bring it back.
      await clickInFrame(page, sideFrame(page), '[data-act="hide"]');
      assert.equal(await until(async () => (await marginOf(page)) === '0px' && '0px'), '0px', 'hidden, the site has the whole window');
      assert.equal(await at(page, 26), 'site', 'nothing of Atlas is drawn');
      assert.equal((await seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']))?.shown, false, 'hidden is saved for every site');
      // Drew, 2026-11-29: no note pops up when Atlas hides ("annoying"), and hidden must not mean gone,
      // since people won't remember the shortcut. Every site keeps one small round Show Atlas button in
      // its bottom-left corner, where the strip's own buttons were.
      await sleep(400);
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('atlas-hint'))), false, 'no note pops up');
      const corner = p => p.evaluate(() => document.elementFromPoint(26, innerHeight - 28)?.localName);
      const other = await browser.newPage();
      await other.goto(url);
      await sleep(800);
      assert.equal(await marginOf(other), '0px', 'and on a newly opened site too');
      assert.equal(await corner(other), 'atlas-peek', 'a newly opened site has the Show Atlas button too');
      await other.close();
      await page.bringToFront(); // input goes to the tab in front
      assert.equal(await corner(page), 'atlas-peek', 'the Show Atlas button sits in the bottom-left corner');
      assert.equal(await page.evaluate(() => document.elementFromPoint(26, innerHeight - 60)?.localName === 'atlas-peek'), false, 'and is small');
      assert.equal(await page.evaluate(() => document.elementFromPoint(5, innerHeight / 2)?.localName === 'atlas-peek'), false, 'nothing sits on the middle of the left edge');

      // Clicking it brings Atlas back as its strip, and the button goes away.
      await page.mouse.click(26, 900 - 28);
      assert.equal(await until(async () => (await marginOf(page)) === '52px' && '52px'), '52px', 'Show Atlas brings back the strip');
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('atlas-peek')?.isConnected)), false, 'and the button is gone');

      // The toolbar button and Alt+Shift+S both run the same toggle.
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: false }));
      assert.equal(await until(async () => (await marginOf(page)) === '0px' && '0px'), '0px');
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: true }));
      assert.equal(await until(async () => (await marginOf(page)) === '52px' && '52px'), '52px', 'brought back, it is the strip again');

      // Hide from the open list's own button works the same way. Another tab was in front a moment ago,
      // so each click waits until a pointer there reaches the sidebar (pointerReaches).
      await pointerReaches(page, sideFrame(page), '.strip', { point: { x: 26, y: 600 } });
      await page.mouse.click(26, 600);
      assert.equal(await until(async () => (await marginOf(page)) === '240px' && '240px'), '240px', 'a click opens it again');
      await until(() => sideFrame(page).evaluate(() => !document.body.classList.contains('folded')));
      await clickInFrame(page, sideFrame(page), '#hide');
      assert.equal(await until(async () => (await marginOf(page)) === '0px' && '0px'), '0px', 'the list\'s hide button turns it off too');

      // The strip's New tab button opens Chrome's own new tab, the same as Chrome's + (Drew, 2026-11-29).
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: true, folded: true }));
      await until(async () => (await marginOf(page)) === '52px');
      await until(() => sideFrame(page).$('.strip [data-act="newtab"]'));
      // Both plus buttons on the strip are drawn the same (Drew, 2026-12-02).
      const pluses = await sideFrame(page).$$eval('.strip [data-act="newfold"], .strip [data-act="newtab"]', els => els.map(el => {
        const box = el.querySelector('svg').getBoundingClientRect();
        return JSON.stringify([el.querySelector('svg').innerHTML, box.width, box.height, getComputedStyle(el).color]);
      }));
      assert.equal(pluses.length, 2);
      assert.equal(pluses[0], pluses[1], 'New project and New tab use the same plus');
      // So is every button's hover box (Drew, 2026-12-02): tools, projects and tabs alike.
      const boxes = await sideFrame(page).$$eval('.strip > button', els => els.map(el => {
        const box = el.getBoundingClientRect();
        return `${el.className.split(' ')[0]} ${box.width}x${box.height} ${getComputedStyle(el).borderRadius}`;
      }));
      assert.ok(['iconbtn', 'pbtn', 'ticon'].every(kind => boxes.some(b => b.startsWith(kind))), boxes.join(', '));
      assert.deepEqual([...new Set(boxes.map(b => b.slice(b.indexOf(' ') + 1)))], ['36x36 8px'], boxes.join(', '));
      if (process.env.SHOT) {
        await page.mouse.move(26, (await sideFrame(page).$eval('.strip [data-act="newtab"]', el => el.getBoundingClientRect().top)) + 18);
        await page.screenshot({ path: process.env.SHOT, clip: { x: 0, y: 0, width: 120, height: 380 } });
      }
      const newTab = browser.waitForTarget(t => t.type() === 'page' && /newtab|new-tab-page/.test(t.url()), { timeout: 10_000 });
      await sideFrame(page).$eval('.strip [data-act="newtab"]', el => el.click());
      assert.ok(await newTab, 'the strip\'s New tab button opens a Chrome new tab');
    });
  } finally { server.close(); }
});
