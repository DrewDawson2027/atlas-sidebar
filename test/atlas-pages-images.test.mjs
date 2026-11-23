// Page images live under their own storage key (BLD-68). The page record keeps only a short
// reference, so typing on a page with a big picture writes a few kilobytes, not the picture
// again. Runs in Node on the fake chrome.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Images from '../extension/pages/pages-images.js';
import * as Model from '../extension/pages/pages-model.js';
import * as Pages from '../extension/pages/pages-store.js';
import { createFakeChrome } from './atlas-sessions-fake-chrome.mjs';

const big = 'data:image/webp;base64,' + 'A'.repeat(2_000_000);
const small = 'data:image/png;base64,iVBORw0KGgo=';
const bytes = value => Buffer.byteLength(JSON.stringify(value));

// Wraps storage.set so a test can see what each save wrote.
function recording(storage) {
  const writes = [];
  const set = storage.set.bind(storage);
  storage.set = async items => { writes.push(items); return set(items); };
  return writes;
}

async function pageWithImage(chrome, src = big) {
  const { doc } = await Pages.createPage(chrome.runtime, chrome.storage.local, 'blank');
  const stored = await Pages.mutate(chrome.storage.local, doc.id, current =>
    Model.insertBlock(current, { id: 'img1', kind: 'image', src, caption: 'Diagram' }, 0));
  return stored;
}

test('a Page save with a 2 MB image writes under 50 KB', async () => {
  const chrome = createFakeChrome();
  const doc = await pageWithImage(chrome);
  const writes = recording(chrome.storage.local);
  await Pages.mutate(chrome.storage.local, doc.id, current => Model.setTitle(current, 'Week 3 notes'));
  assert.equal(writes.length, 1);
  assert.ok(bytes(writes[0]) < 50_000, `the save wrote ${bytes(writes[0])} bytes`);
  const stored = await Pages.read(chrome.storage.local, doc.id);
  assert.ok(Images.isImageRef(stored.blocks[0].src), 'the page holds a reference');
  assert.equal(await Images.readImage(chrome.storage.local, stored.blocks[0].src), big, 'the picture reads back whole');
});

test('putImage keeps one copy per picture and gives back a reference the model keeps', async () => {
  const chrome = createFakeChrome();
  const ref = await Images.putImage(chrome.storage.local, small);
  assert.equal(await Images.putImage(chrome.storage.local, small), ref, 'the same picture gets the same reference');
  assert.ok(Images.isImageRef(ref));
  const all = await chrome.storage.local.get(null);
  assert.equal(Object.keys(all).filter(key => key.startsWith(Images.IMAGE_PREFIX)).length, 1);
  const doc = Model.setImage(Model.insertBlock(Model.blankPage({ id: 'p' }), Model.newBlock('image', { block: 'i' }), 0), 'i', { src: ref });
  assert.equal(doc.blocks[0].src, ref);
  assert.equal(Model.setImage(doc, 'i', { src: 'atlas-img:../../etc' }).blocks[0].src, '', 'a malformed reference is dropped');
  assert.equal(await Images.readImage(chrome.storage.local, 'atlas-img:missing'), '');
  assert.equal(await Images.readImage(chrome.storage.local, small), small, 'an inline picture reads as itself');
});

test('a page saved before images moved out has its picture moved on its next save', async () => {
  const chrome = createFakeChrome();
  const { doc } = await Pages.createPage(chrome.runtime, chrome.storage.local, 'blank');
  const legacy = { ...doc, blocks: [{ id: 'img1', kind: 'image', src: big, caption: '' }] };
  await chrome.storage.local.set({ [Pages.keyOf(doc.id)]: legacy });
  const writes = recording(chrome.storage.local);
  await Pages.mutate(chrome.storage.local, doc.id, current => Model.setTitle(current, 'Moved'));
  const pageWrite = writes.find(items => items[Pages.keyOf(doc.id)]);
  assert.ok(bytes(pageWrite[Pages.keyOf(doc.id)]) < 50_000, 'the page record is small again');
  const stored = await Pages.read(chrome.storage.local, doc.id);
  assert.equal(await Images.readImage(chrome.storage.local, stored.blocks[0].src), big);
});

test('sweepImages removes pictures no page uses once they are a week old, and keeps the rest', async () => {
  const chrome = createFakeChrome();
  const storage = chrome.storage.local;
  const doc = await pageWithImage(chrome, small);
  const used = (await Pages.read(storage, doc.id)).blocks[0].src;
  const orphan = await Images.putImage(storage, 'data:image/png;base64,AAAA');
  const now = Date.now();
  assert.equal((await Images.sweepImages(storage, { now })).removed, 0, 'a fresh orphan stays: Undo may still bring it back');
  const result = await Images.sweepImages(storage, { now: now + 8 * 24 * 60 * 60 * 1000 });
  assert.equal(result.removed, 1);
  assert.equal(await Images.readImage(storage, orphan), '');
  assert.equal(await Images.readImage(storage, used), small, 'a picture a page uses is kept');
});

test('a picture stored long ago is kept a full week after it stops being used', async () => {
  const chrome = createFakeChrome();
  const storage = chrome.storage.local;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const ref = await Images.putImage(storage, small, { now: now - 30 * day });
  assert.equal((await Images.sweepImages(storage, { now })).removed, 0, 'first seen unused today: Undo may still need it');
  assert.equal((await Images.sweepImages(storage, { now: now + 3 * day })).removed, 0);
  assert.equal(await Images.readImage(storage, ref), small);
  assert.equal((await Images.sweepImages(storage, { now: now + 8 * day })).removed, 1);
});

test('a picture used again before the week is up is not swept later on the old clock', async () => {
  const chrome = createFakeChrome();
  const storage = chrome.storage.local;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const doc = await pageWithImage(chrome, small);
  const ref = doc.blocks[0].src;
  await storage.set({ [`atlas.page.${doc.id}`]: { ...doc, blocks: [] } });
  await Images.sweepImages(storage, { now });
  await storage.set({ [`atlas.page.${doc.id}`]: doc });
  await Images.sweepImages(storage, { now: now + 2 * day });
  await storage.set({ [`atlas.page.${doc.id}`]: { ...doc, blocks: [] } });
  assert.equal((await Images.sweepImages(storage, { now: now + 8 * day })).removed, 0, 'unused again only since day 8');
  assert.equal(await Images.readImage(storage, ref), small);
});

// BLD-70: pasting a picture again while the sweep runs never loses it.
test('a picture pasted again while the sweep is running is kept', async () => {
  const storage = createFakeChrome().storage.local;
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const ref = await Images.putImage(storage, small, { now: now - 30 * day });
  await storage.set({ [Images.UNUSED_KEY]: { [Images.imageKey(ref)]: now - 8 * day } });
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  storage.getKeys = async () => { await gate; return Object.keys(await storage.get(null)); };
  const sweep = Images.sweepImages(storage, { now });
  const pasted = Images.putImage(storage, small, { now });
  // The paste gets every chance to finish while the sweep is part way through.
  await Promise.race([pasted, new Promise(resolve => setTimeout(resolve, 30))]);
  open();
  await Promise.all([sweep, pasted]);
  assert.equal(await Images.readImage(storage, ref), small);
});

test('a picture pasted again just before the sweep is not swept on its old clock', async () => {
  const storage = createFakeChrome().storage.local;
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const ref = await Images.putImage(storage, small, { now: now - 30 * day });
  await storage.set({ [Images.UNUSED_KEY]: { [Images.imageKey(ref)]: now - 8 * day } });
  await Images.putImage(storage, small, { now });
  assert.equal((await Images.sweepImages(storage, { now })).removed, 0);
  assert.equal(await Images.readImage(storage, ref), small);
});
