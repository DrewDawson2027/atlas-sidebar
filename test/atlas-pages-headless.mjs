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
