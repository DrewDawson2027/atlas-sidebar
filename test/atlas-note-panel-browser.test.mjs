// The note panel (Drew, 2026-11-20): a Page opened from the sidebar is written in a panel beside
// the site, in the same tab, never a new tab. Layout is [rail][note][site]; Chrome's own right-hand
// side panel stays free. The panel closes from its own x, resizes from its right edge, and the
// site's margin is always the rail plus the note. Skipped when puppeteer-core or the browser is
// not installed.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { clickInFrame, skip, sleep, withExtension } from './atlas-pages-headless.mjs';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Site</title></head><body style="margin:0"><h1>A website</h1></body></html>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const noteFrame = page => page.frames().find(frame => /\/pages\/page\.html\?/.test(frame.url()) && /embed=1/.test(frame.url()));
const marginOf = page => page.evaluate(() => getComputedStyle(document.documentElement).marginLeft);
const sidebarState = seed => seed.evaluate(async () => (await chrome.storage.local.get('atlas.sidebar'))['atlas.sidebar']);
// The colour actually painted at a point of the window, read from a real screenshot, against
// the sidebar's own background. A frame that is "hidden" but still painted over the rail fails it.
async function railPainted(page, seed) {
  const frame = page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
  const want = await frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const shot = await page.screenshot({ encoding: 'base64', clip: { x: 150, y: 600, width: 1, height: 1 } });
  // Decoded in the site's own tab, which is the one in front: Chrome stops drawing in a background
  // tab, so a decode in the hidden seed tab can wait forever.
  const got = await page.evaluate(async b64 => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = new OffscreenCanvas(1, 1); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data; return `rgb(${r}, ${gr}, ${b})`;
  }, shot);
  return { want, got };
}
async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('a note opens beside the site in the same tab, closes with its x and resizes from its edge', { skip }, async () => {
  const server = await site();
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await withExtension(async ({ browser, seed }) => {
      await seed.evaluate(async () => {
        const Model = await import('/pages/pages-model.js');
        await chrome.storage.local.set({
          'atlas.page.n1': { ...Model.blankPage({ id: 'n1', title: 'Trip notes' }), blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'pack' }] }] },
          'atlas.sidebar': { shown: true, folded: false, width: 300, note: null, noteWidth: 400 }
        });
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1800, height: 900 });
      await page.goto(url);
      assert.equal(await until(async () => (await marginOf(page)) === '300px' && '300px'), '300px', 'only the rail before a note is open');
      const tabsBefore = (await browser.pages()).length;
      await sleep(800);
      let before;
      await until(async () => { before = await railPainted(page, seed); return before.got === before.want; }); // a busy machine paints late
      assert.equal(before.got, before.want, 'the rail is painted, not covered by the closed note');

      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: 'n1' }));
      const frame = await until(() => noteFrame(page));
      assert.ok(frame, 'the note is in a frame on the same page');
      assert.match(frame.url(), /id=n1/);
      assert.equal(await until(async () => (await marginOf(page)) === '700px' && '700px'), '700px', 'the site moves over by the rail plus the note');
      assert.equal((await browser.pages()).length, tabsBefore, 'no new tab');

      await frame.waitForSelector('[data-rich="a"]');
      assert.equal(await frame.$eval('body', body => body.dataset.embed), 'true', 'the page knows it is in the panel');
      await frame.waitForSelector('[data-action="close-note"]');
      assert.ok(await frame.$('[data-action="open-tab"]'), 'it can still move to a full tab');

      // Writing in the panel saves to the Page, as it does in a tab.
      await frame.focus('[data-rich="a"]');
      await page.keyboard.press('End');
      await page.keyboard.type(' sunscreen');
      const saved = await until(async () => {
        const doc = (await seed.evaluate(async () => (await chrome.storage.local.get('atlas.page.n1'))['atlas.page.n1']));
        return doc?.blocks?.[0]?.runs?.map(run => run.text).join('') === 'pack sunscreen';
      });
      assert.ok(saved, 'typing in the panel is saved');

      // Drag the note's right edge (x = 700) left by 100.
      await page.mouse.move(700, 400);
      await page.mouse.down();
      await page.mouse.move(650, 400, { steps: 4 });
      await page.mouse.move(600, 400, { steps: 4 });
      await page.mouse.up();
      const resized = await until(async () => (await sidebarState(seed))?.noteWidth === 300);
      assert.ok(resized, `the note width is saved (saw ${JSON.stringify(await sidebarState(seed))})`);
      assert.equal(await marginOf(page), '600px');

      // Laptop width (Drew, 2026-11-27: Atlas took "far too much of the main page"): the project list
      // tucks to its 52px strip so the note still fits beside the site (1440 - 52 - 300 = 1088).
      const sideFrame = () => page.frames().find(f => /\/onpage\/sidebar\.html/.test(f.url()));
      await page.setViewport({ width: 1440, height: 900 });
      assert.equal(await until(async () => (await marginOf(page)) === '352px' && '352px'), '352px', 'the strip plus the note push the site');
      assert.equal(await until(() => sideFrame().evaluate(() => document.body.classList.contains('folded'))), true, 'the list is drawn as the strip');
      // Unfolding from the strip keeps the list wide for this note, and both push the site
      // (this test's list is 300 wide: 1440 - 300 - 300 = 840 left): nothing covers it (Drew, 2026-11-28).
      await sideFrame().click('[data-act="unfold"]');
      assert.equal(await until(async () => (await marginOf(page)) === '600px' && '600px'), '600px', 'unfolded by hand, the list and the note both push');
      assert.equal(await page.evaluate(() => document.elementFromPoint(620, 400)?.localName === 'atlas-sidebar'), false, 'the site starts after the note');
      assert.equal((await sidebarState(seed))?.folded, false, 'the saved fold setting is untouched');
      // Folding again gives the list's room back to the site.
      await sideFrame().click('#fold');
      assert.equal(await until(async () => (await marginOf(page)) === '352px' && '352px'), '352px', 'fold puts the strip back beside the note');
      // Folded by hand with the note open, the unfold button still opens the list (it used to unfold
      // and tuck straight back, so nothing happened).
      await page.screenshot({ type: 'png' }); // headless draws no frame on its own; this one keeps click targets current
      await sideFrame().click('[data-act="unfold"]');
      assert.equal(await until(async () => (await marginOf(page)) === '600px' && '600px'), '600px', 'from folded, unfold opens the list beside the note');
      await sideFrame().click('#fold');
      assert.equal(await until(async () => (await marginOf(page)) === '352px' && '352px'), '352px');

      // A common 1280 laptop window still pushes (1280 - 52 - 300 = 928).
      await page.setViewport({ width: 1280, height: 900 });
      assert.equal(await until(async () => (await marginOf(page)) === '352px' && '352px'), '352px', 'at 1280 the note is still beside the site');

      // A small window never puts the note over the site (Drew, 2026-11-28: a note over YouTube at
      // 1100 "looks so weird"). The note narrows so the site keeps 800 (1100 - 52 - 248 -> 260 floor),
      // and in a smaller window still it stays beside the site at its 260 floor.
      await page.setViewport({ width: 1100, height: 900 });
      assert.equal(await until(async () => (await marginOf(page)) === '312px' && '312px'), '312px', 'at 1100 the strip plus a 260 note push the site');
      assert.equal(await page.evaluate(() => document.elementFromPoint(330, 400)?.localName === 'atlas-sidebar'), false, 'the site starts after the note');
      await page.setViewport({ width: 1000, height: 900 });
      assert.ok(noteFrame(page), 'the note is still open');
      assert.equal(await until(async () => (await marginOf(page)) === '312px' && '312px'), '312px', 'at 1000 the note still pushes, it does not float');
      assert.equal(await page.evaluate(() => document.elementFromPoint(330, 400)?.localName === 'atlas-sidebar'), false, 'nothing of Atlas covers the site');
      assert.equal((await sidebarState(seed))?.noteWidth, 300, 'the saved note width is untouched');
      await seed.evaluate(() => chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', folded: false }));
      await page.setViewport({ width: 1800, height: 900 });
      assert.equal(await until(async () => (await marginOf(page)) === '600px' && '600px'), '600px', 'with room again, the note is beside the site');

      await clickInFrame(page, frame, '[data-action="close-note"]');
      assert.equal(await until(async () => (await sidebarState(seed))?.note === null), true, 'the x clears the note');
      assert.equal(await until(async () => (await marginOf(page)) === '300px' && '300px'), '300px', 'the site gets the room back');
      assert.equal(await until(async () => !noteFrame(page)), true, 'the panel is gone');
      await sleep(500);
      let after;
      await until(async () => { after = await railPainted(page, seed); return after.got === after.want; }); // a busy machine paints late
      assert.equal(after.got, after.want, 'after the x, the rail is painted again');
      assert.equal((await browser.pages()).length, tabsBefore, 'still no new tab');
    });
  } finally {
    server.close();
  }
});
