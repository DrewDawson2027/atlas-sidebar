// An outside edit to a Page's .md file merged block by block (BLD-98), in Node: what the edit
// did not touch is kept exactly, touched blocks keep their ids, and structure Markdown cannot
// carry is either kept or the merge refuses (null), never silently dropped.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Merge from '../extension/pages/pages-folder-merge.js';
import * as Md from '../extension/pages/pages-markdown.js';
import * as Model from '../extension/pages/pages-model.js';

const page = blocks => Model.normalizeDoc({ schema: 2, id: 'p1', rev: 1, title: 'Week 3', emoji: '', blocks });
const tasks = (extra = {}) => ({
  id: 't1', kind: 'table', title: 'Tasks', collapsed: true,
  columns: [
    { id: 'c-name', name: 'Name', type: 'text' },
    { id: 'c-state', name: 'State', type: 'status', options: [{ id: 'o-todo', name: 'To do', color: 'grey' }, { id: 'o-done', name: 'Done', color: 'green' }] },
    { id: 'c-due', name: 'Due', type: 'date', hidden: true }
  ],
  rows: [
    { id: 'r1', cells: { 'c-name': 'Essay', 'c-state': 'o-todo', 'c-due': '2026-12-10' } },
    { id: 'r2', cells: { 'c-name': 'Slides', 'c-state': 'o-done', 'c-due': '2026-12-12' } }
  ],
  views: [{ id: 'v1', name: 'All' }, { id: 'v2', name: 'Board', group: 'c-state' }], view: 'v2', ...extra
});
const merge = (doc, markdown) => Merge.mergeOutsideEdit(doc, Md.fromMarkdown(markdown, { title: 'x' }));
const edit = (doc, change) => merge(doc, change(Md.toMarkdown(doc)));

test('an edit that only adds a line keeps every block exactly as it was', () => {
  const doc = page([
    { id: 'p', kind: 'para', runs: [{ text: 'Key', u: true }, { text: ' idea', hl: true }] },
    tasks(),
    { id: 'l', kind: 'list', title: 'Review', items: [{ id: 'i1', text: 'Read', done: false }] }
  ]);
  const blocks = edit(doc, md => `${md}\nNew line from Claude\n`);
  assert.deepEqual(blocks.slice(0, 3), doc.blocks);
  assert.equal(blocks.length, 4);
  assert.equal(Model.runsText(blocks[3].runs), 'New line from Claude');
});

test('an unchanged file merges to the very same blocks', () => {
  const doc = page([{ id: 'p', kind: 'para', runs: [{ text: 'one' }] }, tasks(), { id: 'x', kind: 'text', title: 'Notes', text: 'a\nb\n\nc' }]);
  assert.deepEqual(edit(doc, md => md), doc.blocks);
});

test('a reworded paragraph keeps its id and the underline on the words that stayed', () => {
  const doc = page([{ id: 'p', kind: 'para', runs: [{ text: 'Important', u: true }, { text: ' term with a tpyo', hl: true }] }]);
  const [block] = edit(doc, md => md.replace('tpyo', 'typo'));
  assert.equal(block.id, 'p');
  assert.equal(Model.runsText(block.runs), 'Important term with a typo');
  assert.deepEqual(block.runs[0], { text: 'Important', u: true });
  assert.deepEqual(block.runs.at(-1), { text: 'o', hl: true }, 'the unchanged end keeps its highlight');
});

test('a table cell edited in the file keeps the row id, hidden cells, types, options and views', () => {
  const doc = page([tasks()]);
  const [table] = edit(doc, md => md.replace('| Slides | Done |', '| Slides | To do |').replace('| Essay | To do |', '| Essay draft | To do |'));
  assert.equal(table.id, 't1');
  assert.deepEqual(table.columns, doc.blocks[0].columns);
  assert.deepEqual(table.views, doc.blocks[0].views);
  assert.equal(table.view, 'v2');
  assert.equal(table.collapsed, true);
  assert.deepEqual(table.rows, [
    { id: 'r1', cells: { 'c-name': 'Essay draft', 'c-state': 'o-todo', 'c-due': '2026-12-10' } },
    { id: 'r2', cells: { 'c-name': 'Slides', 'c-state': 'o-todo', 'c-due': '2026-12-12' } }
  ]);
});

test('a row added or removed in the file is added or removed; the others stay whole', () => {
  const doc = page([tasks()]);
  const [table] = edit(doc, md => md.replace('| Essay | To do |\n', '').replace('| Slides | Done |', '| Slides | Done |\n| Poster | To do |'));
  assert.deepEqual(table.rows[0], doc.blocks[0].rows[1]);
  assert.equal(table.rows.length, 2);
  assert.deepEqual(table.rows[1].cells, { 'c-name': 'Poster', 'c-state': 'o-todo' });
});

test('what Markdown cannot say safely is refused, not dropped', () => {
  const doc = page([tasks()]);
  assert.equal(edit(doc, md => md.replace('| Name | State |', '| Title | State |')), null, 'renaming a column of a table with a hidden column');
  assert.equal(edit(doc, md => md.replace('| Slides | Done |', '| Slides | Maybe |')), null, 'a status the column does not have');
  assert.equal(edit(doc, md => md.replace(/## Tasks[\s\S]*$/, '')), null, 'deleting a table that holds hidden data');
});

test('a plain table may change columns, keeping its id', () => {
  const doc = page([{ id: 't', kind: 'table', title: '', columns: [{ id: 'a', name: 'A', type: 'text' }], rows: [{ id: 'r', cells: { a: '1' } }], views: [{ id: 'v', name: 'All' }], view: 'v' }]);
  const [table] = edit(doc, md => md.replace('| A |\n| --- |\n| 1 |', '| A | B |\n| --- | --- |\n| 1 | 2 |'));
  assert.equal(table.id, 't');
  assert.deepEqual(table.columns.map(column => [column.id, column.name]), [['a', 'A'], ['c2', 'B']]);
  assert.deepEqual(table.rows[0].cells, { a: '1', c2: '2' });
});

test('a ticked checklist item keeps the list and every item id; a text block keeps its id', () => {
  const doc = page([
    { id: 'l', kind: 'list', title: 'Review', collapsed: true, items: [{ id: 'i1', text: 'Read', done: false }, { id: 'i2', text: 'Write', done: false }] },
    { id: 'x', kind: 'text', title: 'Notes', text: 'first' }
  ]);
  const blocks = edit(doc, md => md.replace('- [ ] Read', '- [x] Read').replace('first', 'first draft'));
  assert.deepEqual(blocks[0], { ...doc.blocks[0], items: [{ id: 'i1', text: 'Read', done: true }, { id: 'i2', text: 'Write', done: false }] });
  assert.deepEqual(blocks[1], { ...doc.blocks[1], text: 'first draft' });
  // A paragraph added after an untouched text block cannot be told from one of its own in the
  // file, so it comes in as a paragraph of its own and the text block stays as it was.
  const added = edit(doc, md => `${md}\nsecond\n`);
  assert.deepEqual(added.slice(0, 2), doc.blocks);
  assert.equal(Model.runsText(added[2].runs), 'second');
});

test('edits in three neighbouring blocks merge each on its own', () => {
  const doc = page([
    { id: 'p', kind: 'para', runs: [{ text: 'alpha' }] },
    tasks(),
    { id: 'l', kind: 'list', title: 'Review', items: [{ id: 'i1', text: 'Read', done: false }] }
  ]);
  const blocks = edit(doc, md => md.replace('alpha', 'alpha beta').replace('| Slides | Done |', '| Slides | To do |').replace('- [ ] Read', '- [x] Read'));
  assert.deepEqual(blocks.map(block => block.id), ['p', 't1', 'l']);
  assert.equal(blocks[1].rows[1].cells['c-state'], 'o-todo');
  assert.equal(blocks[2].items[0].done, true);
});

test('a deleted paragraph goes; the blocks around it keep their ids', () => {
  const doc = page([{ id: 'a', kind: 'para', runs: [{ text: 'one' }] }, { id: 'b', kind: 'para', runs: [{ text: 'two' }] }, { id: 'c', kind: 'para', runs: [{ text: 'three' }] }]);
  assert.deepEqual(edit(doc, md => md.replace('two\n\n', '')).map(block => block.id), ['a', 'c']);
});
