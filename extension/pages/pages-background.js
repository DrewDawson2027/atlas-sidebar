// Atlas Page, service-worker side. background.js calls initPagesBackground() once.
//   { type: 'atlas.page.add-tab', pageId, url, title } -> { ok, added }
// The rail's "Add to page" menu sends it with the id of the page's rail row. The tab becomes
// a row in the page's first table that has a link column. Only this extension's own pages may
// send it. A failure answers { ok: false, error: { message, refusal } }.
//   { type: 'atlas.pages.search', q } -> { ok, hits: [{ pageId, blockId, text }] }
// The sidebar's search: Pages whose writing holds every word, with the line that does.
// Port 'atlas.page.keeper': an open Page posts { pageId, edits, snapshot } whenever something is
// typed or changed but not stored yet (BLD-100, BLD-109), and an empty list once it is. If the port closes (the Page's tab
// closed, reloaded or moved on, the note panel closed) while edits are held, they are written
// here. Edits are plain data, { op: 'runs', block, runs }, { op: 'text', block, text } or
// { op: 'title', text }, applied with the model functions the Page uses, so a copy that the Page
// stored first changes nothing. snapshot is { base, next }: the page as storage should hold it and
// as it is on screen, for what edits cannot say (a table cell, a block added, moved or deleted, a
// tick). It is laid on the stored page block by block (pages-keeper.js), never over a block that
// was saved elsewhere since. After the write the Page's notes-folder file is written too
// (pages-mirror.js), since the Page that would have done it is gone.
//   { type: 'atlas.page.delete', pageId } -> { ok, deleted }
// The Ask panel's "Undo" on a page card sends it, from the other extension (Ask Atlas), so it
// arrives on onMessageExternal and only that extension's id is accepted. pageId is the page id
// (the ?id= of its address), not a rail row id. createAskPage() is what the layouts.createPage
// tool calls: it makes a page from a title and a few plain sections.
//   atlas.reminders.*: the reminder queue and actions, also private to Atlas pages.
import * as Model from './pages-model.js';
import * as Rail from '../native-rail/rail-model.js';
import * as Store from './pages-store.js';
import * as Images from './pages-images.js';
import * as Reminders from './pages-reminders.js';
import * as Keeper from './pages-keeper.js';
import * as Mirror from './pages-mirror.js';

export const ADD_TAB_TYPE = 'atlas.page.add-tab';
export const RECALL_TYPE = 'atlas.pages.recall';
export const SEARCH_TYPE = 'atlas.pages.search';
export const DELETE_TYPE = 'atlas.page.delete';
export const KEEPER_PORT = 'atlas.page.keeper';
const SAVE_EDITS_LIMIT = 2000;
export const ASK_EXTENSION_ID = 'dkfpkppljncidmdpdbombpbmipaigljb';
// Page ids Ask built. Undo may only remove these, never a page the person made themselves.
export const ASK_CREATED_KEY = 'atlas.ask.createdPages';
const ASK_CREATED_LIMIT = 200;

const started = new WeakSet();

function refusal(message) {
  return Object.assign(new Error(message), { refusal: true });
}

function trustedSender(api, sender) {
  if (!sender || sender.id !== api.runtime.id) return false;
  return typeof sender.url === 'string' && sender.url.startsWith(api.runtime.getURL(''));
}

async function addTab(api, message) {
  const keys = Object.keys(message);
  if (keys.length !== 4 || !['type', 'pageId', 'url', 'title'].every(key => keys.includes(key))
    || typeof message.pageId !== 'string' || typeof message.url !== 'string' || typeof message.title !== 'string') {
    throw refusal('Adding a tab needs a page, an address and a title.');
  }
  if (!Model.linkHref(message.url)) throw refusal('Only web pages can be added to a page.');
  const storage = api.storage.local;
  const id = await Store.pageIdForRailItem(api.runtime, storage, message.pageId);
  if (!id) throw refusal('That page no longer exists.');
  let added = false;
  const doc = await Store.mutate(storage, id, current => {
    const next = Model.addSource(current, { rowId: Model.makeId('row'), url: message.url, title: message.title });
    added = next !== current;
    return next;
  });
  if (!doc) throw refusal('That page no longer exists.');
  if (!added) throw refusal('That page has no table for links, or it already lists this tab.');
  return { ok: true, added };
}

function applyEdit(doc, edit) {
  if (!edit || typeof edit !== 'object') return doc;
  if (edit.op === 'runs' && typeof edit.block === 'string' && Array.isArray(edit.runs)) return Model.setRuns(doc, edit.block, edit.runs) || doc;
  if (edit.op === 'text' && typeof edit.block === 'string' && typeof edit.text === 'string') return Model.setText(doc, edit.block, edit.text) || doc;
  if (edit.op === 'title' && typeof edit.text === 'string') return Model.setTitle(doc, edit.text) || doc;
  return doc;
}

// { base, next } as whole pages, or null when it is not one.
function readSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const base = Model.normalizeDoc(snapshot.base);
  const next = Model.normalizeDoc(snapshot.next);
  return base && next ? { base, next } : null;
}

export async function saveEdits(api, message) {
  if (!Store.validId(message.pageId) || !Array.isArray(message.edits) || message.edits.length > SAVE_EDITS_LIMIT) {
    throw refusal('Saving needs a page id and a list of edits.');
  }
  const storage = api.storage.local;
  const before = await Store.read(storage, message.pageId);
  const snapshot = readSnapshot(message.snapshot);
  const doc = await Store.mutate(storage, message.pageId, current => {
    const merged = snapshot ? Keeper.mergeSnapshot(current, snapshot.base, snapshot.next) : current;
    return message.edits.reduce(applyEdit, merged);
  });
  if (!doc) return { ok: true, saved: false };
  // The Page that would have written the notes-folder file is gone. A file that is already
  // current is left alone, so this is safe when the Page stored its own copy first.
  await Mirror.mirrorSaved(storage, doc).catch(() => {});
  // The Page syncs its row's title after each write; it is gone, so that is done here.
  if (before && (before.title !== doc.title)) {
    await Store.syncRailItem(storage, Store.pageUrl(api.runtime, doc.id), { title: doc.title, emoji: doc.emoji || undefined }).catch(() => {});
  }
  return { ok: true, saved: true };
}

function trustedAskSender(sender) {
  // The Undo button lives in the Ask panel's own page, so the sender must be that page.
  return Boolean(sender) && sender.id === ASK_EXTENSION_ID
    && typeof sender.url === 'string' && sender.url.startsWith(`chrome-extension://${ASK_EXTENSION_ID}/`);
}

async function askCreatedIds(storage) {
  const stored = (await storage.get(ASK_CREATED_KEY))[ASK_CREATED_KEY];
  return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : [];
}

// The list of ids is read, changed and written back, so two changes at once (Ask builds two pages
// in one turn, or an Undo lands while a page is being built) would each start from the same list and
// the second write would drop the first one's id. Every change to it waits for the one before.
let askIdsChain = Promise.resolve();
function changeAskCreatedIds(change) {
  const run = askIdsChain.then(change);
  askIdsChain = run.then(() => undefined, () => undefined);
  return run;
}

async function deletePage(api, message) {
  const keys = Object.keys(message);
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('pageId') || !Store.validId(message.pageId)) {
    throw refusal('Removing a page needs its page id.');
  }
  const storage = api.storage.local;
  return changeAskCreatedIds(async () => {
    const built = await askCreatedIds(storage);
    if (!built.includes(message.pageId)) throw refusal('Ask can only remove pages it built itself.');
    if (!await Store.read(storage, message.pageId)) throw refusal('That page no longer exists.');
    const doc = await Store.deletePage(api.runtime, storage, message.pageId);
    await storage.set({ [ASK_CREATED_KEY]: built.filter(id => id !== message.pageId) });
    return { ok: true, deleted: Boolean(doc) };
  });
}

const ASK_PAGE_LIMITS = Object.freeze({ sections: 8, items: 40 });
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Makes a page from what the model sent: a title, an optional emoji, up to eight sections of
// plain text, and an optional checklist. Everything is cleaned and capped by the page model.
// Resolves with { pageId, title, url } for the Ask panel's "Page built" card.
export async function createAskPage(api, args) {
  if (!isPlainObject(args) || typeof args.title !== 'string' || !Model.cleanText(args.title, Model.LIMITS.title)) {
    throw refusal('A page needs a title.');
  }
  const sections = args.sections === undefined ? [] : args.sections;
  const items = args.items === undefined ? [] : args.items;
  if (!Array.isArray(sections) || sections.length > ASK_PAGE_LIMITS.sections
    || sections.some(section => !isPlainObject(section) || typeof section.text !== 'string'
      || (section.title !== undefined && typeof section.title !== 'string'))) {
    throw refusal('Sections must be a short list of { title, text }.');
  }
  if (!Array.isArray(items) || items.length > ASK_PAGE_LIMITS.items || items.some(item => typeof item !== 'string')) {
    throw refusal('Checklist items must be a short list of text.');
  }
  if (args.emoji !== undefined && typeof args.emoji !== 'string') throw refusal('The icon must be a single emoji.');
  const doc = Model.blankPage({ id: Model.makeId('page'), title: args.title, emoji: Model.cleanText(args.emoji, 8) || '📄' });
  for (const section of sections) {
    doc.blocks.push({
      id: Model.makeId('block'), kind: 'text', collapsed: false,
      title: Model.cleanText(section.title, Model.LIMITS.name) || 'Notes',
      text: section.text.slice(0, Model.LIMITS.note)
    });
  }
  const listItems = items.map(text => Model.cleanText(text, Model.LIMITS.cell)).filter(Boolean);
  if (listItems.length) {
    doc.blocks.push({
      id: Model.makeId('block'), kind: 'list', title: 'Checklist', collapsed: false,
      items: listItems.map(text => ({ id: Model.makeId('item'), text, done: false }))
    });
  }
  const storage = api.storage.local;
  const stored = await Store.create(storage, doc);
  const url = Store.pageUrl(api.runtime, stored.id);
  await Store.ensureRailItem(storage, stored, url);
  await changeAskCreatedIds(async () => {
    const built = await askCreatedIds(storage);
    await storage.set({ [ASK_CREATED_KEY]: [...built, stored.id].slice(-ASK_CREATED_LIMIT) });
  });
  return { pageId: stored.id, title: stored.title, url };
}

// Keep restoration and worker startup on the same catch-up path.
export const rearm = Reminders.rearm;

// Only these commands are messages, not arbitrary properties on a handler object.
const REMINDER_MESSAGES = new Map([
  ['atlas.reminders.list', async api => ({ ...await Reminders.list(api.storage.local) })],
  ['atlas.reminders.addTab', async (api, message) => ({ reminder: await Reminders.addTab(message, api) })],
  ['atlas.reminders.addSite', async (api, message) => ({ reminder: await Reminders.addSite(message, api) })],
  ['atlas.reminders.done', async (api, { id }) => ({ updated: await Reminders.done(id, api) })],
  ['atlas.reminders.snooze', async (api, { id, until }) => ({ updated: await Reminders.snooze(id, until, api) })],
  ['atlas.reminders.reschedule', async (api, { id, at }) => ({ updated: await Reminders.reschedule(id, at, api) })],
  ['atlas.reminders.remove', async (api, { id }) => ({ removed: await Reminders.remove(id, api) })],
  ['atlas.reminders.presets', () => ({ presets: Reminders.presets() })],
  ['atlas.reminders.forSite', async (api, { url }) => ({ reminders: await Reminders.dueForSite(api.storage.local, url) })]
]);

export function initPagesBackground(api = globalThis.chrome) {
  if (!api?.runtime?.id || !api.storage?.local || !api.runtime.onMessage || started.has(api)) return false;
  started.add(api);
  Rail.setOwnExtensionId(api.runtime.id);
  // Pictures no page uses any more, a week after they were last saved (pages-images.js).
  void Store.withPageLock(() => Images.sweepImages(api.storage.local)).catch(() => {});
  // A content script carries our extension ID too; its website URL still can't use this queue.
  Reminders.initRemindersBackground(api);
  api.runtime.onMessage.addListener((message, sender, respond) => {
    const command = REMINDER_MESSAGES.get(message?.type);
    if (!command) return false;
    (async () => {
      if (!trustedSender(api, sender)) throw refusal('Only Atlas pages can use reminders.');
      return { ok: true, ...await command(api, message) };
    })().then(respond, error => respond({ ok: false, error: { message: error?.message || 'The reminder could not be updated.', refusal: error?.refusal === true } }));
    return true;
  });
  // "From your notes": the sidebar on a site asks for the lines that link to or name it.
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== RECALL_TYPE) return false;
    (async () => {
      if (!trustedSender(api, sender)) throw refusal('Only Atlas can read your notes.');
      let host = '';
      const url = sender.tab?.url || '';
      try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) host = u.hostname; } catch {}
      return { ok: true, host, notes: host ? await Reminders.notesForDomain(api.storage.local, host, { url }) : [] };
    })().then(respond, error => respond({ ok: false, error: { message: error?.message || 'Your notes could not be read.', refusal: error?.refusal === true } }));
    return true;
  });
  // The sidebar's search looks inside Pages too, not only at their titles (BLD-79).
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== SEARCH_TYPE) return false;
    (async () => {
      if (!trustedSender(api, sender)) throw refusal('Only Atlas can read your notes.');
      const query = typeof message.q === 'string' ? message.q.slice(0, 200) : '';
      return { ok: true, hits: await Reminders.searchPages(api.storage.local, query) };
    })().then(respond, error => respond({ ok: false, error: { message: error?.message || 'Your notes could not be searched.', refusal: error?.refusal === true } }));
    return true;
  });
  api.runtime.onConnect?.addListener(port => {
    if (port.name !== KEEPER_PORT) return;
    if (!trustedSender(api, port.sender)) { port.disconnect(); return; }
    let held = null;
    port.onMessage.addListener(message => {
      held = message && Store.validId(message.pageId) && Array.isArray(message.edits) && (message.edits.length || message.snapshot) ? message : null;
    });
    port.onDisconnect.addListener(() => {
      if (held) void saveEdits(api, held).catch(() => {});
      held = null;
    });
  });
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== ADD_TAB_TYPE) return false;
    (async () => {
      if (!trustedSender(api, sender)) throw refusal('Only Atlas pages can change a page.');
      return addTab(api, message);
    })().then(respond, error => respond({ ok: false, error: { message: error?.message || 'The page could not take that tab.', refusal: error?.refusal === true } }));
    return true;
  });
  api.runtime.onMessageExternal?.addListener((message, sender, respond) => {
    if (message?.type !== DELETE_TYPE) return false;
    (async () => {
      if (!trustedAskSender(sender)) throw refusal('Only Ask Atlas can remove a page it built.');
      return deletePage(api, message);
    })().then(respond, error => respond({ ok: false, error: { message: error?.message || 'The page could not be removed.', refusal: error?.refusal === true } }));
    return true;
  });
  return true;
}
