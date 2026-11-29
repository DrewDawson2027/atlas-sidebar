// The trimmed add-on loads cleanly in Chrome for Testing: the service worker starts, every
// extension page opens with no script error and no failed file request, the settings pages
// only link to pages that exist, and the toolbar shortcut is registered under its new name.
// Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extension, skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const PAGES = ['projects/welcome.html', 'projects/welcome-settings.html', 'sessions/import.html', 'pages/page.html', 'onpage/sidebar.html'];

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

// Drew, 2026-11-28: every new tab was Atlas's page, and Chrome asked "Change back to Google?" each
// time. A new tab is Chrome's own again: the manifest overrides nothing, so there is no prompt.
test('a new tab is Chrome\'s own page, not Atlas\'s', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ browser, seed }) => {
    const manifest = await seed.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.chrome_url_overrides, undefined, 'Atlas does not replace the new tab page');
    const page = await browser.newPage();
    await page.goto('chrome://newtab/');
    await sleep(800);
    assert.ok(!page.url().startsWith('chrome-extension://'), `the new tab is Chrome's (${page.url()})`);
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
