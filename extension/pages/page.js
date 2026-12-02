// Atlas Page controller (reference screens 04 and 05). Opens one page by id (page.html?id=...),
// draws it and applies every edit. An edit is a pure operation from pages-model.js: it is
// applied to the page held here at once (so the screen answers immediately) and the same
// operation is replayed on the stored page under the pages lock, so an edit made in another
// tab or by the service worker (a tab added from the rail) is never written over. Handlers hold
// ids and look the page up when the event fires. A page's row in the rail Pages pane carries
// its title and icon; the two are kept equal in both directions.
import * as Model from './pages-model.js';
import * as Store from './pages-store.js';
import * as Rail from '../native-rail/rail-model.js';
import * as Themes from '../themes/themes.js';
import { el, openMenu, openPopover, closeOverlay, overlayOpen, toast, confirmDialog, announce, blockIcon } from './page-ui.js';
import { renderTable } from './page-table.js';
import { renderText, renderList, nameField, caretToEnd } from './page-blocks.js';
import * as Rich from './page-rich.js';
import * as Folder from './pages-folder.js';
import * as Mirror from './pages-mirror.js';
import * as Reminders from './pages-reminders.js';

const $ = id => document.getElementById(id);
const storage = chrome.storage.local;
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const ICONS = ['📚', '📄', '📝', '🗂️', '🔬', '🧪', '💡', '📌', '🎓', '🏠', '🌍', '⭐'];

const state = {
  mode: 'loading', id: null, url: null, doc: null, stored: null, pending: 0, queue: Promise.resolve(),
  editing: false, adoptTimer: 0, tabs: [], syncedTitle: null, syncedEmoji: null, deletedDoc: null, theme: null,
  failed: false, railTitle: null, railRename: null, reviving: false, reminders: {}, pressing: false,
  unsaved: new Map(), landed: null, openOps: new Set()
};

const sig = doc => JSON.stringify({ ...doc, rev: 0 });
const byFk = key => document.querySelector(`[data-fk="${CSS.escape(key)}"]`);
const tableWithLinks = doc => doc.blocks.find(block => block.kind === 'table' && block.columns.some(column => column.type === 'link')) || null;
const missing = () => (state.doc && !state.doc.bannerDismissed ? Model.missingSources(state.doc, state.tabs).slice(0, 10) : []);

// ---- The context the blocks use -------------------------------------------------------

const ctx = {
  doc: () => state.doc,
  now: () => new Date(),
  newId: prefix => Model.makeId(prefix),
  commit,
  render: opts => renderPage(opts),
  setEditing(value) { state.editing = Boolean(value); if (!value) { adoptIfIdle(); applyRailRename(); } },
  setGridFocus() {},
  toast: (message, action) => toast(message, action),
  openLink(href) { void chrome.tabs.create({ url: href, active: true }); },
  renameBlock(id) {
    const node = byFk(`bt:${id}`);
    if (!node) return;
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  },
  deleteBlock(id) {
    const index = state.doc.blocks.findIndex(block => block.id === id);
    if (index < 0) return;
    const snapshot = structuredClone(state.doc.blocks[index]);
    const kind = Model.BLOCK_LABEL[snapshot.kind].toLowerCase();
    // Free-form blocks have no name: the focus goes to the line above, or the page's end.
    const above = state.doc.blocks.slice(0, index).reverse().find(block => Model.RICH_KINDS.includes(block.kind));
    const titled = 'title' in snapshot;
    commit(doc => Model.removeBlock(doc, id), { focus: titled || !above ? 'add-block' : `rt:${above.id}` });
    const back = titled ? `bt:${id}` : Model.RICH_KINDS.includes(snapshot.kind) ? `rt:${id}` : null;
    toast(`Deleted ${kind} ${snapshot.title || ''}`.trim(), { label: 'Undo', run: () => commit(doc => Model.insertBlock(doc, snapshot, index), { focus: back }) });
  }
};

// ---- Saving ---------------------------------------------------------------------------

function commit(op, { render = true, focus = null, record = true, wire = null } = {}) {
  if (state.mode !== 'ready') return false;
  const before = state.doc;
  const next = op(before);
  if (!next || next === before) return false;
  state.doc = next;
  if (record) remember(before, next);
  rememberLine(focus, next);
  // Queue the write before drawing: drawing can blur the line being edited, and a blur with
  // nothing pending would adopt the stored copy, which does not have this change yet.
  enqueue(op, wire);
  if (render) renderPage({ focus });
  return true;
}

// ---- Undo -----------------------------------------------------------------------------
// Each change made here is kept as the page before and after it. Cmd+Z puts back only what that
// change touched (Model.revertChange), and the same operation is replayed on the stored page, so
// an edit made since in another tab is kept. Shift+Cmd+Z (or Ctrl+Y) brings the change back.

const UNDO_LIMIT = 200;
const history = { undo: [], redo: [] };

function remember(before, after) {
  history.undo.push({ before, after });
  if (history.undo.length > UNDO_LIMIT) history.undo.shift();
  history.redo.length = 0;
}

function changedLine(entry) {
  const was = new Map(entry.before.blocks.map(block => [block.id, block]));
  const now = new Map(entry.after.blocks.map(block => [block.id, block]));
  const ids = [...new Set([...was.keys(), ...now.keys()])]
    .filter(id => JSON.stringify(was.get(id)) !== JSON.stringify(now.get(id)));
  return ids.map(id => state.doc.blocks.find(block => block.id === id))
    .find(block => block && !block.collapsed && Model.RICH_KINDS.includes(block.kind))?.id || null;
}

function stepHistory(redo) {
  if (state.mode !== 'ready') return;
  // A line still waiting to save is saved first, so it is the change that comes off first.
  Rich.flushSaves(ctx);
  const from = redo ? history.redo : history.undo;
  const to = redo ? history.undo : history.redo;
  while (from.length) {
    const entry = from.pop();
    to.push(entry);
    const [back, ahead] = redo ? [entry.after, entry.before] : [entry.before, entry.after];
    if (!commit(doc => Model.revertChange(doc, back, ahead), { record: false, render: false })) continue;
    const line = changedLine(entry);
    renderPage({ focus: line ? `rt:${line}` : null });
    if (line) Rich.focusLine(line, Infinity);
    announce(redo ? 'Redone' : 'Undone');
    return;
  }
}

const IS_MAC = /Mac/.test(navigator.platform || navigator.userAgent);
function historyKey(event) {
  if (event.isComposing || event.altKey || !(IS_MAC ? event.metaKey : event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !IS_MAC && !event.shiftKey) return 'redo';
  return null;
}

// Fields with their own text (a name, a caption, a cell, a link box) keep the browser's undo.
function ownsUndo(target) {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select')) return true;
  const editable = target.closest('[contenteditable]:not([contenteditable="false"])');
  return Boolean(editable && !editable.closest('[data-rich]'));
}

document.addEventListener('keydown', event => {
  const step = historyKey(event);
  if (!step || state.mode !== 'ready' || ownsUndo(event.target) || overlayOpen() || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  event.stopPropagation();
  stepHistory(step === 'redo');
}, true);

// The line last written on, kept per Page (outside the page itself, so it never bumps the
// revision), so opening the Page again lands there instead of at the top.
let lastTimer = 0;
function rememberLine(focus, doc) {
  const id = (typeof focus === 'string' && focus.startsWith('rt:') ? focus.slice(3) : null)
    ?? document.activeElement?.closest?.('[data-rich]')?.dataset.rich;
  if (!id || !doc.blocks.some(block => block.id === id)) return;
  clearTimeout(lastTimer);
  const pageId = state.id;
  lastTimer = setTimeout(() => { void Store.writeLastBlock(storage, pageId, id).catch(() => {}); }, 500);
}

function enqueue(op, wire = null) {
  state.pending += 1;
  document.body.dataset.saving = 'true';
  // A change that can be written as plain data stays listed until it is stored, and the service
  // worker holds a copy, so a Page that goes away first still keeps it (holdEdits below).
  const key = wire ? `${wire.op}:${wire.block ?? ''}` : null;
  const entry = wire ? { wire } : null;
  // Any other change (a block added, moved or deleted, a tick, a table) is handed over as the
  // whole page while it is out (snapshotNow).
  const token = wire ? null : {};
  const settle = () => {
    let changed = false;
    if (key && state.unsaved.get(key) === entry) { state.unsaved.delete(key); changed = true; }
    if (token && state.openOps.delete(token)) changed = true;
    if (changed) holdEdits();
  };
  if (token) state.openOps.add(token);
  if (key) state.unsaved.set(key, entry);
  if (key || token) holdEdits();
  state.queue = state.queue.then(async () => {
    try {
      const stored = await Store.mutate(storage, state.id, op);
      if (stored) land(op);
      settle();
      if (stored) state.stored = stored;
      else { state.stored = null; goneElsewhere(); }
    } catch (error) {
      settle();
      toast(`Atlas couldn't save that change. ${error?.message || ''}`.trim());
      state.failed = true;
      state.stored = await Store.read(storage, state.id).catch(() => null);
    }
  }).then(async () => {
    state.pending -= 1;
    if (!state.pending) await afterDrain();
    if (!state.pending) document.body.dataset.saving = 'false';
  });
}

// What the stored page holds, as far as this Page knows: what it loaded or adopted, plus each
// change of its own once that change has been written. A hand-over to the service worker is laid
// on the stored page against this copy (pages-keeper.js).
function land(op) {
  try { state.landed = Model.normalizeDoc(op(state.landed) || state.landed) || state.landed; } catch { /* the next adopt starts it afresh */ }
}

// The page was removed by someone else (another tab, the rail): show the deleted state at once,
// holding the page as it is on screen, edits included, so Undo brings all of it back.
function goneElsewhere() {
  if (state.mode !== 'ready') return;
  state.deletedDoc = state.doc;
  showDeleted();
}

async function afterDrain() {
  if (state.mode !== 'ready') return;
  // A change that could not be saved leaves the screen showing what is stored, not the edit.
  if (state.failed) {
    state.failed = false;
    if (state.stored) { state.doc = state.stored; state.landed = state.stored; renderPage(); }
  }
  // A rail rename that arrived during the write is applied now; its own write syncs the row.
  if (applyRailRename()) return;
  const { title, emoji } = state.doc;
  if (state.syncedTitle !== title || state.syncedEmoji !== emoji) {
    state.syncedTitle = title;
    state.syncedEmoji = emoji;
    state.railTitle = Rail.cleanTitle(title);
    try { await Store.syncRailItem(storage, state.url, { title, emoji: emoji || undefined }); } catch { /* the row catches up on the next change */ }
  }
  adoptIfIdle();
}

// What the store holds replaces the screen only when nothing is being typed, no menu is open
// and no write is out, so an edit from elsewhere shows up without moving the user's place.
function adoptIfIdle() {
  clearTimeout(state.adoptTimer);
  if (state.mode !== 'ready' || state.pending || !state.stored || sig(state.stored) === sig(state.doc)) return;
  if (state.editing || state.pressing || overlayOpen() || document.querySelector('dialog[open]')) { state.adoptTimer = setTimeout(adoptIfIdle, 400); return; }
  state.doc = state.stored;
  state.landed = state.stored;
  renderPage();
}

// ---- Leaving the Page (BLD-100) ---------------------------------------------------------
// A line is saved a moment after the last key, and a title or note box when it loses focus. A
// Page that goes away (tab closed, reloaded or moved on, the note panel closed, the site's tab
// closed under the panel) has no time for its own write: its lock, read and write are cut off
// half way, and a note panel's frame gets no pagehide at all when its tab closes. So while
// anything is typed but not stored, the service worker holds it as plain data over an open port,
// and writes it if the port closes before the Page stored it. Writing the same text twice changes
// nothing, so a copy the Page did store first is harmless.
const keeper = { port: null, held: false };
function editsNow() {
  const edits = new Map();
  const add = edit => edits.set(`${edit.op}:${edit.block ?? ''}`, edit);
  for (const entry of state.unsaved.values()) add(entry.wire);
  for (const edit of Rich.pendingEdits()) add(edit);
  const active = document.activeElement;
  if (active?.dataset?.fk === 'title' && active.dataset.nameField === 'true') {
    const text = active.textContent.replace(/\s+/g, ' ').trim();
    if (text && text !== state.doc?.title) add({ op: 'title', text });
  } else if (active?.tagName === 'TEXTAREA' && active.dataset.fk?.startsWith('note:')) {
    const block = state.doc?.blocks.find(item => item.id === active.dataset.fk.slice(5));
    if (block && block.text !== active.value) add({ op: 'text', block: block.id, text: active.value });
  }
  return [...edits.values()];
}
// The whole page, for what typed text cannot carry (BLD-109): a change still being written
// (a block added, moved or deleted, a tick, a table), and a table cell or checklist item that is
// open for typing and not committed yet. null when there is none, so plain typing sends only its
// small edits. base is the page as storage should hold it, next is the page as it is on screen.
function snapshotNow() {
  if (!state.landed || !state.doc) return null;
  let next = state.doc;
  const active = document.activeElement;
  if (active?.matches?.('input.cell-input')) {
    const cell = active.closest('td[data-col-id]');
    const row = active.closest('tr[data-row-id]');
    const section = active.closest('[data-block-id]');
    if (cell && row && section) next = Model.setCell(next, section.dataset.blockId, row.dataset.rowId, cell.dataset.colId, active.value) || next;
  } else if (active?.matches?.('input.check-text')) {
    const item = active.closest('li[data-item-id]');
    const section = active.closest('[data-block-id]');
    if (item && section) next = Model.setItem(next, section.dataset.blockId, item.dataset.itemId, { text: active.value }) || next;
  }
  if (next === state.doc && !state.openOps.size) return null;
  return { base: state.landed, next };
}
function holdEdits() {
  if (state.mode !== 'ready' || !state.id) return;
  const edits = editsNow();
  const snapshot = snapshotNow();
  // Nothing typed and nothing held: no port, no message.
  if (!edits.length && !snapshot && !keeper.held) return;
  try {
    if (!keeper.port) {
      keeper.port = chrome.runtime.connect({ name: 'atlas.page.keeper' });
      keeper.port.onDisconnect.addListener(() => {
        keeper.port = null; keeper.held = false;
        // The service worker went idle with words still unsaved: hand them over again.
        if (editsNow().length || snapshotNow()) setTimeout(holdEdits, 250);
      });
    }
    keeper.port.postMessage({ pageId: state.id, edits, snapshot });
    keeper.held = edits.length > 0 || Boolean(snapshot);
  } catch { keeper.port = null; keeper.held = false; }
}
// Typing anywhere in the Page updates what the service worker holds; leaving a field does too,
// since that is when a title is written, or put back with Escape.
document.addEventListener('input', () => holdEdits());
document.addEventListener('focusout', () => queueMicrotask(holdEdits));
// Hidden (another tab, the window minimised): what waits is saved now.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && state.mode === 'ready') Rich.flushSaves(ctx); });
// Going away: a last look, so the held copy is exactly what is on screen.
window.addEventListener('pagehide', () => { if (state.mode === 'ready') holdEdits(); });

// Leaving a line on a mouse press can adopt the stored copy and redraw the page between the
// press and the release, which would replace the button being clicked and lose the click.
// While a button is held, adopting waits; the click lands first.
document.addEventListener('pointerdown', () => { state.pressing = true; }, true);
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => { setTimeout(() => { state.pressing = false; }); }, true);
}
// A press released outside the window never sends pointerup here.
window.addEventListener('blur', () => { state.pressing = false; });

// ---- Drawing --------------------------------------------------------------------------

function focusKey() {
  return document.activeElement?.closest?.('[data-fk]')?.dataset.fk || null;
}

function renderPage({ focus = null } = {}) {
  if (state.mode !== 'ready') return;
  const key = focus ?? focusKey();
  // The caret inside a line of writing is kept across a redraw, not just the focus.
  const caret = focus ? null : Rich.saveCaret();
  Rich.flushSaves(ctx);
  Rich.closeSlash();
  const doc = state.doc;
  document.title = doc.title;
  const content = $('content');
  const main = $('page');
  main.dataset.state = 'ready';
  main.dataset.cover = doc.cover || '';
  // A page with no icon or cover keeps "Add icon" and "Add cover" in a row above the title that
  // shows on hover, as a blank sheet should (Drew, 2026-11-20).
  const parts = [coverBand(doc)];
  if (doc.emoji) parts.push(iconButton(doc));
  if (!doc.emoji || !doc.cover) parts.push(pageTools(doc));
  parts.push(titleRow(doc));
  const banner = bannerNode();
  if (banner) parts.push(banner);
  const blocks = el('div', 'blocks');
  blocks.dataset.slot = 'blocks';
  const chips = el('div', 'chips');
  chips.dataset.slot = 'chips';
  for (const block of doc.blocks) {
    if (!block.collapsed) { blocks.append(renderBlock(block)); continue; }
    chips.append(chipFor(block));
  }
  const add = el('button', 'chip add', '+ Add a block');
  add.type = 'button';
  add.dataset.fk = 'add-block';
  add.setAttribute('aria-haspopup', 'menu');
  add.addEventListener('click', () => addBlockMenu(add));
  chips.append(add);
  // "+ Add a block" sits right under the writing; the open space to write in comes after it.
  parts.push(blocks, chips, writeHere());
  content.replaceChildren(...parts);
  if (key) {
    const node = byFk(key);
    node?.focus({ preventScroll: true });
    // Focus on an editable name lands at its start; after Enter the user expects to be at the end.
    if (node?.dataset.nameField === 'true') caretToEnd(node);
    if (caret && node?.dataset.rich === caret.id) Rich.restoreCaret(caret);
  }
}

// The open space under the last block is a place to write: a click there continues the last
// line of writing if it is empty, or starts a new one.
function writeHere() {
  const area = el('div', 'write-here');
  area.dataset.slot = 'write-here';
  area.setAttribute('aria-hidden', 'true');
  area.addEventListener('mousedown', event => {
    event.preventDefault();
    const last = state.doc.blocks.filter(block => !block.collapsed).at(-1);
    if (last && Model.RICH_KINDS.includes(last.kind) && !last.runs.length) { Rich.focusLine(last.id, 0); return; }
    const block = Model.newBlock('para', { block: Model.makeId('block') });
    if (commit(doc => Model.insertBlock(doc, block, doc.blocks.length), { focus: `rt:${block.id}` })) Rich.focusLine(block.id, 0);
  });
  return area;
}

// ---- Cover ----------------------------------------------------------------------------

const COVER_LABEL = Object.freeze({ gray: 'Gray', blue: 'Blue', green: 'Green', yellow: 'Yellow', pink: 'Pink', purple: 'Purple' });

function coverBand(doc) {
  const band = el('div', doc.cover ? `cover cover-${doc.cover}` : 'cover cover-none');
  band.dataset.slot = 'cover';
  if (!doc.cover) return band; // "Add cover" lives in the page tools row instead
  const button = el('button', 'cover-btn', 'Change cover');
  button.type = 'button';
  button.dataset.fk = 'cover';
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => coverPicker(button));
  band.append(button);
  return band;
}

function coverPicker(anchor) {
  openPopover({
    anchor, label: 'Choose a cover', className: 'covers', restore: () => byFk('cover'),
    build(panel, close) {
      const grid = el('div', 'cover-grid');
      for (const cover of Model.COVERS) {
        const swatch = el('button', `swatch cover-${cover}`);
        swatch.type = 'button';
        swatch.setAttribute('aria-label', `${COVER_LABEL[cover]} cover`);
        swatch.setAttribute('aria-pressed', String(state.doc.cover === cover));
        swatch.addEventListener('click', () => { close(); commit(doc => Model.setCover(doc, cover), { focus: 'cover' }); });
        grid.append(swatch);
      }
      panel.append(grid);
      if (state.doc.cover) {
        const none = el('button', 'la', 'Remove cover');
        none.type = 'button';
        none.addEventListener('click', () => { close(); commit(doc => Model.setCover(doc, ''), { focus: 'cover' }); });
        panel.append(none);
      }
      queueMicrotask(() => grid.querySelector('button')?.focus());
    }
  });
}

function renderBlock(block) {
  if (block.kind === 'table') return renderTable(block, ctx);
  if (Model.RICH_KINDS.includes(block.kind)) return withReminder(Rich.renderRich(block, ctx), block.id);
  if (block.kind === 'divider') return Rich.renderDivider(block, ctx);
  if (block.kind === 'image') return Rich.renderImage(block, ctx);
  return block.kind === 'text' ? renderText(block, ctx) : renderList(block, ctx);
}

// ---- Reminders (BLD-67) ----------------------------------------------------------------
// A line with a date in it ("before Friday", "Dec 5") offers a reminder at its right edge. One
// click sets it: Chrome shows a notification then, and clicking it opens this Page. A set
// reminder stays on the line until it fires or is canceled with a second click.

let reminderTimer = 0;
function withReminder(wrap, id) {
  const slot = el('span', 'remind');
  slot.dataset.remind = id;
  wrap.append(slot);
  paintReminder(id, slot);
  wrap.addEventListener('input', () => {
    clearTimeout(reminderTimer);
    reminderTimer = setTimeout(() => paintReminder(id), 300);
  });
  return wrap;
}

const lineText = id => document.querySelector(`[data-rich="${CSS.escape(id)}"]`)?.textContent || '';

// Settings can turn off the offer on lines with a date (atlas.prefs.remind: false); reminders
// already set still show, so they can be cancelled.
let offerReminders = true;
chrome.storage.local.get('atlas.prefs').then(r => {
  offerReminders = r?.['atlas.prefs']?.remind !== false;
  if (!offerReminders) document.querySelectorAll('[data-remind]').forEach(slot => paintReminder(slot.dataset.remind, slot));
}).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes['atlas.prefs']) return;
  offerReminders = changes['atlas.prefs'].newValue?.remind !== false;
  document.querySelectorAll('[data-remind]').forEach(slot => paintReminder(slot.dataset.remind, slot));
});

function paintReminder(id, slot = document.querySelector(`[data-remind="${CSS.escape(id)}"]`)) {
  if (!slot) return;
  const set = state.reminders[id];
  // The slot's own line, which may not be in the document yet during a redraw.
  const text = slot.parentElement?.querySelector('[data-rich]')?.textContent ?? lineText(id);
  const found = set || !offerReminders ? null : Reminders.findDates(text)[0];
  if (!set && !found) { slot.replaceChildren(); slot.classList.remove('on', 'offer'); return; }
  const button = el('button', '', set ? `Reminder ${Reminders.label(set.at)}` : `Remind me ${Reminders.label(found.at)}?`);
  button.type = 'button';
  button.title = set ? 'Click to cancel this reminder' : `Atlas will show a notification ${Reminders.label(found.at)}`;
  button.setAttribute('aria-label', set ? `Reminder set for ${Reminders.label(set.at)}. Cancel it.` : `Remind me ${Reminders.label(found.at)}`);
  // Keep the caret in the line while clicking.
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => void (set ? cancelReminder(id, set) : addReminder(id, found)));
  slot.classList.toggle('on', Boolean(set));
  slot.classList.toggle('offer', !set);
  slot.replaceChildren(button);
}

async function addReminder(id, found) {
  try {
    const record = await Reminders.setReminder(storage, chrome.alarms, { pageId: state.id, blockId: id, text: lineText(id).trim(), phrase: found.phrase, at: found.at });
    state.reminders = { ...state.reminders, [id]: record };
    paintReminder(id);
    toast(`Atlas will remind you ${Reminders.label(record.at)}.`);
  } catch (error) {
    toast(error?.message || 'That reminder could not be set.');
  }
}

async function cancelReminder(id, record) {
  await Reminders.clearReminder(storage, chrome.alarms, record.id).catch(() => {});
  const { [id]: _gone, ...rest } = state.reminders;
  state.reminders = rest;
  paintReminder(id);
  toast('Reminder canceled.');
}

async function loadReminders() {
  if (!state.id) return;
  state.reminders = await Reminders.remindersFor(storage, state.id).catch(() => ({}));
  for (const node of document.querySelectorAll('[data-remind]')) paintReminder(node.dataset.remind, node);
}

// The hover row above the title on a page missing its icon or cover: "Add icon", "Add cover".
function pageTools(doc) {
  const row = el('div', 'page-tools');
  row.dataset.slot = 'page-tools';
  if (!doc.emoji) row.append(iconButton(doc));
  if (!doc.cover) {
    const cover = el('button', 'tool-btn', 'Add cover');
    cover.type = 'button';
    cover.dataset.fk = 'cover';
    cover.setAttribute('aria-haspopup', 'dialog');
    cover.addEventListener('click', () => coverPicker(cover));
    row.append(cover);
  }
  return row;
}

function iconButton(doc) {
  const button = el('button', doc.emoji ? 'icon-slot' : 'tool-btn', doc.emoji || 'Add icon');
  button.type = 'button';
  button.dataset.slot = 'icon';
  button.dataset.fk = 'icon';
  button.setAttribute('aria-label', doc.emoji ? `Page icon ${doc.emoji}. Change it.` : 'Add a page icon');
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => iconPicker(button));
  return button;
}

function iconPicker(anchor) {
  openPopover({
    anchor, label: 'Choose an icon', className: 'emoji', restore: () => byFk('icon'),
    build(panel, close) {
      const grid = el('div', 'emoji-grid');
      for (const icon of ICONS) {
        const button = el('button', 'icon-btn', icon);
        button.type = 'button';
        button.style.fontSize = '20px';
        button.setAttribute('aria-label', icon);
        button.addEventListener('click', () => { close(); commit(doc => Model.setEmoji(doc, icon), { focus: 'icon' }); });
        grid.append(button);
      }
      panel.append(grid);
      if (state.doc.emoji) {
        const none = el('button', 'la', 'Remove icon');
        none.type = 'button';
        none.addEventListener('click', () => { close(); commit(doc => Model.setEmoji(doc, ''), { focus: 'icon' }); });
        panel.append(none);
      }
      queueMicrotask(() => grid.querySelector('button')?.focus());
    }
  });
}

function titleRow(doc) {
  const h1 = el('h1', 'pg');
  const title = el('span', doc.title === 'Untitled' ? 'untitled' : '', doc.title);
  title.dataset.slot = 'title';
  title.dataset.fk = 'title';
  // "Untitled" is a placeholder, as in Notion: clicking it starts an empty name (the CSS shows the
  // grey word while it is empty), and leaving it empty puts "Untitled" back.
  title.addEventListener('focus', () => { if (state.doc?.title === 'Untitled' && title.textContent === 'Untitled') title.textContent = ''; });
  nameField(title, {
    label: 'Page title',
    read: () => state.doc?.title ?? '',
    write: text => {
      // The title the user commits wins over a rail rename that arrived while they typed: the
      // rename is dropped (its row title is remembered, so a later rail change that is not it
      // still applies) and the write syncs the row to the typed title. A title that changes
      // nothing (a length clamp back to the stored title) writes nothing, so the rename stays
      // pending and is applied when editing ends: page and row end up with one title.
      const saved = commit(current => Model.setTitle(current, text), { focus: 'title', wire: { op: 'title', text } });
      if (saved && state.railRename !== null) { state.railTitle = state.railRename; state.railRename = null; }
      if (!saved) title.textContent = state.doc.title;
    },
    setEditing: ctx.setEditing
  });
  // Enter names the page and moves on to the first line of writing (nameField has already
  // committed by the time this runs), so a new page can be written straight through.
  title.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    const first = state.doc?.blocks.find(block => byFk(`rt:${block.id}`));
    if (first) Rich.focusLine(first.id, 0);
  });
  const more = el('button', 'pg-more', '⋯');
  more.type = 'button';
  more.dataset.action = 'page-menu';
  more.dataset.fk = 'page-menu';
  more.setAttribute('aria-label', 'Page options');
  more.setAttribute('aria-haspopup', 'menu');
  more.addEventListener('click', () => pageMenu(more));
  h1.append(title, more);
  return h1;
}

function pageMenu(anchor) {
  openMenu({
    anchor, label: 'Page options', restore: () => byFk('page-menu'),
    items: [
      { label: 'Rename page', restore: false, run: () => { const node = byFk('title'); node?.focus(); const range = document.createRange(); range.selectNodeContents(node); getSelection().removeAllRanges(); getSelection().addRange(range); } },
      { label: state.doc.emoji ? 'Change icon' : 'Add icon', restore: false, run: () => iconPicker(byFk('icon')) },
      { label: state.doc.cover ? 'Change cover' : 'Add cover', restore: false, run: () => coverPicker(byFk('cover')) },
      'divider',
      ...folderMenuItems(),
      { label: 'Export as Markdown', run: () => void exportMarkdown() },
      'divider',
      { label: 'Delete page', danger: true, restore: false, run: () => void deletePage() }
    ]
  });
}

async function deletePage() {
  const ok = await confirmDialog({
    title: `Delete “${state.doc.title}”?`, body: 'The page and everything in it is removed. You can undo this right after.',
    confirm: 'Delete page', restore: () => byFk('page-menu')
  });
  if (!ok || state.mode !== 'ready') return;
  await state.queue;
  if (state.mode !== 'ready') return;
  const deleted = await Store.deletePage(chrome.runtime, storage, state.id);
  state.deletedDoc = deleted || state.doc;
  if (state.mode === 'ready') showDeleted();
}

function showDeleted() {
  state.mode = 'deleted';
  state.editing = false;
  clearTimeout(state.adoptTimer);
  closeOverlay({ restore: false });
  document.title = 'Page deleted';
  $('page').dataset.state = 'deleted';
  const undo = el('button', 'btn pri', 'Undo');
  undo.type = 'button';
  undo.dataset.action = 'undo-delete';
  undo.addEventListener('click', async () => {
    await revive(await Store.restorePage(chrome.runtime, storage, state.deletedDoc));
  });
  // In the note panel beside a website, "close" means the panel: the tab is the website's.
  const close = el('button', 'btn link quiet', EMBED ? 'Close' : 'Close tab');
  close.type = 'button';
  close.addEventListener('click', closeTab);
  const actions = el('div', 'actions');
  actions.append(undo, close);
  $('content').replaceChildren(wrapState('Page deleted', `“${state.deletedDoc.title}” was removed from Atlas.`, actions));
  undo.focus();
}

// A deleted page that is stored again (Undo here, or in the rail) is shown again in its tab.
// Both routes land here; whichever comes first opens it and the other finds it already open.
async function revive(found) {
  if (state.mode !== 'deleted' || state.reviving || !found) return;
  state.reviving = true;
  try {
    await openDoc(found);
    announce('Page restored');
  } finally { state.reviving = false; }
}

function showMissing(message) {
  state.mode = 'missing';
  document.title = 'Page not found';
  $('page').dataset.state = 'missing';
  // The way back is Home; Close tab stays as the quiet second choice.
  const home = el('button', 'btn link', 'Go to Home');
  home.type = 'button';
  home.dataset.action = 'go-home';
  home.addEventListener('click', goHome);
  const close = el('button', 'btn link quiet', EMBED ? 'Close' : 'Close tab');
  close.type = 'button';
  close.addEventListener('click', closeTab);
  const actions = el('div', 'actions');
  // The note panel has no Home of its own, only Close.
  if (EMBED) actions.append(close); else actions.append(home, close);
  $('content').replaceChildren(wrapState('This page isn’t here', message, actions));
  (EMBED ? close : home).focus({ focusVisible: false });
}

function wrapState(heading, text, actions) {
  const box = el('div', 'state');
  box.append(el('h1', '', heading), el('p', '', text), actions);
  return box;
}

// In the note panel, the current tab is the website the panel sits on: closing or sending it
// Home would throw away the person's page, so both only close the panel there.
function closePanel() {
  void chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: null }).catch(() => {});
}

function goHome() {
  if (EMBED) { closePanel(); return; }
  chrome.tabs.getCurrent().then(tab => chrome.tabs.update(tab.id, { url: 'chrome://newtab/' })).catch(() => window.close());
}

function closeTab() {
  if (EMBED) { closePanel(); return; }
  chrome.tabs.getCurrent().then(tab => (tab ? chrome.tabs.remove(tab.id) : window.close()), () => window.close());
}

// ---- Blocks as chips ------------------------------------------------------------------

// The line icons on the collapsed-block chips (reference screen 04): an open book, a pencil and a
// ticked circle. Drawn with SVG calls, never innerHTML.
const CHIP_ICONS = Object.freeze({
  table: [['path', { d: 'M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z' }], ['path', { d: 'M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z' }]],
  text: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z' }]],
  list: [['circle', { cx: 12, cy: 12, r: 10 }], ['polyline', { points: '8 12.5 11 15.5 16 9' }]]
});
function chipIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
  for (const [tag, attrs] of CHIP_ICONS[kind] || CHIP_ICONS.text) {
    const part = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) part.setAttribute(name, value);
    svg.append(part);
  }
  return svg;
}

function chipFor(block) {
  const chip = el('button', 'chip');
  chip.append(chipIcon(block.kind), document.createTextNode(block.title || Model.BLOCK_LABEL[block.kind]));
  chip.type = 'button';
  chip.dataset.blockId = block.id;
  chip.dataset.fk = `chip:${block.id}`;
  chip.setAttribute('aria-label', `Open ${block.title || Model.BLOCK_LABEL[block.kind]}`);
  const open = () => commit(doc => Model.setCollapsed(doc, block.id, false), { focus: `bt:${block.id}` });
  chip.addEventListener('click', open);
  const menu = where => {
    const live = state.doc.blocks.find(entry => entry.id === block.id);
    if (!live) return;
    openMenu({
      ...where, label: `${live.title} options`, restore: () => byFk(`chip:${block.id}`),
      items: [{ label: 'Open', run: open }, 'divider', { label: `Delete ${Model.BLOCK_LABEL[live.kind].toLowerCase()}`, danger: true, run: () => ctx.deleteBlock(block.id) }]
    });
  };
  chip.addEventListener('contextmenu', event => { event.preventDefault(); menu({ point: { x: event.clientX, y: event.clientY } }); });
  chip.addEventListener('keydown', event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); menu({ anchor: chip }); } });
  return chip;
}

function addBlockMenu(anchor) {
  const add = kind => {
    const ids = {
      block: Model.makeId('block'), column: Model.makeId('col'), column2: Model.makeId('col'),
      row: Model.makeId('row'), view: Model.makeId('view'), item: Model.makeId('item')
    };
    const block = Model.newBlock(kind, ids);
    const rich = Model.RICH_KINDS.includes(kind);
    const focus = rich ? `rt:${ids.block}` : kind === 'image' ? `img:${ids.block}` : kind === 'divider' ? 'add-block' : `bt:${ids.block}`;
    if (!commit(doc => Model.insertBlock(doc, block, doc.blocks.length), { focus })) return;
    if (rich) Rich.focusLine(ids.block, 0);
    else if ('title' in block) ctx.renameBlock(ids.block);
  };
  // Exactly the "/" menu: the same blocks, order, names and icons. The older Notes and Checklist
  // blocks still open in Pages that have them, but new ones are Text and To-do list.
  openMenu({
    anchor, label: 'Add a block', restore: () => byFk('add-block'),
    items: Rich.SLASH_ITEMS.map(item => ({ label: item.label, icon: blockIcon(item.kind), restore: false, run: () => add(item.kind) }))
  });
}

// ---- Banner: open tabs that are not sources yet ---------------------------------------

function bannerNode() {
  const found = missing();
  const table = tableWithLinks(state.doc);
  if (!found.length || !table) return null;
  const banner = el('div', 'banner');
  banner.dataset.slot = 'banner';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Open tabs to add');
  const count = found.length;
  const text = count === 1 ? `1 of your open tabs isn't in ${table.title} yet.` : `${count} of your open tabs aren't in ${table.title} yet.`;
  const add = el('button', 'link', count === 1 ? 'Add' : count === 2 ? 'Add both' : 'Add all');
  add.type = 'button';
  add.dataset.action = 'add-tabs';
  add.addEventListener('click', () => addMissing());
  const dismiss = el('button', 'dismiss', 'Dismiss');
  dismiss.type = 'button';
  dismiss.dataset.action = 'dismiss-banner';
  dismiss.addEventListener('click', () => commit(doc => Model.dismissBanner(doc), { focus: 'icon' }));
  const globe = el('span', '', '🌐');
  globe.setAttribute('aria-hidden', 'true');
  banner.append(globe, text, add, el('span', 'sp'), dismiss);
  return banner;
}

function drawBanner() {
  if (state.mode !== 'ready') return;
  const old = document.querySelector('[data-slot="banner"]');
  const next = bannerNode();
  if (old && next) old.replaceWith(next);
  else if (old) old.remove();
  else if (next) document.querySelector('h1.pg')?.after(next);
}

function addMissing() {
  const found = missing();
  const table = tableWithLinks(state.doc);
  if (!found.length || !table) return;
  const ids = found.map(() => Model.makeId('row'));
  commit(doc => found.reduce((current, tab, at) => Model.addSource(current, { rowId: ids[at], url: tab.url, title: tab.title }), doc), { focus: 'icon' });
  toast(found.length === 1 ? `Added 1 tab to ${table.title}` : `Added ${found.length} tabs to ${table.title}`, {
    label: 'Undo', run: () => commit(doc => ids.reduce((current, id) => Model.removeRow(current, table.id, id), doc))
  });
}

async function refreshTabs() {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    state.tabs = tabs.map(tab => ({ url: tab.url, title: tab.title }));
    drawBanner();
  } catch { /* no tab list, no banner */ }
}

function watchTabs() {
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(refreshTabs, 300); };
  for (const name of ['onCreated', 'onUpdated', 'onRemoved']) chrome.tabs?.[name]?.addListener(later);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refreshTabs(); });
}

// ---- Storage changes from elsewhere ---------------------------------------------------

function pageChanged(change) {
  if (state.mode === 'deleted') {
    const back = change.newValue === undefined ? null : Model.normalizeDoc(change.newValue);
    if (back && back.id === state.id) void revive(back);
    return;
  }
  if (state.mode !== 'ready') return;
  if (change.newValue === undefined) { goneElsewhere(); return; }
  if (state.pending) return;
  const doc = Model.normalizeDoc(change.newValue);
  if (!doc) return;
  state.stored = doc;
  adoptIfIdle();
}

// A rename made in the rail is noted when it arrives and applied as soon as nothing is being
// written or typed; afterDrain and setEditing(false) look again when that moment comes.
function applyRailRename() {
  const title = state.railRename;
  if (title === null || state.mode !== 'ready' || state.pending || state.editing) return false;
  state.railRename = null;
  state.railTitle = title;
  if (title === Rail.cleanTitle(state.doc.title, 'Untitled')) return false;
  return commit(doc => Model.setTitle(doc, title), { focus: focusKey() });
}

function railChanged(model) {
  if (state.mode !== 'ready' || !Array.isArray(model?.items)) return;
  const item = Store.railItemFor(model, state.url);
  if (!item?.title || item.title === state.railTitle) return;
  state.railRename = item.title;
  applyRailRename();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[Themes.THEME_KEY]) { state.theme = changes[Themes.THEME_KEY].newValue ?? null; applyTheme(); }
  if (state.id && changes[Store.keyOf(state.id)]) pageChanged(changes[Store.keyOf(state.id)]);
  if (changes[Rail.STORAGE_KEY]) railChanged(changes[Rail.STORAGE_KEY].newValue);
  if (changes[Reminders.REMINDERS_KEY]) void loadReminders();
});

function applyTheme() {
  Themes.applyTheme(document.documentElement, Themes.resolveTheme(state.theme, darkQuery.matches));
}
darkQuery.addEventListener('change', applyTheme);

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && overlayOpen()) { event.preventDefault(); closeOverlay(); }
});
window.addEventListener('focus', () => { if (folder.status === 'granted') void Folder.scanSavedFolder(storage).catch(() => {}); });

// ---- Opening --------------------------------------------------------------------------

async function openDoc(found) {
  state.id = found.id;
  state.url = Store.pageUrl(chrome.runtime, found.id);
  // Opening never adds the rail row: a page removed from the rail stays out of it.
  const item = await Store.findRailItem(storage, state.url);
  let doc = found;
  // A rename made in the rail's Pages pane wins: the row and the page keep one title.
  const railTitle = item ? Rail.cleanTitle(item.title) : '';
  state.railTitle = railTitle || null;
  state.railRename = null;
  if (railTitle && railTitle !== Rail.cleanTitle(doc.title, 'Untitled')) doc = (await Store.mutate(storage, doc.id, current => Model.setTitle(current, railTitle))) || doc;
  state.doc = doc;
  state.stored = doc;
  state.landed = doc;
  state.syncedTitle = doc.title;
  state.syncedEmoji = doc.emoji;
  state.mode = 'ready';
  state.reminders = await Reminders.remindersFor(storage, doc.id).catch(() => ({}));
  if (item && doc.emoji && item.emoji !== doc.emoji) void Store.syncRailItem(storage, state.url, { emoji: doc.emoji });
  renderPage();
  await landOnLastLine(doc);
  void refreshTabs();
  void connectFolder();
}

async function landOnLastLine(doc) {
  const id = await Store.readLastBlock(storage, doc.id).catch(() => null);
  const block = id && state.doc.blocks.find(entry => entry.id === id);
  if (!block || block.collapsed || !Model.RICH_KINDS.includes(block.kind)) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  if (Rich.focusLine(id, Infinity)) document.querySelector(`[data-rich="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
}

// ---- The notes folder (BLD-65) --------------------------------------------------------
// Each Page can also live as a .md file in a folder on the computer. After every saved change
// (from this tab, another tab or the rail) the open page rewrites its file. After a browser
// restart Chrome asks again before Atlas may write there, so a bar offers Reconnect: one click.

const folder = { handle: null, status: 'none', timer: 0, writing: Promise.resolve(), warned: false };
// Other open pages hear when the folder is picked or dropped here, so they start or stop too.
const folderNews = new BroadcastChannel('atlas-pages-folder');
folderNews.onmessage = () => { void connectFolder(); };

async function connectFolder() {
  folder.handle = await Folder.savedFolder().catch(() => null);
  folder.status = folder.handle ? await Folder.permission(folder.handle) : 'none';
  showFolderBar();
  scheduleMirror(0);
  if (folder.status === 'granted') void Folder.scanSavedFolder(storage).catch(() => {});
}

function showFolderBar() {
  document.querySelector('[data-folder]')?.remove();
  if (folder.status !== 'prompt' || state.mode !== 'ready') return;
  const bar = el('div', 'banner folder-bar');
  bar.dataset.folder = 'reconnect';
  const text = el('span', '', `Atlas needs your OK again to keep saving pages to “${folder.handle.name}”.`);
  const go = el('button', 'link', 'Reconnect');
  go.type = 'button';
  go.addEventListener('click', async () => {
    if (!(await Folder.reconnect(folder.handle))) return;
    folder.status = 'granted';
    showFolderBar();
    scheduleMirror(0);
    folderNews.postMessage('changed');
  });
  bar.append(text, go);
  document.getElementById('page').prepend(bar);
}

function scheduleMirror(delay = 800) {
  if (folder.status !== 'granted' || state.mode !== 'ready') return;
  clearTimeout(folder.timer);
  folder.timer = setTimeout(() => { folder.writing = folder.writing.then(mirrorNow, mirrorNow); }, delay);
}

async function mirrorNow() {
  if (folder.status !== 'granted' || state.mode !== 'ready') return;
  const doc = await Store.read(storage, state.id).catch(() => null);
  if (!doc) return;
  try {
    await Mirror.mirrorPage(folder.handle, storage, doc);
  } catch (error) {
    folder.status = await Folder.permission(folder.handle);
    showFolderBar();
    if (folder.status === 'granted' && !folder.warned) {
      folder.warned = true;
      toast(`Atlas couldn't save this page to “${folder.handle.name}”. It is still saved in Atlas.`);
    }
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && state.id && changes[Store.keyOf(state.id)]?.newValue) scheduleMirror();
});

function folderMenuItems() {
  if (!folder.handle) return [{ label: 'Save Pages to this computer…', run: () => void chooseFolder() }];
  return [
    { label: 'Change notes folder…', run: () => void chooseFolder() },
    { label: 'Stop saving to folder', run: () => void stopFolder() }
  ];
}

async function chooseFolder() {
  let handle;
  try { handle = await Folder.pickFolder(window); } catch (error) { toast(`Atlas couldn't use that folder. ${error?.message || ''}`.trim()); return; }
  if (!handle) return;
  folder.handle = handle;
  folder.status = 'granted';
  showFolderBar();
  folderNews.postMessage('changed');
  try {
    const count = await Folder.writeAll(handle, storage, id => Store.read(storage, id));
    toast(`Saved ${count} ${count === 1 ? 'page' : 'pages'} to “${handle.name}”. Atlas keeps them up to date as you write.`);
  } catch (error) {
    toast(`Atlas couldn't write to “${handle.name}”. ${error?.message || ''}`.trim());
  }
}

async function stopFolder() {
  const name = folder.handle?.name;
  await Folder.forgetFolder().catch(() => {});
  clearTimeout(folder.timer);
  folder.handle = null;
  folder.status = 'none';
  showFolderBar();
  folderNews.postMessage('changed');
  toast(`Atlas stopped saving to “${name}”. The files already there stay.`);
}

async function exportMarkdown() {
  const doc = (await Store.read(storage, state.id).catch(() => null)) || state.doc;
  await Folder.exportMarkdown(storage, doc, {
    download(name, text) {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
      const link = el('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  });
}

// In the note panel beside a website (content.js loads page.html?id=...&embed=1), the page gets
// a small bar of its own: move the note to a full tab, or close the panel. Both go through the
// service worker, which lets an extension page set which note is open.
const EMBED = new URLSearchParams(location.search).get('embed') === '1';

function embedBar() {
  const bar = el('div', 'embed-bar');
  const open = el('button', 'embed-btn', 'Open in tab');
  open.type = 'button';
  open.dataset.action = 'open-tab';
  open.title = 'Open this note in its own tab';
  open.addEventListener('click', async () => {
    const id = new URLSearchParams(location.search).get('id');
    await chrome.tabs.create({ url: Store.pageUrl(chrome.runtime, id), active: true }).catch(() => {});
    void chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: null }).catch(() => {});
  });
  const close = el('button', 'embed-btn x', '×');
  close.type = 'button';
  close.dataset.action = 'close-note';
  close.title = 'Close the note';
  close.setAttribute('aria-label', 'Close the note');
  close.addEventListener('click', () => { void chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', note: null }).catch(() => {}); });
  // "Just the note" hides the project strip while this note is open; "Show projects" brings it back.
  const bare = el('button', 'embed-btn', 'Just the note');
  bare.type = 'button';
  bare.dataset.action = 'bare';
  const paintBare = on => {
    bare.textContent = on ? 'Show projects' : 'Just the note';
    bare.title = on ? 'Show the project list beside this note' : 'Hide the project list and keep only this note';
    bare.setAttribute('aria-pressed', String(Boolean(on)));
  };
  paintBare(false);
  void storage.get('atlas.sidebar').then(v => paintBare(v?.['atlas.sidebar']?.bare === true)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes['atlas.sidebar']) paintBare(changes['atlas.sidebar'].newValue?.bare === true); });
  bare.addEventListener('click', () => {
    const on = bare.getAttribute('aria-pressed') !== 'true';
    void chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', bare: on }).catch(() => {});
  });
  bar.append(bare, open, close);
  return bar;
}

async function boot() {
  Rail.setOwnExtensionId(chrome.runtime.id);
  if (EMBED) { document.body.dataset.embed = 'true'; document.body.prepend(embedBar()); }
  state.theme = (await storage.get(Themes.THEME_KEY))[Themes.THEME_KEY] ?? null;
  applyTheme();
  // A page is opened by its id. A bare page.html names none and shows the missing state.
  const id = new URLSearchParams(location.search).get('id');
  if (!id) { showMissing('Open a page from the Pages list in the sidebar.'); return; }
  if (!Store.validId(id)) { showMissing('That page address isn’t valid.'); return; }
  const doc = await Store.read(storage, id);
  if (!doc) { showMissing('It may have been deleted, or it lives in another profile.'); return; }
  watchTabs();
  Rich.installToolbar(ctx);
  await openDoc(doc);
}

boot().catch(error => { showMissing(error?.message || String(error)); }).finally(() => { document.body.dataset.ready = 'true'; });
