// Atlas Pages store: which addresses count as this extension's own page. Runs in Node on the
// fake chrome. "Add to page" and the rail's Delete page both trust only what ownPageId accepts.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Pages from '../extension/pages/pages-store.js';
import * as Rail from '../extension/native-rail/rail-model.js';
import * as RailStore from '../extension/native-rail/rail-store.js';
import { createFakeChrome, EXTENSION_ID } from './atlas-sessions-fake-chrome.mjs';

const OTHER_ID = 'abcdefghijklmnopabcdefghijklmnop';
const own = id => `chrome-extension://${EXTENSION_ID}/pages/page.html?id=${id}`;

test('ownPageId: this extension\'s page.html with a valid id gives the id', () => {
  const { runtime } = createFakeChrome();
  assert.equal(Pages.ownPageId(runtime, own('page-1')), 'page-1');
  assert.equal(Pages.ownPageId(runtime, Pages.pageUrl(runtime, 'page-2')), 'page-2');
});

test('ownPageId: another extension\'s id, another path, another scheme or a bad id gives null', () => {
  const { runtime } = createFakeChrome();
  assert.equal(Pages.ownPageId(runtime, `chrome-extension://${OTHER_ID}/pages/page.html?id=page-1`), null, 'another extension');
  assert.equal(Pages.ownPageId(runtime, `chrome-extension://${EXTENSION_ID}/native-rail/atlas-rail.html?id=page-1`), null, 'another path');
  assert.equal(Pages.ownPageId(runtime, `chrome-extension://${EXTENSION_ID}/pages/page.html/extra?id=page-1`), null, 'a longer path');
  assert.equal(Pages.ownPageId(runtime, `https://${EXTENSION_ID}/pages/page.html?id=page-1`), null, 'an https address with the same host');
  assert.equal(Pages.ownPageId(runtime, 'https://example.com/pages/page.html?id=page-1'), null, 'a web address');
  assert.equal(Pages.ownPageId(runtime, own('a%2Fb')), null, 'an id that is not a page id');
  assert.equal(Pages.ownPageId(runtime, `chrome-extension://${EXTENSION_ID}/pages/page.html`), null, 'no id');
  assert.equal(Pages.ownPageId(runtime, 'not a url'), null);
  assert.equal(Pages.ownPageId({ ...runtime, id: '' }, own('page-1')), null, 'a runtime with no id trusts nothing');
});

test('pageIdForRailItem: only a row that is this extension\'s own page.html finds a page', async () => {
  const { runtime, storage } = createFakeChrome();
  const { doc, item: mine } = await Pages.createPage(runtime, storage.local, 'blank');
  let { model } = await RailStore.ensureModel(storage.local);
  const add = (title, url) => {
    const added = Rail.addItem(model, { kind: 'page', title, url }, { section: 'pages' });
    model = added.model;
    return added.item;
  };
  const web = add('Web row', `https://example.com/pages/page.html?id=${doc.id}`);
  const foreign = add('Foreign extension row', `chrome-extension://${OTHER_ID}/pages/page.html?id=${doc.id}`);
  const elsewhere = add('Other path row', `chrome-extension://${EXTENSION_ID}/native-rail/atlas-rail.html?id=${doc.id}`);
  await storage.local.set({ [Rail.STORAGE_KEY]: model });
  assert.equal(await Pages.pageIdForRailItem(runtime, storage.local, mine.id), doc.id, 'the real row finds its page');
  assert.equal(await Pages.pageIdForRailItem(runtime, storage.local, web.id), null, 'a web address');
  assert.equal(await Pages.pageIdForRailItem(runtime, storage.local, foreign.id), null, 'another extension');
  assert.equal(await Pages.pageIdForRailItem(runtime, storage.local, elsewhere.id), null, 'another path');
  assert.equal(await Pages.pageIdForRailItem(runtime, storage.local, 'no-such-row'), null, 'an unknown row');
});

// Drew, 2026-11-20: a new blank page is a clean sheet, with no icon put on it by default.
test('createPage: a blank page starts with no icon and one empty line; the Thesis Hub keeps its own', async () => {
  const { runtime, storage } = createFakeChrome();
  const { doc } = await Pages.createPage(runtime, storage.local, 'blank');
  assert.equal(doc.emoji, '');
  assert.equal(doc.blocks.length, 1);
  assert.equal(doc.blocks[0].kind, 'para');
  const { doc: hub } = await Pages.createPage(runtime, storage.local, 'thesis');
  assert.equal(hub.emoji, '📚');
});

// pages/page.html is web-accessible with use_dynamic_url (the note panel beside a site), so
// runtime.getURL can hand back a per-session host. A Page's own address must keep the
// extension's id, or the rail stops recognising it as Atlas's own Page.
test('pageUrl keeps the extension id when getURL answers with a per-session host', () => {
  const runtime = { id: EXTENSION_ID, getURL: path => `chrome-extension://0123456789abcdef0123456789abcdef/${path}` };
  assert.equal(Pages.pageUrl(runtime, 'page-1'), own('page-1'));
  assert.equal(Pages.ownPageId(runtime, Pages.pageUrl(runtime, 'page-1')), 'page-1');
});
