// 0.5.0: Settings > Backup and Settings > Recently removed, in a real Chromium: empty Atlas and go back to a
// saved copy, restore from a downloaded file, and bring back a removed project and a removed Page with its
// picture. Skipped when puppeteer-core or the browser is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check().catch(() => null); if (value) return value; }
  return check();
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const all = seed => seed.evaluate(() => chrome.storage.local.get(null));
const ask = (page, type, payload = {}) => page.evaluate((t, p) => chrome.runtime.sendMessage({ type: t, ...p }), type, payload);

// One project with a saved tab, one Page with a picture in it, and one tab reminder.
async function fill(seed) {
  return seed.evaluate(async png => {
    const Store = await import(chrome.runtime.getURL('pages/pages-store.js'));
    const made = await chrome.runtime.sendMessage({ type: 'atlas.projects.create', title: 'Trip', open: false });
    const { doc } = await Store.createPage(chrome.runtime, chrome.storage.local, 'blank', { title: 'Lisbon' });
    const ref = 'atlas-img:0123456789abcdef0123456789abcdef';
    const pageKey = `atlas.page.${doc.id}`;
    const stored = (await chrome.storage.local.get(pageKey))[pageKey];
    stored.blocks = [...stored.blocks, { id: 'pic', kind: 'image', src: ref, caption: '' }];
    const model = (await chrome.storage.local.get('atlas.projects'))['atlas.projects'];
    model.projects[made.id].pageIds = [doc.id];
    model.projects[made.id].tabs = [{ url: 'https://example.com/', title: 'Example' }];
    await chrome.storage.local.set({ [pageKey]: stored, 'atlas.projects': model,
      'atlas.pageImg.0123456789abcdef0123456789abcdef': { src: png, savedAt: Date.now() } });
    await chrome.runtime.sendMessage({ type: 'atlas.reminders.addTab', url: 'https://example.com/', title: 'Example', at: Date.now() + 86400000 });
    return { project: made.id, page: doc.id };
  }, PNG);
}

test('Backup: lose everything, go back to a saved copy, then to a downloaded file', { skip, timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-'));
  await withExtension(async ({ browser, seed, base }) => {
    const ids = await fill(seed);
    const page = await browser.newPage();
    const problems = [];
    page.on('pageerror', e => problems.push(e.message));
    await page.goto(new URL('../projects/backup.html', base).href);
    await until(() => page.$eval('#last', el => /Nothing saved yet/.test(el.textContent)));
    await page.$eval('#copy-now', b => b.click());
    assert.ok(await until(() => page.$('#copies [data-a="ask"]')), 'the copy is listed');
    assert.match(await page.$eval('#last', el => el.textContent), /1 project, 1 Page, 1 picture/);
    const before = await all(seed);

    // A download, then the live data is lost.
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await page.$eval('#download', b => b.click());
    const file = await until(async () => fs.readdirSync(dir).find(f => /^atlas-backup-\d{4}-\d\d-\d\d\.json$/.test(f)));
    assert.ok(file, 'the file is named for its day');
    await sleep(500);
    const lose = keys => seed.evaluate(k => chrome.storage.local.remove(k), keys);
    await lose(['atlas.projects', 'atlas.reminders', `atlas.page.${ids.page}`, 'atlas.pageImg.0123456789abcdef0123456789abcdef']);
    assert.equal((await all(seed))[`atlas.page.${ids.page}`], undefined);

    // Restore asks first, and Cancel changes nothing.
    await page.$eval('#copies [data-a="ask"]', b => b.click());
    assert.match(await page.$eval('#copies', el => el.textContent), /What you have now is saved first/);
    await page.$eval('#copies [data-a="cancel"]', b => b.click());
    assert.equal((await all(seed))[`atlas.page.${ids.page}`], undefined);
    await page.$eval('#copies [data-a="ask"]', b => b.click());
    await page.$eval('#copies [data-a="yes"]', b => b.click());
    assert.ok(await until(() => page.$eval('#saved', el => /Atlas is back/.test(el.textContent))), await page.$eval('#saved', el => el.textContent));
    const after = await all(seed);
    for (const key of Object.keys(before).filter(k => /^atlas\.(page\.|pageImg\.)/.test(k))) assert.deepEqual(after[key], before[key], `${key} is back`);
    assert.deepEqual(after['atlas.projects'].projects[ids.project].tabs, before['atlas.projects'].projects[ids.project].tabs, 'the project is back with its tab');
    assert.equal(Object.values(after['atlas.reminders'])[0].url, 'https://example.com/', 'and the reminder');
    assert.equal((await ask(page, 'atlas.safety.list')).snapshots[0].reason, 'before-restore', 'what was there first is saved');

    // Lose it again, and use the file.
    await lose(['atlas.projects']);
    await (await page.$('#file')).uploadFile(path.join(dir, file));
    await page.waitForSelector('#file-row [data-a="yes"]');
    // Asking about a saved copy and cancelling leaves the file's own question alone.
    await page.$eval('#copies [data-a="ask"]', b => b.click());
    await page.$eval('#copies [data-a="cancel"]', b => b.click());
    await page.$eval('#file-row [data-a="yes"]', b => b.click());
    assert.ok(await until(() => page.$eval('#saved', el => /back to the backup/.test(el.textContent))), await page.$eval('#saved', el => el.textContent));
    assert.equal((await all(seed))['atlas.projects'].projects[ids.project].title, 'Trip');

    // A file that is no backup says so and changes nothing.
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{"app":"other"}');
    await (await page.$('#file')).uploadFile(bad);
    assert.ok(await until(() => page.$eval('#saved', el => /not an Atlas backup/.test(el.textContent))));
    assert.equal((await all(seed))['atlas.projects'].projects[ids.project].title, 'Trip');
    assert.deepEqual(problems, []);
  });
});

test('Recently removed: a project and a Page with a picture come back, and Delete asks', { skip, timeout: 90_000 }, async () => {
  await withExtension(async ({ browser, seed, base }) => {
    const ids = await fill(seed);
    const before = await all(seed);
    const page = await browser.newPage();
    await page.goto(new URL('../projects/removed.html', base).href);
    await until(() => page.$eval('#items', el => /Nothing removed/.test(el.textContent)));
    assert.ok((await ask(page, 'atlas.projects.remove', { id: ids.project })).ok);
    await page.evaluate(async id => {
      const Store = await import(chrome.runtime.getURL('pages/pages-store.js'));
      await Store.deletePage(chrome.runtime, chrome.storage.local, id);
    }, ids.page);
    assert.equal((await all(seed))[`atlas.page.${ids.page}`], undefined);
    assert.ok(await until(async () => (await page.$$('#items [data-a="restore"]')).length === 2), 'both are listed at once');
    const text = await page.$eval('#items', el => el.textContent);
    for (const part of [/Trip/, /Lisbon/, /30 days left/, /Project, 1 tab/]) assert.match(text, part);

    for (const name of ['Trip', 'Lisbon']) {
      await page.$eval(`[aria-label="Restore ${name}"]`, b => b.click());
      assert.ok(await until(() => page.$eval('#saved', (el, n) => el.textContent.includes(`${n} is back`), name)), `${name} is back`);
    }
    const after = await all(seed);
    assert.deepEqual(after['atlas.projects'].projects[ids.project].tabs, before['atlas.projects'].projects[ids.project].tabs);
    assert.deepEqual(after[`atlas.page.${ids.page}`].blocks, before[`atlas.page.${ids.page}`].blocks, 'the Page is whole, picture included');

    // Delete asks; Cancel keeps it.
    await ask(page, 'atlas.projects.remove', { id: ids.project });
    await until(() => page.$('[data-a="ask"]'));
    await page.$eval('[data-a="ask"]', b => b.click());
    await page.$eval('[data-a="cancel"]', b => b.click());
    assert.equal((await ask(page, 'atlas.trash.list')).items.length, 1);
    await page.$eval('[data-a="ask"]', b => b.click());
    await page.$eval('[data-a="yes"]', b => b.click());
    assert.ok(await until(async () => (await ask(page, 'atlas.trash.list')).items.length === 0));
    assert.ok(await until(() => page.$eval('#items', el => /Nothing removed/.test(el.textContent))));
  });
});

// Chrome's own folder window can't be used by a test, so this hands the page a real folder from the browser's
// private storage. The click, the saved choice, the writing, a reload, Save now and Stop are all real.
test('Backup: Choose folder saves a file there, survives a reload, and Stop leaves the file', { skip, timeout: 60_000 }, async () => {
  await withExtension(async ({ browser, seed, base }) => {
    await fill(seed);
    const page = await browser.newPage();
    const problems = [];
    page.on('pageerror', e => problems.push(e.message));
    await page.evaluateOnNewDocument(() => {
      window.showDirectoryPicker = async () => {
        window.__gesture = navigator.userActivation.isActive;
        return (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true });
      };
    });
    const read = () => page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked');
      const out = {};
      for await (const [name, handle] of dir.entries()) out[name] = await (await handle.getFile()).text();
      return out;
    });
    const url = new URL('../projects/backup.html', base).href;
    await page.goto(url);
    await until(() => page.$eval('#folder-desc', el => !/Checking/.test(el.textContent)));
    await page.click('#folder-pick');
    assert.ok(await until(() => page.$eval('#saved', el => /Saved to your backup folder/.test(el.textContent))), await page.$eval('#saved', el => el.textContent));
    assert.equal(await page.evaluate(() => window.__gesture), true, 'the folder window opens from the click');
    const files = await read();
    const names = Object.keys(files);
    assert.ok(names.length >= 1, 'a file is in the folder');
    assert.ok(Object.values(files).some(text => JSON.stringify(JSON.parse(text)).includes('Lisbon')), 'and it holds the Page');
    await page.reload();
    assert.ok(await until(() => page.$eval('#folder-save', el => !el.hidden)), 'the folder is remembered');
    await page.click('#folder-save');
    assert.ok(await until(() => page.$eval('#saved', el => /Saved to your backup folder/.test(el.textContent))));
    await page.click('#folder-stop');
    assert.ok(await until(() => page.$eval('#saved', el => /stopped saving/.test(el.textContent))));
    assert.ok(Object.keys(await read()).length >= names.length, 'the files stay');
    assert.deepEqual(problems, []);
  });
});
