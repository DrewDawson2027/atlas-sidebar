// Editor undo (BLD-69). Each change the free-form editor makes is kept as the page before and
// after it; Cmd+Z takes the page back for just the blocks that change touched, so edits made
// since to other blocks, here or in another tab, stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Model from '../extension/pages/pages-model.js';

const para = (id, text) => ({ id, kind: 'para', runs: text ? [{ text }] : [] });
const page = blocks => Model.normalizeDoc({ schema: 2, id: 'pg', rev: 0, title: 'Notes', emoji: '', blocks });
const texts = doc => doc.blocks.map(Model.blockPlainText);

test('revertChange undoes bold, a link and a turn-into, one at a time, back to the original line', () => {
  const start = page([para('a', 'read this book')]);
  const bold = Model.setRuns(start, 'a', [{ text: 'read', b: true }, { text: ' this book' }]);
  const linked = Model.setRuns(bold, 'a', [{ text: 'read', b: true }, { text: ' this ' }, { text: 'book', href: 'https://example.com/' }]);
  const heading = Model.setKind(linked, 'a', 'heading', { level: 2 });
  let doc = heading;
  doc = Model.revertChange(doc, linked, heading);
  assert.equal(doc.blocks[0].kind, 'para');
  doc = Model.revertChange(doc, bold, linked);
  assert.ok(!doc.blocks[0].runs.some(run => run.href));
  doc = Model.revertChange(doc, start, bold);
  assert.deepEqual(doc.blocks, start.blocks);
});

test('revertChange keeps edits made since to other blocks', () => {
  const start = page([para('a', 'one'), para('b', 'two')]);
  const after = Model.setRuns(start, 'a', [{ text: 'one!' }]);
  const later = Model.setRuns(after, 'b', [{ text: 'two, edited elsewhere' }]);
  assert.deepEqual(texts(Model.revertChange(later, start, after)), ['one', 'two, edited elsewhere']);
});

test('revertChange removes a block the change added and brings back one it removed, in place', () => {
  const start = page([para('a', 'one'), para('b', 'two'), para('c', 'three')]);
  const split = Model.splitRich(start, 'a', 1, 'n1');
  assert.equal(split.blocks.length, 4);
  assert.deepEqual(texts(Model.revertChange(split, start, split)), ['one', 'two', 'three']);
  const removed = Model.removeBlock(start, 'b');
  assert.deepEqual(texts(Model.revertChange(removed, start, removed)), ['one', 'two', 'three']);
});

test('revertChange restores the page title and puts moved blocks back in order', () => {
  const start = page([para('a', 'one'), para('b', 'two')]);
  const renamed = Model.setTitle(start, 'Reading list');
  assert.equal(Model.revertChange(renamed, start, renamed).title, 'Notes');
  const moved = { ...start, blocks: [start.blocks[1], start.blocks[0]] };
  assert.deepEqual(texts(Model.revertChange(moved, start, moved)), ['one', 'two']);
});

test('revertChange returns the same page when there is nothing left to undo', () => {
  const start = page([para('a', 'one')]);
  const after = Model.setRuns(start, 'a', [{ text: 'two' }]);
  const undone = Model.revertChange(after, start, after);
  assert.equal(Model.revertChange(undone, start, after), undone);
});

test('swapping the arguments redoes the change', () => {
  const start = page([para('a', 'one')]);
  const after = Model.setKind(Model.setRuns(start, 'a', [{ text: 'one', b: true }]), 'a', 'todo');
  const undone = Model.revertChange(after, start, after);
  assert.deepEqual(Model.revertChange(undone, after, start).blocks, after.blocks);
});
