// Formatted paste in a real Page (2026-12-01): Markdown copied from ChatGPT or Claude becomes
// real heading, bullet and table blocks in one undoable edit; ordinary one-line text still pastes
// into the caret as plain text. Skipped when puppeteer-core or the browser is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, sleep, withExtension } from './atlas-pages-headless.mjs';

async function until(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await check(); if (value) return value; }
  return check();
}

test('a structured Markdown paste becomes blocks, a single-line paste stays inline, and one undo removes the paste', { skip }, () => withExtension(async ({ browser, base, seed }) => {
  const id = 'paste1';
  await seed.evaluate(async id => {
    const Model = await import('/pages/pages-model.js');
    await chrome.storage.local.set({ [`atlas.page.${id}`]: { ...Model.blankPage({ id, emoji: '' }), blocks: [Model.newBlock('para', { block: 'b1' })] } });
  }, id);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}?id=${id}`);
  await page.waitForSelector('[data-rich="b1"]');

  const paste = (plain, html = '') => page.evaluate(({ plain, html }) => {
    const line = document.querySelector('[data-rich="b1"]');
    line.focus();
    const data = new DataTransfer();
    data.setData('text/plain', plain);
    if (html) data.setData('text/html', html);
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
    if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: data });
    line.dispatchEvent(event);
  }, { plain, html });

  await paste('just one line');
  const inline = await until(() => seed.evaluate(async id => {
    const doc = (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`];
    return doc.blocks.length === 1 && doc.blocks[0].runs?.map(run => run.text).join('') === 'just one line';
  }, id));
  assert.ok(inline, 'single-line plain text pasted into the existing line');

  const markdown = [
    '## Findings',
    '',
    '- first point',
    '- second point [OpenAI](https://openai.com)',
    '',
    '| Name | Score |',
    '| --- | --- |',
    '| Ana | 9 |'
  ].join('\n');
  await paste(markdown, '<h2>Wrong HTML copy</h2><p>the Markdown should win</p>');
  const stored = await until(() => seed.evaluate(async id => {
    const doc = (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`];
    return doc.blocks.length === 5 ? doc : false;
  }, id));
  assert.ok(stored, 'the Markdown paste was saved');
  assert.deepEqual(stored.blocks.map(block => block.kind), ['para', 'heading', 'bullet', 'bullet', 'table']);
  assert.equal(stored.blocks[1].level, 2);
  assert.equal(stored.blocks[1].runs[0].text, 'Findings');
  assert.equal(stored.blocks[3].runs.find(run => run.text === 'OpenAI')?.href, 'https://openai.com/', 'a Markdown link is a real clickable link run');
  assert.equal(stored.blocks[4].rows[0].cells.c2, '9');
  assert.equal(await page.$eval('[data-rich]', node => node.textContent), 'just one line', 'the original line is still first');
  assert.equal(await page.$$eval('[data-rich]', nodes => nodes.map(node => node.textContent).join('|')), 'just one line|Findings|first point|second point OpenAI', 'rich pasted blocks are on screen');

  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  const undone = await until(() => seed.evaluate(async id => {
    const doc = (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`];
    return doc.blocks.length === 1 ? doc : false;
  }, id));
  assert.ok(undone, 'one undo removed the whole structured paste');
  assert.equal(undone.blocks[0].runs.map(run => run.text).join(''), 'just one line');

  // When plain text has lost the structure but HTML still has it, the inert HTML copy is used.
  await paste(
    'HTML answer\nalpha\ndone\nremember',
    '<h2>HTML answer</h2><ul><li>alpha <a href="https://example.com">site</a></li><li><input type="checkbox" checked>done</li></ul><blockquote>remember</blockquote>'
  );
  const htmlPaste = await until(() => seed.evaluate(async id => {
    const doc = (await chrome.storage.local.get(`atlas.page.${id}`))[`atlas.page.${id}`];
    return doc.blocks.length === 5 ? doc : false;
  }, id));
  assert.ok(htmlPaste, 'the HTML paste was saved');
  assert.deepEqual(htmlPaste.blocks.slice(1).map(block => block.kind), ['heading', 'bullet', 'todo', 'callout']);
  assert.equal(htmlPaste.blocks[2].runs.find(run => run.text === 'site')?.href, 'https://example.com/', 'an HTML link is a real clickable link run');
  assert.equal(htmlPaste.blocks[3].done, true);
  assert.deepEqual(errors, []);
}));
