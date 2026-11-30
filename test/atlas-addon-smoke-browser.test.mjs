// The trimmed add-on loads cleanly in Chrome for Testing: the service worker starts, every
// extension page opens with no script error and no failed file request, the settings pages
// only link to pages that exist, and the toolbar shortcut is registered under its new name.
// Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extension, skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PAGES = ['newtab/newtab.html', 'projects/settings.html', 'projects/welcome.html', 'projects/welcome-settings.html', 'sessions/import.html', 'pages/page.html', 'onpage/sidebar.html'];

test('every extension page opens with no error or missing file', { skip, timeout: 120_000 }, async () => {
  await withExtension(async ({ browser, base }) => {
    const root = base.replace('pages/page.html', '');
    for (const rel of PAGES) {
      const page = await browser.newPage();
      const problems = [];
      page.on('pageerror', error => problems.push(`error: ${error.message}`));
      page.on('requestfailed', request => problems.push(`failed: ${request.url()}`));
      page.on('response', response => { if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`); });
      await page.goto(root + rel, { waitUntil: 'load' });
      await sleep(400);
      assert.deepEqual(problems, [], `${rel} loads cleanly`);
      const links = await page.$$eval('a[href]', anchors => anchors.map(a => a.getAttribute('href')).filter(h => !/^(https?:|chrome:|#|mailto:)/.test(h)));
      for (const href of links) {
        const target = path.normalize(path.join(path.dirname(rel), href.split(/[?#]/)[0]));
        assert.ok(fs.existsSync(path.join(extension, target)), `${rel} links to ${href}, which exists`);
      }
      await page.close();
    }
  });
});

// Drew, 2026-11-28: a new tab should look like Chrome's own, not an Atlas page. Drew, 2026-11-26 and
// 2026-11-29: the sidebar must not vanish on a new tab. Chrome lets no add-on draw on its own new tab,
// so Atlas's new tab copies Chrome's layout (a search box over the most visited sites), lists nothing
// of Atlas's own, and the sidebar sits beside it.
test('a new tab looks like Chrome\'s, with the sidebar beside it', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ browser, seed }) => {
    await seed.evaluate(async () => {
      const Model = await import('/pages/pages-model.js');
      await chrome.storage.local.set({ 'atlas.page.p1': Model.blankPage({ id: 'p1', title: 'Open note' }), 'atlas.sidebar': { shown: true, folded: false, width: 300, note: 'p1', noteWidth: 400 } });
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('chrome://newtab/');
    await sleep(800);
    assert.match(page.url(), /newtab\/newtab\.html|chrome:\/\/newtab/);
    assert.equal(await page.title(), 'New Tab');
    // Its tab icon is see-through, not Atlas's A (Drew, 2026-11-29).
    const icon = await page.$eval('link[rel="icon"]', l => l.href);
    assert.match(icon, /\/newtab\/blank-32\.png$/);
    assert.equal(await page.evaluate(async href => {
      const bmp = await createImageBitmap(await (await fetch(href)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
      c.drawImage(bmp, 0, 0);
      return c.getImageData(0, 0, bmp.width, bmp.height).data.filter((v, i) => i % 4 === 3 && v !== 0).length;
    }, icon), 0, 'every pixel of the tab icon is clear');
    const frame = page.frames().find(f => /onpage\/sidebar\.html/.test(f.url()));
    assert.ok(frame, 'the sidebar is on the new tab');
    assert.ok(!page.frames().some(f => /pages\/page\.html/.test(f.url())), 'but not the open note, which waits for the next site');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).marginLeft), '300px');
    await frame.waitForSelector('[data-act="new"]');
    // The new tab is in Open tabs at once, as New Tab with a plain page icon (Drew, 2026-11-29: it
    // didn't show until something was searched).
    await frame.waitForFunction(() => [...document.querySelectorAll('.trow.loose')].some(r => /New Tab/.test(r.textContent) && r.querySelector('svg.blankfav')), { timeout: 8000 });
    assert.equal(await page.$eval('#q', i => i.placeholder), 'Search or type a URL', 'a search box like Chrome\'s');
    // Google's logo is Google's trademark, and the Web Store bars pages that pass as Chrome's own.
    assert.equal(await page.$('.logo, img[src*="googlelogo"]'), null, 'no Google logo');
    assert.ok(await page.$('#tiles'), 'and a row for the most visited sites');
    // Add shortcut works like Chrome's: the new shortcut shows, and its x removes it.
    await page.click('#add-tile');
    await page.type('#add-name', 'Example');
    await page.type('#add-url', 'example.org');
    await page.click('#add-done');
    await page.waitForFunction(() => [...document.querySelectorAll('.tile .name')].some(n => n.textContent === 'Example'));
    await page.$eval('.tile[href="https://example.org"] .remove', b => b.click());
    await page.waitForFunction(() => ![...document.querySelectorAll('.tile .name')].some(n => n.textContent === 'Example'));
    assert.equal(await page.$('#recent'), null, 'and no Atlas list of its own');
    assert.ok((await page.content()).indexOf('Your recent Pages') === -1);
    // An address opens it; anything else is a search with the browser's search engine.
    await page.type('#q', 'example.com');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hostname === 'example.com', { timeout: 15_000 }).catch(() => {});
    assert.match(page.url(), /^https:\/\/example\.com\//);
    assert.deepEqual(errors, []);
  });
});

test('the shortcut is registered as toggle-sidebar and nothing asks for the old native app', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ seed }) => {
    const commands = await seed.evaluate(() => chrome.commands.getAll());
    assert.deepEqual(commands.filter(c => c.name !== '_execute_action').map(c => c.name), ['toggle-sidebar']);
    const manifest = await seed.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.name, 'Atlas');
    assert.ok(!manifest.permissions.includes('nativeMessaging'));
    assert.equal(manifest.host_permissions, undefined);
  });
});
