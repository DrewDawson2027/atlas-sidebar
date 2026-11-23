// A new blank Page looks like a clean sheet (Drew, 2026-11-20: "it looks very ugly"). No icon is
// put on it by default; "Add icon" and "Add cover" wait above the title until the pointer is over
// the page; the "Untitled" name is greyed until it is renamed; and "+ Add a block" sits right under
// the writing, shown on hover, instead of floating below a large empty gap. Skipped when
// puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

const opacity = (page, selector) => page.$eval(selector, node => Number(getComputedStyle(node).opacity));

test('a new blank page is a clean sheet with its tools shown on hover', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  // The page as createPage makes it (atlas-pages-store.test.mjs checks that part): no icon, one empty line.
  const id = 'blank1';
  await seed.evaluate(async id => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, emoji: '' }), blocks: [Model.newBlock('para', { block: 'b1' })] } });
  }, id);

  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-slot="title"]');
  await page.mouse.move(2, 880);
  await sleep(300);

  assert.equal(await page.$eval('[data-slot="icon"]', node => node.textContent.trim()), 'Add icon', 'the icon slot is a quiet "Add icon"');
  assert.equal(await opacity(page, '[data-slot="page-tools"]'), 0, 'Add icon / Add cover are hidden until hover');
  assert.equal(await opacity(page, '[data-fk="add-block"]'), 0, '+ Add a block is hidden until hover');
  assert.equal(await page.$eval('[data-slot="title"]', node => node.classList.contains('untitled')), true, 'Untitled is greyed');

  const gap = await page.evaluate(() => {
    const blocks = document.querySelector('[data-slot="blocks"]').getBoundingClientRect();
    const add = document.querySelector('[data-fk="add-block"]').getBoundingClientRect();
    return add.top - blocks.bottom;
  });
  assert.ok(gap >= 0 && gap <= 40, `+ Add a block sits right under the writing (gap ${gap}px)`);

  const title = await page.$('[data-slot="title"]');
  await title.hover();
  await sleep(300);
  assert.equal(await opacity(page, '[data-slot="page-tools"]'), 1, 'hovering the page shows the tools');
  const tools = await page.$eval('[data-slot="page-tools"]', node => node.textContent);
  assert.match(tools, /Add icon/);
  assert.match(tools, /Add cover/);
  assert.equal(await opacity(page, '[data-fk="add-block"]'), 1);
  assert.deepEqual(errors, []);
}));

// Drew, 2026-11-20, in the live window: clicking "Untitled" put the caret inside the word, so the
// name came out "UntiLisbon ideastled", and Enter left the caret in the title. Like Notion: the
// greyed name is a placeholder that empties on click, and Enter moves on to the first line.
test('clicking Untitled starts an empty title, and Enter moves to the first line', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const id = 'blank2';
  await seed.evaluate(async id => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, emoji: '' }), blocks: [Model.newBlock('para', { block: 'b1' })] } });
  }, id);
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-slot="title"]');
  await page.click('[data-slot="title"]'); // the middle of the word, where the bug put the caret
  await page.keyboard.type('Lisbon ideas');
  await page.keyboard.press('Enter');
  await page.keyboard.type('custard tarts');
  await sleep(900);
  const doc = await seed.evaluate(async id => (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`], id);
  assert.equal(doc.title, 'Lisbon ideas', 'the title is only what was typed');
  assert.equal(doc.blocks[0].runs.map(run => run.text).join(''), 'custard tarts', 'after Enter the typing goes to the first line');
  assert.deepEqual(errors, []);
}));
