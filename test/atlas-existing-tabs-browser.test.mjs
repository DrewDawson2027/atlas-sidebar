// Tabs already open when Atlas is installed or updated have no declared content script. Installing
// reaches back into them, and the toolbar button puts the sidebar into one it somehow missed. An
// update replaces the old orphaned copy instead of stacking a second sidebar. Skipped when
// puppeteer-core or Chrome for Testing is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromePath, extension, puppeteerPath, skip, sleep } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function withoutExtension(body) {
  const puppeteer = createRequire(import.meta.url)(puppeteerPath);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-existing-tabs-'));
  const browser = await puppeteer.launch({
    executablePath: chromePath, headless: true, userDataDir: profile, enableExtensions: true, args: ['--no-first-run']
  });
  try { return await body({ browser }); }
  finally {
    await browser.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const sidebarState = page => page.evaluate(() => ({
  sidebars: document.querySelectorAll('atlas-sidebar').length,
  retired: document.querySelectorAll('atlas-retired').length,
  peeks: document.querySelectorAll('atlas-peek').length,
  margin: getComputedStyle(document.documentElement).marginLeft,
}));
async function sidebarWorker(browser, id) {
  const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`), { timeout: 20_000 });
  return target.worker();
}
async function extensionVersion(browser, id) {
  return (await browser.extensions()).get(id)?.version;
}

test('installing Atlas puts one sidebar into a tab that was already open', { skip, timeout: 60_000 }, async () => {
  const server = await site();
  try {
    await withoutExtension(async ({ browser }) => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
      assert.equal((await sidebarState(page)).sidebars, 0, 'the pre-existing tab starts without Atlas');
      const id = await browser.installExtension(extension);
      await sidebarWorker(browser, id);
      const state = await until(async () => {
        const now = await sidebarState(page);
        return now.sidebars === 1 && now.margin === '52px' ? now : false;
      });
      assert.ok(state, 'install-time injection drew the strip in the already-open tab');
      assert.equal(state.retired, 0, 'a first install has nothing stale to retire');
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('the toolbar button injects a missing sidebar and always shows it', { skip, timeout: 60_000 }, async () => {
  const server = await site();
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-no-install-injection-'));
  try {
    // Only the arrangement is changed in this copy: install-time injection is turned off so the tab
    // stays script-less. The toolbar path under test is the real one, unchanged.
    fs.cpSync(extension, fixture, { recursive: true });
    const servicePath = path.join(fixture, 'projects/projects-service.js');
    const service = fs.readFileSync(servicePath, 'utf8');
    const call = 'void injectIntoOpenTabs(api).catch(() => {});';
    assert.ok(service.includes(call), 'the fixture can turn off install-time injection');
    fs.writeFileSync(servicePath, service.replace(call, 'void 0;'));

    await withoutExtension(async ({ browser }) => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
      const id = await browser.installExtension(fixture);
      const worker = await sidebarWorker(browser, id);
      await sleep(700);
      assert.equal((await sidebarState(page)).sidebars, 0, 'the fixture leaves the pre-existing tab script-less');
      await worker.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false } }));

      await (await browser.extensions()).get(id).triggerAction(page);
      let state = await until(async () => {
        const now = await sidebarState(page);
        return now.sidebars === 1 && now.margin === '52px' ? now : false;
      });
      assert.ok(state, 'the click injected the sidebar and showed it');
      const shown = await worker.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']?.shown);
      assert.equal(shown, true, 'the click never hides a sidebar it had to inject');

      await (await browser.extensions()).get(id).triggerAction(page);
      state = await until(async () => {
        const now = await sidebarState(page);
        return now.margin === '0px' && now.sidebars === 1 ? now : false;
      });
      assert.ok(state, 'once the script is there, the next click toggles as before');
    });
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('updating Atlas replaces the orphaned sidebar in an existing tab with one working copy', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-update-test-'));
  try {
    // One Chrome extension identity needs one manifest key. The first copy is exactly HEAD's 0.4.1
    // extension plus that key; after it is installed the same directory is replaced in place with the
    // working copy at a bumped version, which makes Extensions.loadUnpacked perform an update.
    const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const updatePath = path.join(base, 'update-copy');
    const headPath = path.join(base, 'head-copy');
    fs.mkdirSync(updatePath);
    fs.mkdirSync(headPath);
    const files = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', 'extension'], { cwd: path.resolve(extension, '..'), encoding: 'utf8' }).trim().split('\n');
    for (const file of files) {
      const rel = path.relative('extension', file);
      const target = path.join(updatePath, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, execFileSync('git', ['show', `HEAD:${file}`], { cwd: path.resolve(extension, '..') }));
    }
    const oldManifest = JSON.parse(fs.readFileSync(path.join(updatePath, 'manifest.json'), 'utf8'));
    oldManifest.key = key;
    fs.writeFileSync(path.join(updatePath, 'manifest.json'), JSON.stringify(oldManifest, null, 2));

    fs.cpSync(extension, headPath, { recursive: true });
    const newManifest = JSON.parse(fs.readFileSync(path.join(headPath, 'manifest.json'), 'utf8'));
    newManifest.key = key;
    newManifest.version = '9.9.9';
    fs.writeFileSync(path.join(headPath, 'manifest.json'), JSON.stringify(newManifest, null, 2));

    await withoutExtension(async ({ browser }) => {
      const id = await browser.installExtension(updatePath);
      await sidebarWorker(browser, id);
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
      let state = await until(async () => {
        const now = await sidebarState(page);
        return now.sidebars === 1 && now.margin === '52px' ? now : false;
      });
      assert.ok(state, '0.4.1 drew its sidebar before the update');

      fs.cpSync(headPath, updatePath, { recursive: true });
      await browser.installExtension(updatePath);
      await until(async () => await extensionVersion(browser, id) === '9.9.9');
      state = await until(async () => {
        const now = await sidebarState(page);
        return now.sidebars === 1 && now.retired === 1 && now.margin === '52px' ? now : false;
      });
      assert.ok(state, 'the update left exactly one visible sidebar and the right strip margin');

      const seed = await browser.newPage();
      await seed.goto(`chrome-extension://${id}/pages/page.html`);
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: false } }));
      state = await until(async () => {
        const now = await sidebarState(page);
        return now.margin === '0px' && now.peeks === 1 ? now : false;
      });
      assert.ok(state, 'the replacement sidebar answers storage changes after the update');
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true } }));
      state = await until(async () => {
        const now = await sidebarState(page);
        return now.margin === '52px' ? now : false;
      });
      assert.ok(state, 'and comes back at the strip width');
    });
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  }
});
