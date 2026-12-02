// Drew, 2026-11-20, testing in Chrome for Testing: making a project opened an empty Atlas Home
// tab, the folded rail's "+" unfolded the whole sidebar without adding anything, and a Page
// opened in a new tab instead of beside the site. In a real Chromium with the extension: none
// of these open a tab, the "+" adds a project and stays folded, and a Page opens in the note
// panel (atlas.sidebar.note). Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const read = (tab, key) => tab.evaluate(async key => (await chrome.storage.local.get(key))[key], key);
const tabCount = tab => tab.evaluate(async () => (await chrome.tabs.query({})).length);
const projectTitles = async tab => {
  const model = await read(tab, 'atlas.projects');
  return (model?.order || []).map(id => model.projects[id].title);
};

test('sidebar: New project, the folded "+" and a Page row open no tab', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const sidebarUrl = base.replace('/pages/page.html', '/onpage/sidebar.html');
  // Pinned open (the list starts as its strip since 2026-11-28).
  await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 280 } }));
  const side = await browser.newPage();
  const errors = [];
  side.on('pageerror', error => errors.push(error.message));
  await side.goto(sidebarUrl);
  await side.waitForSelector('[data-act="new"]');
  const before = await tabCount(seed);

  await side.click('[data-act="new"]');
  await side.waitForSelector('input[data-edit="new"]');
  await side.type('input[data-edit="new"]', 'Trip');
  await side.keyboard.press('Enter');
  await sleep(800);
  assert.deepEqual(await projectTitles(seed), ['Trip'], 'the project is saved');
  assert.equal(await tabCount(seed), before, 'making a project opens no tab');

  await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: true, width: 280 } }));
  await side.waitForSelector('[data-act="newfold"]');
  await side.click('[data-act="newfold"]');
  await sleep(800);
  assert.deepEqual(await projectTitles(seed), ['Trip', 'New project'], 'the "+" adds a project right away');
  assert.equal((await read(seed, 'atlas.sidebar')).folded, true, 'and the sidebar stays folded');
  assert.equal(await tabCount(seed), before);

  await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 280 } }));
  // Layout C (Drew, 2026-12-01): no "New Page" or "Add this tab" row repeats inside a project. Its menu
  // makes a Page in it, and the Pages section makes one in no project.
  await side.waitForSelector('.prow .more');
  assert.deepEqual(await side.$$eval('section.proj .body', els => els.map(el => /New Page|Add this tab/.test(el.textContent))), [false]);
  const labels = await side.$$eval('#list > section > .label', els => els.map(el => el.textContent.trim()));
  assert.deepEqual(labels, ['Projects', 'Pages', 'Tabs'], 'one section each, in this order');
  assert.deepEqual(await side.$$eval('#list > section > .label + .addrow', els => els.map(el => el.textContent.trim())), ['New project', 'New Page', 'New tab'], 'each starts with its own New row');
  const pageCount = () => seed.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).filter(k => k.startsWith('atlas.page.')).length);
  const pagesBefore = await pageCount();
  await side.$eval('[data-act="newloose"]', el => { el.click(); el.click(); });
  await sleep(800);
  assert.equal(await pageCount() - pagesBefore, 1, 'a double click makes one Page');
  const loose = (await read(seed, 'atlas.sidebar')).note;
  assert.match(loose || '', /\S/, 'New Page opens a Page beside the site');
  await side.waitForSelector(`section.notesec [data-page="${loose}"]`);
  assert.equal(await tabCount(seed), before, 'and opens no tab');
  await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 280, note: null } }));
  await side.$eval('.prow .more', el => el.click());
  await side.waitForSelector('.menu [data-m="newpage"]');
  await side.$eval('.menu [data-m="newpage"]', el => el.click());
  await sleep(800);
  const note = (await read(seed, 'atlas.sidebar')).note;
  assert.match(note || '', /\S/, 'the new Page opens in the note panel');
  assert.equal(await tabCount(seed), before, 'a new Page opens no tab');

  await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 280, note: null } }));
  await side.waitForSelector(`[data-act="page"][data-page="${note}"]`);
  await side.click(`[data-act="page"][data-page="${note}"]`);
  await sleep(600);
  assert.equal((await read(seed, 'atlas.sidebar')).note, note, 'a Page row opens that Page beside the site');
  assert.equal(await tabCount(seed), before, 'a Page row opens no tab');
  assert.deepEqual(errors, []);
}));
