// Page pictures, kept apart from the page record (BLD-68). A picture is stored once under
// atlas.pageImg.<hash> as { src, savedAt }, where src is the data: URL and hash is the first
// 32 hex digits of its SHA-256. The image block keeps only "atlas-img:<hash>", so saving a page
// rewrites a few kilobytes, never the picture. The same picture added twice is stored once.
//
// Pages written before this kept the data: URL inline; the model still reads those, and the
// store moves the picture out on the page's next save. The export file carries pictures inline
// again so it stays one self-contained file.
//
// A picture no page uses any more is removed by sweepImages a week after it was first seen
// unused, so Undo, the deleted-page banner and any open tab still find it in the meantime.

import { imageRefs as trashImageRefs } from '../safety/trash.js';

export const IMAGE_PREFIX = 'atlas.pageImg.';
export const REF_PREFIX = 'atlas-img:';
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// A picture that is already stored gets its savedAt refreshed when it is reused, at most this
// often, so reusing one rewrites it rarely and the sweep never takes a picture just added back.
const REFRESH_MS = 24 * 60 * 60 * 1000;
const PAGE_PREFIX = 'atlas.page.';
const REF = /^atlas-img:[0-9a-f]{32}$/;

export const isImageRef = value => typeof value === 'string' && REF.test(value);
export const imageKey = ref => IMAGE_PREFIX + ref.slice(REF_PREFIX.length);
const isInline = value => typeof value === 'string' && value.startsWith('data:image/');

export async function refFor(src) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
  return REF_PREFIX + [...new Uint8Array(digest)].slice(0, 16).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// The storage entries that keep these pictures, skipping any already stored and recently saved.
async function entriesFor(storage, sources, now) {
  const refs = await Promise.all(sources.map(refFor));
  const keys = [...new Set(refs.map(imageKey))];
  const stored = keys.length ? await storage.get(keys) : {};
  const entries = {};
  sources.forEach((src, index) => {
    const key = imageKey(refs[index]);
    const have = stored[key];
    if (have?.src === src && now - (have.savedAt || 0) < REFRESH_MS) return;
    entries[key] = { src, savedAt: now };
  });
  return { refs, entries };
}

// When the sweep first saw each picture unused: { "atlas.pageImg.<hash>": ms }. The week is
// counted from there, not from when the picture was stored, so a picture added long ago and
// removed today still waits a full week for Undo or the deleted-page banner.
export const UNUSED_KEY = 'atlas.pageImgUnused';

// Storing a picture and the sweep take turns, across the page tabs and the background, so a
// picture pasted again while the sweep runs is never removed under it (BLD-70).
const IMAGE_LOCK = 'atlas.pages.images';
let fallback = Promise.resolve();
export function withImageLock(task, { locks = globalThis.navigator?.locks } = {}) {
  if (locks && typeof locks.request === 'function') return locks.request(IMAGE_LOCK, { mode: 'exclusive' }, () => task());
  const run = fallback.then(() => task());
  fallback = run.catch(() => {});
  return run;
}

// Stores one picture (a data: URL) and gives back its reference. A picture the sweep had
// marked unused starts fresh, since it is about to be used again.
export function putImage(storage, src, { now = Date.now() } = {}) {
  if (!isInline(src)) return Promise.resolve('');
  return withImageLock(async () => {
    const { refs, entries } = await entriesFor(storage, [src], now);
    const marks = (await storage.get(UNUSED_KEY))[UNUSED_KEY];
    const key = imageKey(refs[0]);
    if (marks && key in marks) {
      const { [key]: _used, ...rest } = marks;
      entries[UNUSED_KEY] = rest;
    }
    if (Object.keys(entries).length) await storage.set(entries);
    return refs[0];
  });
}

// The data: URL for a block's src: a reference is looked up, an inline picture is itself.
export async function readImage(storage, src) {
  if (isInline(src)) return src;
  if (!isImageRef(src)) return '';
  const key = imageKey(src);
  const value = (await storage.get(key))[key];
  return typeof value?.src === 'string' ? value.src : '';
}

// The page with every inline picture swapped for a reference, and the storage entries to write
// with it. The page comes back unchanged (the same object) when it has no inline picture.
export async function hoistImages(storage, doc, { now = Date.now() } = {}) {
  const inline = doc.blocks.filter(block => block.kind === 'image' && isInline(block.src));
  if (!inline.length) return { doc, entries: {} };
  const { refs, entries } = await entriesFor(storage, inline.map(block => block.src), now);
  const swap = new Map(inline.map((block, index) => [block.id, refs[index]]));
  return { doc: { ...doc, blocks: doc.blocks.map(block => (swap.has(block.id) ? { ...block, src: swap.get(block.id) } : block)) }, entries };
}

// The page with every reference swapped back for its picture, for the export file. A picture
// that is gone leaves the block empty, as an image block with nothing picked.
export async function inlineImages(storage, doc) {
  const refs = doc.blocks.filter(block => block.kind === 'image' && isImageRef(block.src));
  if (!refs.length) return doc;
  const keys = [...new Set(refs.map(block => imageKey(block.src)))];
  const stored = await storage.get(keys);
  return {
    ...doc,
    blocks: doc.blocks.map(block => {
      if (block.kind !== 'image' || !isImageRef(block.src)) return block;
      const src = stored[imageKey(block.src)]?.src;
      return { ...block, src: typeof src === 'string' ? src : '' };
    })
  };
}

// The service worker supplies the IDB reader before its startup sweep. Node can inject a
// lightweight reader; a failed reference lookup aborts the sweep rather than losing pictures.
let snapshotRefs = () => [];
export const setSnapshotImageRefs = read => { snapshotRefs = read; };

// Removes pictures no page has used for keepMs. Reads key names and page records only, never
// the pictures themselves. Resolves with how many it removed.
export function sweepImages(storage, options = {}) {
  return withImageLock(() => sweepNow(storage, options));
}

async function sweepNow(storage, { now = Date.now(), keepMs = KEEP_MS, snapshotImageRefs = snapshotRefs } = {}) {
  const keys = typeof storage.getKeys === 'function' ? await storage.getKeys() : Object.keys(await storage.get(null));
  const pageKeys = keys.filter(key => key.startsWith(PAGE_PREFIX));
  const got = await storage.get([...pageKeys, UNUSED_KEY]);
  const used = new Set([...await trashImageRefs(storage), ...await snapshotImageRefs()]);
  for (const key of pageKeys) {
    const blocks = got[key]?.blocks;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) if (block?.kind === 'image' && isImageRef(block.src)) used.add(imageKey(block.src));
  }
  const before = got[UNUSED_KEY] || {};
  const unused = {};
  const stale = [];
  for (const key of keys) {
    if (!key.startsWith(IMAGE_PREFIX) || used.has(key)) continue;
    const since = typeof before[key] === 'number' ? before[key] : now;
    if (now - since >= keepMs) stale.push(key);
    else unused[key] = since;
  }
  if (stale.length) await storage.remove(stale);
  if (JSON.stringify(unused) !== JSON.stringify(before)) await storage.set({ [UNUSED_KEY]: unused });
  return { removed: stale.length };
}
