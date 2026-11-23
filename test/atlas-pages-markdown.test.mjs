// A Page as a Markdown file (BLD-65): what Atlas writes into the folder the user picked, and
// what "Export as Markdown" downloads. Runs in Node.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Md from '../extension/pages/pages-markdown.js';

const page = blocks => ({ schema: 2, id: 'p1', rev: 3, title: 'Week 3 notes', emoji: '📚', blocks });

test('each block kind becomes its plain Markdown form', () => {
  const md = Md.toMarkdown(page([
    { id: 'h1', kind: 'heading', level: 1, runs: [{ text: 'Plan' }] },
    { id: 'h3', kind: 'heading', level: 3, runs: [{ text: 'Small' }] },
    { id: 'p', kind: 'para', runs: [{ text: 'Read ' }, { text: 'this', b: true }, { text: ' and ' }, { text: 'that', i: true }, { text: ' with ' }, { text: 'x()', code: true }, { text: ' not ' }, { text: 'old', s: true }, { text: ' see ' }, { text: 'docs', href: 'https://example.com/a' }] },
    { id: 'b', kind: 'bullet', runs: [{ text: 'one' }] },
    { id: 't1', kind: 'todo', done: false, runs: [{ text: 'call Sam' }] },
    { id: 't2', kind: 'todo', done: true, runs: [{ text: 'email prof' }] },
    { id: 'c', kind: 'callout', emoji: '💡', runs: [{ text: 'Exam is Friday' }] },
    { id: 'd', kind: 'divider' },
    { id: 'tx', kind: 'text', title: 'Scratch', collapsed: false, text: 'line one\nline two' },
    { id: 'l', kind: 'list', title: 'Groceries', items: [{ id: 'i1', text: 'milk', done: true }, { id: 'i2', text: 'eggs', done: false }] }
  ]));
  assert.equal(md, [
    '# 📚 Week 3 notes',
    '',
    '# Plan',
    '',
    '### Small',
    '',
    'Read **this** and *that* with `x()` not ~~old~~ see [docs](https://example.com/a)',
    '',
    '- one',
    '',
    '- [ ] call Sam',
    '- [x] email prof',
    '',
    '> 💡 Exam is Friday',
    '',
    '---',
    '',
    '## Scratch',
    '',
    'line one',
    'line two',
    '',
    '## Groceries',
    '',
    '- [x] milk',
    '- [ ] eggs',
    ''
  ].join('\n'));
});

test('a table becomes a GFM table with status names, and pipes in cells are escaped', () => {
  const md = Md.toMarkdown(page([{
    id: 'tb', kind: 'table', title: 'Tasks', collapsed: false,
    columns: [
      { id: 'n', name: 'Name', type: 'text' },
      { id: 's', name: 'Status', type: 'status', options: [{ id: 'o1', name: 'Done', color: 'green' }] },
      { id: 'h', name: 'Secret', type: 'text', hidden: true }
    ],
    rows: [{ id: 'r1', cells: { n: 'a | b', s: 'o1', h: 'x' } }, { id: 'r2', cells: {} }],
    views: [{ id: 'v', name: 'All' }], view: 'v'
  }]));
  assert.match(md, /## Tasks\n\n\| Name \| Status \|\n\| --- \| --- \|\n\| a \\\| b \| Done \|\n\|  \|  \|\n/);
  assert.doesNotMatch(md, /Secret/, 'hidden columns stay hidden');
});

test('Markdown characters typed as text are escaped so the file reads back as typed', () => {
  const md = Md.toMarkdown(page([{ id: 'p', kind: 'para', runs: [{ text: '# not a heading *really* [x](y)' }] }]));
  assert.match(md, /^\\# not a heading \\\*really\\\* \\\[x\\\]\(y\)$/m);
});

test('an image points at its file in the images folder, and imageFiles lists what to write', () => {
  const doc = page([
    { id: 'i', kind: 'image', src: 'atlas-img:0123456789abcdef0123456789abcdef', caption: 'Diagram' },
    { id: 'j', kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=', caption: '' },
    { id: 'k', kind: 'image', src: '', caption: '' }
  ]);
  const md = Md.toMarkdown(doc, { imageName: src => (src.startsWith('atlas-img:') ? 'abc.webp' : 'def.png') });
  assert.match(md, /!\[Diagram\]\(images\/abc\.webp\)/);
  assert.match(md, /!\[\]\(images\/def\.png\)/);
  assert.equal((md.match(/!\[/g) || []).length, 2, 'an empty image block writes nothing');
});

test('file names are safe, and a clash gets the page id', () => {
  assert.equal(Md.fileNameFor({ id: 'p1', title: 'Week 3: notes/plan?' }), 'Week 3 notes plan.md');
  assert.equal(Md.fileNameFor({ id: 'p1', title: '..' }), 'Untitled.md');
  assert.equal(Md.fileNameFor({ id: 'p1', title: 'CON' }), 'CON page.md');
  assert.equal(Md.fileNameFor({ id: 'abc123xyz', title: 'Notes' }, { taken: new Set(['notes.md']) }), 'Notes (abc123).md');
});

test('extensionFor reads the picture type from its data URL', () => {
  assert.equal(Md.extensionFor('data:image/webp;base64,AAAA'), 'webp');
  assert.equal(Md.extensionFor('data:image/jpeg;base64,AAAA'), 'jpg');
  assert.equal(Md.extensionFor('data:image/svg+xml;base64,AAAA'), 'svg');
  assert.equal(Md.extensionFor('nonsense'), 'png');
});

test('brackets and spaces in a link address are encoded so the link stays whole', () => {
  const md = Md.toMarkdown(page([{ id: 'p', kind: 'para', runs: [{ text: 'wiki', href: 'https://example.com/a_(b) c' }] }]));
  assert.match(md, /\[wiki\]\(https:\/\/example\.com\/a_%28b%29%20c\)/);
});
