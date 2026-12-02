// Hands-on test, 2026-11-21: on a website, a new project said "No tabs yet", nothing put the
// site into it, so Quick note never showed (BLD-78); search found Pages by title only (BLD-79);
// and a group made outside Atlas read "Untitled project". In a real Chromium with the extension,
// on a real site: a project made there starts with that tab and shows Quick note, "Add this tab"
// moves the tab to another project, search finds a word written inside a Page and quotes the
// line, and an unnamed group is called after its site. Skipped when puppeteer-core or the
// browser is not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>Lisbon - Site</title></head><body style="margin:0"><h1>Lisbon</h1></body></html>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const read = (tab, key) => tab.evaluate(async key => (await chrome.storage.local.get(key))[key], key);
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}
const sidebarFrame = page => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));

test('on a site: a new project starts with that tab, Add this tab moves it, search reads inside Pages, unnamed groups get a name', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/lisbon`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(() => chrome.storage.local.set({ 'atlas.sidebar': { shown: true, folded: false, width: 300, note: null, noteWidth: 400 } }));
      const page = await browser.newPage();
      await page.setViewport({ width: 1600, height: 900 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      const frame = await until(() => sidebarFrame(page));
      assert.ok(frame, 'the sidebar is on the site');
      await frame.waitForSelector('[data-act="new"]');
      const tabsBefore = await seed.evaluate(async () => (await chrome.tabs.query({})).length);

      // BLD-78: a project made here starts with this tab, and Quick note shows.
      // Headless Chrome may not have drawn a frame yet, so click targets can be stale; a screenshot draws one.
      await page.screenshot({ type: 'png' });
      await frame.click('[data-act="new"]');
      await frame.waitForSelector('input[data-edit="new"]');
      await frame.type('input[data-edit="new"]', 'Lisbon trip');
      await page.keyboard.press('Enter');
      const grouped = await until(() => seed.evaluate(async u => (await chrome.tabs.query({ url: `${u}*` }))[0]?.groupId >= 0, url));
      assert.ok(grouped, 'the site tab is in the new project');
      assert.equal(await seed.evaluate(async () => (await chrome.tabs.query({})).length), tabsBefore, 'no blank tab was opened');
      await until(() => frame.$eval('#quick', el => !el.hidden).catch(() => false));
      assert.equal(await frame.$eval('#quick', el => el.hidden), false, 'Quick note shows at once');
      const model = await read(seed, 'atlas.projects');
      const lisbon = model.order.find(id => model.projects[id].title === 'Lisbon trip');
      assert.deepEqual(model.projects[lisbon].tabs.map(t => t.url), [url]);

      // A second, empty project offers "Add this tab", and it moves the tab there.
      await frame.click('[data-act="new"]');
      await frame.waitForSelector('input[data-edit="new"]');
      await frame.type('input[data-edit="new"]', 'Food');
      await page.keyboard.press('Enter');
      const food = await until(async () => { const m = await read(seed, 'atlas.projects'); return m.order.find(id => m.projects[id].title === 'Food'); });
      // Layout C (Drew, 2026-12-01): that is in the project's menu, not a row inside it.
      const more = `section.proj[data-proj="${food}"] .more`;
      await until(() => frame.$(more));
      assert.equal(await frame.$(`[data-act="openproj"][data-id="${food}"]`), null, 'no "Open this project" that would only open a blank tab');
      await frame.$eval(more, el => el.click());
      assert.equal(await frame.$eval('.menu [data-m="addtab"]', el => el.textContent.trim()), 'Add this tab');
      await frame.$eval('.menu [data-m="addtab"]', el => el.click());
      const moved = await until(async () => {
        const live = await seed.evaluate(async () => (await chrome.storage.session.get('atlas.projects.live'))['atlas.projects.live'] || {});
        const tab = await seed.evaluate(async u => (await chrome.tabs.query({ url: `${u}*` }))[0], url);
        return live[String(tab.groupId)] === food;
      });
      assert.ok(moved, 'the tab is now in Food');

      // BLD-79: a word inside a Page finds it, with the line quoted.
      await seed.evaluate(async lisbon => {
        const Model = await import('/pages/pages-model.js');
        const m = (await chrome.storage.local.get('atlas.projects'))['atlas.projects'];
        m.projects[lisbon].pageIds = [...m.projects[lisbon].pageIds, 'lx1'];
        await chrome.storage.local.set({
          'atlas.page.lx1': { ...Model.blankPage({ id: 'lx1', title: 'Lisbon ideas' }), blocks: [{ id: 'b1', kind: 'para', runs: [{ text: 'Try the custard tarts in Belem' }] }] },
          'atlas.projects': m
        });
      }, lisbon);
      await sleep(400);
      await frame.click('#q');
      await frame.type('#q', 'custard');
      const line = await until(() => frame.$eval('.rrow .rs.line', el => el.textContent).catch(() => ''));
      assert.equal(line, 'Try the custard tarts in Belem', 'the Page is found by its writing, with the line');
      assert.equal(await frame.$eval('.rrow .rt', el => el.textContent), 'Lisbon ideas');
      await page.keyboard.press('Enter');
      assert.equal(await until(async () => (await read(seed, 'atlas.sidebar'))?.note === 'lx1'), true, 'Enter opens the Page beside the site');
      assert.equal(await read(seed, 'atlas.pageLast.lx1'), 'b1', 'at the line that matched');
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: null }));

      // A group made outside Atlas, with no name, is called after its site.
      const other = await browser.newPage();
      await other.goto(`http://127.0.0.1:${server.address().port}/other`);
      await seed.evaluate(async u => { const [t] = await chrome.tabs.query({ url: `${u}*` }); await chrome.tabs.group({ tabIds: [t.id] }); }, `http://127.0.0.1:${server.address().port}/other`);
      await page.bringToFront();
      const named = await until(() => frame.$$eval('.pname', els => els.map(el => el.textContent)).then(names => names.includes('Tabs from 127.0.0.1') && names).catch(() => false), 8000);
      assert.ok(named, `an unnamed group is called after its site (saw ${JSON.stringify(await frame.$$eval('.pname', els => els.map(el => el.textContent)))})`);
      assert.deepEqual(errors, []);
    });
  } finally {
    server.close();
  }
});
