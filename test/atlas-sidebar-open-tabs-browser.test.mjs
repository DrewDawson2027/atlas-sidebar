// Hands-on test, 2026-11-26: Gmail and an NBA search were open beside a project's tab, and the
// sidebar showed only "New project · 1 tab", so the tabs a person has open were nowhere in it
// (BLD-85). In a real Chromium with the extension: the sidebar lists this window's tabs that are
// in no project under "Open tabs", a click switches to one, its x closes it, a blank new tab is
// listed as New Tab, New tab opens Chrome's own new tab, search finds them, and a tab that joins a project leaves the list. Skipped when puppeteer-core or
// the browser is not installed.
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
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const sidebarFrame = page => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
const openTabs = frame => frame.$$eval('.tabsec .trow .ttl', els => els.map(el => el.textContent)).catch(() => []);

test('the sidebar lists the open tabs that are in no project, and they switch, close and search', { skip, timeout: 90_000 }, async () => {
  const server = await site();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 300, note: null, noteWidth: 400 } }));
      const lisbon = await browser.newPage();
      await lisbon.goto(`${base}/lisbon`);
      let frame = await until(() => sidebarFrame(lisbon));
      await frame.waitForSelector('[data-act="new"]');
      // Headless Chrome may not have drawn a frame yet, so click targets can be stale; a screenshot draws one.
      await lisbon.screenshot({ type: 'png' });
      await frame.click('[data-act="new"]');
      await frame.waitForSelector('input[data-edit="new"]');
      await frame.type('input[data-edit="new"]', 'Trip');
      await lisbon.keyboard.press('Enter');
      await until(() => seed.evaluate(async u => (await chrome.tabs.query({ url: `${u}*` }))[0]?.groupId >= 0, `${base}/lisbon`));
      await seed.close();

      const mail = await browser.newPage();
      await mail.goto(`${base}/gmail`);
      const nba = await browser.newPage();
      await nba.goto(`${base}/nba`);
      frame = await until(() => sidebarFrame(nba));
      const listed = await until(async () => { const v = await openTabs(frame); return v.includes('gmail - Site') && v.includes('nba - Site') ? v : null; }) || await openTabs(frame);
      assert.ok(listed.includes('gmail - Site') && listed.includes('nba - Site'), `both loose tabs are listed: ${listed}`);
      assert.ok(!listed.includes('lisbon - Site'), 'the project tab is under its project, not here');
      assert.equal(await frame.$eval('.tabsec .trow.active .ttl', el => el.textContent), 'nba - Site', 'the tab you are on is marked');

      // A click switches to the tab.
      await frame.$$eval('.tabsec .trow', rows => rows.find(r => r.title === 'gmail - Site').click());
      assert.ok(await until(() => mail.evaluate(() => document.visibilityState === 'visible')), 'Gmail is now the tab you see');

      // Search finds an open tab.
      const mailFrame = await until(() => sidebarFrame(mail));
      await mailFrame.waitForSelector('#q');
      await mailFrame.type('#q', 'nba');
      const hit = await until(() => mailFrame.$$eval('.rrow .rt', els => els.map(e => e.textContent)).then(v => v.includes('nba - Site') ? v : null).catch(() => null));
      assert.ok(hit, 'search lists the open tab');
      await mailFrame.$eval('#clear', el => el.click());

      // Its x closes it.
      const before = (await browser.pages()).length;
      await mailFrame.$$eval('.tabsec .trow', rows => rows.find(r => r.title === 'nba - Site').querySelector('[data-act="lclose"]').click());
      assert.ok(await until(async () => (await browser.pages()).length === before - 1), 'the tab closed');
      assert.ok(await until(async () => !(await openTabs(mailFrame)).includes('nba - Site')), 'and left the list');

      // A new tab is listed at once as New Tab (Drew, 2026-11-29: it didn't show until something was
      // searched).
      const blank = await browser.newPage();
      assert.ok(await until(async () => (await openTabs(mailFrame)).includes('New Tab')), 'the new tab is listed as New Tab');
      await blank.close();
      await until(async () => !(await openTabs(mailFrame)).includes('New Tab'));

      // Drew, 2026-11-29: people can also open a new tab from the sidebar, without changing how Chrome
      // works. New tab at the end of Open tabs opens Chrome's own new tab, last in this window, in no
      // group, the same as Chrome's + button.
      const made = browser.waitForTarget(t => t.type() === 'page' && /newtab|new-tab-page/.test(t.url()), { timeout: 10_000 });
      await mailFrame.$eval('.tabsec [data-act="newtab"]', el => el.click());
      await made;
      const opened = await until(() => mailFrame.evaluate(async () => {
        const me = await chrome.tabs.getCurrent();
        const all = await chrome.tabs.query({ windowId: me.windowId });
        const t = all.find(x => /^chrome:\/\/(newtab|new-tab-page)/.test(x.url || x.pendingUrl || ''));
        return t ? { last: t.index === Math.max(...all.map(x => x.index)), active: t.active, group: t.groupId, id: t.id } : null;
      }));
      assert.deepEqual([opened.last, opened.active, opened.group], [true, true, -1], 'a Chrome new tab, last in the window, in front, in no group');
      assert.ok(await until(async () => (await openTabs(mailFrame)).includes('New Tab')), 'and it is listed as New Tab');
      await mailFrame.evaluate(id => chrome.tabs.remove(id), opened.id);

      // A tab pinned in Chrome is a tile at the top instead of a row, and a click goes to it.
      // Drew, 2026-12-02: pinning and unpinning is in the sidebar too. A row has Pin, its tile has Unpin.
      const mailId = await mailFrame.evaluate(async () => (await chrome.tabs.getCurrent()).id);
      const isPinned = () => mailFrame.evaluate(async id => (await chrome.tabs.get(id)).pinned, mailId);
      // By keyboard: focus the row, Tab past its clock to Pin, Enter. Enter on the button pins and is not the row's own.
      await mailFrame.focus(`.trow.loose[data-tab="${mailId}"]`);
      await mail.keyboard.press('Tab');
      await mail.keyboard.press('Tab');
      assert.equal(await mailFrame.evaluate(() => document.activeElement.dataset.act), 'pin', 'Tab reaches Pin');
      await mail.keyboard.press('Enter');
      assert.ok(await until(isPinned), 'Pin on the row pins the tab in Chrome');
      const tile = `.tile[data-tab="${mailId}"]`;
      assert.ok(await until(() => mailFrame.$(tile)), 'the pinned tab is a tile');
      assert.ok(await until(async () => !(await openTabs(mailFrame)).includes('gmail - Site')), 'and not a row as well');
      assert.equal(await mailFrame.$eval(tile, el => el.getAttribute('aria-label')), 'gmail - Site');
      // From another tab, its tile switches back to it.
      const other = await mailFrame.evaluate(async id => { const t = (await chrome.tabs.query({ currentWindow: true })).find(x => x.id !== id); await chrome.tabs.update(t.id, { active: true }); return t.id; }, mailId);
      assert.ok(await until(() => mailFrame.evaluate(async id => (await chrome.tabs.get(id)).active, other)));
      await mailFrame.$eval(tile, el => el.click());
      assert.ok(await until(() => mailFrame.evaluate(async id => (await chrome.tabs.get(id)).active, mailId)), 'its tile switches to it');
      await sleep(1500); // the switch's own refresh is over, so only the unpin can bring the row back
      const unpin = `.unpin[data-tab="${mailId}"]`;
      // Unseen, Unpin takes no taps, and the tile can still be dragged onto a project like a row.
      await mail.mouse.move(700, 500);
      assert.ok(await until(() => mailFrame.$eval(unpin, el => getComputedStyle(el).pointerEvents === 'none')), 'a hidden Unpin takes no taps');
      const dragged = await mailFrame.$eval(tile, el => {
        const dataTransfer = new DataTransfer();
        el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
        return { draggable: el.draggable, types: [...dataTransfer.types] };
      });
      assert.ok(dragged.draggable && dragged.types.some(type => type !== 'text/plain'), `a tile drags as a tab: ${JSON.stringify(dragged)}`);
      await mailFrame.hover(tile);
      assert.ok(await until(() => mailFrame.$eval(unpin, el => getComputedStyle(el).opacity === '1')), 'Unpin shows when you point at the tile');
      assert.ok(await mailFrame.$eval(unpin, el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'and nothing covers it');
      await mailFrame.$eval(unpin, el => el.click());
      assert.ok(await until(async () => !(await isPinned())), 'Unpin unpins the tab in Chrome');
      assert.ok(await until(async () => (await openTabs(mailFrame)).includes('gmail - Site')), 'unpinned, it is a row again');
      // A tab that joins a project, from that project's menu, leaves the open tabs.
      await mailFrame.$eval('.prow .more', el => el.click());
      await mailFrame.waitForSelector('.menu [data-m="addtab"]');
      await mailFrame.$eval('.menu [data-m="addtab"]', el => el.click());
      assert.ok(await until(async () => !(await openTabs(mailFrame)).includes('gmail - Site')), 'Gmail joined the project and left the list');
    });
  } finally {
    server.close();
  }
});
