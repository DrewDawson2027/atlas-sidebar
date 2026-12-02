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

// The notes folder writes a Page and reads it back again and again (BLD-98), so a round trip
// must not change it: no escapes that grow in table cells, no line-break spaces that grow, no
// typed text that turns into formatting or into a list.
test('saving and reading back the same Page again and again changes nothing', () => {
  const doc = page([
    { id: 'a', kind: 'para', runs: [{ text: 'line one\nline two with snake_case and 2*3*4' }] },
    { id: 'b', kind: 'table', title: 'Cells', columns: [{ id: 'c1', name: 'N_ame', type: 'text' }], rows: [{ id: 'r', cells: { c1: 'a*b\\c_d [x] | e' } }], views: [{ id: 'v', name: 'All' }], view: 'v' },
    { id: 'c', kind: 'callout', emoji: '💡', runs: [{ text: 'quote one\nquote two' }] },
    { id: 'd', kind: 'para', runs: [{ text: '1. not a list' }] },
    { id: 'e', kind: 'para', runs: [{ text: '2) not a list either' }] },
    { id: 'f', kind: 'para', runs: [{ text: '---' }] }
  ]);
  const first = Md.toMarkdown(doc);
  let md = first;
  for (let round = 0; round < 3; round += 1) md = Md.toMarkdown({ ...doc, blocks: Md.fromMarkdown(md).blocks });
  assert.equal(md, first);
  // A titled table reads back as its "## Cells" heading and the table.
  const back = Md.fromMarkdown(first).blocks;
  assert.equal(back[2].rows[0].cells.c1, 'a*b\\c_d [x] | e', 'a cell reads back as typed');
  assert.equal(back[2].columns[0].name, 'N_ame');
  assert.deepEqual(back.slice(4).map(block => [block.kind, block.runs[0].text]), [['para', '1. not a list'], ['para', '2) not a list either'], ['para', '---']]);
  assert.equal(back[0].runs[0].text, 'line one\nline two with snake_case and 2*3*4');
});

test('underscores and asterisks inside words stay text; real emphasis still reads as marks', () => {
  assert.deepEqual(Md.inlineMarkdown('snake_case_name, 2*3*4 and a * b * c'), [{ text: 'snake_case_name, 2*3*4 and a * b * c' }]);
  assert.deepEqual(Md.inlineMarkdown('_one_ *two* **three** __four__ ***five***').filter(run => run.text.trim()), [
    { text: 'one', i: true }, { text: 'two', i: true }, { text: 'three', b: true }, { text: 'four', b: true }, { text: 'five', b: true, i: true }
  ]);
  assert.deepEqual(Md.inlineMarkdown('*a **b** c*'), [{ text: 'a ', i: true }, { text: 'b', b: true, i: true }, { text: ' c', i: true }]);
});

const withoutIds = value => JSON.parse(JSON.stringify(value, (key, entry) => (
  key === 'id' || key === 'view' || key === 'views' ? undefined : entry
)));

test('fromMarkdown round-trips every rich kind, marks, a todo, a table, a divider and a callout', () => {
  const blocks = [
    { id: 'h', kind: 'heading', level: 2, runs: [{ text: 'Plan' }] },
    { id: 'p', kind: 'para', runs: [{ text: 'Read ' }, { text: 'this', b: true }, { text: ' and ' }, { text: 'that', i: true }, { text: ' x ' }, { text: 'x()', code: true }, { text: ' ' }, { text: 'old', s: true }, { text: ' ' }, { text: 'docs', href: 'https://example.com/a' }] },
    { id: 't', kind: 'todo', done: true, runs: [{ text: 'call Sam' }] },
    { id: 'b', kind: 'bullet', runs: [{ text: 'one' }] },
    { id: 'c', kind: 'callout', emoji: '💡', runs: [{ text: 'Exam is Friday' }] },
    { id: 'd', kind: 'divider' },
    {
      id: 'tb', kind: 'table', title: '', collapsed: false,
      columns: [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'c2', name: 'When', type: 'text' }],
      rows: [{ id: 'r', cells: { c1: 'a', c2: 'Friday' } }],
      views: [{ id: 'v', name: 'All' }], view: 'v'
    }
  ];
  const doc = page(blocks);
  const back = Md.fromMarkdown(Md.toMarkdown(doc));
  assert.equal(back.title, doc.title);
  assert.equal(back.emoji, doc.emoji);
  assert.deepEqual(withoutIds(back.blocks), withoutIds(blocks));
});

test('ChatGPT and Claude shaped answers parse into headings, flattened bullets, tables and code', () => {
  const chatgpt = Md.fromMarkdown([
    '## Answer',
    '',
    '1. First point',
    '   - nested detail',
    '- Second point',
    '',
    '| Name | Score |',
    '| --- | --- |',
    '| Ana | 9 |',
    '',
    '```js',
    'const x = 1;',
    '```'
  ].join('\n'), { keepFirstHeading: true });
  assert.deepEqual(chatgpt.blocks.map(block => block.kind), ['heading', 'bullet', 'bullet', 'bullet', 'table', 'para']);
  assert.equal(chatgpt.blocks[4].rows[0].cells.c2, '9');
  assert.equal(chatgpt.blocks[5].runs[0].code, true);

  const claude = Md.fromMarkdown('# Overview\n\n> 📌 Remember this\n\n- [ ] follow up\n- [x] write back', { keepFirstHeading: true });
  assert.deepEqual(claude.blocks.map(block => block.kind), ['heading', 'callout', 'todo', 'todo']);
  assert.equal(claude.blocks[1].emoji, '📌');
  assert.equal(claude.blocks[2].done, false);
  assert.equal(claude.blocks[3].done, true);
});

test('links stay clickable link runs, data images become image blocks, and remote images fall back safely', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const parsed = Md.fromMarkdown(`# T\n\nSee [the docs](https://example.com/a) and <https://example.com/b>\n\n![Diagram](${png})\n![Remote](https://example.com/x.png)`);
  assert.equal(parsed.blocks[0].runs.map(run => run.text).join(''), 'See the docs and https://example.com/b');
  assert.equal(parsed.blocks[0].runs.find(run => run.text === 'the docs').href, 'https://example.com/a');
  assert.equal(parsed.blocks[0].runs.find(run => run.text === 'https://example.com/b').href, 'https://example.com/b');
  assert.equal(parsed.blocks[1].kind, 'image');
  assert.equal(parsed.blocks[1].caption, 'Diagram');
  assert.deepEqual(parsed.blocks[2], { id: parsed.blocks[2].id, kind: 'para', runs: [{ text: 'Remote' }] });
});

test('garbage and huge input never throw and are clamped to the page limits', () => {
  assert.doesNotThrow(() => Md.fromMarkdown('\u0000**unclosed\n```\nunclosed fence'));
  const huge = Md.fromMarkdown(`# ${'x'.repeat(300)}\n\n${Array.from({ length: 700 }, (_, index) => `- item ${index}`).join('\n')}`);
  assert.ok(huge.title.length <= 64);
  // BLD-101: the limit is 5,000 blocks now, so 700 items all come in, and nothing is cut.
  assert.equal(huge.blocks.length, 700);
  assert.equal(huge.cut, null);
  // Past the limit the list is clamped, and the parser says where it stopped instead of cutting silently.
  const over = Md.fromMarkdown(Array.from({ length: 5200 }, (_, index) => `- item ${index}`).join('\n'));
  assert.equal(over.blocks.length, 5000);
  assert.deepEqual(over.cut, { line: 5000, lines: 5200 });
  assert.equal(over.starts[4999], 4999);
});

test('a paragraph longer than one line holds is split into several, not cut (BLD-101)', () => {
  const long = Array.from({ length: 3000 }, (_, index) => `Line ${index} of a long pasted transcript`).join('\n');
  const parsed = Md.fromMarkdown(long, { keepFirstHeading: true });
  assert.ok(parsed.blocks.length > 1);
  assert.equal(parsed.blocks.map(block => block.runs.map(run => run.text).join('')).join('\n'), long);
  assert.equal(parsed.cut, null);
  assert.equal(parsed.clipped, false);
});

// BLD-108: YAML front matter (Obsidian's properties) is kept on the Page as it is, out of the
// Page body, and written back at the top of the file, so a note with properties stays two-way.
test('front matter stays out of the Page body and is written back verbatim (BLD-108)', async () => {
  const Model = await import('../extension/pages/pages-model.js');
  const asPage = parsed => Model.normalizeDoc({ schema: 2, id: 'p1', rev: 0, title: parsed.title, emoji: parsed.emoji, blocks: parsed.blocks, frontMatter: parsed.frontMatter });
  const files = [
    '---\ntags: [work, sync]\naliases: [weekly]\n---\n# Weekly sync\n\nfirst line\n',
    '---\ntitle: "x: y"\n...\n\n# Spaced out\n\n- a\n- b\n',
    '---   \n---\n# Empty properties\n\nbody\n'
  ];
  for (const text of files) {
    const parsed = Md.fromMarkdown(text, { title: 'fallback', frontMatter: true });
    assert.equal(parsed.title, text.match(/^# (.+)$/m)[1], 'the title is the heading after the front matter, not the file name');
    assert.ok(!parsed.blocks.some(block => block.kind === 'divider' || /tags|title:|aliases/.test(JSON.stringify(block))), 'no divider or property line in the body');
    assert.ok(!parsed.blocks.some(block => block.kind === 'heading'), 'no duplicate title heading');
    assert.equal(parsed.frontMatter, text.slice(0, text.indexOf('#')));
    assert.equal(Md.toMarkdown(asPage(parsed)), text, 'written back byte for byte');
  }
  // CRLF front matter is kept with plain line ends; the file's own line ends are the writer's job.
  assert.equal(Md.fromMarkdown('---\r\na: 1\r\n---\r\n# T\r\n', { frontMatter: true }).frontMatter, '---\na: 1\n---\n');
  // A byte order mark before the front matter or the title does not hide either.
  assert.equal(Md.fromMarkdown('\uFEFF---\na: 1\n---\n# T\n', { frontMatter: true }).frontMatter, '---\na: 1\n---\n');
  assert.equal(Md.fromMarkdown('\uFEFF# Title\n\nbody\n').title, 'Title');
  // No closing line: not front matter. Pasting into a Page never takes it out of the pasted text.
  assert.equal(Md.fromMarkdown('---\nnot closed\n# T\n', { frontMatter: true }).frontMatter, '');
  const pasted = Md.fromMarkdown('---\na: 1\n---\nafter', { keepFirstHeading: true, frontMatter: true });
  assert.equal(pasted.frontMatter, '');
  assert.ok(pasted.blocks.length >= 2, 'pasted lines stay in the pasted blocks');
  // Front matter past the size cap is not taken out at all (never cut): it reads as before.
  const huge = `---\n${'k: v\n'.repeat(Model.LIMITS.frontMatter / 4)}---\n# Big\n`;
  assert.equal(Md.fromMarkdown(huge, { frontMatter: true }).frontMatter, '');
});

test('the Page keeps front matter only when it is whole front matter; Pages without it are unchanged (BLD-108)', async () => {
  const Model = await import('../extension/pages/pages-model.js');
  const base = { schema: 2, id: 'p1', rev: 2, title: 'T', emoji: '', blocks: [] };
  assert.equal(Model.normalizeDoc({ ...base, frontMatter: '---\na: 1\n---\n' }).frontMatter, '---\na: 1\n---\n');
  assert.ok(!('frontMatter' in Model.normalizeDoc(base)), 'a Page without front matter gets no new field');
  for (const bad of [42, '', 'tags: x', '---\nnot closed\n', '---\na: 1\n---\n# body\n', '---\r\na: 1\r\n---\r\n', `---\n${'k: v\n'.repeat(Model.LIMITS.frontMatter / 4)}---\n`]) {
    assert.ok(!('frontMatter' in Model.normalizeDoc({ ...base, frontMatter: bad })), `dropped whole, never cut: ${String(bad).slice(0, 20)}`);
  }
  assert.equal(Md.toMarkdown(Model.normalizeDoc(base)), '# T\n', 'a Page without front matter writes exactly as before');
});

test('front matter is properties only: writing between two --- lines stays on the Page (BLD-108)', async () => {
  const Model = await import('../extension/pages/pages-model.js');
  const length = text => Model.frontMatterLength(text);
  for (const text of ['---\nA quiet thought.\n---\n', '---\nNote: call home\nand then sleep.\n---\n', '---\n- a list\n---\n']) assert.equal(length(text), 0, text);
  for (const text of ['---\n---\n', '---\ntags: [a]\n---\n', '---\n# c\ntags:\n  - a\n- b\n\ndue date: x\n---\n']) assert.equal(length(text), text.length, text);
});
