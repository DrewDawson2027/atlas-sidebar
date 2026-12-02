// Shared by the headless Pages tests: Chrome for Testing with the unpacked extension and a
// throwaway profile. `ready` is false when puppeteer-core or the browser is not installed, and
// those tests skip.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const extension = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../extension');
const localPuppeteer = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/puppeteer-core');
export const puppeteerPath = process.env.ATLAS_PUPPETEER_CORE
  || (fs.existsSync(localPuppeteer) ? localPuppeteer : '/opt/homebrew/lib/node_modules/lighthouse/node_modules/puppeteer-core');
export const chromePath = process.env.ATLAS_TEST_CHROME || path.join(os.homedir(),
  '.cache/puppeteer/chrome/mac_arm-157.0.8103.50/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
export const ready = fs.existsSync(puppeteerPath) && fs.existsSync(chromePath);
export const skip = !ready && 'puppeteer-core or Chrome for Testing is not installed';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Runs body({ browser, base, seed }) and always closes the browser and removes the profile.
// base is the page.html address; seed is an extension tab for reading and writing storage.
export async function withExtension(body) {
  const puppeteer = createRequire(import.meta.url)(puppeteerPath);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-pages-'));
  const browser = await puppeteer.launch({
    executablePath: chromePath, headless: true, userDataDir: profile, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run']
  });
  try {
    const worker = await browser.waitForTarget(target => target.type() === 'service_worker', { timeout: 20_000 });
    const base = `chrome-extension://${new URL(worker.url()).host}/pages/page.html`;
    const seed = await browser.newPage();
    await seed.goto(base);
    return await body({ browser, base, seed });
  } finally {
    await browser.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// Atlas's sidebar and note are extension iframes on a website, so Chrome runs them out of process and
// the browser decides which process gets each click. Headless Chrome gets that wrong in two cases, and
// a click at the element lands on the website instead:
//  - for a few hundred milliseconds after the frame first loads;
//  - after another tab has been in front (opened, then closed or switched away from). From then on
//    no input reaches any cross-site frame on the page until the window size is set again. A plain
//    cross-site iframe on a plain page does the same, with Atlas hidden, so this is headless Chrome,
//    not Atlas; a visible window has neither gap.
// So tests wait for the true precondition of a click: a pointer move at the spot reaches the element
// inside its frame. Between tries the window is given its own size again, which changes nothing on
// the page. `point` is a spot in page coordinates; without it, the element's center. Then click.
async function resync(page) {
  const viewport = page.viewport();
  if (viewport) await page.setViewport(viewport);
}
export async function pointerReaches(page, frame, selector, { point, timeout = 10_000 } = {}) {
  await frame.waitForSelector(selector);
  await frame.evaluate(() => {
    if (window.__atlasMoves) return;
    window.__atlasMoves = { target: null };
    document.addEventListener('pointermove', event => { window.__atlasMoves.target = event.target; }, true);
  });
  const end = Date.now() + timeout;
  for (let i = 0; ; i += 1) {
    await frame.evaluate(() => { window.__atlasMoves.target = null; });
    let spot = point;
    if (!spot) {
      const box = await (await frame.$(selector))?.boundingBox();
      spot = box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    if (spot) {
      // Alternate by a pixel so every probe is a real move.
      await page.mouse.move(spot.x + (i % 2), spot.y);
      const reached = await frame.evaluate(sel => {
        const el = document.querySelector(sel);
        return Boolean(el && window.__atlasMoves.target && el.contains(window.__atlasMoves.target));
      }, selector);
      if (reached) return;
    }
    if (Date.now() > end) throw new Error(`a pointer at ${selector} never reached its frame`);
    await sleep(50);
    await resync(page);
  }
}

// Clicks an element inside an Atlas iframe once a pointer there reaches it (see pointerReaches).
export async function clickInFrame(page, frame, selector) {
  await pointerReaches(page, frame, selector);
  await frame.click(selector);
}
