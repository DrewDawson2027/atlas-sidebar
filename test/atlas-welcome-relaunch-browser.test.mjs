// Hands-on pass, 2026-11-29: quitting the Atlas Test browser and opening it again never showed
// Welcome back. Chrome loads an add-on given with --load-extension fresh on every start, so it
// reports an install each time and never sends onStartup. Here a real browser with a project
// saved is quit and started again on the same profile: Welcome back opens and offers it.
// Skipped when puppeteer-core or the browser is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extension, skip, sleep } from './atlas-pages-headless.mjs';

const chromePath = process.env.ATLAS_TEST_CHROME || path.join(os.homedir(),
  '.cache/puppeteer/chrome/mac_arm-157.0.8103.50/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const puppeteerPath = fs.existsSync(path.resolve(extension, '../node_modules/puppeteer-core'))
  ? path.resolve(extension, '../node_modules/puppeteer-core') : '/opt/homebrew/lib/node_modules/lighthouse/node_modules/puppeteer-core';

test('quit and start again: Welcome back offers the saved project', { skip, timeout: 90_000 }, async () => {
  const puppeteer = createRequire(import.meta.url)(puppeteerPath);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-welcome-'));
  const open = [];
  const launch = () => puppeteer.launch({ executablePath: chromePath, headless: true, userDataDir: profile, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run'] }).then(b => { open.push(b); return b; });
  try {
    let browser = await launch();
    const worker = await browser.waitForTarget(t => t.type() === 'service_worker', { timeout: 20_000 });
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    const page = await browser.newPage();
    await page.goto(`${base}/pages/page.html`);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.projects.create', title: 'Trip', color: 'blue', open: false }));
    await page.evaluate(async () => {
      const m = (await chrome.storage.local.get('atlas.projects'))['atlas.projects'];
      for (const p of Object.values(m.projects)) p.tabs = [{ url: 'https://en.wikipedia.org/wiki/Lisbon', title: 'Lisbon' }];
      await chrome.storage.local.set({ 'atlas.projects': m });
    });
    await sleep(500);
    await browser.close();

    browser = await launch();
    const welcome = await browser.waitForTarget(t => t.url().includes('/projects/welcome.html'), { timeout: 20_000 }).catch(() => null);
    assert.ok(welcome, 'Welcome back opened on the next start');
    const tab = await welcome.page();
    await sleep(800);
    assert.match(await tab.evaluate(() => document.body.innerText), /Trip/);
    await browser.close();

    // A real first install, with nothing saved, opens no Welcome back.
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-welcome-fresh-'));
    const b2 = await puppeteer.launch({ executablePath: chromePath, headless: true, userDataDir: fresh, ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run'] });
    await sleep(4000);
    assert.ok(!(await b2.pages()).some(p => p.url().includes('/projects/welcome.html')), 'no Welcome back on a first install');
    await b2.close();
    fs.rmSync(fresh, { recursive: true, force: true });
  } finally {
    for (const b of open) await b.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
