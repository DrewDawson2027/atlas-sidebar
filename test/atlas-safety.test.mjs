// Safety runs against small storage, IndexedDB and Chrome 120 folder doubles; no browser or packages needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeChrome, senderForPage, senderForContentScript } from './atlas-sessions-fake-chrome.mjs';
import * as Pages from '../extension/pages/pages-store.js';
import * as Images from '../extension/pages/pages-images.js';
import * as Doc from '../extension/pages/pages-model.js';
import * as Folder from '../extension/pages/pages-folder.js';
import * as Rail from '../extension/native-rail/rail-model.js';
import * as M from '../extension/projects/projects-model.js';
import { createProjectsService, initProjectsBackground, RELEASE_KEY } from '../extension/projects/projects-service.js';
import * as Trash from '../extension/safety/trash.js';
import { createSnapshots } from '../extension/safety/snapshots.js';
import * as Backup from '../extension/safety/backup-file.js';
import { initSafety } from '../extension/safety/safety-background.js';

function fakeIDB() {
  const databases = new Map();
  const db = {
    databases,
    open(name) {
      const req = {};
      queueMicrotask(() => {
        const first = !databases.has(name);
        if (first) databases.set(name, new Map());
        const stores = databases.get(name);
        req.result = {
          createObjectStore(key) { stores.set(key, new Map()); },
          close() {},
          transaction(names) {
            const tx = { objectStore(key) {
              const data = stores.get(key);
              const call = fn => {
                const request = {};
                queueMicrotask(() => {
                  try { request.result = fn(); } catch (error) { tx.error = error; tx.onerror?.(); }
                });
                return request;
              };
              // File handles are structured-cloneable in Chrome; the test's handles have methods.
              const clone = value => key === 'handles' ? value : structuredClone(value);
              return {
                get: k => call(() => clone(data.get(k))), getAll: () => call(() => [...data.values()].map(clone)),
                getAllKeys: () => call(() => [...data.keys()]), delete: k => call(() => data.delete(k)),
                put: (v, k) => call(() => data.set(k, clone(db.onPut ? db.onPut(key, v) : v)))
              };
            } };
            setImmediate(() => { if (!tx.error) tx.oncomplete?.(); });
            return tx;
          }
        };
        if (first) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }
  };
  return db;
}

function setup({ open = false, onRestored } = {}) {
  const api = createFakeChrome();
  if (open) api.seed([{ focused: true, groups: { g: { title: 'Tabs', color: 'blue' } }, tabs: [{ url: 'https://old.test/', group: 'g' }] }]);
  api.tabs.ungroup = async ids => { for (const id of ids) api.model.tabs.get(id).groupId = -1; };
  const storage = api.storage.local;
  storage.getKeys = async () => [...storage.data.keys()];
  let at = new Date(2026, 5, 1, 12).getTime();
  const now = () => at;
  const projects = createProjectsService({ api, now, locks: null, setTimer: () => 0, clearTimer: () => {} });
  const indexedDB = fakeIDB();
  const snapshots = createSnapshots({ api, projects, indexedDB, now, onRestored });
  return { api, storage, projects, indexedDB, snapshots, now, advance(ms) { at += ms; } };
}

const day = 86400000;
const png = 'data:image/png;base64,aW1hZ2U=';
const blank = (id, title = id) => Doc.blankPage({ id, title });
const project = (model, id, title = id) => M.create(model, { title }, { id, now: 1 }).model;
const liveBytes = async s => JSON.stringify(Object.entries(await s.get(null)).sort(([a], [b]) => a.localeCompare(b)));
const addPhoto = (s, id) => Pages.create(s, { ...blank(id), blocks: [{ ...Doc.newBlock('image', { block: 'photo' }), src: png }] });
const refsOf = doc => Images.imageKey(doc.blocks[0].src);

async function message(api, msg, sender = senderForPage('projects/settings.html')) {
  return new Promise(resolve => api.runtime.onMessage.dispatch(msg, sender, resolve));
}

test('trash is written and read back before a page can be deleted; quota failure refuses deletion', async () => {
  const { api, storage } = setup();
  const { doc, item } = await Pages.createPage(api.runtime, storage);
  const before = await liveBytes(storage);
  const set = storage.set;
  storage.set = async values => {
    if (Object.keys(values).some(k => k.startsWith('atlas.trash.'))) throw Error('Quota');
    return set(values);
  };
  await assert.rejects(Pages.deletePage(api.runtime, storage, doc.id), /Quota/);
  assert.equal(await liveBytes(storage), before);
  storage.set = set;
  const remove = storage.remove;
  storage.remove = async keys => {
    if (keys.includes(Pages.keyOf(doc.id))) assert.equal((await Trash.list(storage))[0].rail.id, item.id);
    return remove(keys);
  };
  assert.deepEqual(await Pages.deletePage(api.runtime, storage, doc.id), doc);
  assert.equal(await Pages.read(storage, doc.id), null);
  assert.equal(await Pages.findRailItem(storage, Pages.pageUrl(api.runtime, doc.id)), null);
  await Pages.restorePage(api.runtime, storage, doc);
  assert.deepEqual(await Trash.list(storage), []);
});

test('Recently removed restores a page picture, original rail row, and surviving project membership', async () => {
  const { api, storage, projects, indexedDB } = setup();
  initSafety({ api, projects, indexedDB });
  const doc = await addPhoto(storage, 'notes');
  const row = await Pages.ensureRailItem(storage, doc, Pages.pageUrl(api.runtime, doc.id));
  let model = project(project(M.emptyModel(), 'p_a'), 'p_b');
  model = M.addPage(M.addPage(model, 'p_a', doc.id), 'p_b', doc.id);
  await storage.set({ [M.STORAGE_KEY]: model });
  await Pages.deletePage(api.runtime, storage, doc.id);
  assert.deepEqual((await projects.readModel()).projects.p_a.pageIds, []);
  await storage.set({ [M.STORAGE_KEY]: M.remove(await projects.readModel(), 'p_b') });
  await Pages.create(storage, blank(doc.id, 'New owner'));
  const [trash] = (await message(api, { type: 'atlas.trash.list' })).items;
  // If dropping the trash row fails after the save, retry must not make a second copy.
  const remove = storage.remove;
  storage.remove = async () => { throw Error('drop failed'); };
  assert.equal((await message(api, { type: 'atlas.trash.restore', id: trash.id })).ok, false);
  storage.remove = remove;
  const result = await message(api, { type: 'atlas.trash.restore', id: trash.id });
  assert.equal(result.ok, true);
  const id = result.restored.id;
  assert.notEqual(id, doc.id);
  assert.equal((await Pages.read(storage, doc.id)).title, 'New owner');
  const restored = await Pages.read(storage, id);
  assert.equal(await Images.readImage(storage, restored.blocks[0].src), png);
  assert.equal((await Pages.findRailItem(storage, Pages.pageUrl(api.runtime, id))).id, row.id);
  assert.deepEqual((await projects.readModel()).projects.p_a.pageIds, [id]);
  assert.equal((await storage.getKeys()).filter(k => k.startsWith(Pages.KEY_PREFIX)).length, 2);
  assert.equal(await Trash.get(storage, trash.id), null);
});

test('project removal saves live tabs before deleting, refuses on trash failure, and restores position and ids', async () => {
  const { api, storage, projects, indexedDB } = setup({ open: true });
  projects.listen();
  initSafety({ api, projects, indexedDB });
  let model = project(project(project(M.emptyModel(), 'p_a'), 'p_mid', 'Tabs'), 'p_z');
  model = M.update(model, 'p_mid', { tabs: [{ url: 'https://past.test/' }], pageIds: ['notes'], next: 'Read' }, { now: 1 });
  await storage.set({ [M.STORAGE_KEY]: model });
  await projects.syncNow();
  const tab = [...api.model.tabs.values()][0];
  tab.url = 'https://latest.test/';
  const set = storage.set;
  storage.set = async values => { if (Object.keys(values).some(k => k.startsWith('atlas.trash.'))) throw Error('Quota'); return set(values); };
  assert.equal((await message(api, { type: 'atlas.projects.remove', id: 'p_mid' })).ok, false);
  assert.ok((await projects.readModel()).projects.p_mid);
  assert.notEqual(tab.groupId, -1);
  storage.set = set;
  assert.equal((await message(api, { type: 'atlas.projects.remove', id: 'p_mid' })).ok, true);
  const [removed] = await Trash.list(storage);
  assert.deepEqual([removed.index, removed.project.id, removed.project.pageIds, removed.project.tabs[0].url], [1, 'p_mid', ['notes'], 'https://latest.test/']);
  assert.ok(removed.project.history.length);
  const restore = () => message(api, { type: 'atlas.trash.restore', id: removed.id });
  assert.deepEqual((await restore()).restored, { kind: 'project', id: 'p_mid' });
  assert.deepEqual((await projects.readModel()).order, ['p_a', 'p_mid', 'p_z']);
  const opened = await message(api, { type: 'atlas.projects.open', id: 'p_mid' });
  assert.deepEqual([...api.model.tabs.values()].filter(t => t.groupId === opened.groupId).map(t => t.url), ['https://latest.test/']);
  await Trash.put(storage, removed);
  let full = await projects.readModel();
  while (full.order.length < M.MAX_PROJECTS) full = project(full, `p_fill${full.order.length}`);
  await storage.set({ [M.STORAGE_KEY]: full });
  assert.match((await restore()).error.message, /100/);
  await storage.set({ [M.STORAGE_KEY]: M.remove(full, 'p_fill99') });
  const copy = (await restore()).restored.id;
  assert.notEqual(copy, 'p_mid');
  assert.deepEqual((await projects.readModel()).order.slice(0, 4), ['p_a', copy, 'p_mid', 'p_z']);
});

test('trash lists newest first and expires at 30 days', async () => {
  const { storage, now } = setup();
  const at = now();
  for (const [id, age] of [['older', 31 * day], ['fresh', Trash.KEEP_MS - 1], ['boundary', 30 * day]]) {
    await Trash.put(storage, { id, at: at - age, kind: 'page', title: id, doc: blank(id) });
  }
  assert.equal(Trash.KEEP_MS, 30 * day);
  assert.deepEqual((await Trash.list(storage)).map(r => r.id), ['fresh', 'boundary', 'older']);
  await Trash.expire(storage, { now: at });
  assert.deepEqual((await Trash.list(storage)).map(r => r.id), ['fresh']);
});

test('snapshots dedupe unchanged pages and pictures and collect only unused blobs', async () => {
  const { storage, snapshots, indexedDB, advance } = setup();
  const doc = await addPhoto(storage, 'notes');
  const a = await snapshots.take('manual');
  advance(day);
  await Pages.mutate(storage, doc.id, doc => Doc.setTitle(doc, 'Revised'));
  const b = await snapshots.take('daily');
  assert.equal(a.items[refsOf(doc)], b.items[refsOf(doc)]);
  const blobs = indexedDB.databases.get('atlas-safety').get('blobs');
  assert.equal(blobs.size, 3);
  assert.equal((await snapshots.read(a.id)).data[Pages.keyOf(doc.id)].title, 'notes');
  await snapshots.remove(a.id);
  assert.equal(blobs.size, 2);
});

test('a corrupt blob refuses restore without changing one byte of live data', async () => {
  const { storage, snapshots, indexedDB } = setup();
  await addPhoto(storage, 'original');
  const good = await snapshots.take('manual');
  await Pages.create(storage, blank('extra'));
  indexedDB.databases.get('atlas-safety').get('blobs').set(good.items['atlas.page.original'], '{}');
  const before = await liveBytes(storage);
  await assert.rejects(snapshots.restore(good.id), /corrupt|damaged|hash/i);
  assert.equal(await liveBytes(storage), before);
  assert.equal((await snapshots.list()).length, 1, 'no before-restore snapshot was attempted');
});

test('a failed snapshot read-back cannot be listed or prune a good snapshot', async () => {
  const { storage, snapshots, indexedDB } = setup();
  await Pages.create(storage, blank('good'));
  const good = await snapshots.take('manual');
  await Pages.create(storage, blank('bad'));
  indexedDB.onPut = (store, value) => store === 'blobs' ? 'wrong' : value;
  await assert.rejects(snapshots.take('manual'), /corrupt|damaged|hash/i);
  assert.deepEqual((await snapshots.list()).map(m => m.id), [good.id]);
  assert.ok((await snapshots.read(good.id)).data['atlas.page.good']);
});

test('failure halfway through a restore rolls back exactly; success rearms via onRestored', async () => {
  let callbacks = 0;
  const { storage, snapshots } = setup({ onRestored: async () => { callbacks++; } });
  await Pages.create(storage, blank('original'));
  const original = await snapshots.take('manual');
  await storage.remove('atlas.page.original');
  await storage.set({ 'atlas.page.later': { schema: 1, id: 'later', title: 'Raw old page', blocks: [] }, unrelated: 12 });
  const before = await liveBytes(storage);
  const set = storage.set;
  storage.set = async values => {
    if ('atlas.page.original' in values) {
      await set({ 'atlas.page.original': values['atlas.page.original'] });
      throw Error('Quota halfway');
    }
    await set(values);
  };
  await assert.rejects(snapshots.restore(original.id), /Quota halfway/);
  assert.equal(await liveBytes(storage), before);
  assert.equal(callbacks, 0);
  storage.set = set;
  await snapshots.restore(original.id);
  assert.equal(callbacks, 1);
  assert.equal(await Pages.read(storage, 'later'), null);
  assert.ok(await Pages.read(storage, 'original'));
  assert.equal((await storage.get('unrelated')).unrelated, 12);
});

test('an interrupted restore is rolled back on a fresh worker before more snapshots', async () => {
  const { api, storage, snapshots, indexedDB } = setup();
  await Pages.create(storage, blank('target'));
  const target = await snapshots.take('manual');
  await storage.remove('atlas.page.target');
  await Pages.create(storage, blank('current'));
  const before = await liveBytes(storage);
  const set = storage.set;
  storage.set = async values => { await set(values); throw Error('worker stopped'); };
  await assert.rejects(snapshots.restore(target.id));
  storage.set = set;
  const restarted = createSnapshots({ api, indexedDB });
  await restarted.recover();
  assert.equal(await liveBytes(storage), before);
  await restarted.recover();
  assert.equal(await liveBytes(storage), before);
});

test('daily snapshots guard against empty live data and keep the last nonempty snapshot', async () => {
  const { storage, snapshots, advance } = setup();
  await Pages.create(storage, blank('notes'));
  const good = await snapshots.take('daily');
  await storage.remove('atlas.page.notes');
  advance(30 * day);
  assert.deepEqual(await snapshots.take('daily'), { skipped: 'empty' });
  assert.deepEqual((await snapshots.list()).map(m => m.id), [good.id]);
});

test('retention keeps one per calendar day, seven daily and three of every other reason', async () => {
  const { storage, snapshots, advance } = setup();
  for (let i = 1; i <= 9; i++) {
    advance(day);
    await storage.set({ 'atlas.prefs': { remind: i % 2 === 0 } });
    await snapshots.take('daily');
    assert.equal((await snapshots.take('daily')).skipped, 'daily');
    for (const reason of ['update', 'before-restore', 'manual']) await snapshots.take(reason);
  }
  const list = await snapshots.list();
  assert.deepEqual(Object.fromEntries(['daily', 'update', 'before-restore', 'manual'].map(reason => [reason, list.filter(m => m.reason === reason).length])), { daily: 7, update: 3, 'before-restore': 3, manual: 3 });
});

test('backup round trip normalizes a messy dataset, covers the intended keys only, and leaves session links alone', async () => {
  const { storage, api, projects, snapshots } = setup({ open: true });
  await projects.syncNow();
  const live = await projects.readLive();
  const [, pid] = Object.entries(live)[0];
  const doc = await addPhoto(storage, 'notes');
  await Trash.put(storage, { id: 'gone', kind: 'page', at: 1, title: 'Gone', doc: blank('gone') });
  const model = await projects.readModel();
  model.projects[pid] = { ...model.projects[pid], next: '  Do\n the thing ', pageIds: ['notes', 'notes'], color: 'wrong' };
  await storage.set({
    [M.STORAGE_KEY]: model,
    'atlas.pageLast.notes': 'photo', 'atlas.prefs': { recall: false, remind: true }, 'atlas.rail': Rail.createDefaultModel(),
    'atlas.reminders': { r1: { id: 'r1', pageId: 'notes', blockId: 'photo', at: 2, createdAt: 1, text: 'Tomorrow', phrase: 'tomorrow' } },
    'atlas.welcome': { mode: 'nonsense' }, 'atlas.theme': 'eclipse-light', 'atlas.sidebar': { width: 9999 },
    'atlas.pageFilesSeen': { notes: {} }, [M.LIVE_KEY]: { bogus: 'bad' }
  });
  const backup = await Backup.buildBackup({ api, projects });
  assert.deepEqual(Object.keys(backup.data).sort(), ['atlas.projects', 'atlas.page.notes', 'atlas.pageLast.notes', refsOf(doc), 'atlas.prefs', 'atlas.rail', 'atlas.reminders', 'atlas.trash.gone', 'atlas.welcome', 'atlas.theme', 'atlas.sidebar'].sort());
  const parsed = Backup.parseBackup(JSON.stringify(backup));
  assert.deepEqual(parsed.data[M.STORAGE_KEY].projects[pid].pageIds, ['notes']);
  assert.equal(parsed.data[M.STORAGE_KEY].projects[pid].next, 'Do the thing');
  assert.equal(parsed.data['atlas.sidebar'].width, M.SIDEBAR_MAX);
  await storage.remove(Object.keys(backup.data));
  await Pages.create(storage, blank('not-in-backup'));
  await Backup.restoreBackup(parsed, { mode: 'replace', snapshots });
  assert.equal(await Pages.read(storage, 'not-in-backup'), null);
  assert.equal(await Images.readImage(storage, doc.blocks[0].src), png);
  assert.deepEqual(await projects.readLive(), live);
  assert.equal(api.model.tabs.size, 1);
  assert.deepEqual((await projects.readModel()).order, [pid]);
  assert.deepEqual((await storage.get('atlas.pageFilesSeen'))['atlas.pageFilesSeen'], { notes: {} });
});

test('parseBackup refuses bad, newer or hostile input, and ignores unknown keys', () => {
  const file = (data, format = 1, app = 'atlas') => `{"app":"${app}","format":${format},"version":"0.4.1","at":1,"data":${data}}`;
  for (const value of ['nonsense', file('[]'), file('{}', 1, 'other'), file('{"atlas.projects":null}'), file('{"atlas.prefs":{"constructor":{"prototype":{"polluted":1}}}}'),
    file('{"__proto__":{"polluted":1}}')]) assert.throws(() => Backup.parseBackup(value));
  assert.throws(() => Backup.parseBackup(file('{}', 2)), /newer/i);
  assert.deepEqual(Backup.parseBackup(file('{"atlas.pageFiles":{},"unknown":42}')).data, {});
  assert.equal({}.polluted, undefined);
  // One record that does not read is left out and counted; it never costs the rest of the file.
  const good = JSON.stringify(blank('good'));
  const parsed = Backup.parseBackup(file(`{"atlas.page.good":${good},"atlas.page.notes":{"id":"notes"},"atlas.page.bad/id":{},"atlas.page.__proto__":{},"atlas.reminders":{"x":{"id":"x"}}}`));
  assert.deepEqual(Object.keys(parsed.data).sort(), ['atlas.page.good', 'atlas.reminders']);
  assert.deepEqual(parsed.data['atlas.reminders'], {});
  assert.equal(parsed.skipped, 4);
});

test('a backup with nothing in it never wipes Atlas', async () => {
  const { storage, snapshots } = setup();
  await Pages.create(storage, blank('keep'));
  const empty = Backup.parseBackup('{"app":"atlas","format":1,"version":"0.5.0","at":1,"data":{"atlas.prefs":{"recall":false}}}');
  assert.throws(() => Backup.restoreBackup(empty, { mode: 'replace', snapshots }), /nothing was changed/);
  assert.ok(await Pages.read(storage, 'keep'));
});

test('tab, site, repeating, due and old line reminders survive a saved copy and a backup file', async () => {
  const { api, storage, projects, snapshots } = setup();
  await Pages.create(storage, blank('notes'));
  const reminders = {
    old: { id: 'old', pageId: 'notes', blockId: 'b', text: 'Old', phrase: 'tomorrow', at: 5, createdAt: 1 },
    tab: { id: 'tab', kind: 'tab', url: 'https://a.test/x', host: 'a.test', title: 'A', why: 'Read it', text: 'Read it', phrase: '', at: 9, createdAt: 2, due: 9, opened: 10 },
    site: { id: 'site', kind: 'site', url: 'https://b.test/', host: 'b.test', scope: 'site', text: 'Ask', phrase: '', at: null, createdAt: 3 },
    every: { id: 'every', kind: 'line', pageId: 'notes', blockId: 'c', text: 'W', phrase: 'every Monday', at: 99, createdAt: 4,
      repeat: { every: 'week', n: 1, weekday: 1, hour: 9, minute: 0, anchor: 99 } }
  };
  await storage.set({ 'atlas.reminders': reminders });
  const copy = await snapshots.take('daily');
  assert.ok(copy.id, 'a tab reminder does not stop the daily copy');
  await storage.remove('atlas.reminders');
  await snapshots.restore(copy.id);
  assert.deepEqual((await storage.get('atlas.reminders'))['atlas.reminders'], reminders);
  const parsed = Backup.parseBackup(JSON.stringify(await Backup.buildBackup({ api, projects })));
  assert.deepEqual(parsed.data['atlas.reminders'], reminders);
  assert.equal(parsed.skipped, 0);
});

test('one damaged page does not stop the daily copy, and comes back as it was', async () => {
  const { storage, snapshots } = setup();
  await Pages.create(storage, blank('fine'));
  await storage.set({ 'atlas.page.odd': { id: 'someone-else', blocks: 'nope' } });
  const copy = await snapshots.take('daily');
  await storage.remove(['atlas.page.fine', 'atlas.page.odd']);
  await snapshots.restore(copy.id);
  assert.ok(await Pages.read(storage, 'fine'));
  assert.deepEqual((await storage.get('atlas.page.odd'))['atlas.page.odd'], { id: 'someone-else', blocks: 'nope' });
});

const currentName = 'atlas-backup.json';
const previousName = 'atlas-backup.prev.json';
const tmpName = 'atlas-backup.json.tmp';

function fakeFolder(entries, fail) {
  const files = new Map(Object.entries(entries));
  const steps = [];
  let failed = false;
  function step(op) {
    steps.push(op);
    if (op === fail && !failed) { failed = true; throw Error(`Failed at ${op}`); }
  }
  const handle = name => ({ kind: 'file', async getFile() {
    step(`read:${name}`);
    return new Blob([files.get(name) || '']);
  }, async createWritable() {
    step(`open:${name}`);
    let value;
    return { async write(content) { step(`write:${name}`); value = content instanceof Blob ? await content.text() : content; },
      async close() { step(`close:${name}`); files.set(name, value); }, async abort() {} };
  } });
  return { files, steps, kind: 'directory', async getFileHandle(name, { create } = {}) {
    step(`${create ? 'create' : 'get'}:${name}`);
    if (!files.has(name)) {
      if (!create) throw new DOMException('Missing file', 'NotFoundError');
      files.set(name, '');
    }
    return handle(name);
  }, async removeEntry(name) { step(`remove:${name}`); files.delete(name); },
  async *entries() { for (const name of files.keys()) yield [name, handle(name)]; },
  async queryPermission() { return 'granted'; }, async requestPermission() { return 'granted'; } };
}

test('Chrome 120 folder backup keeps the old good file on failure at each step', async () => {
  const { api, storage, projects } = setup();
  const old = JSON.stringify(await Backup.buildBackup({ api, projects }));
  await Pages.create(storage, blank('new'));
  const done = fakeFolder({ [currentName]: old });
  await Backup.writeToFolder(done, { api, projects });
  assert.equal(done.files.get(previousName), old);
  assert.ok(Backup.parseBackup(done.files.get(currentName)).data['atlas.page.new']);
  for (const at of new Set(done.steps.filter(step => !step.startsWith('remove:')))) {
    const dir = fakeFolder({ [currentName]: old }, at);
    await assert.rejects(Backup.writeToFolder(dir, { api, projects }), /Failed at/, at);
    assert.equal(dir.files.get(currentName), old, at);
    assert.equal((await api.storage.local.get('atlas.backup'))['atlas.backup'].lastError, `Failed at ${at}`);
  }
  assert.equal(done.files.has(tmpName), false);
  const cleanup = fakeFolder({ [currentName]: old }, `remove:${tmpName}`);
  await Backup.writeToFolder(cleanup, { api, projects });
  assert.equal(cleanup.files.get(previousName), old, 'a cleanup failure leaves both good copies');
  const statusFailure = fakeFolder({ [currentName]: old });
  const set = storage.set;
  storage.set = async values => { if (values['atlas.backup']) throw Error('Could not write status'); await set(values); };
  await assert.rejects(Backup.writeToFolder(statusFailure, { api, projects }), /Could not write status/);
  assert.equal(statusFailure.files.get(currentName), old);
});

test('backup remembers its own folder and the notes folder will not import backup files', async () => {
  const { storage, api, projects, indexedDB } = setup();
  const dir = fakeFolder({ 'Note.md': '# A note\n\nHello.' });
  const deps = { api, projects, indexedDB };
  assert.equal((await Backup.status(deps)).state, 'off');
  await Backup.pickFolder({ showDirectoryPicker: async () => dir }, deps);
  assert.equal(await Backup.savedFolder(deps), dir);
  assert.equal((await Backup.status(deps)).state, 'on');
  dir.queryPermission = async () => 'prompt';
  assert.equal((await Backup.status(deps)).state, 'paused');
  assert.equal(await Backup.reconnect(dir), true);
  dir.queryPermission = async () => 'granted';
  await Backup.writeToFolder(dir, deps);
  await Backup.writeToFolder(dir, deps);
  dir.files.set(tmpName, dir.files.get(currentName));
  const result = await Folder.scanFolder(dir, storage, { runtime: api.runtime });
  assert.equal(result.added, 1);
  assert.equal((await storage.getKeys()).filter(k => k.startsWith(Pages.KEY_PREFIX)).length, 1);
  await Backup.forgetFolder(deps);
  assert.equal((await Backup.status(deps)).state, 'off');
  assert.ok(dir.files.has(currentName));
});

test('image sweep keeps pictures referenced by trash or snapshots', async () => {
  const { api, storage, snapshots } = setup();
  const snap = await addPhoto(storage, 'snap');
  const manifest = await snapshots.take('manual');
  await Pages.remove(storage, snap.id);
  const trash = await Pages.create(storage, { ...blank('removed'), blocks: [{ ...Doc.newBlock('image', { block: 'b' }), src: 'data:image/png;base64,cGljdHVyZQ==' }] });
  await Pages.deletePage(api.runtime, storage, trash.id);
  const options = { now: 9000000, keepMs: 0, snapshotImageRefs: snapshots.imageRefs };
  assert.equal((await Images.sweepImages(storage, options)).removed, 0);
  assert.equal((await Images.sweepImages(storage, options)).removed, 0, 'a second sweep also keeps them');
  await snapshots.remove(manifest.id);
  await Trash.drop(storage, (await Trash.list(storage))[0].id);
  assert.equal((await Images.sweepImages(storage, options)).removed, 2);
});

test('an update snapshots 0.4.1 data before project migrations; next is cleaned and kept by rewind', async () => {
  const { api, storage, projects, indexedDB } = setup();
  const old = { version: 1, order: ['p_old'], projects: { p_old: { id: 'p_old', title: 'An old project', color: 'blue', tabs: [{ url: 'https://old.test/', title: 'Old' }], history: [{ at: 2, tabs: [{ url: 'https://earlier.test/' }] }], pageIds: ['notes'] } } };
  await storage.set({ [M.STORAGE_KEY]: old, 'atlas.sidebar': { width: 300 } });
  const safety = initSafety({ api, projects, indexedDB });
  const installed = initProjectsBackground({ api, projects, beforeUpgrade: safety.beforeUpgrade });
  assert.equal(installed, projects);
  const work = api.runtime.onInstalled.dispatch({ reason: 'update' });
  const update = await safety.beforeUpgrade();
  await Promise.all(work);
  assert.equal(update.reason, 'update');
  const { data } = await safety.snapshots.read(update.id);
  assert.deepEqual(data[M.STORAGE_KEY], old);
  assert.equal(data['atlas.sidebar'].width, 300);
  assert.equal((await storage.get('atlas.sidebar'))['atlas.sidebar'].width, 240);
  const before = await projects.readModel();
  assert.equal(before.projects.p_old.next, '');
  const out = await message(api, { type: 'atlas.projects.update', id: 'p_old', next: `  Read\n ${'a'.repeat(210)}` });
  assert.equal(out.ok, true);
  const after = await projects.readModel();
  assert.equal(after.projects.p_old.next.length, 200);
  assert.match(after.projects.p_old.next, /^Read a/);
  assert.equal(M.rewind(after, 'p_old', 2).projects.p_old.next, after.projects.p_old.next);
});

test('safety messages refuse untrusted senders and hourly alarm takes a daily only when due', async () => {
  const { api, projects, indexedDB, now, advance } = setup();
  const safety = initSafety({ api, projects, indexedDB, now });
  await safety.ready;
  assert.equal((await api.alarms.get('atlas.safety')).periodInMinutes, 60);
  for (const type of ['atlas.safety.list', 'atlas.safety.snapshot', 'atlas.safety.restore', 'atlas.safety.backupNow', 'atlas.trash.list', 'atlas.trash.restore', 'atlas.trash.drop', 'atlas.safety.export', 'atlas.safety.import']) {
    for (const sender of [senderForContentScript('https://site.test/'), { id: 'wrong', url: api.runtime.getURL('projects/settings.html') }]) {
      assert.deepEqual(await message(api, { type }, sender), { ok: false, error: { message: 'Atlas only answers its own pages.' } });
    }
  }
  const tick = () => Promise.all(api.alarms.onAlarm.dispatch({ name: 'atlas.safety' }));
  await tick();
  assert.equal((await safety.snapshots.list()).length, 1);
  advance(19 * 3600000);
  await tick();
  assert.equal((await safety.snapshots.list()).length, 1);
  advance(2 * 3600000);
  await tick();
  assert.equal((await safety.snapshots.list()).length, 2);
});

test('a snapshot waits for an in-flight page write and captures its picture and page together', async () => {
  const { storage, snapshots } = setup();
  await Pages.create(storage, blank('page'));
  const set = storage.set;
  let unblock, wrote;
  const reached = new Promise(resolve => { wrote = resolve; });
  storage.set = async items => {
    if (items['atlas.page.page']) {
      const { ['atlas.page.page']: page, ...photos } = items;
      await set(photos);
      wrote();
      await new Promise(resolve => { unblock = resolve; });
      await set({ 'atlas.page.page': page });
    } else await set(items);
  };
  const edit = Pages.mutate(storage, 'page', doc => ({ ...doc, blocks: [{ ...Doc.newBlock('image', { block: 'pic' }), src: png }] }));
  await reached;
  const taking = snapshots.take('manual');
  unblock();
  const doc = await edit;
  const manifest = await taking;
  const { data } = await snapshots.read(manifest.id);
  assert.equal(data['atlas.page.page'].blocks[0].src, doc.blocks[0].src);
  assert.equal(data[refsOf(doc)].src, png);
});

test('replace preserves a project opened after the snapshot without building another group', async () => {
  const { api, storage, projects, snapshots } = setup({ open: true });
  const empty = await snapshots.take('manual');
  await projects.syncNow();
  const live = await projects.readLive();
  const [[gid, id]] = Object.entries(live);
  await snapshots.restore(empty.id);
  assert.deepEqual(await projects.readLive(), live);
  assert.deepEqual((await projects.readModel()).order, [id]);
  const opened = await projects.openProject(id);
  assert.deepEqual(opened, { groupId: Number(gid), opened: false });
  assert.equal(api.model.tabs.size, 1);
  assert.ok((await storage.get(M.STORAGE_KEY))[M.STORAGE_KEY]);
});

test('retention reserves a slot for the last nonempty manual snapshot when live data goes empty', async () => {
  const { storage, snapshots, advance } = setup();
  await Pages.create(storage, blank('saved'));
  const good = await snapshots.take('manual');
  await storage.remove('atlas.page.saved');
  for (let i = 0; i < 5; i++) { advance(day); await snapshots.take('manual'); }
  const list = await snapshots.list();
  assert.equal(list.length, 3);
  assert.equal(list.at(-1).id, good.id);
  assert.deepEqual(await snapshots.take('daily'), { skipped: 'empty' });
});

test('Undo restores the latest trash document and its original rail folder', async () => {
  const { api, storage } = setup();
  const doc = await Pages.create(storage, blank('note', 'Old edit'));
  let model = Rail.createDefaultModel();
  const folder = Rail.addItem(model, { kind: 'folder', title: 'Notes' }, { section: 'pages' });
  const child = Rail.addItem(folder.model, { kind: 'page', title: doc.title, url: Pages.pageUrl(api.runtime, doc.id) }, { parentId: folder.item.id });
  await storage.set({ [Rail.STORAGE_KEY]: child.model });
  const latest = await Pages.mutate(storage, doc.id, d => Doc.setTitle(d, 'Latest edit'));
  await Pages.deletePage(api.runtime, storage, doc.id);
  const restored = await Pages.restorePage(api.runtime, storage, doc);
  assert.deepEqual(restored, latest);
  model = (await storage.get(Rail.STORAGE_KEY))[Rail.STORAGE_KEY];
  assert.equal(Rail.findItem(model, child.item.id).parent.id, folder.item.id);
  assert.deepEqual(await Trash.list(storage), []);
});

test('project normalization cannot resolve a prototype property as a saved project', () => {
  const record = { app: 'atlas', format: 1, version: '0.4.1', at: 1, data: { [M.STORAGE_KEY]: { projects: {}, order: ['constructor', '__proto__'] } } };
  assert.deepEqual(Backup.parseBackup(JSON.stringify(record)).data[M.STORAGE_KEY], M.emptyModel());
});

test('retrying an interrupted live project removal keeps one trash row with the newest tabs', async () => {
  const { api, storage, projects } = setup({ open: true });
  projects.listen();
  await projects.syncNow();
  const [id] = (await projects.readModel()).order;
  const [tab] = api.model.tabs.values();
  tab.url = 'https://latest.test/';
  const set = storage.set;
  storage.set = async items => {
    if (items[M.STORAGE_KEY] && !items[M.STORAGE_KEY].projects[id]) throw Error('Interrupted removal');
    await set(items);
  };
  const remove = () => message(api, { type: 'atlas.projects.remove', id });
  assert.equal((await remove()).ok, false);
  assert.equal(tab.groupId, -1);
  storage.set = set;
  assert.equal((await remove()).ok, true);
  const rows = await Trash.list(storage);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].project.tabs[0].url, 'https://latest.test/');
});

test('a failed before-restore snapshot makes no live changes, and a bad read-back rolls back', async () => {
  const { storage, snapshots, indexedDB } = setup();
  await Pages.create(storage, blank('original'));
  const target = await snapshots.take('manual');
  await storage.remove('atlas.page.original');
  await Pages.create(storage, blank('current'));
  const before = await liveBytes(storage);
  indexedDB.onPut = (store, value) => store === 'blobs' ? 'wrong' : value;
  await assert.rejects(snapshots.restore(target.id), /damaged/);
  assert.equal(await liveBytes(storage), before);
  indexedDB.onPut = null;
  const set = storage.set;
  storage.set = items => set(Object.fromEntries(Object.entries(items).filter(([key]) => key !== 'atlas.page.original')));
  await assert.rejects(snapshots.restore(target.id), /verify/);
  assert.equal(await liveBytes(storage), before);
});

test('parseBackup rejects input over 500 MB before parsing', () => {
  assert.throws(() => Backup.parseBackup(' '.repeat(500_000_001)), /500 MB/);
});

test('a folder backup does not overwrite a backup made by a newer Atlas', async () => {
  const { api, projects } = setup();
  const newer = JSON.stringify({ ...await Backup.buildBackup({ api, projects }), format: 2 });
  const dir = fakeFolder({ [currentName]: newer });
  await assert.rejects(Backup.writeToFolder(dir, { api, projects }), /newer/);
  assert.equal(dir.files.get(currentName), newer);
});

// ---- Found by the 2026-12-02 review of 0.5.0 -------------------------------------------

test('an empty Atlas never replaces a backup in the folder, and the first save keeps what was there', async () => {
  const good = setup();
  await Pages.create(good.storage, blank('notes'));
  const dir = fakeFolder({});
  await Backup.writeToFolder(dir, { api: good.api, projects: good.projects, indexedDB: good.indexedDB, now: good.now });
  const kept = dir.files.get(currentName);

  // A new computer: Atlas is empty and the same folder is picked. Every later hour says no as well.
  const fresh = setup();
  const deps = { api: fresh.api, projects: fresh.projects, indexedDB: fresh.indexedDB, now: () => good.now() + day };
  await Backup.pickFolder({ showDirectoryPicker: async () => dir }, deps);
  for (let i = 0; i < 3; i += 1) await assert.rejects(Backup.writeToFolder(dir, deps), /Atlas is empty right now/);
  assert.equal(dir.files.get(currentName), kept);
  assert.match((await Backup.status(deps)).lastError, /was kept/);

  // Once there is something to save it saves, and the file that was there first stays under its own name.
  await Pages.create(fresh.storage, blank('new'));
  await Backup.writeToFolder(dir, deps);
  await Backup.writeToFolder(dir, deps);
  await Backup.writeToFolder(dir, deps);
  assert.equal(dir.files.get(`atlas-backup.kept-${good.now()}.json`), kept, 'hourly saves never roll it away');
});

test('the backup folder keeps one older file for each day of the week', async () => {
  const s = setup();
  const dir = fakeFolder({});
  const deps = { api: s.api, projects: s.projects, indexedDB: s.indexedDB, now: s.now };
  await Pages.create(s.storage, blank('monday'));
  await Backup.writeToFolder(dir, deps);
  const first = dir.files.get(currentName);
  s.advance(day);
  await Backup.writeToFolder(dir, deps);
  await Backup.writeToFolder(dir, deps);
  assert.equal(dir.files.get('atlas-backup.monday.json'), first);
});

test('edits made after a restore stopped half way are saved before it is rolled back', async () => {
  const { api, storage, snapshots, indexedDB, now } = setup();
  await Pages.create(storage, blank('target'));
  const target = await snapshots.take('manual');
  await storage.remove('atlas.page.target');
  await Pages.create(storage, blank('current'));
  const set = storage.set;
  const remove = storage.remove;
  storage.set = async values => { await set(values); throw Error('page closed'); };
  storage.remove = async () => { throw Error('page closed'); };
  await assert.rejects(snapshots.restore(target.id));
  storage.set = set;
  storage.remove = remove;
  await Pages.create(storage, blank('typed-later'));
  const restarted = createSnapshots({ api, indexedDB, now });
  await restarted.recover();
  assert.equal((await storage.get('atlas.page.typed-later'))['atlas.page.typed-later'], undefined);
  const copies = await Promise.all((await restarted.list()).map(row => restarted.read(row.id)));
  assert.ok(copies.some(copy => copy.data['atlas.page.typed-later']), 'and the later Page is in a saved copy');
});

test('a restore record that cannot be read never blocks copies, lists or Recently removed', async () => {
  const { api, storage, projects, snapshots, indexedDB, now } = setup();
  await Pages.create(storage, blank('target'));
  const target = await snapshots.take('manual');
  await Pages.create(storage, blank('current'));
  const set = storage.set;
  const remove = storage.remove;
  storage.remove = async () => { throw Error('stopped'); };
  storage.set = async () => { throw Error('stopped'); };
  await assert.rejects(snapshots.restore(target.id));
  storage.set = set;
  storage.remove = remove;
  const before = (await snapshots.list()).find(row => row.reason === 'before-restore');
  for (const digest of Object.values(before.items)) indexedDB.databases.get('atlas-safety').get('blobs').delete(digest);
  const live = await liveBytes(storage);
  initSafety({ api, projects, indexedDB, now });
  assert.equal((await message(api, { type: 'atlas.safety.list' })).ok, true);
  assert.equal((await message(api, { type: 'atlas.trash.list' })).ok, true);
  assert.equal((await message(api, { type: 'atlas.safety.snapshot' })).ok, true);
  assert.equal(await liveBytes(storage), live, 'and what is live is left alone');
});

test('a restored reminder keeps its exact repeat, and a snoozed site reminder comes back', async () => {
  const { storage, snapshots } = setup();
  await Pages.create(storage, blank('notes'));
  const at = new Date(2027, 0, 1, 9).getTime();
  const rows = {
    r1: { id: 'r1', pageId: 'notes', blockId: 'b', text: 'x', phrase: 'every 400 days', at, createdAt: 1, repeat: { every: 'day', n: 400 } },
    r2: { id: 'r2', kind: 'site', url: 'https://a.test/', scope: 'site', text: 'y', at, createdAt: 1 }
  };
  await storage.set({ 'atlas.reminders': rows });
  const file = await Backup.buildBackup({ api: { ...setup().api, storage: { local: storage } } });
  const parsed = Backup.parseBackup(JSON.stringify(file));
  assert.equal(parsed.skipped, 0);
  await storage.remove('atlas.reminders');
  await snapshots.restoreData(parsed.data);
  const back = (await storage.get('atlas.reminders'))['atlas.reminders'];
  assert.equal(back.r1.repeat.n, 400);
  assert.equal(back.r2.at, at);
});

test('removing a project finishes when Chrome will not ungroup a tab', async () => {
  const { api, storage, projects } = setup({ open: true });
  projects.listen();
  await projects.syncNow();
  const [id] = (await projects.readModel()).order;
  api.tabs.ungroup = async () => { throw Error('Tabs cannot be edited right now'); };
  assert.equal((await message(api, { type: 'atlas.projects.remove', id })).ok, true);
  assert.equal((await projects.readModel()).projects[id], undefined, 'it is gone from the sidebar');
  assert.equal((await Trash.list(storage)).length, 1, 'and in Recently removed once');
});

test('a removed project whose tabs Chrome holds on to stays removed, and its tabs are let go as soon as Chrome allows', async () => {
  const { api, storage, projects } = setup({ open: true });
  projects.listen();
  await projects.syncNow();
  const [id] = (await projects.readModel()).order;
  const [tab] = [...api.model.tabs.values()];
  const ungroup = api.tabs.ungroup;
  api.tabs.ungroup = async () => { throw Error('Tabs cannot be edited right now'); };
  await message(api, { type: 'atlas.projects.remove', id });
  await projects.syncNow();
  await projects.syncNow();
  assert.deepEqual((await projects.readModel()).order, [], 'no sync makes it a project again');
  const state = await message(api, { type: 'atlas.projects.state' });
  assert.deepEqual(state.loose.map(t => t.id), [tab.id], 'its tab is listed with the other tabs');
  assert.equal((await Trash.list(storage))[0].project.id, id);
  api.tabs.ungroup = ungroup;
  await projects.syncNow();
  assert.equal(api.model.tabs.get(tab.id).groupId, -1, 'the tab is let go');
  assert.deepEqual((await api.storage.session.get(RELEASE_KEY))[RELEASE_KEY], []);
  assert.deepEqual((await projects.readModel()).order, []);
});

test('opening a big project leaves the rest of Atlas free, and a project removed meanwhile closes its new tabs', async () => {
  const { api, storage, projects } = setup();
  api.seed([{ focused: true, tabs: [{ url: 'https://x.test/', active: true }] }]);
  projects.listen();
  const model = M.update(project(project(M.emptyModel(), 'p_big'), 'p_other'), 'p_big', { tabs: [{ url: 'https://1.test/' }, { url: 'https://2.test/' }] }, { now: 1 });
  await storage.set({ [M.STORAGE_KEY]: model });
  const create = api.tabs.create.bind(api.tabs);
  let free;
  const held = new Promise(resolve => { free = resolve; });
  api.tabs.create = async info => { await held; return create(info); };
  const before = api.model.tabs.size;
  const opening = message(api, { type: 'atlas.projects.open', id: 'p_big' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await message(api, { type: 'atlas.projects.update', id: 'p_other', title: 'Renamed' })).ok, true, 'another action goes through while tabs are being made');
  await storage.set({ [M.STORAGE_KEY]: M.remove(await projects.readModel(), 'p_big') });
  free();
  assert.match((await opening).error.message, /gone/);
  assert.equal(api.model.tabs.size, before, 'no stray tabs are left');
});

test('after an update, a tab that never finishes loading or a failed sync does not stop the other steps', async () => {
  const { api, storage, projects } = setup();
  api.seed([{ focused: true, tabs: [{ url: 'https://x.test/', active: true }] }]);
  api.scripting = { executeScript: () => new Promise(() => {}) };
  await storage.set({ 'atlas.sidebar': { shown: true, width: 320 } });
  const calls = [];
  const service = { ...projects, listen() {}, syncNow: async () => { calls.push('sync'); throw Error('once'); }, startupRestore: async () => calls.push('restore') };
  const fresh = await import('../extension/projects/projects-service.js?steps');
  fresh.initProjectsBackground({ api, projects: service, beforeUpgrade: async () => { calls.push('copy'); } });
  await storage.set({ [M.STORAGE_KEY]: project(M.emptyModel(), 'p_a') });
  service.readModel = projects.readModel;
  await Promise.all(api.runtime.onInstalled.listeners.map(fn => fn({ reason: 'install' })));
  assert.ok(calls.includes('restore'), 'Welcome back still runs');
});
