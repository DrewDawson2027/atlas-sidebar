// The trimmed add-on loads cleanly in Chrome for Testing: the service worker starts, every
// extension page opens with no script error and no failed file request, the settings pages
// only link to pages that exist, and the toolbar shortcut is registered under its new name.
// Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { extension, skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PAGES = ['projects/settings.html', 'projects/welcome.html', 'projects/welcome-settings.html', 'projects/backup.html', 'projects/removed.html', 'pages/page.html', 'pages/import.html', 'onpage/sidebar.html'];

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

// Drew, 2026-11-30: Chrome puts an "Atlas / Customize Chrome" bar along the bottom of any new tab an
// add-on replaces, and no add-on can turn it off; "we dont want that on anyones chrome". So a new tab
// is Chrome's own page again: the manifest replaces nothing, asks for no search or topSites, and the
// sidebar comes back on the first website.
test('a new tab is Chrome\'s own page, and the sidebar is on the site it goes to', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ browser, seed }) => {
    const manifest = await seed.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.chrome_url_overrides, undefined, 'Atlas does not replace the new tab page');
    assert.ok(!manifest.permissions.includes('search') && !manifest.permissions.includes('topSites'), 'and asks for nothing the old new tab needed');
    const page = await browser.newPage();
    await page.goto('chrome://newtab/');
    await sleep(800);
    assert.match(page.url(), /^chrome:\/\/(new-tab-page|newtab)\//, `the new tab is Chrome's own (${page.url()})`);
    assert.ok(!page.frames().some(f => /onpage\/sidebar\.html/.test(f.url())), 'Chrome keeps add-ons off its own new tab');
    // Going somewhere from it, the sidebar is there.
    const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Site</title><h1>A site</h1>'); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
      let found = false;
      for (let i = 0; i < 40 && !found; i++) { found = page.frames().some(f => /onpage\/sidebar\.html/.test(f.url())); if (!found) await sleep(150); }
      assert.ok(found, 'the sidebar is on the site the new tab went to');
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
});

test('the shortcut is registered as toggle-sidebar and nothing asks for the old native app', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ seed }) => {
    const commands = await seed.evaluate(() => chrome.commands.getAll());
    assert.deepEqual(commands.filter(c => c.name !== '_execute_action').map(c => c.name), ['toggle-sidebar']);
    const manifest = await seed.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.name, 'Atlas');
    assert.ok(!manifest.permissions.includes('nativeMessaging'));
    // chrome.scripting needs explicit host access even though the declared content script already
    // runs on the same http/https sites; without it, existing tabs cannot be reached after install.
    assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);
  });
});
