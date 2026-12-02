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
import * as Projects from '../projects/projects-model.js';
import * as Trash from '../safety/trash.js';
import { same, withProjectLock } from '../safety/records.js';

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
  await withPageLock(async () => {
    if (await read(storage, id)) await storage.set({ [lastKeyOf(id)]: blockId });
  });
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

// Trash, Page, membership and rail changes all happen with Projects -> Page -> Rail.
const withMembership = task => withProjectLock(() => withPageLock(task));
const projectsIn = async storage => Projects.normalize((await storage.get(Projects.STORAGE_KEY))[Projects.STORAGE_KEY]);

export function deletePage(runtime, storage, id) {
  return withMembership(async () => {
    const doc = await read(storage, id);
    const url = pageUrl(runtime, id);
    const model = await projectsIn(storage);
    const prior = (await Trash.list(storage)).find(row => row.kind === 'page' && row.doc?.id === id
      && !row.restoredId && (!doc || same(row.doc, doc)));
    if (!doc && !prior) return null;
    await RailStore.transact(storage, async railModel => {
      const rail = railItemFor(railModel, url);
      if (doc) {
        const projectIds = Projects.ordered(model).filter(p => p.pageIds.includes(id)).map(p => p.id);
        const found = rail && Rail.findItem(railModel, rail.id);
        const section = rail && Rail.sectionOf(railModel, rail.id);
        const index = found && (found.parent ? found.index : found.index - railModel.items.findIndex(r => r.id === `section-${section}`) - 1);
        if (!prior || !same(prior.rail, rail) || !same(prior.projectIds, projectIds) || prior.index !== (found ? index : undefined)) {
          await Trash.put(storage, { id: globalThis.crypto.randomUUID(), kind: 'page', at: Date.now(), title: doc.title,
            doc, rail, projectIds, ...(found ? { index, section, ...(found.parent ? { parentId: found.parent.id } : {}) } : {}) });
        }
      }
      // A retry can finish removing the rail and membership even after the page is gone.
      await storage.remove([keyOf(id), lastKeyOf(id)]);
      const next = Projects.removePage(model, id);
      if (next !== model) await storage.set({ [Projects.STORAGE_KEY]: next });
      return rail ? Rail.removeItem(railModel, rail.id) : railModel;
    });
    return doc;
  });
}

async function restoreRailItem(storage, doc, url, row) {
  const rail = row?.rail;
  if (!rail) return ensureRailItem(storage, doc, url);
  const { item } = await RailStore.transact(storage, model => {
    const existing = railItemFor(model, url);
    if (existing) return { model, item: existing };
    const parent = row.parentId && Rail.findItem(model, row.parentId)?.item;
    const target = parent?.kind === 'folder' && parent.children.length < Rail.MAX_CHILDREN
      ? { parentId: parent.id, index: row.index }
      : { section: row.section || 'pages', index: row.index };
    return Rail.addItem(model, { ...rail, kind: 'page', url }, target,
      { makeId: () => Rail.findItem(model, rail.id) ? Rail.defaultMakeId('page') : rail.id });
  });
  return item;
}

// The destination is journaled with the Page and its memberships in one storage write.
// A retry after failure to restore the rail or drop trash finishes the same copy.
async function restoreUnderLock(runtime, storage, doc, row, { undo = false } = {}) {
  const retry = validId(row?.restoredId);
  let id = retry ? row.restoredId : doc.id;
  const raw = (await storage.get(keyOf(id)))[keyOf(id)];
  let stored = Model.normalizeDoc(raw);
  if (!retry && raw !== undefined && !undo) {
    do { id = Model.makeId('page'); } while ((await storage.get(keyOf(id)))[keyOf(id)] !== undefined);
    stored = null;
  }
  const model = await projectsIn(storage);
  let next = model;
  for (const pid of row?.projectIds || []) if (Projects.get(next, pid)) next = Projects.addPage(next, pid, id);
  const writes = {};
  if (next !== model) writes[Projects.STORAGE_KEY] = next;
  if (!stored) {
    const { doc: clean, entries } = await Images.hoistImages(storage, Model.normalizeDoc({ ...doc, id }));
    clean.createdAt ||= Date.now();
    clean.updatedAt ||= clean.createdAt;
    stored = clean;
    Object.assign(writes, entries, { [keyOf(id)]: clean });
  }
  if (row && row.restoredId !== id) writes[Trash.PREFIX + row.id] = { ...row, restoredId: id };
  if (Object.keys(writes).length) await storage.set(writes);
  const url = pageUrl(runtime, id);
  const item = await restoreRailItem(storage, stored, url, row);
  const confirmed = await read(storage, id);
  if (!same(confirmed, stored) || !item || !same(item, await findRailItem(storage, url)) ||
      (next !== model && !same(next, await projectsIn(storage)))) {
    throw new Error('Could not verify the restored page. It is still in Recently removed.');
  }
  if (row) await Trash.drop(storage, row.id);
  return confirmed;
}

export function restorePage(runtime, storage, doc) {
  return withMembership(async () => {
    // Another editor may have saved a newer revision before deleting. The trash row has
    // the last saved document, while the deleted banner can hold a slightly older copy.
    const row = (await Trash.list(storage)).find(row => row.kind === 'page' && row.doc?.id === doc.id);
    const original = row?.doc || doc;
    const stillThere = row && same(await read(storage, doc.id), original);
    return restoreUnderLock(runtime, storage, original, row, { undo: !row || stillThere });
  });
}

export async function restoreTrashedPage(runtime, storage, row) {
  // Caller holds Projects -> Page so it can re-read and route the trash row safely.
  const doc = Model.normalizeDoc(row.doc);
  if (!doc || !validId(doc.id)) throw new Error('This removed page could not be read.');
  return restoreUnderLock(runtime, storage, doc, row);
}
