// Found in a real Chromium on 2026-11-20: clicking the page's "⋯" button while typing in a line
// did nothing the first time. Leaving the line saves it and redraws the page, which replaced the
// button between the mouse going down and coming up, so the click never landed. One click must
// open the menu. Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

test('one click on ⋯ opens the page menu while a line is being typed in', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seed.evaluate(async () => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ 'atlas.page.mc': { ...Model.blankPage({ id: 'mc', title: 'Menu click' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'hello' }] }] } });
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=mc`);
  await page.waitForSelector('[data-rich="a"]');
  await page.focus('[data-rich="a"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' world');
  // The typing has been saved and the caret is still in the line, as when someone pauses.
  await sleep(2500);
  await page.click('[data-action="page-menu"]');
  await sleep(400);
  const items = await page.$$eval('[role="menuitem"]', nodes => nodes.map(node => node.textContent.trim()));
  assert.ok(items.includes('Rename page'), `the menu is open after one click (saw ${JSON.stringify(items)})`);
  await sleep(1200);
  const stored = await seed.evaluate(async () => (await chrome.storage.local.get('atlas.page.mc'))['atlas.page.mc'].blocks[0].runs.map(run => run.text).join(''));
  assert.equal(stored, 'hello world', 'the typing is still saved');
  assert.deepEqual(errors, []);
}));
