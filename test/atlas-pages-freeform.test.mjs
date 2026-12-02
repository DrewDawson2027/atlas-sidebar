// Free-form Atlas Page (BLD-64): the model side. A Page is now a writing surface made of
// rich-text blocks (paragraph, heading, to-do, bullet, callout) plus divider and image, next
// to the table, notes and checklist blocks that already existed. Rich text is stored as runs,
// [{ text, b, i, u, s, code, hl, href }], never as HTML. Pages saved before this change
// (schema 1) open unchanged and come back as schema 2.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as Model from '../extension/pages/pages-model.js';

const para = (id, runs) => ({ id, kind: 'para', runs });
const roundTrip = doc => Model.normalizeDoc(JSON.parse(JSON.stringify(doc)));

test('migration: a schema-1 Page opens with the same blocks and comes back as schema 2', () => {
  const old = Model.thesisHub({ now: new Date(2026, 9, 11, 9, 0) });
  const stored = JSON.parse(JSON.stringify({ ...old, schema: 1 }));
  stored.blocks.push({ id: 'notes-1', kind: 'text', title: 'Notes', collapsed: false, text: 'Line one\nLine two' });
  stored.blocks.push({ id: 'list-1', kind: 'list', title: 'Weekly review', collapsed: true, items: [{ id: 'i1', text: 'Email Kim', done: true }] });
  const doc = Model.normalizeDoc(stored);
  assert.equal(Model.SCHEMA, 2);
  assert.equal(doc.schema, 2);
  assert.equal(doc.title, old.title);
  assert.deepEqual(doc.blocks.map(block => [block.id, block.kind]), stored.blocks.map(block => [block.id, block.kind]));
  assert.deepEqual(doc.blocks.find(block => block.id === 'notes-1').text, 'Line one\nLine two');
  assert.deepEqual(doc.blocks.find(block => block.id === 'list-1').items, [{ id: 'i1', text: 'Email Kim', done: true }]);
  assert.equal(doc.cover, '', 'an old page has no cover');
  assert.deepEqual(roundTrip(doc), doc, 'the migrated page is stable');
});

test('migration: an unknown future schema is still refused', () => {
  assert.equal(Model.normalizeDoc({ schema: 3, id: 'later', blocks: [] }), null);
  assert.equal(Model.normalizeDoc({ id: 'none', blocks: [] }), null);
});

test('rich blocks: every slash-menu kind normalizes and survives a round trip', () => {
  const doc = roundTrip({
    schema: 2, id: 'p', title: 'Free', cover: 'blue', blocks: [
      para('a', [{ text: 'Hello ' }, { text: 'world', b: true }]),
      { id: 'h', kind: 'heading', level: 1, runs: [{ text: 'Big' }] },
      { id: 't', kind: 'todo', done: true, runs: [{ text: 'Read ch. 3' }] },
      { id: 'u', kind: 'bullet', runs: [{ text: 'Point' }] },
      { id: 'c', kind: 'callout', emoji: '💡', runs: [{ text: 'Idea' }] },
      { id: 'd', kind: 'divider' },
      { id: 'img', kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=', caption: 'Chart' }
    ]
  });
  assert.equal(doc.cover, 'blue');
  assert.deepEqual(doc.blocks.map(block => block.kind), ['para', 'heading', 'todo', 'bullet', 'callout', 'divider', 'image']);
  assert.deepEqual(doc.blocks[0].runs, [{ text: 'Hello ' }, { text: 'world', b: true }]);
  assert.equal(doc.blocks[1].level, 1);
  assert.equal(doc.blocks[2].done, true);
  assert.equal(doc.blocks[4].emoji, '💡');
  assert.equal(doc.blocks[6].caption, 'Chart');
  for (const kind of ['para', 'heading', 'todo', 'bullet', 'callout', 'divider', 'image']) {
    assert.ok(Model.BLOCK_LABEL[kind], `${kind} has a label`);
    assert.ok(Model.BLOCK_GLYPH[kind], `${kind} has a glyph`);
  }
});

test('rich blocks: storage cannot smuggle markup, bad links, bad images or a bad cover', () => {
  const doc = roundTrip({
    schema: 2, id: 'p', cover: 'url(evil)', blocks: [
      para('a', [
        { text: '<b>tags stay text</b>' },
        { text: 'js', href: 'javascript:alert(1)' },
        { text: 'ok', href: 'https://example.com/a' },
        { text: 'mail', href: 'mailto:kim@example.edu' },
        { text: '', b: true },
        { text: 7 },
        null
      ]),
      { id: 'h', kind: 'heading', level: 9, runs: [{ text: 'x' }] },
      { id: 'img', kind: 'image', src: 'https://tracker.example/pixel.png' },
      { id: 'img2', kind: 'image', src: 'data:text/html;base64,PHNjcmlwdD4=' }
    ]
  });
  assert.equal(doc.cover, '');
  assert.deepEqual(doc.blocks[0].runs, [
    { text: '<b>tags stay text</b>js' },
    { text: 'ok', href: 'https://example.com/a' },
    { text: 'mail', href: 'mailto:kim@example.edu' }
  ]);
  assert.equal(doc.blocks[1].level, 2, 'an out-of-range heading level falls back to 2');
  assert.equal(doc.blocks.find(block => block.id === 'img').src, '', 'only an embedded image is kept');
  assert.equal(doc.blocks.find(block => block.id === 'img2').src, '');
});

test('runs: neighbours with the same marks merge and line breaks stay', () => {
  assert.deepEqual(Model.normalizeRuns([{ text: 'a', b: true }, { text: 'b', b: true }, { text: 'c' }, { text: '\nd' }]),
    [{ text: 'ab', b: true }, { text: 'c\nd' }]);
  assert.equal(Model.runsText([{ text: 'ab', b: true }, { text: 'c' }]), 'abc');
});

test('toggleMark: marks a range, and unmarks it when the range is already all marked', () => {
  const runs = [{ text: 'Hello world' }];
  const bold = Model.toggleMark(runs, 6, 11, 'b');
  assert.deepEqual(bold, [{ text: 'Hello ' }, { text: 'world', b: true }]);
  assert.deepEqual(Model.toggleMark(bold, 6, 11, 'b'), [{ text: 'Hello world' }]);
  assert.deepEqual(Model.toggleMark(bold, 4, 8, 'b'), [{ text: 'Hell' }, { text: 'o world', b: true }],
    'a partly marked range becomes all marked');
  assert.deepEqual(Model.toggleMark(runs, 0, 5, 'hl'), [{ text: 'Hello', hl: true }, { text: ' world' }]);
  assert.deepEqual(Model.toggleMark(runs, 3, 3, 'b'), runs, 'an empty range changes nothing');
  assert.deepEqual(Model.setLink(runs, 0, 5, 'example.com'), [{ text: 'Hello', href: 'https://example.com/' }, { text: ' world' }]);
  assert.deepEqual(Model.setLink(runs, 0, 5, 'javascript:alert(1)'), runs, 'an unsafe link is refused');
});

test('sliceRuns: cuts a run list at character offsets, keeping marks', () => {
  const runs = [{ text: 'ab', i: true }, { text: 'cd' }];
  assert.deepEqual(Model.sliceRuns(runs, 1, 3), [{ text: 'b', i: true }, { text: 'c' }]);
  assert.deepEqual(Model.sliceRuns(runs, 0), runs);
});

test('setRuns, setKind, setDone, setCallout and setCover edit in place and refuse unknown ids', () => {
  let doc = roundTrip({ schema: 2, id: 'p', blocks: [para('a', [{ text: 'x' }])] });
  doc = Model.setRuns(doc, 'a', [{ text: 'Typed', u: true }]);
  assert.deepEqual(doc.blocks[0].runs, [{ text: 'Typed', u: true }]);
  doc = Model.setKind(doc, 'a', 'todo');
  assert.equal(doc.blocks[0].kind, 'todo');
  assert.equal(doc.blocks[0].done, false);
  assert.deepEqual(doc.blocks[0].runs, [{ text: 'Typed', u: true }], 'turning into keeps the text');
  doc = Model.setDone(doc, 'a', true);
  assert.equal(doc.blocks[0].done, true);
  doc = Model.setKind(doc, 'a', 'heading', { level: 3 });
  assert.equal(doc.blocks[0].level, 3);
  assert.equal(doc.blocks[0].done, undefined);
  doc = Model.setKind(doc, 'a', 'callout');
  doc = Model.setCalloutEmoji(doc, 'a', '⚠️');
  assert.equal(doc.blocks[0].emoji, '⚠️');
  doc = Model.setCover(doc, 'green');
  assert.equal(doc.cover, 'green');
  assert.equal(Model.setCover(doc, 'neon'), doc, 'a colour outside the palette is refused');
  assert.equal(Model.setRuns(doc, 'nope', [{ text: 'x' }]), doc);
  assert.equal(Model.setKind(doc, 'a', 'table'), doc, 'only rich kinds can be turned into each other');
});

test('splitRich: Enter splits a block at the caret; lists continue, headings are followed by text', () => {
  let doc = roundTrip({ schema: 2, id: 'p', blocks: [
    { id: 'u', kind: 'bullet', runs: [{ text: 'one', b: true }, { text: 'two' }] },
    { id: 'h', kind: 'heading', level: 2, runs: [{ text: 'Title' }] },
    { id: 't', kind: 'todo', done: true, runs: [{ text: 'Done task' }] }
  ] });
  doc = Model.splitRich(doc, 'u', 3, 'u2');
  assert.deepEqual(doc.blocks.map(block => block.id), ['u', 'u2', 'h', 't']);
  assert.deepEqual(doc.blocks[0].runs, [{ text: 'one', b: true }]);
  assert.deepEqual(doc.blocks[1], { id: 'u2', kind: 'bullet', runs: [{ text: 'two' }] });
  doc = Model.splitRich(doc, 'h', 5, 'p1');
  assert.equal(doc.blocks[3].kind, 'para');
  assert.deepEqual(doc.blocks[3].runs, []);
  doc = Model.splitRich(doc, 't', 4, 't2');
  const next = doc.blocks.find(block => block.id === 't2');
  assert.equal(next.kind, 'todo');
  assert.equal(next.done, false, 'the new to-do starts unchecked');
  assert.deepEqual(next.runs, [{ text: ' task' }]);
});

test('mergeWithPrevious: Backspace at the start joins a block onto the rich block above', () => {
  let doc = roundTrip({ schema: 2, id: 'p', blocks: [
    para('a', [{ text: 'Hello' }]), para('b', [{ text: ' there', i: true }]),
    { id: 'd', kind: 'divider' }, para('c', [{ text: 'after' }])
  ] });
  const merged = Model.mergeWithPrevious(doc, 'b');
  assert.deepEqual(merged.doc.blocks.map(block => block.id), ['a', 'd', 'c']);
  assert.deepEqual(merged.doc.blocks[0].runs, [{ text: 'Hello' }, { text: ' there', i: true }]);
  assert.deepEqual(merged.focus, { id: 'a', offset: 5 });
  const overDivider = Model.mergeWithPrevious(merged.doc, 'c');
  assert.deepEqual(overDivider.doc.blocks.map(block => block.id), ['a', 'c'], 'a divider above is removed instead');
  assert.deepEqual(overDivider.focus, { id: 'c', offset: 0 });
  const first = Model.mergeWithPrevious(overDivider.doc, 'a');
  assert.equal(first.doc, overDivider.doc, 'the first block has nothing to join');
});

test('newBlock makes every slash-menu kind, and a Page holds far more than 30 blocks', () => {
  const ids = { block: 'n', column: 'c1', column2: 'c2', row: 'r', view: 'v', item: 'i' };
  assert.deepEqual(Model.newBlock('para', ids), { id: 'n', kind: 'para', runs: [] });
  assert.deepEqual(Model.newBlock('heading', ids), { id: 'n', kind: 'heading', level: 2, runs: [] });
  assert.deepEqual(Model.newBlock('todo', ids), { id: 'n', kind: 'todo', done: false, runs: [] });
  assert.deepEqual(Model.newBlock('bullet', ids), { id: 'n', kind: 'bullet', runs: [] });
  assert.deepEqual(Model.newBlock('callout', ids), { id: 'n', kind: 'callout', emoji: '💡', runs: [] });
  assert.deepEqual(Model.newBlock('divider', ids), { id: 'n', kind: 'divider' });
  assert.deepEqual(Model.newBlock('image', ids), { id: 'n', kind: 'image', src: '', caption: '' });
  assert.equal(Model.newBlock('table', ids).kind, 'table');
  assert.ok(Model.LIMITS.blocks >= 300);
  let doc = Model.blankPage({ id: 'p' });
  for (let index = 0; index < 120; index++) doc = Model.insertBlock(doc, para(`b${index}`, [{ text: String(index) }]));
  assert.equal(roundTrip(doc).blocks.length, 120);
});

test('blockPlainText: every block kind gives its words for search and the layouts notes list', () => {
  assert.equal(Model.blockPlainText(para('a', [{ text: 'Hi ' }, { text: 'there', b: true }])), 'Hi there');
  assert.equal(Model.blockPlainText({ id: 't', kind: 'text', text: 'Old notes' }), 'Old notes');
  assert.equal(Model.blockPlainText({ id: 'l', kind: 'list', items: [{ text: 'a' }, { text: 'b' }] }), 'a b');
  assert.equal(Model.blockPlainText({ id: 'd', kind: 'divider' }), '');
});

test('a new blank Page opens with one empty line to type on', async () => {
  const Store = await import('../extension/pages/pages-store.js');
  const records = {};
  const storage = {
    getKeys: async () => Object.keys(records),
    get: async keys => Object.fromEntries((keys == null ? Object.keys(records) : Array.isArray(keys) ? keys : [keys])
      .filter(key => key in records).map(key => [key, structuredClone(records[key])])),
    set: async values => { Object.assign(records, structuredClone(values)); }
  };
  const runtime = { id: 'atlastest', getURL: path => `chrome-extension://atlastest/${path.replace(/^\//, '')}` };
  const { doc } = await Store.createPage(runtime, storage, 'blank');
  assert.equal(doc.schema, 2);
  assert.equal(doc.blocks.length, 1);
  assert.equal(doc.blocks[0].kind, 'para');
  assert.deepEqual(doc.blocks[0].runs, []);
});

// Regression (found in the headless smoke run): commit() drew the page before queueing the
// write, so the blur that drawing causes adopted the stored copy, which lacked the new line,
// and the "/" menu never opened on a line made by Enter. The write must be queued first.
test('page.js commit queues the write before it redraws the page', async () => {
  const { readFile } = await import('node:fs/promises');
  const file = process.env.ATLAS_PAGE_JS || new URL('../extension/pages/page.js', import.meta.url);
  const source = await readFile(file, 'utf8');
  const body = source.slice(source.indexOf('function commit('), source.indexOf('function enqueue('));
  // enqueue(op, wire): the wire (BLD-100) is the same change as plain data; the order is what matters.
  assert.ok(body.includes('enqueue(op') && body.includes('renderPage('), 'commit() should queue and redraw');
  assert.ok(body.indexOf('enqueue(op') < body.indexOf('renderPage('), 'enqueue(op) must come before renderPage()');
});

// Review fix: Enter at the very start of a line with text puts an empty line above it, so a
// heading stays a heading and a checked to-do stays checked (it used to move the text into a
// new plain line below and leave the heading empty).
test('splitRich at the start of a line puts an empty line above and leaves the line as it was', () => {
  let doc = roundTrip({ schema: 2, id: 'p', blocks: [
    { id: 'h', kind: 'heading', level: 1, runs: [{ text: 'Title' }] },
    { id: 't', kind: 'todo', done: true, runs: [{ text: 'Done task' }] },
    { id: 'c', kind: 'callout', emoji: '💡', runs: [{ text: 'Idea' }] }
  ] });
  doc = Model.splitRich(doc, 'h', 0, 'above-h');
  doc = Model.splitRich(doc, 't', 0, 'above-t');
  doc = Model.splitRich(doc, 'c', 0, 'above-c');
  assert.deepEqual(doc.blocks.map(block => block.id), ['above-h', 'h', 'above-t', 't', 'above-c', 'c']);
  assert.deepEqual(doc.blocks[1], { id: 'h', kind: 'heading', level: 1, runs: [{ text: 'Title' }] });
  assert.equal(doc.blocks[3].done, true, 'the checked to-do keeps its check');
  assert.deepEqual(doc.blocks[3].runs, [{ text: 'Done task' }]);
  assert.equal(doc.blocks[0].kind, 'para');
  assert.deepEqual(doc.blocks[0].runs, []);
  assert.equal(doc.blocks[2].kind, 'todo', 'a to-do gets an empty to-do above');
  assert.equal(doc.blocks[2].done, false);
  assert.equal(doc.blocks[4].kind, 'para');
});
