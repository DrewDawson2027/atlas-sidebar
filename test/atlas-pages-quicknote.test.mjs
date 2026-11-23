// Sidebar quick note (BLD-66). A note typed in the on-page sidebar lands at the bottom of one of
// the project's Pages, with a link back to the site it was written on, and the Page remembers
// the last line written so reopening it lands there, not at the top.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Model from '../extension/pages/pages-model.js';
import * as Store from '../extension/pages/pages-store.js';
import * as M from '../extension/projects/projects-model.js';
import { createProjectsService } from '../extension/projects/projects-service.js';
import { createFakeChrome, senderForPage, senderForContentScript, sendMessage } from './atlas-sessions-fake-chrome.mjs';

const para = (id, text) => ({ id, kind: 'para', runs: text ? [{ text }] : [] });
const page = blocks => Model.normalizeDoc({ schema: 2, id: 'pg', rev: 0, title: 'Thesis Hub', emoji: '', blocks });
let n = 0;
const ids = () => `b${++n}`;

// ---- Model -----------------------------------------------------------------------------

test('appendNote: each line of the note becomes a paragraph at the bottom of the Page', () => {
  const doc = page([para('a', 'First')]);
  const next = Model.appendNote(doc, 'Call Kim\n\n  Read ch. 3  ', { makeId: ids });
  assert.deepEqual(next.blocks.map(Model.blockPlainText), ['First', 'Call Kim', 'Read ch. 3']);
  assert.ok(next.blocks.slice(1).every(block => block.kind === 'para'));
  assert.equal(new Set(next.blocks.map(block => block.id)).size, 3, 'new blocks get their own ids');
  assert.equal(doc.blocks.length, 1, 'the original page is not changed');
});

test('appendNote: an empty note changes nothing', () => {
  const doc = page([para('a', 'First')]);
  assert.equal(Model.appendNote(doc, '  \n \n', { makeId: ids }), doc);
  assert.equal(Model.appendNote(doc, undefined, { makeId: ids }), doc);
});

test('appendNote: a blank last line (a new Page) is filled instead of left above the note', () => {
  const doc = page([para('a', 'Top'), para('empty', '')]);
  const next = Model.appendNote(doc, 'Hello', { makeId: ids });
  assert.deepEqual(next.blocks.map(Model.blockPlainText), ['Top', 'Hello']);
});

test('appendNote: the site the note came from is linked at the end of its last line', () => {
  const doc = page([]);
  const next = Model.appendNote(doc, 'Good quote here', { makeId: ids, source: { url: 'https://www.nytimes.com/2026/11/19/story.html', title: 'Story' } });
  const last = next.blocks.at(-1);
  assert.equal(Model.blockPlainText(last), 'Good quote here · nytimes.com');
  assert.deepEqual(last.runs.at(-1), { text: 'nytimes.com', href: 'https://www.nytimes.com/2026/11/19/story.html' });
  const local = Model.appendNote(doc, 'No link', { makeId: ids, source: { url: 'chrome://settings' } });
  assert.equal(Model.blockPlainText(local.blocks.at(-1)), 'No link', 'only web addresses are linked');
});

test('appendNote: a Page at its block limit is left as it is', () => {
  const full = page(Array.from({ length: Model.LIMITS.blocks }, (_, i) => para(`f${i}`, 'x')));
  assert.equal(Model.appendNote(full, 'one more', { makeId: ids }), full);
});

// ---- Last line written -----------------------------------------------------------------

function memoryStorage() {
  const data = {};
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(items) { Object.assign(data, structuredClone(items)); },
    async remove(key) { for (const k of [].concat(key)) delete data[k]; },
  };
}

test('the last line written is kept per Page and goes when the Page is deleted', async () => {
  const storage = memoryStorage();
  await Store.create(storage, { ...page([para('a', 'x')]), id: 'pg' });
  assert.equal(await Store.readLastBlock(storage, 'pg'), null);
  await Store.writeLastBlock(storage, 'pg', 'a');
  assert.equal(await Store.readLastBlock(storage, 'pg'), 'a');
  assert.ok(!Object.keys(storage.data).some(key => key !== Store.keyOf('pg') && key.startsWith(Store.KEY_PREFIX)), 'not stored under a page key');
  await Store.writeLastBlock(storage, 'bad id!', 'a');
  assert.equal(await Store.readLastBlock(storage, 'bad id!'), null);
  await Store.remove(storage, 'pg');
  assert.equal(await Store.readLastBlock(storage, 'pg'), null);
});

// ---- Service ---------------------------------------------------------------------------

const SITE_TAB = { id: 1, windowId: 1, groupId: -1, url: 'https://en.wikipedia.org/wiki/Atlas', title: 'Atlas - Wikipedia' };
const SIDEBAR = senderForPage('onpage/sidebar.html', { tab: SITE_TAB });

function setup() {
  const chrome = createFakeChrome();
  chrome.seed([{ focused: true, tabs: [{ url: 'https://a.com', title: 'A', group: 'r', active: true }], groups: { r: { title: 'Research', color: 'blue' } } }]);
  chrome.action = { onClicked: { listeners: [], addListener(fn) { this.listeners.push(fn); } } };
  chrome.tabs.ungroup = async () => {};
  let k = 0;
  const service = createProjectsService({ api: chrome, locks: null, now: () => 1000, makeId: () => `p_test${++k}`, setTimer: () => 1, clearTimer: () => {} });
  service.listen();
  return { chrome, service };
}
const send = (chrome, message, sender = SIDEBAR) => sendMessage(chrome, message, sender);
const saved = async chrome => M.normalize((await chrome.storage.local.get(M.STORAGE_KEY))[M.STORAGE_KEY]);

test('quick note lands at the bottom of the chosen Page, linked to the site, and is the last line written', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const made = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  const out = await send(chrome, { type: 'atlas.projects.quickNote', id: research, pageId: made.pageId, text: 'Check the 1920s section' });
  assert.equal(out.ok, true);
  assert.equal(out.pageId, made.pageId);
  assert.equal(out.title, 'Untitled');
  const doc = await Store.read(chrome.storage.local, made.pageId);
  const last = doc.blocks.at(-1);
  assert.equal(Model.blockPlainText(last), 'Check the 1920s section · en.wikipedia.org');
  assert.equal(doc.blocks.length, 1, 'the new Page\'s empty first line was filled');
  assert.equal(await Store.readLastBlock(chrome.storage.local, made.pageId), last.id);
});

test('quick note with no Page yet makes a "Notes" Page in the project', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const out = await send(chrome, { type: 'atlas.projects.quickNote', id: research, text: 'First thought' });
  assert.equal(out.ok, true);
  assert.equal(out.title, 'Notes');
  assert.deepEqual((await saved(chrome)).projects[research].pageIds, [out.pageId]);
  const doc = await Store.read(chrome.storage.local, out.pageId);
  assert.deepEqual(doc.blocks.map(Model.blockPlainText), ['First thought · en.wikipedia.org']);
  const tabs = [...chrome.model.tabs.values()].map(t => t.url);
  assert.ok(!tabs.some(url => url.includes(out.pageId)), 'the note is saved without opening the Page');
});

test('quick note refuses an empty note, a Page from another project and a website script', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  assert.equal((await send(chrome, { type: 'atlas.projects.quickNote', id: research, text: '   ' })).ok, false);
  const other = await Store.createPage(chrome.runtime, chrome.storage.local);
  assert.equal((await send(chrome, { type: 'atlas.projects.quickNote', id: research, pageId: other.doc.id, text: 'x' })).ok, false);
  const site = senderForContentScript('https://evil.example/');
  assert.equal((await send(chrome, { type: 'atlas.projects.quickNote', id: research, text: 'x' }, site)).ok, false);
});

test('state tells the sidebar when each Page was last changed', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const made = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  const st = await send(chrome, { type: 'atlas.projects.state' });
  assert.ok(Number.isFinite(st.pages[made.pageId].updatedAt));
});

test('quick note with no Page chosen goes to the project Page changed most recently', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const older = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  const newer = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  const stamp = async (pageId, updatedAt) => chrome.storage.local.set({ [Store.keyOf(pageId)]: { ...(await Store.read(chrome.storage.local, pageId)), updatedAt } });
  await stamp(older.pageId, 1);
  await stamp(newer.pageId, 5000);
  const out = await send(chrome, { type: 'atlas.projects.quickNote', id: research, text: 'Goes to the newer one' });
  assert.equal(out.ok, true);
  assert.equal(out.pageId, newer.pageId);
  assert.equal((await saved(chrome)).projects[research].pageIds.length, 2, 'no extra Notes Page is made');
});

test('quick note to a full Page is refused even when the editor saves the Page at the same moment', async () => {
  const { chrome, service } = setup();
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const made = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  const key = Store.keyOf(made.pageId);
  const blocks = Array.from({ length: Model.LIMITS.blocks }, (_, i) => para(`f${i}`, 'x'));
  await chrome.storage.local.set({ [key]: { ...(await Store.read(chrome.storage.local, made.pageId)), blocks } });
  // The Page editor in another tab saves right after the handler first reads the Page.
  const realGet = chrome.storage.local.get.bind(chrome.storage.local);
  // It goes through the same page lock, so it lands before or after the note, never between.
  let editorSave = null;
  chrome.storage.local.get = async query => {
    const out = await realGet(query);
    if (query === key && !editorSave) editorSave = Store.mutate(chrome.storage.local, made.pageId, doc => Model.setRuns(doc, 'f0', [{ text: 'edited' }]));
    return out;
  };
  const out = await send(chrome, { type: 'atlas.projects.quickNote', id: research, pageId: made.pageId, text: 'my note' });
  await editorSave;
  chrome.storage.local.get = realGet;
  assert.equal(Model.blockPlainText((await Store.read(chrome.storage.local, made.pageId)).blocks[0]), 'edited', 'the editor save still lands');
  assert.equal(out.ok, false, 'the sidebar is told the note did not land');
  assert.equal(await Store.readLastBlock(chrome.storage.local, made.pageId), null);
});
