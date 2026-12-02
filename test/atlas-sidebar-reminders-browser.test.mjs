// 0.5.0: reminders in the sidebar, in a real Chromium. No Reminders section while there are none; the clock on
// a tab's row sets one in two clicks and closes the tab; a due one stays until Done or Snooze; one due tab
// comes back by itself behind what you are doing, several do not; a site reminder shows on that site only;
// and closing a project can leave a "what's next" line. Skipped when the browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1) || 'home';
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>${name} - Site</title></head><body><h1>${name}</h1></body></html>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check().catch(() => null); if (value) return value; }
  return check().catch(() => null);
}
const sidebarFrame = page => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
const show = (seed, width = 300) => seed.evaluate(w => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: w, note: null, noteWidth: 400 } }), width);
const ask = (page, type, payload = {}) => page.evaluate((t, p) => chrome.runtime.sendMessage({ type: t, ...p }), type, payload);
const reminders = seed => seed.evaluate(async () => Object.values((await chrome.storage.local.get('atlas.reminders'))['atlas.reminders'] || {}));
const urls = seed => seed.evaluate(async () => (await chrome.tabs.query({})).map(t => ({ url: t.url || t.pendingUrl, active: t.active, group: t.groupId })));
async function open(browser, url) {
  const page = await browser.newPage();
  await page.goto(url);
  const frame = await until(async () => sidebarFrame(page));
  await frame.waitForSelector('#list .label');
  return { page, frame };
}
const tabId = (frame, url) => frame.evaluate(async u => (await chrome.tabs.query({})).find(t => t.url === u)?.id, url);
// Makes every waiting reminder due now and wakes the worker the way its alarm does.
const makeDue = seed => seed.evaluate(async () => {
  const all = (await chrome.storage.local.get('atlas.reminders'))['atlas.reminders'];
  for (const r of Object.values(all)) if (r.at) r.at = Date.now() - 1000;
  await chrome.storage.local.set({ 'atlas.reminders': all });
  await chrome.alarms.create(`atlas.reminder.${Object.keys(all)[0]}`, { when: Date.now() + 50 });
});

test('a tab reminder: two clicks, the tab closes, comes back behind you, stays until Done', { skip, timeout: 120_000 }, async () => {
  const server = await site();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await show(seed);
      await open(browser, `${base}/read`);
      const { page, frame } = await open(browser, `${base}/work`);
      await until(async () => tabId(frame, `${base}/read`));
      await sleep(800);
      assert.equal(await frame.$('.remsec'), null, 'no reminders, no section');
      const id = await tabId(frame, `${base}/read`);
      await frame.$eval(`[data-act="remind"][data-tab="${id}"]`, b => b.click());
      await frame.waitForSelector('.remmenu');
      assert.equal(await frame.evaluate(() => document.activeElement.className), 'mfield', 'the why box is ready to type in');
      await page.keyboard.type('Finish this article');
      assert.ok((await frame.$$('.remmenu [data-r="at"]')).length >= 3, 'times to pick from');
      await frame.$eval('.remmenu [data-at]', b => b.click());
      assert.ok(await until(async () => (await reminders(seed)).length === 1), 'saved');
      const saved = (await reminders(seed))[0];
      assert.deepEqual([saved.kind, saved.url, saved.why], ['tab', `${base}/read`, 'Finish this article']);
      assert.ok(await until(async () => !(await urls(seed)).some(t => t.url === `${base}/read`)), 'its tab closed');
      assert.ok(await until(() => frame.$eval('.remsec .rt', el => el.textContent === 'Finish this article')), 'it waits in the list');

      await makeDue(seed);
      const back = await until(async () => (await urls(seed)).find(t => t.url === `${base}/read`), 15000);
      assert.ok(back, 'the tab came back');
      assert.equal(back.active, false, 'behind what you are doing');
      assert.ok(await until(() => frame.$('.remsec .rem.due')), 'and it is due in the list');
      // Closing the Mac popup is not finishing: it is still there.
      await seed.evaluate(rid => chrome.notifications.clear(`atlas.reminder.${rid}`), saved.id);
      await sleep(500);
      assert.equal((await reminders(seed))[0].done, undefined);
      // Snooze, then Done.
      await frame.$eval('.rem.due [data-act="remsnooze"]', b => b.click());
      await frame.waitForSelector('.remmenu [data-at]');
      await frame.$eval('.remmenu [data-at]', b => b.click());
      assert.ok(await until(async () => (await reminders(seed))[0].at > Date.now()), 'snoozed');
      assert.ok(await until(async () => !(await frame.$('.rem.due'))));
      await frame.$eval('.rem [data-act="remdone"]', b => b.click());
      assert.ok(await until(async () => (await reminders(seed))[0].done > 0), 'done');
      assert.ok(await until(async () => !(await frame.$('.remsec'))), 'and the section is gone');
    });
  } finally { server.close(); }
});

test('several tabs due at once only list; a past time is refused; a site reminder shows on its site', { skip, timeout: 120_000 }, async () => {
  const server = await site();
  const base = `http://127.0.0.1:${server.address().port}`;
  const other = `http://localhost:${server.address().port}`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await show(seed, 240);
      const { page, frame } = await open(browser, `${base}/work`);
      for (let i = 0; i < 10; i += 1) await ask(seed, 'atlas.reminders.addTab', { url: `${base}/r${i}`, title: `r${i}`, at: Date.now() + 3600000 });
      const before = (await urls(seed)).length;
      await makeDue(seed);
      assert.ok(await until(async () => (await frame.$$('.rem.due')).length === 10, 15000), 'all ten are listed');
      assert.equal((await urls(seed)).length, before, 'none opened by itself');
      // Done on one of many: the keyboard never lands on another reminder's Done.
      const nth = (await frame.$$eval('.rem.due [data-act="remdone"]', bs => bs.map(b => b.dataset.rem)))[4];
      await frame.$eval(`.rem[data-rem="${nth}"]`, el => { el.focus(); el.querySelector('[data-act="remdone"]').focus(); });
      await page.keyboard.press('Enter');
      assert.ok(await until(async () => (await frame.$$('.rem.due')).length === 9));
      assert.notEqual(await frame.evaluate(() => document.activeElement.dataset.act), 'remdone');
      assert.ok(await frame.evaluate(() => document.querySelector('#list').scrollWidth <= document.querySelector('#list').clientWidth), 'nothing scrolls sideways');
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.reminders': {} }));
      assert.ok(await until(async () => !(await frame.$('.remsec'))));

      // Remind me at the bottom: a past time says so.
      await frame.$eval('#remind', b => b.click());
      await frame.waitForSelector('.remmenu [data-r="pick"]');
      await frame.$eval('[data-r="pick"]', b => b.click());
      await frame.$eval('input[type="datetime-local"]', i => { i.value = '2020-01-01T09:00'; });
      await frame.$eval('[data-r="set"]', b => b.click());
      assert.match(await frame.$eval('.merr', el => el.textContent), /still ahead/);
      await page.keyboard.press('Escape');
      assert.equal(await frame.$('.remmenu'), null, 'Escape closes it');

      // The next visit: asks what to say, then shows it on that site and not on another.
      await frame.$eval('#remind', b => b.click());
      await frame.waitForSelector('[data-r="site"]');
      await frame.$eval('[data-r="site"]', b => b.click());
      assert.equal((await reminders(seed)).length, 0, 'nothing is saved without a line to show');
      await page.keyboard.type('Ask about the refund');
      await frame.$eval('[data-r="sitego"]', b => b.click());
      assert.ok(await until(() => frame.$eval('.rem.due .rt', el => el.textContent === 'Ask about the refund')), 'on this site it stands out');
      const there = await open(browser, `${other}/else`);
      await until(() => there.frame.$('.remsec'));
      assert.equal(await there.frame.$('.rem.due'), null, 'on another site it only waits');
      const again = await open(browser, `${base}/again`);
      assert.ok(await until(() => again.frame.$('.rem.due [data-act="remdone"]')));
      await again.frame.$eval('.rem.due [data-act="remdone"]', b => b.click());
      assert.ok(await until(async () => (await reminders(seed))[0].done > 0));
    });
  } finally { server.close(); }
});

test('closing a project keeps what is next, shows it, and Done clears it; keyboard reaches the clock', { skip, timeout: 120_000 }, async () => {
  const server = await site();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await show(seed);
      const { page, frame } = await open(browser, `${base}/trip`);
      await ask(frame, 'atlas.projects.create', { title: 'Trip', open: false, withTab: true });
      await browser.newPage(); // closing the project must not close the window
      const { page: home, frame: side } = await open(browser, `${base}/home`);
      await until(() => side.$('.prow .more'));
      await side.$eval('.prow .more', b => b.click());
      await side.waitForSelector('[data-m="close"]');
      await side.$eval('[data-m="close"]', b => b.click());
      await side.waitForSelector('.confirm .mfield');
      await home.keyboard.type('Book the <b>hotel</b>');
      await home.keyboard.press('Enter');
      const project = async () => Object.values((await seed.evaluate(async () => (await chrome.storage.local.get('atlas.projects'))['atlas.projects'])).projects)[0];
      assert.ok(await until(async () => (await project()).next === 'Book the <b>hotel</b>'), 'kept, as text');
      assert.ok(await until(async () => page.isClosed() || !(await urls(seed)).some(t => t.url === `${base}/trip`)), 'the project closed');
      if (!await side.$('.nextrow')) await side.$eval('[data-act="chev"]', b => b.click());
      assert.ok(await until(() => side.$eval('.nextrow .ttl', el => el.textContent.includes('Book the <b>hotel</b>'))), 'it shows in the project');
      await side.$eval('.nextrow [data-act="nextdone"]', b => b.click());
      assert.ok(await until(async () => !(await project()).next), 'Done clears it');

      // Tab goes from a row to its clock, and Enter opens the menu.
      const id = await tabId(side, `${base}/home`);
      assert.ok(await until(async () => !(await side.$('.nextrow'))), 'the line is gone from the list');
      // Found and focused in one step: a redraw between the two would leave the focus on a row that is gone.
      await side.$eval(`.trow.loose[data-tab="${id}"]`, el => el.focus());
      await home.keyboard.press('Tab');
      assert.equal(await side.evaluate(() => document.activeElement.dataset.act), 'remind');
      // A redraw (here, another tab opening) leaves the keyboard where it was.
      await side.evaluate(u => chrome.tabs.create({ url: u, active: false }), `${base}/another`);
      assert.ok(await until(() => side.$$eval('.trow.loose', rows => rows.some(r => r.textContent.includes('another - Site')))));
      assert.equal(await side.evaluate(() => document.activeElement.dataset.act), 'remind', 'still on the clock after the list redraws');
      await home.keyboard.press('Enter');
      assert.ok(await until(() => side.$('.remmenu')), 'the menu opens');
    });
  } finally { server.close(); }
});
