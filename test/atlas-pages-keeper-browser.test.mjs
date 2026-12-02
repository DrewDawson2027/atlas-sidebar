// BLD-109: the keeper (BLD-100) held typed text only. A Page closed right after a table cell, a
// checklist item, a new block or a to-do tick must keep those too, and the notes-folder file must
// follow a keeper save. Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const BLOCKS = [
  { id: 'l1', kind: 'para', runs: [{ text: 'Start' }] },
  { id: 't1', kind: 'todo', done: false, runs: [{ text: 'Buy milk' }] },
  {
    id: 'tb', kind: 'table', title: 'Table', collapsed: false,
    columns: [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'c2', name: 'Notes', type: 'text' }],
    rows: [{ id: 'r1', cells: {} }], views: [{ id: 'v1', name: 'All' }], view: 'v1'
  },
  { id: 'ck', kind: 'list', title: 'Checklist', collapsed: false, items: [{ id: 'i1', text: 'one', done: false }] }
];
const seedPage = (seed, id) => seed.evaluate(async (id, blocks) => {
  const Model = await import('/pages/pages-model.js');
  await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, title: 'Notes' }), blocks } });
}, id, BLOCKS);
const stored = (seed, id) => seed.evaluate(async id => (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`], id);
async function open(browser, base, id) {
  const page = await browser.newPage();
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-rich="l1"]');
  return page;
}

test('a table cell being typed when the Page closes is kept', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seedPage(seed, 'cell');
  const page = await open(browser, base, 'cell');
  await page.focus('td[data-col-id="c1"]');
  await page.keyboard.type('Zebrafish');
  assert.ok(await page.$('input.cell-input'), 'the cell is open for typing');
  await page.close();
  const cell = async () => (await stored(seed, 'cell')).blocks.find(block => block.id === 'tb').rows[0].cells.c1;
  assert.equal(await until(async () => (await cell()) === 'Zebrafish' && 'ok'), 'ok', `the cell keeps its words: ${await cell()}`);
}));

test('a checklist item being typed when the Page closes is kept', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seedPage(seed, 'item');
  const page = await open(browser, base, 'item');
  await page.click('input.check-text');
  await page.keyboard.press('End');
  await page.keyboard.type(' two');
  await page.close();
  const text = async () => (await stored(seed, 'item')).blocks.find(block => block.id === 'ck').items[0].text;
  assert.equal(await until(async () => (await text()) === 'one two' && 'ok'), 'ok', `the item keeps its words: ${await text()}`);
}));

test('a to-do tick and a new block made just before the Page closes are kept', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seedPage(seed, 'struct');
  const ticked = await open(browser, base, 'struct');
  await ticked.click('.todo-box');
  await ticked.close();
  const done = async () => (await stored(seed, 'struct')).blocks.find(block => block.id === 't1').done;
  assert.equal(await until(async () => (await done()) === true && 'ok'), 'ok', 'the tick is kept');

  const added = await open(browser, base, 'struct');
  await added.click('[data-fk="add-block"]');
  await added.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].find(row => /divider/i.test(row.textContent)).click());
  await added.close();
  const kinds = async () => (await stored(seed, 'struct')).blocks.map(block => block.kind);
  assert.equal(await until(async () => (await kinds()).includes('divider') && 'ok'), 'ok', `the new block is kept: ${await kinds()}`);
}));

test('the notes-folder file follows a keeper save', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seed.evaluate(async () => {
    const Folder = await import('/pages/pages-folder.js');
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
    await Folder.rememberFolder(dir);
  });
  await seedPage(seed, 'filed');
  const file = () => seed.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
    try { return await (await (await dir.getFileHandle('Notes.md')).getFile()).text(); } catch { return null; }
  });
  const page = await open(browser, base, 'filed');
  await page.click('[data-rich="l1"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' keeper-saved');
  await page.close();
  assert.equal(await until(async () => (await stored(seed, 'filed')).blocks[0].runs.map(run => run.text).join('').endsWith('keeper-saved') && 'ok'), 'ok', 'the Page keeps the words');
  assert.equal(await until(async () => /keeper-saved/.test((await file()) || '') && 'ok', 8000), 'ok', `the folder file has them too: ${await file()}`);
}));
