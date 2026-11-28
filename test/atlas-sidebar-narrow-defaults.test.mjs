// Drew, 2026-11-27 and 11-28: the sidebar and note took "far too much of the main page". The
// defaults went from 300 + 400 to 240 + 300, and the list now starts as its strip and opens on
// hover. An update moves anyone still on the old defaults once; a width someone dragged to is kept,
// and someone who pins the list open after the move keeps it open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { narrowOldDefaults } from '../extension/projects/projects-service.js';
import * as M from '../extension/projects/projects-model.js';

function store(value, extra = {}) {
  const data = { 'atlas.sidebar': value, ...extra };
  return {
    data,
    get: async keys => Object.fromEntries([].concat(keys).map(k => [k, data[k]])),
    set: async next => Object.assign(data, next),
  };
}

test('the new defaults leave most of the window to the site', () => {
  assert.equal(M.SIDEBAR_DEFAULT, 240);
  assert.equal(M.NOTE_DEFAULT, 300);
  assert.equal(M.normalizeSidebar(undefined).folded, true, 'a fresh install starts with the strip');
  assert.equal(M.normalizeSidebar({ folded: false }).folded, false, 'a pinned list stays pinned');
});

test('an update moves the old default widths over, folds the list once, and keeps everything else', async () => {
  for (const noteWidth of [400, 340]) {
    const s = store({ shown: true, folded: false, width: 300, note: 'p1', noteWidth });
    await narrowOldDefaults(s);
    assert.deepEqual(s.data['atlas.sidebar'], { shown: true, folded: true, width: 240, note: 'p1', noteWidth: 300 });
  }
});

test('widths someone dragged to are kept', async () => {
  const s = store({ shown: true, folded: false, width: 333, note: null, noteWidth: 420 });
  await narrowOldDefaults(s);
  assert.deepEqual(s.data['atlas.sidebar'], { shown: true, folded: true, width: 333, note: null, noteWidth: 420 });
});

test('a list pinned open after the move stays open on the next update', async () => {
  const s = store({ shown: true, folded: false, width: 240, note: null, noteWidth: 300 }, { 'atlas.sidebar.layout': 2 });
  await narrowOldDefaults(s);
  assert.equal(s.data['atlas.sidebar'].folded, false);
});

test('nothing stored yet stays nothing', async () => {
  const s = store(undefined);
  await narrowOldDefaults(s);
  assert.equal(s.data['atlas.sidebar'], undefined);
  assert.equal(s.data['atlas.sidebar.layout'], 2);
});
