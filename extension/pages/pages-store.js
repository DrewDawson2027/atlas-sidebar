// Atlas Page storage. One chrome.storage.local key per page (atlas.page.<id>), changed only
// through mutate(), which holds the Web Lock atlas.pages.write for the read-change-write, so
// the page tab and the service worker both land their edits. A page also has a row in the
// rail's Pages pane (kind 'page', url = the page address); that row is read and written only
// through rail-store.js, under the rail's own lock, and always after this lock, never inside
// it the other way round. Every lookup is by id in the page or rail read at that moment.
import * as Model from './pages-model.js';
import * as Images from './pages-images.js';
import * as Rail from '../native-rail/rail-model.js';
import * as RailStore from '../native-rail/rail-store.js';

export const PAGE_LOCK = 'atlas.pages.write';
export const KEY_PREFIX = 'atlas.page.';
export const PAGE_PATH = 'pages/page.html';

export const keyOf = id => `${KEY_PREFIX}${id}`;
export const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(id);

let fallback = Promise.resolve();
export function withPageLock(task, { locks = globalThis.navigator?.locks } = {}) {
  if (locks && typeof locks.request === 'function') return locks.request(PAGE_LOCK, { mode: 'exclusive' }, () => task());
  const run = fallback.then(() => task());
  fallback = run.catch(() => {});
  return run;
}

export function pageUrl(runtime, id) {
  // Built from the id, not getURL: page.html is also reachable from websites through a
  // per-session address (the note panel), and getURL may answer with that one.
  return new URL(`chrome-extension://${runtime.id}/${PAGE_PATH}?id=${encodeURIComponent(id)}`).href;
}
export function idFromUrl(value) {
  try { return new URL(value).searchParams.get('id'); } catch { return null; }
}
// The id of a page this extension owns: the address must be this extension's own page.html
// (scheme, host = the runtime id, and path), and the id a valid page id. Anything else, an
// http address or another extension's, is not a page of ours whatever ?id= it carries, and
// gives null. Scheme and host are compared on their own: URL.origin is 'null' for a
// chrome-extension address in Node, so it cannot tell two extensions apart.
export function ownPageId(runtime, value) {
  try {
    const own = new URL(runtime.getURL(PAGE_PATH));
    const url = new URL(value);
    if (typeof runtime.id !== 'string' || !runtime.id) return null;
    if (url.protocol !== 'chrome-extension:' || own.protocol !== 'chrome-extension:') return null;
    if (url.host !== runtime.id || url.pathname !== own.pathname) return null;
    const id = url.searchParams.get('id');
    return validId(id) ? id : null;
  } catch { return null; }
}

export async function read(storage, id) {
  if (!validId(id)) return null;
  const stored = (await storage.get(keyOf(id)))[keyOf(id)];
  return Model.normalizeDoc(stored);
}

// Applies op(doc) to the stored page under the lock. Resolves with the stored page after the
// change, or null when the page is gone. The revision moves only when something changed.
export function mutate(storage, id, op, options) {
  return withPageLock(async () => {
    const doc = await read(storage, id);
    if (!doc) return null;
    const next = Model.normalizeDoc(op(doc) || doc);
    if (!next || JSON.stringify(next) === JSON.stringify(doc)) return doc;
    const { doc: saved, entries } = await Images.hoistImages(storage, next);
    saved.rev = doc.rev + 1;
    saved.updatedAt = Date.now();
    if (doc.createdAt) saved.createdAt = doc.createdAt;
    await storage.set({ ...entries, [keyOf(id)]: saved });
    return saved;
  }, options);
}

// Writes a page that does not exist yet. Never overwrites: a stored page wins.
export function create(storage, doc, options) {
  return withPageLock(async () => {
    const existing = await read(storage, doc.id);
    if (existing) return existing;
    const { doc: clean, entries } = await Images.hoistImages(storage, Model.normalizeDoc(doc));
    const now = Date.now();
    clean.createdAt ||= now;
    // Import and Undo preserve the original edit time; new pages get one here.
    clean.updatedAt ||= now;
    await storage.set({ ...entries, [keyOf(clean.id)]: clean });
    return clean;
  }, options);
}

// The line last written on each Page, so reopening it lands there. Kept under its own key
// (not in the page) so moving the caret never bumps the page's revision. Last writer wins.
export const LAST_PREFIX = 'atlas.pageLast.';
const lastKeyOf = id => `${LAST_PREFIX}${id}`;
export async function readLastBlock(storage, id) {
  if (!validId(id)) return null;
  const value = (await storage.get(lastKeyOf(id)))[lastKeyOf(id)];
  return typeof value === 'string' && validId(value) ? value : null;
}
export async function writeLastBlock(storage, id, blockId) {
  if (!validId(id) || !validId(blockId)) return;
  await storage.set({ [lastKeyOf(id)]: blockId });
}

export function remove(storage, id, options) {
  return withPageLock(async () => {
    const doc = await read(storage, id);
    await storage.remove([keyOf(id), lastKeyOf(id)]);
    return doc;
  }, options);
}

// ---- The rail row ---------------------------------------------------------------------

function railPages(model) {
  const out = [];
  for (const item of model.items) {
    if (item.kind === 'page') out.push(item);
    for (const child of item.children || []) if (child.kind === 'page') out.push(child);
  }
  return out;
}
export const railItemFor = (model, url) => railPages(model).find(item => item.url === url) || null;

// The page's row in the Pages pane, or null. Never adds one: a row someone removed stays removed.
export async function findRailItem(storage, url) {
  const { model } = await RailStore.ensureModel(storage);
  return railItemFor(model, url);
}

// Adds the page's row to the Pages pane unless one for this address is there. Returns the row.
export async function ensureRailItem(storage, doc, url) {
  const { item } = await RailStore.transact(storage, model => {
    const existing = railItemFor(model, url);
    if (existing) return { model, item: existing };
    return Rail.addItem(model, { kind: 'page', title: Rail.cleanTitle(doc.title, 'Untitled'), url, ...(doc.emoji ? { emoji: doc.emoji } : {}) }, { section: 'pages' });
  });
  return item;
}

export async function syncRailItem(storage, url, { title, emoji }) {
  await RailStore.transact(storage, model => {
    const item = railItemFor(model, url);
    if (!item) return model;
    const patch = {};
    if (title && item.title !== Rail.cleanTitle(title)) patch.title = Rail.cleanTitle(title);
    if (emoji !== undefined && (item.emoji || '') !== emoji) patch.emoji = emoji;
    return Object.keys(patch).length ? Rail.updateItem(model, item.id, patch) : model;
  });
}

export async function removeRailItem(storage, url) {
  await RailStore.transact(storage, model => {
    const item = railItemFor(model, url);
    return item ? Rail.removeItem(model, item.id) : model;
  });
}

// The page behind a rail row id, or null: how the service worker finds the page to change.
// Only a row that is this extension's own page.html counts, whatever ?id= another address carries.
export async function pageIdForRailItem(runtime, storage, railItemId) {
  const { model } = await RailStore.ensureModel(storage);
  const found = Rail.findItem(model, railItemId);
  return found?.item.kind === 'page' ? ownPageId(runtime, found.item.url) : null;
}

// ---- Whole-page actions ----------------------------------------------------------------

export const TEMPLATES = Object.freeze({ blank: 'Blank page', thesis: 'Thesis Hub' });

export async function createPage(runtime, storage, template = 'blank', { title } = {}) {
  const id = Model.makeId('page');
  const doc = template === 'thesis'
    ? { ...Model.thesisHub(), id, bannerDismissed: false }
    : { ...Model.blankPage({ id, emoji: '', ...(title ? { title } : {}) }), blocks: [Model.newBlock('para', { block: Model.makeId('block') })] };
  const stored = await create(storage, doc);
  const url = pageUrl(runtime, id);
  const item = await ensureRailItem(storage, stored, url);
  return { doc: stored, item, url };
}

// Removes the page and its row. Resolves with what undo needs.
export async function deletePage(runtime, storage, id) {
  const url = pageUrl(runtime, id);
  const doc = await remove(storage, id);
  await removeRailItem(storage, url);
  return doc;
}

export async function restorePage(runtime, storage, doc) {
  const stored = await create(storage, doc);
  await ensureRailItem(storage, stored, pageUrl(runtime, stored.id));
  return stored;
}
