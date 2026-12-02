// Drew, 2026-11-29: "we should have a settings icon that leads to a settings page at the bottom" of
// the sidebar. The gear sits at the bottom of the strip and in the open list's bottom bar; it opens
// Settings, whose switches and sliders change Atlas everywhere. Skipped when puppeteer-core or the
// browser is not installed.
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
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('the gear at the bottom of the strip opens Settings, and Settings changes Atlas', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.remove(['atlas.sidebar', 'atlas.prefs']));
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(url);
      await until(async () => (await marginOf(page)) === '52px');
      const frame = await until(() => sideFrame(page));
      await frame.waitForSelector('.strip [data-act="settings"]');
      const spot = await frame.evaluate(() => {
        const g = document.querySelector('.strip [data-act="settings"]').getBoundingClientRect();
        const h = document.querySelector('.strip [data-act="hide"]').getBoundingClientRect();
        return { gearBottom: g.bottom, hideTop: h.top, gearTop: g.top, height: innerHeight };
      });
      assert.ok(spot.height - spot.gearBottom < 24, 'the gear is at the very bottom of the strip');
      assert.ok(spot.gearTop >= spot.hideTop, 'below Hide');

      const opened = browser.waitForTarget(t => t.type() === 'page' && /\/projects\/settings\.html$/.test(t.url()), { timeout: 10_000 });
      await clickInFrame(page, frame, '.strip [data-act="settings"]');
      const target = await opened;
      assert.match(target.url(), /\/projects\/settings\.html$/, 'the gear opens Settings in a new tab');
      const settings = await target.page();
      await settings.waitForSelector('#shown');
      assert.equal(await settings.$eval('h1', h => h.textContent), 'Settings');
      assert.deepEqual(await settings.$$eval('.snav a', as => as.map(a => a.textContent)), ['General', 'Welcome back', 'Backup', 'Recently removed', 'Import notes']);

      // Sidebar width: the slider saves and the open list on the site takes it.
      await settings.$eval('#width', i => { i.value = '320'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); });
      assert.equal(await until(() => seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']?.width)), 320);
      assert.equal(await settings.$eval('#width-out', o => o.textContent), '320px');

      // Notes switches are saved for the sidebar and Pages to read.
      await settings.click('#recall');
      await settings.click('#remind');
      assert.deepEqual(await until(() => seed.evaluate(async () => (await chrome.storage.local.get('atlas.prefs'))['atlas.prefs'])), { recall: false, remind: false });
      assert.equal(await settings.$eval('#recall', b => b.getAttribute('aria-checked')), 'false');

      // Show Atlas off hides it on the site, with the Show Atlas button left in the bottom-left corner.
      await settings.click('#shown');
      await page.bringToFront();
      assert.equal(await until(async () => (await marginOf(page)) === '0px' && '0px'), '0px', 'Show Atlas off hides it on sites');
      assert.equal(await page.evaluate(() => document.elementFromPoint(26, innerHeight - 28)?.localName), 'atlas-peek');
      await settings.bringToFront();
      await settings.click('#shown');
      await page.bringToFront();
      assert.equal(await until(async () => (await marginOf(page)) === '52px' && '52px'), '52px', 'and on brings it back');

      // Drew, 2026-11-29: the top row (search, fold, hide, gear) felt cluttered. The top keeps search and
      // fold; Settings and Hide sit in a bar at the bottom of the open list, each with its name.
      await pointerReaches(page, sideFrame(page), '.strip', { point: { x: 26, y: 600 } });
      await page.mouse.click(26, 600);
      await until(async () => (await marginOf(page)) === '320px');
      const open = sideFrame(page);
      await open.waitForSelector('.bar #settings');
      const layout = await open.evaluate(() => ({
        top: [...document.querySelectorAll('.top > *')].map(e => e.id || e.className),
        bar: [...document.querySelectorAll('.bar button')].map(b => [b.id, b.textContent.trim()]),
        barBottom: document.querySelector('.bar').getBoundingClientRect().bottom, height: innerHeight,
      }));
      assert.deepEqual(layout.top, ['search', 'fold'], 'the top row is only search and fold');
      assert.deepEqual(layout.bar, [['settings', 'Settings'], ['remind', 'Remind me'], ['hide', 'Hide']], 'Settings, Remind me and Hide are named, at the bottom');
      assert.ok(layout.height - layout.barBottom < 2, 'the bar sits at the very bottom of the sidebar');
      await settings.close();
    });
  } finally {
    server.close();
  }
});
