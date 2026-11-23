// Page pictures in a real page (BLD-68): a picture kept under its own key shows on the page, and
// a page saved before pictures moved out still shows its inline picture and has it moved out on
// the next edit. Headless Chrome for Testing; skipped when it is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

// A 1x1 PNG.
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('a stored picture and an older inline picture both show, and the inline one moves out on the next edit', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  await seed.evaluate(async pixel => {
    const Model = await import('/pages/pages-model.js');
    const Images = await import('/pages/pages-images.js');
    const ref = await Images.putImage(chrome.storage.local, pixel);
    const blocks = [
      { id: 'kept', kind: 'image', src: ref, caption: 'Stored apart' },
      { id: 'old', kind: 'image', src: pixel, caption: 'Inline' },
      { id: 'line', kind: 'para', runs: [{ text: 'notes' }] }
    ];
    await chrome.storage.local.set({ 'atlas.page.pics': { ...Model.blankPage({ id: 'pics', title: 'Pictures' }), blocks } });
  }, PIXEL);
  const errors = [];
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=pics`);
  await page.waitForSelector('[data-rich="line"]');
  await page.waitForFunction(() => [...document.querySelectorAll('figure img')].every(img => img.complete && img.naturalWidth === 1), { timeout: 5000 });
  assert.equal(await page.$$eval('figure img', imgs => imgs.length), 2, 'both pictures show');

  await page.focus('[data-rich="line"]');
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  await sleep(1200);
  const stored = await seed.evaluate(async () => (await chrome.storage.local.get('atlas.page.pics'))['atlas.page.pics']);
  assert.match(stored.blocks[1].src, /^atlas-img:[0-9a-f]{32}$/, 'the inline picture moved out');
  assert.equal(stored.blocks[1].src, stored.blocks[0].src, 'the same picture is stored once');
  assert.ok(JSON.stringify(stored).length < 2000);
  assert.deepEqual(errors, []);
}));
