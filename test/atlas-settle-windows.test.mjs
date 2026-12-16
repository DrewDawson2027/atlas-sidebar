// Welcome back waits for Chrome's restored session to stop changing (projects/settle-windows.js,
// BLD-382). Time and sleep are injected, so these run instantly and exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { settleWindows } from '../extension/projects/settle-windows.js';

const win = (id, ...urls) => ({ id, tabs: urls.map(url => ({ url })) });

// A clock that only moves when settleWindows sleeps, and a windows API whose answer is chosen
// by the time of the read.
function setup(windowsAt) {
  let t = 0;
  const reads = [];
  const api = {
    windows: {
      getAll: async query => { reads.push({ t, query }); return structuredClone(windowsAt(t, reads.length)); }
    }
  };
  return { api, reads, clock: { now: () => t, sleep: async ms => { t += ms; } }, time: () => t };
}

test('a window list that never changes is returned once minMs has passed', async () => {
  const s = setup(() => [win(1, 'https://a.test/')]);
  const windows = await settleWindows(s.api, s.clock);
  assert.deepEqual(windows, [win(1, 'https://a.test/')]);
  assert.equal(s.time(), 400);
  assert.equal(s.reads.length, 5);
});

test('it asks for normal windows with their tabs', async () => {
  const s = setup(() => []);
  await settleWindows(s.api, s.clock);
  assert.deepEqual(s.reads[0].query, { populate: true, windowTypes: ['normal'] });
});

test('a window that appears late is waited for until the list has been still for stableMs', async () => {
  const s = setup(t => (t >= 300 ? [win(1, 'https://a.test/'), win(2, 'https://b.test/')] : [win(1, 'https://a.test/')]));
  const windows = await settleWindows(s.api, s.clock);
  assert.deepEqual(windows.map(w => w.id), [1, 2]);
  assert.equal(s.time(), 600, 'still from 300 ms, done 250 ms later at the next 100 ms step');
});

test('a tab gaining a pendingUrl is a change; the url then arriving as the same address is not', async () => {
  const s = setup(t => [{ id: 1, tabs: [t >= 300 ? { url: 'https://a.test/' } : { url: '', pendingUrl: t >= 200 ? 'https://a.test/' : '' }] }]);
  const windows = await settleWindows(s.api, s.clock);
  assert.equal(windows[0].tabs[0].url, 'https://a.test/');
  assert.equal(s.time(), 500, 'the only change was at 200 ms');
});

test('it gives up at maxMs when the list keeps changing', async () => {
  const s = setup((t, n) => [win(n, `https://a.test/${n}`)]);
  const windows = await settleWindows(s.api, s.clock);
  assert.equal(s.time(), 2000);
  assert.equal(s.reads.length, 21);
  assert.equal(windows[0].id, 21, 'the latest list is returned');
});

test('options change the waits', async () => {
  const s = setup(() => [win(1)]);
  await settleWindows(s.api, { ...s.clock, minMs: 0, stableMs: 0 });
  assert.equal(s.reads.length, 1, 'nothing to wait for: one read');
  const slow = setup((t, n) => [win(n)]);
  await settleWindows(slow.api, { ...slow.clock, maxMs: 300, stepMs: 50 });
  assert.equal(slow.time(), 300);
  assert.equal(slow.reads.length, 7);
});

test('windows without a tabs list and tabs without a url are read as empty', async () => {
  const s = setup(() => [{ id: 1 }, { id: 2, tabs: [{}] }]);
  const windows = await settleWindows(s.api, s.clock);
  assert.deepEqual(windows, [{ id: 1 }, { id: 2, tabs: [{}] }]);
  assert.equal(s.time(), 400);
});

test('a failing windows read is passed on to the caller', async () => {
  const api = { windows: { getAll: async () => { throw new Error('no windows'); } } };
  await assert.rejects(settleWindows(api, { sleep: async () => {}, now: () => 0 }), /no windows/);
});

test('with the real clock it returns quickly when nothing needs waiting for', async () => {
  const api = { windows: { getAll: async () => [win(1)] } };
  const started = Date.now();
  const windows = await settleWindows(api, { minMs: 0, stableMs: 0, maxMs: 50 });
  assert.deepEqual(windows, [win(1)]);
  assert.ok(Date.now() - started < 1000);
});
