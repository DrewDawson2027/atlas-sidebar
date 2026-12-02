// BLD-102: every Page is reachable from the sidebar. Pages that belong to no project (imported
// notes, notes added through the notes folder, Pages of a removed project) are listed under
// "Pages" below the projects, newest first, five at a time with "Show N more", and the sidebar's
// search finds them by title and by the words inside them. Skipped when puppeteer-core or the
// browser is not installed.
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const sideFrame = page => page.frames().find(frame => /\/onpage\/sidebar\.html/.test(frame.url()));
const noteFrame = page => page.frames().find(frame => /\/pages\/page\.html\?/.test(frame.url()) && /embed=1/.test(frame.url()));
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
// The list redraws when tabs change; a click that lands mid-redraw is lost (sidebar.js says so), so
// under a loaded test run a click is tried again until what it should do has happened.
async function clickUntil(frame, selector, done, tries = 4) {
  for (let i = 0; i < tries; i++) {
    if (await done()) return true;
    await frame.click(selector).catch(() => {});
    if (await until(done, 2000)) return true;
  }
  return done();
}
function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Lab site</title></head><body style="margin:0;font:16px system-ui"><h1>Lab site</h1><p>Protocols for the week.</p></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const LOOSE = [
  ['Zebrafish lab', 'Count the embryos at 24 hours'], ['Thermodynamics review', 'Entropy always grows'],
  ['Spanish vocab', 'la biblioteca'], ['Essay outline', 'Thesis first'], ['Office hours', 'Ask about the curve'],
  ['Reading list', 'Chapter four'], ['Club budget', 'Pizza for twelve']
];

test('Pages in no project are listed and searchable in the sidebar', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      const send = (type, msg = {}) => seed.evaluate((type, msg) => chrome.runtime.sendMessage({ type, ...msg }), type, msg);
      // A project with its own Page, and a project that is then removed: its Page stays stored.
      const chem = await send('atlas.projects.create', { title: 'Chem', open: false });
      await send('atlas.projects.newPage', { id: chem.id });
      const gone = await send('atlas.projects.create', { title: 'Old club', open: false });
      const orphan = await send('atlas.projects.newPage', { id: gone.id });
      await send('atlas.projects.remove', { id: gone.id });
      // Imported-style Pages, made the way Import makes them, oldest first.
      const ids = await seed.evaluate(async notes => {
        const Store = await import('/pages/pages-store.js');
        const Model = await import('/pages/pages-model.js');
        const made = [];
        for (const [title, text] of notes) {
          const { doc } = await Store.createPage(chrome.runtime, chrome.storage.local, 'blank', { title });
          await Store.mutate(chrome.storage.local, doc.id, current => ({ ...current, blocks: [Model.newBlock('para', { block: Model.makeId('block') }), { id: 'line', kind: 'para', runs: [{ text }] }] }));
          made.push(doc.id);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        return made;
      }, LOOSE);
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 260, note: null, noteWidth: 420, bare: false } }));
      for (const open of await browser.pages()) if (open !== seed) await open.close().catch(() => {});

      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(url);
      const side = await until(() => sideFrame(page), 10_000);
      // The list widens back from the strip when a note closes; a click mid-resize can miss the box.
      const searchFocused = () => side.$eval('#q', node => document.hasFocus() && document.activeElement === node).catch(() => false);
      assert.ok(side, 'the sidebar is on the site');
      const section = await until(() => side.$('section.notesec'));
      assert.ok(section, 'Pages in no project have a section in the list');
      const rows = () => side.$$eval('section.notesec .pgrow .ttl', nodes => nodes.map(node => node.textContent));
      assert.deepEqual(await side.$eval('section.notesec .label', node => [node.firstChild.textContent.trim(), node.querySelector('.n').textContent]), ['Pages', '8']);
      // Newest first; five shown and the rest one click away.
      assert.deepEqual(await rows(), ['Club budget', 'Reading list', 'Office hours', 'Essay outline', 'Spanish vocab']);
      assert.equal(await side.$eval('[data-act="morenotes"]', node => node.textContent.trim()), 'Show 3 more');
      await clickUntil(side, '[data-act="morenotes"]', async () => (await rows()).length === 8);
      const all = await rows();
      assert.equal(all.length, 8);
      assert.ok(all.includes('Zebrafish lab') && all.includes('Untitled'), `every loose Page is listed, the removed project's too: ${all}`);
      assert.equal(await side.$eval('[data-act="morenotes"]', node => node.textContent.trim()), 'Show fewer');
      // The Chem project's own Page is not repeated here.
      const listed = await side.$$eval('section.notesec .pgrow', nodes => nodes.map(node => node.dataset.page));
      assert.ok(listed.includes(orphan.pageId), 'the removed project\'s Page is listed');
      assert.equal(listed.filter(id => ids.includes(id)).length, 7);
      await page.mouse.move(130, 720);
      await sleep(300);
      await page.screenshot({ path: path.join(process.env.ATLAS_SHOTS || os.tmpdir(), 'bld102-sidebar-loose-pages.png') });

      // A row opens its Page in the note panel beside the site.
      await clickUntil(side, `section.notesec .pgrow[data-page="${ids[1]}"]`, () => noteFrame(page));
      const frame = await until(() => noteFrame(page), 10_000);
      assert.ok(frame, 'the Page opens beside the site');
      assert.match(frame.url(), new RegExp(`id=${ids[1]}`));
      await frame.waitForSelector('[data-rich="line"]');

      // With a note open at this width the list tucks to the strip (STATUS decision); close the
      // note so the list and its search box are back.
      await send('atlas.sidebar.set', { note: null });
      assert.ok(await until(() => side.$eval('#q', node => node.offsetParent !== null).catch(() => false)), 'the list is back');

      // Search finds a loose Page by the words inside it, and by its title.
      assert.ok(await clickUntil(side, '#q', searchFocused), 'the search box takes the typing');
      await page.keyboard.type('embryos');
      const found = await until(async () => {
        const texts = await side.$$eval('.rrow', nodes => nodes.map(node => node.textContent.replace(/\s+/g, ' ').trim()));
        return texts.some(text => text.includes('Zebrafish lab')) && texts;
      });
      assert.ok(found, `a word inside a loose Page finds it: q=${await side.$eval('#q', node => node.value)} list=${await side.$eval('#list', node => node.textContent.replace(/\s+/g, ' ').slice(0, 300))}`);
      assert.equal(await side.$('.noresults'), null);
      assert.match(found.join(' | '), /Count the embryos at 24 hours/);
      assert.ok(await side.$$eval('.rgroup', nodes => nodes.some(node => /^Pages/.test(node.textContent.trim()))), 'under a Pages group');
      await page.keyboard.press('Enter');
      assert.ok(await until(() => noteFrame(page)?.url().includes(`id=${ids[0]}`)), 'Enter opens it beside the site');

      await send('atlas.sidebar.set', { note: null });
      assert.ok(await until(() => side.$eval('#q', node => node.offsetParent !== null).catch(() => false)), 'the list is back');
      assert.equal(await side.$eval('#q', node => node.value), '', 'opening a result clears the search');
      assert.ok(await clickUntil(side, '#q', searchFocused), 'the search box takes the typing');
      await page.keyboard.type('thermo');
      const byTitle = await until(async () => {
        const texts = await side.$$eval('.rrow', nodes => nodes.map(node => node.textContent.replace(/\s+/g, ' ').trim()));
        return texts.some(text => text.includes('Thermodynamics review')) && texts;
      });
      assert.ok(byTitle, 'a loose Page is found by its title');
    });
  } finally {
    server.close();
  }
});
