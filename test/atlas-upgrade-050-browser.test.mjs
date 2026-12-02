// 0.5.0: a person updating from a version that is already out keeps everything. The old version makes a project,
// a Page and a reminder; the folder is replaced with this version and Chrome updates it in place. Nothing
// changes, the reminder still has its alarm, and a copy from before the update is there to go back to.
// The old versions come from git history (or from folders named in ATLAS_OLD_BUILDS, separated by ":").
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromePath, extension, puppeteerPath, skip, sleep } from './atlas-pages-headless.mjs';

const repo = path.resolve(extension, '..');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
const has = ref => { try { git('cat-file', '-e', `${ref}^{commit}`); return true; } catch { return false; } };
const OLD = process.env.ATLAS_OLD_BUILDS
  ? process.env.ATLAS_OLD_BUILDS.split(':').map(dir => ({ name: dir, copy: to => fs.cpSync(dir, to, { recursive: true }) }))
  : [['0.4.1', '0dffef7'], ['0.4.2', '8c101a2']].map(([name, ref]) => ({ name, missing: !has(ref), copy: to => {
    for (const file of git('ls-tree', '-r', '--name-only', ref, 'extension').toString().trim().split('\n')) {
      const target = path.join(to, path.relative('extension', file));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, git('show', `${ref}:${file}`));
    }
  } }));

async function until(check, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check().catch(() => null); if (value) return value; }
  return check();
}
function withKey(dir, key, version) {
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.key = key;
  if (version) manifest.version = version;
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
}

for (const old of OLD) {
  test(`updating from ${path.basename(old.name)} keeps every project, Page and reminder`, { skip: skip || (old.missing && 'this clone has no old commits'), timeout: 90_000 }, async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-upgrade-'));
    const live = path.join(base, 'live');
    const next = path.join(base, 'next');
    const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    fs.mkdirSync(live);
    old.copy(live);
    withKey(live, key);
    fs.cpSync(extension, next, { recursive: true });
    withKey(next, key, '9.9.9');

    const browser = await createRequire(import.meta.url)(puppeteerPath).launch({
      executablePath: chromePath, headless: true, userDataDir: path.join(base, 'profile'), enableExtensions: true, args: ['--no-first-run'] });
    try {
      const id = await browser.installExtension(live);
      const before = await browser.newPage();
      await before.goto(`chrome-extension://${id}/pages/page.html`);
      await until(() => before.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'atlas.projects.list' }))?.ok));
      const made = await before.evaluate(async () => {
        const Store = await import(chrome.runtime.getURL('pages/pages-store.js'));
        const Reminders = await import(chrome.runtime.getURL('pages/pages-reminders.js'));
        const project = await chrome.runtime.sendMessage({ type: 'atlas.projects.create', title: 'Trip', open: false });
        const { doc } = await Store.createPage(chrome.runtime, chrome.storage.local, 'blank', { title: 'Lisbon' });
        const model = (await chrome.storage.local.get('atlas.projects'))['atlas.projects'];
        model.projects[project.id].tabs = [{ url: 'https://example.com/', title: 'Example' }];
        model.projects[project.id].pageIds = [doc.id];
        await chrome.storage.local.set({ 'atlas.projects': model });
        const reminder = await Reminders.setReminder(chrome.storage.local, chrome.alarms,
          { pageId: doc.id, blockId: doc.blocks[0]?.id || 'b1', text: 'call the hotel', phrase: 'tomorrow', at: Date.now() + 86400000 });
        return { project: project.id, page: doc.id, reminder: reminder.id };
      });
      await sleep(800);
      const was = await before.evaluate(() => chrome.storage.local.get(null));
      assert.ok(was[`atlas.page.${made.page}`] && was['atlas.reminders'][made.reminder], 'the old version holds all three');

      fs.cpSync(next, live, { recursive: true });
      await browser.installExtension(live);
      await until(async () => (await browser.extensions()).get(id)?.version === '9.9.9');
      const page = await browser.newPage();
      await until(async () => { await page.goto(`chrome-extension://${id}/projects/backup.html`); return page.$('#copies'); });
      const list = await until(async () => {
        const got = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.safety.list' }));
        return got?.snapshots?.some(s => s.reason === 'update') && got;
      });
      assert.ok(list?.ok, 'the copy from before the update is there');
      const copy = list.snapshots.find(s => s.reason === 'update');
      assert.deepEqual([copy.counts.projects, copy.counts.pages], [1, 1]);

      const now = await page.evaluate(() => chrome.storage.local.get(null));
      assert.deepEqual(now[`atlas.page.${made.page}`], was[`atlas.page.${made.page}`], 'the Page is exactly as it was');
      const project = now['atlas.projects'].projects[made.project];
      assert.deepEqual([project.title, project.tabs, project.pageIds],
        ['Trip', was['atlas.projects'].projects[made.project].tabs, [made.page]], 'and the project');
      assert.equal(now['atlas.reminders'][made.reminder].text, 'call the hotel', 'and the reminder');
      assert.ok(await until(() => page.evaluate(async rid => Boolean(await chrome.alarms.get(`atlas.reminder.${rid}`)), made.reminder)), 'which will still ring');

      // The copy really goes back.
      await page.evaluate(() => chrome.storage.local.remove(['atlas.projects', 'atlas.reminders']));
      const back = await page.evaluate(cid => chrome.runtime.sendMessage({ type: 'atlas.safety.restore', id: cid }), copy.id);
      assert.ok(back.ok, JSON.stringify(back.error));
      const restored = await page.evaluate(() => chrome.storage.local.get(null));
      assert.deepEqual(restored['atlas.projects'].projects[made.project].tabs, project.tabs);
      assert.equal(restored['atlas.reminders'][made.reminder].text, 'call the hotel');
    } finally {
      await browser.close();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}
