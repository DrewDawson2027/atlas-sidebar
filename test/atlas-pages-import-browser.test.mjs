// Import notes (2026-12-01): chosen Markdown files become Pages with their own links, without a
// project or a server in the middle. Skipped when puppeteer-core or the browser is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 7000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('choosing Markdown files imports each as a Page and lists links that open it', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-import-'));
  const one = path.join(dir, 'trip.md');
  const two = path.join(dir, 'plain.txt');
  fs.writeFileSync(one, '# Lisbon ideas\n\n## Food\n- custard tarts\n- sardines\n');
  fs.writeFileSync(two, 'first paragraph\n\nsecond paragraph\n');
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base.replace(/page\.html.*$/, 'import.html'));
    await page.waitForSelector('#note-files');
    assert.equal(await page.$eval('h1', node => node.textContent), 'Import notes');
    const input = await page.$('#note-files');
    await input.uploadFile(one, two);

    const docs = await until(() => seed.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return Object.keys(all).filter(key => key.startsWith('atlas.page.')).length === 2
        ? Object.keys(all).filter(key => key.startsWith('atlas.page.')).map(key => all[key]) : false;
    }));
    assert.ok(docs, 'both files became Pages');
    const trip = docs.find(doc => doc.title === 'Lisbon ideas');
    const plain = docs.find(doc => doc.title === 'plain');
    assert.ok(trip, 'the # line becomes the title');
    assert.deepEqual(trip.blocks.map(block => block.kind), ['heading', 'bullet', 'bullet']);
    assert.ok(plain, 'without a # line the file name becomes the title');
    assert.deepEqual(plain.blocks.map(block => block.kind), ['para', 'para']);

    assert.equal(await page.$eval('#import-status', node => node.textContent), 'Imported 2 notes.');
    const links = await page.$$eval('#imported a', nodes => nodes.map(node => ({ text: node.textContent, href: node.href })));
    assert.deepEqual(links.map(link => link.text).sort(), ['Lisbon ideas', 'plain']);
    const tripLink = links.find(link => link.text === 'Lisbon ideas');
    assert.match(tripLink.href, /pages\/page\.html\?id=/);

    const opened = browser.waitForTarget(target => target.type() === 'page' && target.url() === tripLink.href, { timeout: 5000 });
    await page.click('#imported a');
    assert.ok(await opened, 'the result link opens the imported Page');
    assert.deepEqual(errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
