// Drew, 2026-11-27: the sidebar and note took "far too much of the main page", so the defaults went
// from 300 + 400 to 240 + 340. An update moves anyone still on the old defaults; a width someone
// dragged to themselves is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { narrowOldDefaults } from '../extension/projects/projects-service.js';
import * as M from '../extension/projects/projects-model.js';

function store(value) {
  const data = { 'atlas.sidebar': value };
  return { data, get: async key => ({ [key]: data[key] }), set: async next => Object.assign(data, next) };
}

test('the new defaults leave most of the window to the site', () => {
  assert.equal(M.SIDEBAR_DEFAULT, 240);
  assert.equal(M.NOTE_DEFAULT, 340);
});

test('an update moves the old default widths to the new ones and keeps everything else', async () => {
  const s = store({ shown: true, folded: false, width: 300, note: 'p1', noteWidth: 400 });
  await narrowOldDefaults(s);
  assert.deepEqual(s.data['atlas.sidebar'], { shown: true, folded: false, width: 240, note: 'p1', noteWidth: 340 });
});

test('widths someone dragged to are kept', async () => {
  const s = store({ shown: true, folded: false, width: 333, note: null, noteWidth: 420 });
  await narrowOldDefaults(s);
  assert.deepEqual(s.data['atlas.sidebar'], { shown: true, folded: false, width: 333, note: null, noteWidth: 420 });
});

test('nothing stored yet stays nothing', async () => {
  const s = store(undefined);
  await narrowOldDefaults(s);
  assert.equal(s.data['atlas.sidebar'], undefined);
});
