// The reminder offer on a line with a date in it (BLD-67), in a real page. Skipped when
// puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

test('a line with a date offers a reminder; one click sets it and a second click cancels it', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const errors = [];
  await seed.evaluate(async () => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ 'atlas.page.rm': { ...Model.blankPage({ id: 'rm', title: 'Thesis Hub' }), blocks: [
      { id: 'a', kind: 'para', runs: [{ text: 'Email Sam by Friday' }] },
      { id: 'b', kind: 'para', runs: [{ text: 'no date here' }] }
    ] } });
  });
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=rm`);
  await page.waitForSelector('[data-rich="a"]');
  // The offer shows while the person is on the line (or pointing at it), not on every line at once.
  assert.equal(await page.$eval('[data-remind="a"]', node => getComputedStyle(node).display), 'none');
  await page.focus('[data-rich="a"]');
  const offer = await page.waitForSelector('[data-remind="a"] button', { visible: true });
  assert.match(await offer.evaluate(node => node.textContent), /^Remind me (Fri|Sat|Sun|Mon|Tue|Wed|Thu)\b.*\?$/);
  assert.equal(await page.$('[data-remind="b"] button'), null, 'no offer on a line without a date');

  await offer.click();
  await page.waitForFunction(() => /^Reminder /.test(document.querySelector('[data-remind="a"] button')?.textContent || ''));
  const stored = await seed.evaluate(async () => Object.values((await chrome.storage.local.get('atlas.reminders'))['atlas.reminders'] || {}));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].pageId, 'rm');
  assert.equal(stored[0].blockId, 'a');
  assert.equal(stored[0].phrase, 'by Friday');
  const alarm = await seed.evaluate(async id => chrome.alarms.get(`atlas.reminder.${id}`), stored[0].id);
  assert.equal(alarm?.scheduledTime, stored[0].at);

  // Typing a new date on the line after a reminder is set keeps the set one until it is canceled.
  await page.click('[data-remind="a"] button');
  await page.waitForFunction(() => /^Remind me /.test(document.querySelector('[data-remind="a"] button')?.textContent || ''));
  assert.deepEqual(await seed.evaluate(async () => (await chrome.storage.local.get('atlas.reminders'))['atlas.reminders']), {});

  // Typing a date into a line offers the reminder without reopening the page.
  await page.focus('[data-rich="b"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' before Dec 5');
  await page.waitForSelector('[data-remind="b"] button', { timeout: 3000 });
  await sleep(100);
  assert.deepEqual(errors, []);
}));
