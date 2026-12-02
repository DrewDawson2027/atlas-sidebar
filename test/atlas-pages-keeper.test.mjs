// BLD-109: the keeper's whole-page merge lays a closed Page's pending changes on what storage holds
// now, and never writes over a newer save from elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSnapshot } from '../extension/pages/pages-keeper.js';

const para = (id, text) => ({ id, kind: 'para', runs: [{ text }] });
const doc = (blocks, extra = {}) => ({ id: 'p', title: 'T', rev: 3, blocks, ...extra });
const ids = merged => merged.blocks.map(block => block.id);
const text = (merged, id) => merged.blocks.find(block => block.id === id).runs[0].text;

test('a changed block, a new block and a deleted block land on an unchanged page', () => {
  const base = doc([para('a', 'one'), para('b', 'two'), para('c', 'three')]);
  const next = doc([para('a', 'ONE'), para('n', 'new'), para('b', 'two')]);
  const merged = mergeSnapshot(structuredClone(base), base, next);
  assert.deepEqual(ids(merged), ['a', 'n', 'b']);
  assert.equal(text(merged, 'a'), 'ONE');
});

test('a move is kept, and applying the same hand-over twice changes nothing more', () => {
  const base = doc([para('a', '1'), para('b', '2'), para('c', '3')]);
  const next = doc([para('c', '3'), para('a', '1'), para('b', '2')]);
  const once = mergeSnapshot(structuredClone(base), base, next);
  assert.deepEqual(ids(once), ['c', 'a', 'b']);
  assert.deepEqual(mergeSnapshot(once, base, next), once);
});

test('a block changed elsewhere since keeps its newer text, a block removed elsewhere stays removed', () => {
  const base = doc([para('a', 'one'), para('b', 'two'), para('c', 'three')]);
  const next = doc([para('a', 'mine'), para('b', 'mine too'), para('c', 'three')]);
  const stored = doc([para('a', 'theirs'), para('c', 'three')]);
  const merged = mergeSnapshot(stored, base, next);
  assert.equal(text(merged, 'a'), 'theirs');
  assert.deepEqual(ids(merged), ['a', 'c']);
});

test('a block added elsewhere is kept and not shuffled by a move', () => {
  const base = doc([para('a', '1'), para('b', '2')]);
  const next = doc([para('b', '2'), para('a', '1')]);
  const stored = doc([para('a', '1'), para('x', 'theirs'), para('b', '2')]);
  const merged = mergeSnapshot(stored, base, next);
  assert.deepEqual(ids(merged), ['b', 'a', 'x']);
});

test('a move is not applied over another reorder, but the changed text is', () => {
  const base = doc([para('a', '1'), para('b', '2')]);
  const next = doc([para('b', '2'), para('a', '1!')]);
  const stored = doc([para('a', '1'), para('b', '2')].reverse());
  const merged = mergeSnapshot(stored, base, next);
  assert.deepEqual(ids(merged), ['b', 'a']);
  assert.equal(text(merged, 'a'), '1!');
});

test('page-level fields follow the Page unless storage moved on', () => {
  const base = doc([para('a', '1')], { emoji: '' });
  const next = doc([para('a', '1')], { emoji: '📝' });
  assert.equal(mergeSnapshot(structuredClone(base), base, next).emoji, '📝');
  assert.equal(mergeSnapshot({ ...structuredClone(base), emoji: '🔬' }, base, next).emoji, '🔬');
});

test('a hand-over that is not a page changes nothing', () => {
  const stored = doc([para('a', '1')]);
  assert.equal(mergeSnapshot(stored, null, stored), stored);
  assert.equal(mergeSnapshot(stored, { blocks: 1 }, stored), stored);
});

test('joining two lines never loses words when the first was edited elsewhere', () => {
  const base = doc([para('a', 'one'), para('b', 'two')]);
  const merged = mergeSnapshot(doc([para('a', 'one!'), para('b', 'two')]), base, doc([para('a', 'onetwo')]));
  assert.deepEqual(ids(merged), ['a', 'b']);
  assert.equal(text(merged, 'b'), 'two');
});
