// Atlas on-page sidebar (BLD-19, design round 4). This page is the inside of the iframe that
// onpage/content.js adds to a website. It is an extension page, so it talks to the projects
// service directly and never touches the website. It draws:
//   - the projects list: a row per project, the open one expanded with its tabs and Pages,
//   - Pages in no project (imported notes, notes from the notes folder, Pages of a removed
//     project) under "Pages" below the projects (BLD-102),
//   - search across every project's tabs and Pages, and every other Page,
//   - the folded 52px strip,
//   - drag to reorder, and a menu per project (rename, color, bring back, close, remove).
//   - reminders, when there are any (sidebar-reminders.js), and each project's "where I left off" line.
// Width, fold and show/hide live in chrome.storage.local (atlas.sidebar); content.js reads the
// same value to size the iframe and the page margin.
import { COLORS, SIDEBAR_KEY, STORAGE_KEY, displayTitle, normalizeSidebar } from '../projects/projects-model.js';
import * as Folder from '../pages/pages-folder.js';
import { REMINDERS_KEY, createReminders } from './sidebar-reminders.js';

const $ = sel => document.querySelector(sel);
const list = $('#list');
const strip = $('#strip');
const foot = $('#foot');
const q = $('#q');
const clearBtn = $('#clear');
const quick = $('#quick');
const quickTo = $('#quick-to');
const note = $('#note');
const quickDone = $('#quick-done');
const recallBox = $('#recall');
let recall = null;

const EXPANDED_KEY = 'atlas.sidebar.expanded';
const MAX_TAB_ROWS = 40;
const STRIP_TABS = 8; // site icons per project on the folded strip
const ICON = {
  chev: '<path d="M7 10l5 5 5-5"/>',
  chevu: '<path d="M7 14l5-5 5 5"/>',
  pen: '<path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6"/><path d="M10 14l.6-2.8L18 3.8a1.6 1.6 0 0 1 2.2 2.2l-7.4 7.4z"/>',
  reopen: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  unpin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7M4 4l16 16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  doc: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M9.5 12h5M9.5 15.5h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="12" cy="5.5" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="12" cy="18.5" r=".9"/>',
  mark: '<path d="M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5z"/><path d="M12 6.5v13"/>',
  grip: '<circle cx="9" cy="6" r="1.1"/><circle cx="15" cy="6" r="1.1"/><circle cx="9" cy="12" r="1.1"/><circle cx="15" cy="12" r="1.1"/><circle cx="9" cy="18" r="1.1"/><circle cx="15" cy="18" r="1.1"/>',
  unfold: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M10 5v14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  hide: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c5.5 0 9 5.5 9 7 0 .7-.8 2.2-2.2 3.6M6.4 6.5C4.3 7.9 3 10.4 3 12c0 1.5 3.5 7 9 7 1.8 0 3.4-.6 4.7-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
};

let state = null;        // last atlas.projects.state answer
let sidebar = normalizeSidebar(undefined);
let expanded = loadExpanded();
let error = '';
let menuFor = null;      // project id whose menu is open
let editing = null;      // { kind: 'new' } | { kind: 'rename', id }
let results = [];        // search results, flat, in display order
let sel = 0;             // selected search result
let dirty = false;
let pageHits = { q: '', hits: {} }; // words found inside Pages for the current search (BLD-79)

// ---- small helpers ---------------------------------------------------------------------

const HIDE_TIP = 'Hide Atlas on every site. The Show Atlas button in the bottom-left corner brings it back.';
// Settings (Drew, 2026-11-29): a gear at the bottom of the strip, and beside Hide in the open list.
const SETTINGS_TIP = 'Atlas settings';
// atlas.prefs, written by the Settings page: recall: false turns off "Your note in ..." on sites.
const PREFS_KEY = 'atlas.prefs';
function svg(name, cls = 'i') {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function color(name) { return `var(--c-${COLORS.includes(name) ? name : 'grey'})`; }
// A tab's own icon, the one Chrome shows on the tab (Drew, 2026-11-28: the sidebar should show the real
// icon of each tab). Chrome's stored icon for the address is the fallback when the tab has none yet or
// it fails to load (iconImg).
function iconImg(t, cls = 'fav') {
  // A new tab has no site yet: a plain page outline, like the blank icon Chrome draws, never Atlas's A.
  if (t.blank) return `<svg class="${cls} blankfav" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.75h5.25L12.5 5v9.25H4z"/><path d="M9.25 1.75V5h3.25"/></svg>`;
  const stored = favicon(t.url);
  const live = /^(https:|data:image\/)/.test(t.favIconUrl || '') && !String(t.url || '').startsWith(chrome.runtime.getURL('')) ? t.favIconUrl : '';
  return `<img class="${cls}" src="${esc(live || stored)}"${live ? ` data-fallback="${esc(stored)}"` : ''} alt="">`;
}
document.addEventListener('error', event => {
  const img = event.target;
  if (img?.localName !== 'img' || !img.dataset.fallback) return;
  img.src = img.dataset.fallback;
  delete img.dataset.fallback;
}, true);
function favicon(url) {
  // Atlas's own pages have no site icon of their own: show Atlas's.
  if (String(url || '').startsWith(chrome.runtime.getURL(''))) return chrome.runtime.getURL('icons/atlas-32.png');
  try {
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', url);
    u.searchParams.set('size', '32');
    return u.href;
  } catch { return ''; }
}
// A blank tab has no title worth showing ("about:blank"), so it reads as the new tab it is.
const tabTitle = t => (!t.title || /^(about:blank|new tab)$/i.test(t.title) ? 'New Tab' : t.title);
function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }
// A group made outside Atlas has no name; it is called after its first site instead of
// "Untitled project", which reads like an error.
function nameOf(p) {
  if (p?.title && String(p.title).trim()) return displayTitle(p);
  const first = (openOf(p?.id)?.tabs || p?.tabs || []).map(t => host(t.url)).find(Boolean);
  return first ? `Tabs from ${first}` : 'Unnamed group';
}
function plural(n, one, many = `${one}s`) { return `${n} ${n === 1 ? one : many}`; }
function loadExpanded() {
  try { const v = JSON.parse(localStorage.getItem(EXPANDED_KEY) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function saveExpanded() { try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expanded)); } catch { /* private window */ } }

async function send(type, payload = {}) {
  try {
    const answer = await chrome.runtime.sendMessage({ type, ...payload });
    if (!answer?.ok) throw new Error(answer?.error?.message || 'Atlas could not do that.');
    error = '';
    return answer;
  } catch (e) {
    error = e?.message || 'Atlas could not do that.';
    renderFoot();
    throw e;
  }
}

// ---- data ------------------------------------------------------------------------------

const projects = () => (state ? state.model.order.map(id => state.model.projects[id]).filter(Boolean) : []);
const openOf = id => state?.open?.[id] || null;
const hereId = () => {
  const gid = state?.here?.groupId;
  if (!Number.isInteger(gid) || gid < 0) return null;
  return Object.entries(state.open || {}).find(([, o]) => o.groupId === gid)?.[0] || null;
};
// The website this sidebar is drawn on, for "Add this tab" in a project's menu.
const hereSite = () => (/^https?:/i.test(state?.here?.url || '') ? state.here.url : '');
function isExpanded(id) {
  if (id in expanded) return expanded[id];
  return id === hereId();
}

// ---- Pages in no project (BLD-102) ---------------------------------------------------
// The projects service lists only projects' Pages. Every other Page (imported, added through the
// notes folder, left by a removed project) would have no way in, so the sidebar keeps a light
// index of every stored Page (id, title, last edit) itself: read once, then kept current from
// storage changes, which carry the new Page anyway. Reading means fetching every full Page, so
// the first drawing never waits for it: the list is drawn from the projects, the index is read
// after (BLD-109) and the list is drawn again with the Pages section when it is ready.
const PAGE_KEY = 'atlas.page.';
const NOTES_KEY = ':pages'; // in `expanded`: the loose Pages list shows all, not the first few
const NOTES_SHOWN = 3;
let allPages = null; // Map id -> { id, title, updatedAt }
let indexing = null; // the read in progress, so two refreshes do not start two
let heardWhileIndexing = []; // storage changes that arrived during that read
const pageEntry = (id, doc) => (doc && typeof doc === 'object' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(id)
  ? { id, title: typeof doc.title === 'string' && doc.title.trim() ? doc.title : 'Untitled', updatedAt: Number(doc.updatedAt) || 0 } : null);
async function loadAllPages() {
  const local = chrome.storage.local;
  let found;
  if (typeof local.getKeys === 'function') {
    const keys = (await local.getKeys()).filter(key => key.startsWith(PAGE_KEY));
    found = keys.length ? await local.get(keys) : {};
  } else found = await local.get(null);
  const next = new Map();
  for (const [key, doc] of Object.entries(found)) {
    const entry = key.startsWith(PAGE_KEY) ? pageEntry(key.slice(PAGE_KEY.length), doc) : null;
    if (entry) next.set(entry.id, entry);
  }
  allPages = next;
  // Changes that arrived while reading may be newer than what was read: apply them on top.
  const heard = heardWhileIndexing;
  heardWhileIndexing = [];
  for (const changes of heard) pagesChanged(changes);
}
function indexPages() {
  if (allPages || indexing) return indexing;
  indexing = loadAllPages().catch(() => { allPages = new Map(); }).finally(() => { indexing = null; });
  return indexing;
}
function pagesChanged(changes) {
  if (!allPages) { if (indexing) heardWhileIndexing.push(changes); return; }
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith(PAGE_KEY)) continue;
    const id = key.slice(PAGE_KEY.length);
    const entry = pageEntry(id, change.newValue);
    if (entry) allPages.set(id, entry);
    else allPages.delete(id);
  }
}
// Newest first. A Page any project holds (open or closed) is listed under that project instead.
function loosePages() {
  if (!allPages || !state) return [];
  const held = new Set(Object.values(state.model?.projects || {}).flatMap(p => p.pageIds || []));
  return [...allPages.values()].filter(pg => !held.has(pg.id)).sort((a, b) => b.updatedAt - a.updatedAt);
}

async function refresh() {
  if (document.visibilityState !== 'visible') { dirty = true; return; }
  dirty = false;
  try {
    state = await send('atlas.projects.state');
    sidebar = state.sidebar || sidebar;
  } catch { /* error shown in the footer */ }
  render();
  // What the first drawing does not need comes after it. The index is started only now: it reads
  // every full Page, and storage answers one big read before the small ones queued behind it.
  const indexed = allPages ? null : indexPages();
  await reminders.load(hereSite());
  render();
  recall = await readRecall();
  renderRecall();
  if (indexed) { await indexed; render(); }
}
// A reminder about a tab opens the tab it is about, or goes to it when it is already open.
async function openTabUrl(url, projectId) {
  const win = (await chrome.tabs.getCurrent().catch(() => null))?.windowId;
  const there = (await chrome.tabs.query({})).filter(t => (t.url || t.pendingUrl) === url);
  const tab = there.find(t => t.windowId === win) || there[0];
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== win) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  if (projectId && state?.model.projects[projectId]) { await send('atlas.projects.openTab', { id: projectId, url }); return; }
  await chrome.tabs.create({ url, ...(Number.isInteger(win) && { windowId: win }) });
}
const reminders = createReminders({ send, svg, esc, favicon, host, closeMenu: () => closeMenu(), changed: () => soon(0),
  fail: e => { error = e?.message || 'Atlas could not do that.'; renderFoot(); },
  openTab: openTabUrl, openPage: (pageId, blockId) => openRecall(pageId, blockId) });

let timer = 0;
function soon(ms = 150) { clearTimeout(timer); timer = setTimeout(refresh, ms); }

// ---- render ----------------------------------------------------------------------------

// Tucked: the page told us the list is drawn as the strip so an open note fits beside the site.
let tucked = false;
// The strip never slides out on its own and never covers the site (Drew, 2026-11-28: the hover
// slide-out was "covering the main page"). Clicking it opens the full list, and the site moves over.
const narrow = () => sidebar.folded || tucked;
// Clicking an empty part of the strip opens the list, like its unfold button.
strip.addEventListener('click', event => {
  if (event.target === strip || event.target.localName === 'hr') void act(strip.querySelector('[data-act="unfold"]'), event).catch(() => {});
});
// Hiding takes Atlas off every site until the Show Atlas button in the bottom-left corner (content.js),
// the toolbar button or the shortcut brings it back. No note pops up (Drew, 2026-11-29: "annoying").
function hideSidebar() {
  void send('atlas.sidebar.set', { shown: false }).catch(() => {});
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || typeof event.data?.atlasTucked !== 'boolean' || event.data.atlasTucked === tucked) return;
  tucked = event.data.atlasTucked;
  render();
});

let renderAfterDrag = false;
function render() {
  // Redrawing mid-drag would replace the dragged row, lose its dragend and bring it back next to
  // the slot, so wait until the drag ends.
  if (dragId) { renderAfterDrag = true; return; }
  document.body.classList.toggle('folded', narrow());
  renderStrip();
  if (q.value.trim()) renderResults(); else renderList();
  renderQuick();
  renderFoot();
}

// ---- from your notes -------------------------------------------------------------------
// On a site a Page links to or names, a card quotes that line and opens the Page at it, so a
// note comes back when it is useful instead of waiting to be found (pages-reminders.js).
async function readRecall() {
  try {
    if ((await chrome.storage.local.get(PREFS_KEY))?.[PREFS_KEY]?.recall === false) return null;
    const answer = await chrome.runtime.sendMessage({ type: 'atlas.pages.recall' });
    return answer?.ok && answer.notes?.length ? answer : null;
  } catch { return null; }
}
function whenWritten(at) {
  if (!at) return '';
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const then = new Date(at);
  const days = Math.round((day(new Date()) - day(then)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `on ${then.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}
// Drawn when the notes are read (refresh); the stylesheet hides it while folded or searching.
// A card about a note you are writing right now, or wrote minutes ago, only echoes it back, so the
// card waits for a later visit, and never quotes the Page that is open beside the site.
const FRESH_MS = 10 * 60 * 1000;
function recallNotes() {
  return (recall?.notes || []).filter(n => n.pageId !== sidebar.note && Date.now() - (n.updatedAt || 0) > FRESH_MS);
}
// A quick note ends with " · site.com", the link back to where it was written; the card already
// says which site, so the quote leaves it off.
const quoteOf = text => String(text || '').replace(/\s+·\s+(?:www\.)?[\w-]+(?:\.[\w-]+)+\/?\S*$/, '').trim() || String(text || '');
function renderRecall() {
  const notes = recallNotes();
  const note = notes[0];
  recallBox.hidden = !note;
  if (recallBox.hidden) { recallBox.replaceChildren(); return; }
  const more = notes.length - 1;
  // One quiet line, not a card (Drew, 2026-11-28): the quote and when it was written are its tooltip.
  recallBox.innerHTML = `<button type="button" class="ropen" data-act="recall" data-page="${esc(note.pageId)}" data-block="${esc(note.blockId)}"
      title="${esc(recallTip(note))}">${svg('doc')}<span class="rt">Your note in <b>${esc(note.title)}</b></span>${more > 0 ? `<span class="rmore">+${more}</span>` : ''}</button>`;
}
const recallTip = n => `You wrote about this site ${whenWritten(n.updatedAt)}: “${quoteOf(n.text)}”`;
async function openRecall(pageId, blockId) {
  // The Page opens at the quoted line (it lands on its last line, page.js landOnLastLine).
  if (blockId) await chrome.storage.local.set({ [`atlas.pageLast.${pageId}`]: blockId }).catch(() => {});
  const owner = projects().find(p => (p.pageIds || []).includes(pageId));
  if (owner) { await send('atlas.projects.openPage', { id: owner.id, pageId, inPlace: true }); return; }
  await send('atlas.sidebar.set', { note: pageId });
}

// ---- quick note ------------------------------------------------------------------------
// A box at the bottom for the project this tab is in. The note lands at the bottom of the
// project's most recently changed Page (a new "Notes" Page if it has none), linked to this
// site. The box itself is never redrawn, so a half-typed note survives every refresh.

function quickTarget() {
  const id = hereId();
  const p = id ? state?.model.projects[id] : null;
  if (!p) return null;
  const pages = p.pageIds.map(pid => state.pages?.[pid]).filter(Boolean);
  const page = pages.reduce((best, pg) => (!best || (pg.updatedAt || 0) > (best.updatedAt || 0) ? pg : best), null);
  return { project: p, page };
}
function renderQuick() {
  const target = quickTarget();
  quick.hidden = !target;
  if (!target) return;
  const where = target.page ? (target.page.title || 'Untitled') : `a new Page in ${nameOf(target.project)}`;
  quickTo.textContent = `Quick note to ${where}`;
  // One short line, so it never wraps and gets cut off in the one-line box; the label keeps the full name.
  note.placeholder = target.page ? `Jot a note in ${target.page.title || 'Untitled'}` : `Jot a note for ${nameOf(target.project)}`;
}
// The box is one line until there is more to show, and grows with the text up to its CSS max-height.
function fitNote() {
  note.style.height = 'auto';
  note.style.height = `${note.scrollHeight + 2}px`;
}
let quickSaving = false;
async function saveQuick() {
  const target = quickTarget();
  const text = note.value;
  if (!target || !text.trim() || quickSaving) return;
  quickSaving = true;
  try {
    const out = await send('atlas.projects.quickNote', { id: target.project.id, pageId: target.page?.id ?? null, text });
    note.value = '';
    fitNote();
    quickDone.innerHTML = `<span class="ok">${svg('check')}</span><span>Added to ${esc(out.title)}</span>
      <span aria-hidden="true">·</span><button class="qopen" type="button" data-act="page" data-id="${esc(target.project.id)}" data-page="${esc(out.pageId)}">Open</button>`;
    soon(0);
  } catch { /* the footer shows why */ } finally { quickSaving = false; }
}
note.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void saveQuick(); }
  if (event.key === 'Escape') { event.preventDefault(); note.blur(); }
});
note.addEventListener('input', () => { fitNote(); if (quickDone.childElementCount) quickDone.replaceChildren(); });

function renderList() {
  const all = projects();
  const here = hereId();
  if (!state) { list.innerHTML = ''; list.dataset.drawn = ''; return; }
  const rows = all.map(p => {
    const open = openOf(p.id);
    const exp = isExpanded(p.id);
    const tabCount = open ? open.tabs.length : p.tabs.length;
    const renaming = editing?.kind === 'rename' && editing.id === p.id;
    const head = renaming
      ? `<div class="inline" style="--pc:${color(p.color)}"><span class="dot"></span><input data-edit="rename" value="${esc(nameOf(p))}" aria-label="Project name" maxlength="80"></div>`
      : `<div class="prow" draggable="true" data-id="${p.id}" data-act="toggle" tabindex="0" role="button" aria-expanded="${exp}"
           aria-label="${esc(nameOf(p))}, ${plural(tabCount, 'tab')}${open ? '' : ', closed'}">
           <span class="dot"></span>
           <span class="pname">${esc(nameOf(p))}</span>
           <span class="chev" data-act="chev">${svg(exp ? 'chevu' : 'chev')}</span>
           <span class="count">${tabCount || (p.pageIds.length ? plural(p.pageIds.length, 'Page') : '')}</span>
           <button class="iconbtn more" type="button" data-act="menu" aria-label="More for ${esc(nameOf(p))}" aria-haspopup="menu" aria-expanded="${menuFor === p.id}">${svg('more')}</button>
         </div>`;
    return `<section class="proj" style="--pc:${color(p.color)}" data-proj="${p.id}">${head}${exp && !renaming ? body(p, open, here) : ''}</section>`;
  });
  const adder = editing?.kind === 'new'
    ? `<div class="inline" style="--pc:${color('blue')}"><span class="dot"></span><input data-edit="new" placeholder="Name the project" aria-label="New project name" maxlength="80"></div>`
    : `<button class="addrow newproj" type="button" data-act="new">${svg('plus')}New project</button>`;
  // Tabs loading elsewhere refresh the sidebar many times a second. Redrawing the same list would
  // swallow a click landing mid-redraw and wipe a name being typed, so an unchanged list is left alone,
  // and a changed one keeps what was typed in its name box.
  const none = all.length || editing?.kind === 'new' ? '' : `<div class="empty">A project is a named group of tabs that Atlas keeps on this computer, even after Chrome closes.
      You can also <a href="../pages/import.html" data-act="importnotes">import notes</a>.</div>`;
  const html = `${pinnedTiles()}${reminders.section()}<section class="sec projsec" aria-label="Projects"><div class="label">Projects</div>${adder}${none}${rows.join('')}</section>${loosePagesSection()}${openTabs()}`;
  if (list.dataset.drawn === 'list' && drawnList === html) return;
  const old = list.querySelector('input[data-edit]');
  const kept = old && document.activeElement === old ? { kind: old.dataset.edit, value: old.value, start: old.selectionStart, end: old.selectionEnd } : null;
  const same = kept ? '' : focusedRow();
  list.innerHTML = html;
  list.dataset.drawn = 'list';
  drawnList = html;
  if (same) {
    const el = onlyMatch(same);
    // A row's buttons show once the row has the keyboard, and a hidden one can't take it.
    el?.closest('[tabindex]')?.focus({ preventScroll: true });
    el?.focus({ preventScroll: true });
  }
  focusEditor(kept);
}
let drawnList = '';
// A redraw keeps the keyboard where it was: the same row or button, found again by what it does and to what.
function focusedRow() {
  const el = document.activeElement;
  if (!el?.dataset?.act || !list.contains(el)) return '';
  const owner = el.closest('[data-proj]');
  const key = (owner ? `[data-proj="${CSS.escape(owner.dataset.proj)}"] ` : '') + el.tagName.toLowerCase()
    + ['act', 'tab', 'id', 'page', 'rem'].filter(k => el.dataset[k] !== undefined).map(k => `[data-${k}="${CSS.escape(el.dataset[k])}"]`).join('');
  return onlyMatch(key) === el ? key : '';
}
// Never a lookalike: Enter on the wrong Done or More would act on something the person did not choose.
function onlyMatch(key) {
  const found = list.querySelectorAll(key);
  return found.length === 1 ? found[0] : null;
}

// Layout C (Drew, 2026-12-01): tiles for pinned tabs, then Projects, Pages and Tabs, each section with its
// own "New" row first. A project shows only what it holds; adding to it is a drag or its menu, so no
// "New Page" or "Add this tab" row repeats inside every project.
// Chrome's pinned tabs, as big tiles, with Unpin in the corner (Drew, 2026-12-02: no way to see how). A pinned tab cannot be in a tab group, so none is in a project.
function pinnedTiles() {
  const tabs = (state?.loose || []).filter(t => t.pinned);
  if (!tabs.length) return '';
  const here = state?.here?.tabId;
  return `<div class="tiles" role="group" aria-label="Pinned tabs">${tabs.map(t => `<div class="tilebox"><button class="tile${t.id === here ? ' active' : ''}" type="button" draggable="true" data-act="ltab" data-tab="${t.id}" title="${esc(tabTitle(t))}" aria-label="${esc(tabTitle(t))}">${iconImg(t)}</button><button class="unpin" type="button" data-act="unpin" data-tab="${t.id}" title="Unpin" aria-label="Unpin ${esc(tabTitle(t))}">${svg('unpin')}</button></div>`).join('')}</div>`;
}

// Only a website can come back later; a blank tab or a Chrome page has nothing to return to.
const remindable = url => /^https?:\/\//i.test(url || '');

// Every other tab open in this window that is in no project (BLD-85). A row switches to its tab, its x
// closes it, its pin makes it a tile, and dragging it onto a project puts it there. New tab opens Chrome's own new tab at the end
// of the tab strip, the same as Chrome's + button (Drew, 2026-11-29), so the section always shows.
function openTabs() {
  const tabs = (state?.loose || []).filter(t => !t.pinned);
  const here = state?.here?.tabId;
  const rows = tabs.slice(0, MAX_TAB_ROWS).map(t => `<div class="trow loose${t.id === here ? ' active' : ''}" draggable="true" data-act="ltab" data-tab="${t.id}" tabindex="0" role="button" title="${esc(tabTitle(t))}">
      ${iconImg(t)}
      <span class="ttl">${esc(tabTitle(t))}</span>
      ${remindable(t.url) ? `<button class="x" type="button" data-act="remind" data-tab="${t.id}" title="Remind me" aria-label="Remind me about ${esc(tabTitle(t))}" aria-haspopup="menu">${svg('clock')}</button>` : ''}
      <button class="x" type="button" data-act="pin" data-tab="${t.id}" title="Pin to the top" aria-label="Pin ${esc(tabTitle(t))}">${svg('pin')}</button>
      <button class="x" type="button" data-act="lclose" data-tab="${t.id}" aria-label="Close ${esc(tabTitle(t))}">${svg('x')}</button>
    </div>`).join('');
  const more = tabs.length > MAX_TAB_ROWS ? `<div class="more-tabs">${plural(tabs.length - MAX_TAB_ROWS, 'more tab')}</div>` : '';
  return `<section class="sec tabsec" aria-label="Open tabs">
    <div class="label">Tabs</div>
    <button class="addrow" type="button" data-act="newtab">${svg('plus')}New tab</button>
    ${rows}${more}
  </section>`;
}

// Pages in no project: New Page, the newest few, and a row that shows the rest.
function loosePagesSection() {
  const pages = loosePages();
  const all = expanded[NOTES_KEY] === true;
  const shown = all ? pages : pages.slice(0, NOTES_SHOWN);
  const rows = shown.map(pg => `<div class="pgrow loose" data-act="lpage" data-page="${esc(pg.id)}" tabindex="0" role="button" title="${esc(pg.title)}">
      ${svg('doc')}<span class="ttl">${esc(pg.title)}</span></div>`).join('');
  const toggle = pages.length > NOTES_SHOWN
    ? `<button class="addrow" type="button" data-act="morenotes" aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${pages.length}`}</button>`
    : '';
  return `<section class="sec notesec" aria-label="Pages in no project">
    <div class="label">Pages</div>
    <button class="addrow" type="button" data-act="newloose">${svg('pen')}New Page</button>
    ${rows}${toggle}
  </section>`;
}

// The website in front can join this project: it is in another one or in none, and is not already held.
function canAddHere(p) {
  const held = (openOf(p.id)?.tabs || p.tabs).some(t => t.url === hereSite());
  return Boolean(hereSite()) && p.id !== hereId() && !held;
}

// Where I left off: one line a person wrote when they closed the project, first thing in it until it is done.
function nextLine(p) {
  if (editing?.kind === 'next' && editing.id === p.id) return `<div class="inline"><input data-edit="next" value="${esc(p.next || '')}" placeholder="What's next?" aria-label="What's next in ${esc(nameOf(p))}?" maxlength="200"></div>`;
  if (!p.next) return '';
  return `<div class="trow nextrow" data-act="next" data-id="${p.id}" tabindex="0" role="button" title="${esc(`Next: ${p.next}`)}">${svg('pen')}<span class="ttl"><b>Next:</b> ${esc(p.next)}</span>
    <button class="x" type="button" data-act="nextdone" data-id="${p.id}" title="Done" aria-label="Done: ${esc(p.next)}">${svg('check')}</button></div>`;
}

function body(p, open, here) {
  let tabs;
  if (open) {
    const shown = open.tabs.slice(0, MAX_TAB_ROWS);
    tabs = shown.map(t => `<div class="trow${t.active && p.id === here ? ' active' : ''}" data-act="tab" data-tab="${t.id}" tabindex="0" role="button" title="${esc(t.title)}">
        ${iconImg(t)}
        <span class="ttl">${esc(t.title)}</span>
        ${remindable(t.url) ? `<button class="x" type="button" data-act="remind" data-tab="${t.id}" title="Remind me" aria-label="Remind me about ${esc(tabTitle(t))}" aria-haspopup="menu">${svg('clock')}</button>` : ''}
        <button class="x" type="button" data-act="closetab" data-tab="${t.id}" aria-label="Close ${esc(t.title)}">${svg('x')}</button>
      </div>`).join('');
    if (open.tabs.length > shown.length) tabs += `<div class="more-tabs">${plural(open.tabs.length - shown.length, 'more tab')}</div>`;
  } else {
    const shown = p.tabs.slice(0, MAX_TAB_ROWS);
    tabs = shown.length
      ? `<div class="note">Closed. These tabs are saved for later.</div>` + shown.map(t => `<div class="trow saved" data-act="openproj" data-id="${p.id}" tabindex="0" role="button" title="${esc(t.title)}">
          <img class="fav" src="${esc(favicon(t.url))}" alt=""><span class="ttl">${esc(t.title)}</span></div>`).join('')
      : '<div class="note">No tabs yet. Drag one here.</div>';
    if (p.tabs.length > shown.length) tabs += `<div class="more-tabs">${plural(p.tabs.length - shown.length, 'more tab')}</div>`;
    // Says what the click does: the saved tabs come back as a tab group. An empty project has none to bring back.
    if (shown.length) tabs += `<button class="addrow" type="button" data-act="openproj" data-id="${p.id}">${svg('reopen')}Reopen ${p.tabs.length === 1 ? 'its tab' : `its ${p.tabs.length} tabs`}</button>`;
  }
  const pages = p.pageIds.map(id => state.pages?.[id]).filter(Boolean);
  const pageRows = pages.map(pg => `<div class="pgrow" data-act="page" data-id="${p.id}" data-page="${esc(pg.id)}" tabindex="0" role="button">
      ${svg('doc')}<span class="ttl">${esc(pg.title || 'Untitled')}</span></div>`).join('');
  return `<div class="body">${nextLine(p)}${tabs}${pageRows}</div>`;
}

function renderStrip() {
  if (!narrow()) { strip.innerHTML = ''; drawnStrip = ''; return; }
  const here = hereId();
  const hereTab = state?.here?.tabId;
  // Under each open project, its tabs as their own site icons, the way a folded tab bar shows them;
  // then the tabs in no project. A closed project is just its color.
  const tabIcon = (t, act) => `<button class="ticon${t.id === hereTab ? ' here' : ''}" type="button" data-act="${act}" data-tab="${t.id}" title="${esc(tabTitle(t))}" aria-label="${esc(tabTitle(t))}">${iconImg(t, 'sfav')}</button>`;
  const icons = (tabs, act) => tabs.slice(0, STRIP_TABS).map(t => tabIcon(t, act)).join('')
    + (tabs.length > STRIP_TABS ? `<span class="tmore" title="${esc(plural(tabs.length - STRIP_TABS, 'more tab'))}">+${tabs.length - STRIP_TABS}</span>` : '');
  const loose = state?.loose || [];
  const html = `<button class="iconbtn" type="button" data-act="unfold" title="Unfold the sidebar" aria-label="Unfold the sidebar">${svg('unfold')}</button>
    <button class="iconbtn" type="button" data-act="searchfold" title="Search tabs and Pages" aria-label="Search tabs and Pages">${svg('search')}</button>
    <hr>
    ${projects().map(p => {
      const open = openOf(p.id);
      return `<button class="pbtn${p.id === here ? ' here' : ''}${open ? '' : ' closed'}" type="button" style="--pc:${color(p.color)}"
        data-act="openproj" data-id="${p.id}" title="${esc(nameOf(p))}" aria-label="${esc(nameOf(p))}"><span class="dot"></span></button>${open ? icons(open.tabs, 'tab') : ''}`;
    }).join('')}
    <button class="iconbtn" type="button" data-act="newfold" title="New project" aria-label="New project">${svg('plus')}</button>
    <hr>${icons(loose, 'ltab')}
    <button class="iconbtn" type="button" data-act="newtab" title="New tab" aria-label="New tab">${svg('plus')}</button>
    ${reminders.stripIcon()}${stripRecall()}
    <button class="iconbtn hide${recallNotes()[0] ? '' : ' last'}" type="button" data-act="hide" title="${HIDE_TIP}" aria-label="${HIDE_TIP}">${svg('hide')}</button>
    <button class="iconbtn gear" type="button" data-act="settings" title="${SETTINGS_TIP}" aria-label="${SETTINGS_TIP}">${svg('gear')}</button>`;
  // Same as the list: an unchanged strip is not redrawn, so a click never lands mid-redraw.
  if (html === drawnStrip) return;
  strip.innerHTML = html;
  drawnStrip = html;
}
let drawnStrip = '';

// On the strip, a note about this site is one small marked icon at the bottom.
function stripRecall() {
  const n = recallNotes()[0];
  if (!n) return '';
  const tip = `Your note in ${n.title}. ${recallTip(n)}`;
  return `<button class="iconbtn rnote" type="button" data-act="recall" data-page="${esc(n.pageId)}" data-block="${esc(n.blockId)}" title="${esc(tip)}" aria-label="${esc(tip)}">${svg('doc')}<span class="rdot"></span></button>`;
}

// "New project", or "New project 2" and so on when that name is taken.
function freshName() {
  const taken = new Set(projects().map(p => nameOf(p).toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? 'New project' : `New project ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

// The bottom bar only shows when it has something to say: an error, or the keys while searching.
function renderFoot() {
  foot.hidden = !error && !q.value.trim();
  if (error) { foot.innerHTML = `<span class="err">${esc(error)}</span>`; return; }
  if (q.value.trim()) {
    foot.innerHTML = `<span class="hint"><kbd>↑</kbd><kbd>↓</kbd> move</span><span class="hint"><kbd>↵</kbd> open</span><span class="hint"><kbd>esc</kbd> clear</span>`;
    return;
  }
  foot.replaceChildren();
}

// ---- search ----------------------------------------------------------------------------

// Marks every place a search word appears, found on the plain text and escaped only at the end, so a later
// word never matches inside an earlier <mark> or an &amp; entity.
function highlight(text, words) {
  const raw = String(text ?? '');
  // Lowercase one character at a time and remember where each lowercased unit came from: some characters
  // (Turkish İ) grow when lowercased, and a plain toLowerCase() would shift every later mark to the right.
  let lower = '';
  const from = [];
  for (let i = 0; i < raw.length;) {
    const size = raw.codePointAt(i) > 0xffff ? 2 : 1;
    const piece = raw.slice(i, i + size).toLowerCase();
    lower += piece;
    for (let k = 0; k < piece.length; k += 1) from.push(i);
    i += size;
  }
  const hit = new Array(raw.length).fill(false);
  for (const w of words) {
    if (!w) continue;
    for (let i = lower.indexOf(w); i !== -1; i = lower.indexOf(w, i + 1)) {
      const last = from[i + w.length - 1];
      hit.fill(true, from[i], last + (raw.codePointAt(last) > 0xffff ? 2 : 1));
    }
  }
  let out = '';
  for (let i = 0; i < raw.length;) {
    let j = i;
    while (j < raw.length && hit[j] === hit[i]) j += 1;
    out += hit[i] ? `<mark>${esc(raw.slice(i, j))}</mark>` : esc(raw.slice(i, j));
    i = j;
  }
  return out;
}

function search(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = s => { const l = String(s || '').toLowerCase(); return words.every(w => l.includes(w)); };
  const groups = [];
  for (const p of projects()) {
    const open = openOf(p.id);
    const items = [];
    const seen = new Set();
    for (const t of open ? open.tabs : []) {
      if (hit(t.title) || hit(t.url)) { items.push({ kind: 'tab', p, title: t.title, url: t.url, tabId: t.id, sub: `${host(t.url)} · open` }); seen.add(t.url); }
    }
    for (const id of p.pageIds) {
      const pg = state.pages?.[id];
      const inside = pageHits.q === text ? pageHits.hits[id] : null;
      if (pg && hit(pg.title)) items.push({ kind: 'page', p, title: pg.title || 'Untitled', pageId: id, sub: 'Page', blockId: inside?.blockId });
      else if (pg && inside) items.push({ kind: 'page', p, title: pg.title || 'Untitled', pageId: id, sub: inside.text, line: true, blockId: inside.blockId });
    }
    for (const t of p.tabs) {
      if (seen.has(t.url)) continue;
      if (hit(t.title) || hit(t.url)) items.push({ kind: 'saved', p, title: t.title, url: t.url, sub: `${host(t.url)} · saved` });
    }
    if (items.length) groups.push({ p, items, open: Boolean(open) });
  }
  groups.sort((a, b) => Number(b.open) - Number(a.open));
  // Pages in no project, by title or by the words inside them, after the projects.
  const loosePageItems = [];
  for (const pg of loosePages()) {
    const inside = pageHits.q === text ? pageHits.hits[pg.id] : null;
    if (hit(pg.title)) loosePageItems.push({ kind: 'page', loose: true, title: pg.title, pageId: pg.id, sub: 'Page', blockId: inside?.blockId });
    else if (inside) loosePageItems.push({ kind: 'page', loose: true, title: pg.title, pageId: pg.id, sub: inside.text, line: true, blockId: inside.blockId });
  }
  if (loosePageItems.length) groups.push({ p: { id: '', color: 'grey' }, label: 'Pages', items: loosePageItems, open: false });
  const loose = (state?.loose || []).filter(t => hit(t.title) || hit(t.url))
    .map(t => ({ kind: 'tab', loose: true, title: tabTitle(t), url: t.url, tabId: t.id, sub: `${host(t.url) || 'Chrome'} · open` }));
  if (loose.length) groups.unshift({ p: { id: '', color: 'grey' }, label: 'Open tabs', items: loose, open: true });
  return { groups, words };
}

function renderResults() {
  const { groups, words } = search(q.value.trim());
  results = groups.flatMap(g => g.items);
  sel = Math.min(sel, Math.max(0, results.length - 1));
  list.dataset.drawn = '';
  if (!results.length) { list.innerHTML = `<div class="noresults">Nothing matches “${esc(q.value.trim())}”.</div>`; return; }
  let i = 0;
  list.innerHTML = `<div class="rmeta">${plural(results.length, 'result')}</div>` +
    groups.map(g => `<div class="rgroup" style="--pc:${color(g.p.color)}"><span class="dot"></span>${esc(g.label || nameOf(g.p))}<span class="n">${g.items.length}</span></div>` +
      g.items.map(r => {
        const n = i++;
        const icon = r.kind === 'page' ? svg('doc') : `<img class="fav" src="${esc(favicon(r.url))}" alt="">`;
        return `<div class="rrow${n === sel ? ' sel' : ''}" data-act="result" data-n="${n}" role="option" aria-selected="${n === sel}">${icon}
          <div class="rw"><div class="rt${r.kind === 'page' ? ' serif' : ''}">${highlight(r.title, words)}</div><div class="rs${r.line ? ' line' : ''}">${r.line ? highlight(r.sub, words) : esc(r.sub)}</div></div></div>`;
      }).join('')).join('');
  list.querySelector('.rrow.sel')?.scrollIntoView({ block: 'nearest' });
}

async function openResult(r) {
  if (!r) return;
  if (r.kind === 'tab' && r.loose) await chrome.tabs.update(r.tabId, { active: true });
  else if (r.kind === 'tab') await send('atlas.projects.activateTab', { tabId: r.tabId });
  else if (r.kind === 'page') {
    // Found by a line inside it: the Page opens at that line.
    if (r.blockId) await chrome.storage.local.set({ [`atlas.pageLast.${r.pageId}`]: r.blockId }).catch(() => {});
    // A Page in no project opens the same way, beside the site, without a project to ask.
    if (r.loose) await send('atlas.sidebar.set', { note: r.pageId });
    else await send('atlas.projects.openPage', { id: r.p.id, pageId: r.pageId, inPlace: true });
  }
  else await send('atlas.projects.open', { id: r.p.id });
  q.value = '';
  clearBtn.hidden = true;
  soon(0);
}

// Titles and tabs answer at once; the words inside Pages come back from the service worker a
// moment later and redraw the list, as long as the search box still says the same thing.
let searchTimer = 0;
function searchInside() {
  clearTimeout(searchTimer);
  const text = q.value.trim();
  if (!text) { pageHits = { q: '', hits: {} }; return; }
  searchTimer = setTimeout(async () => {
    try {
      const answer = await chrome.runtime.sendMessage({ type: 'atlas.pages.search', q: text });
      if (!answer?.ok || q.value.trim() !== text) return;
      pageHits = { q: text, hits: Object.fromEntries(answer.hits.map(hit => [hit.pageId, hit])) };
      if (!dragId) renderResults();
    } catch { /* titles still match */ }
  }, 120);
}
q.addEventListener('input', () => { sel = 0; clearBtn.hidden = !q.value; render(); searchInside(); });
q.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown') { sel = Math.min(results.length - 1, sel + 1); renderResults(); event.preventDefault(); }
  else if (event.key === 'ArrowUp') { sel = Math.max(0, sel - 1); renderResults(); event.preventDefault(); }
  else if (event.key === 'Enter') { void openResult(results[sel]).catch(() => {}); event.preventDefault(); }
  else if (event.key === 'Escape') { q.value = ''; clearBtn.hidden = true; render(); }
});
clearBtn.addEventListener('click', event => { event.preventDefault(); q.value = ''; clearBtn.hidden = true; render(); q.focus(); });

// ---- inline editors --------------------------------------------------------------------

function focusEditor(kept = null) {
  const input = list.querySelector('input[data-edit]');
  if (!input) return;
  input.focus();
  if (kept?.kind === input.dataset.edit) { input.value = kept.value; input.setSelectionRange(kept.start, kept.end); } else input.select();
  input.addEventListener('keydown', async event => {
    if (event.key === 'Escape') { editing = null; render(); return; }
    if (event.key !== 'Enter') return;
    const title = input.value.trim();
    if (!title && editing?.kind !== 'next') { editing = null; render(); return; }
    const was = editing;
    editing = null;
    try {
      if (was?.kind === 'new') {
        // Saved only: an empty project has no tabs to show, so no blank tab opens for it.
        // Made while on a website in no project: the project starts with this tab (BLD-78).
        const made = await send('atlas.projects.create', { title, open: false, withTab: Boolean(hereSite()) && !hereId() });
        expanded[made.id] = true; saveExpanded();
      } else if (was?.kind === 'rename') {
        await send('atlas.projects.update', { id: was.id, title });
      } else if (was?.kind === 'next') {
        await send('atlas.projects.update', { id: was.id, next: title });
      }
    } catch { /* footer shows it */ }
    soon(0);
  });
  // A redraw that replaces the box is not the person leaving it; only a real blur ends the edit.
  input.addEventListener('blur', () => setTimeout(() => { if (input.isConnected && editing && document.activeElement !== input) { editing = null; render(); } }, 0));
}

// ---- menu ------------------------------------------------------------------------------

function closeMenu() {
  document.querySelector('.menu')?.remove();
  if (menuFor) { menuFor = null; list.querySelectorAll('.more[aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false')); }
}

function openMenu(id, anchor) {
  closeMenu();
  const p = state.model.projects[id];
  if (!p) return;
  menuFor = id;
  anchor.setAttribute('aria-expanded', 'true');
  const open = Boolean(openOf(id));
  const restore = [['follow', 'Same as all projects'], ['always', 'Always bring this back'], ['never', 'Never bring this back']];
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `<button class="mi" role="menuitem" data-m="newpage">New Page in this project</button>
    ${canAddHere(p) ? '<button class="mi" role="menuitem" data-m="addtab">Add this tab</button>' : ''}
    <button class="mi" role="menuitem" data-m="next">Where I left off…</button>
    <hr><button class="mi" role="menuitem" data-m="rename">Rename</button>
    <div class="mh">Color</div>
    <div class="swatches" role="group" aria-label="Color">${COLORS.map(c => `<button role="menuitemradio" aria-checked="${c === p.color}" data-m="color" data-color="${c}" style="--pc:${color(c)}" aria-label="${c}" title="${c}"></button>`).join('')}</div>
    <hr><div class="mh">When Chrome opens again</div>
    ${restore.map(([v, label]) => `<button class="mi" role="menuitemradio" aria-checked="${p.restore === v}" data-m="restore" data-v="${v}">${label}</button>`).join('')}
    <hr>
    ${open ? '<button class="mi" role="menuitem" data-m="close" title="Its tabs close and stay saved in the sidebar">Close project</button>' : '<button class="mi" role="menuitem" data-m="open">Open project</button>'}
    <button class="mi danger" role="menuitem" data-m="remove">Remove from Atlas…</button>`;
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const h = menu.offsetHeight;
  const top = r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4;
  menu.style.top = `${top}px`;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.querySelector('button')?.focus();
  menu.addEventListener('keydown', event => {
    const items = [...menu.querySelectorAll('button')];
    const at = items.indexOf(document.activeElement);
    if (event.key === 'Escape') { closeMenu(); anchor.focus(); }
    else if (event.key === 'ArrowDown') { items[(at + 1) % items.length].focus(); event.preventDefault(); }
    else if (event.key === 'ArrowUp') { items[(at - 1 + items.length) % items.length].focus(); event.preventDefault(); }
  });
  menu.addEventListener('click', async event => {
    const b = event.target.closest('button[data-m]');
    if (!b) return;
    const m = b.dataset.m;
    // Remove asks first, in the menu itself: what happens to the tabs, then Remove or Cancel.
    if (m === 'remove') {
      const ask = document.createElement('div');
      ask.className = 'confirm';
      ask.innerHTML = `<p>${open ? 'Its tabs stay open, out of the group.' : 'Its saved tabs are forgotten.'} Its Pages stay in Atlas.</p>
        <div class="cbtns"><button type="button" class="cbtn" data-m="cancel">Cancel</button><button type="button" class="cbtn danger" data-m="really">Remove</button></div>`;
      b.replaceWith(ask);
      ask.querySelector('[data-m="really"]').focus();
      return;
    }
    // Closing asks one optional thing: what comes next. Enter or Close closes it either way.
    if (m === 'close') {
      const ask = document.createElement('div');
      ask.className = 'confirm';
      ask.innerHTML = `<input class="mfield" type="text" maxlength="200" value="${esc(p.next || '')}" placeholder="What's next? (optional)" aria-label="What's next? (optional)">
        <div class="cbtns"><button type="button" class="cbtn" data-m="cancel">Cancel</button><button type="button" class="cbtn" data-m="closenow">Close project</button></div>`;
      b.replaceWith(ask);
      const box = ask.querySelector('input');
      box.focus();
      box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ask.querySelector('[data-m="closenow"]').click(); } });
      return;
    }
    if (m === 'cancel') { closeMenu(); anchor.focus(); return; }
    const nextText = menu.querySelector('.mfield')?.value.trim();
    closeMenu();
    try {
      if (m === 'rename') { editing = { kind: 'rename', id }; render(); return; }
      if (m === 'newpage') { expanded[id] = true; saveExpanded(); await send('atlas.projects.newPage', { id, inPlace: true }); }
      if (m === 'addtab') { expanded[id] = true; saveExpanded(); await send('atlas.projects.addTab', { id }); }
      if (m === 'color') await send('atlas.projects.update', { id, color: b.dataset.color });
      if (m === 'restore') await send('atlas.projects.setRestore', { id, restore: b.dataset.v });
      if (m === 'next') { editing = { kind: 'next', id }; expanded[id] = true; saveExpanded(); render(); return; }
      if (m === 'closenow') {
        if (nextText !== (p.next || '')) await send('atlas.projects.update', { id, next: nextText });
        await send('atlas.projects.close', { id });
      }
      if (m === 'open') await send('atlas.projects.open', { id });
      if (m === 'really') await send('atlas.projects.remove', { id });
    } catch { /* footer shows it */ }
    soon(0);
  });
}

document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.menu') && !event.target.closest('[data-act="menu"], #remind')) closeMenu();
});

// ---- clicks ----------------------------------------------------------------------------

async function remindTab(tabId, anchor) {
  const owner = projects().find(p => (openOf(p.id)?.tabs || []).some(t => t.id === tabId));
  const t = (owner ? openOf(owner.id).tabs : state?.loose || []).find(x => x.id === tabId);
  if (!t || !remindable(t.url)) return;
  await reminders.openMenu({ url: t.url, title: tabTitle(t), tabId: t.id, projectId: owner?.id, canClose: true }, anchor);
}
let makingPage = false;
async function act(el, event) {
  const a = el.dataset.act;
  const id = el.dataset.id || el.closest('[data-proj]')?.dataset.proj;
  if (a.startsWith('rem') && a !== 'remind' && await reminders.act(a, el, event)) return;
  switch (a) {
    case 'remind': event.stopPropagation(); await remindTab(Number(el.dataset.tab), el); return;
    case 'next': editing = { kind: 'next', id }; expanded[id] = true; saveExpanded(); render(); return;
    case 'nextdone': event.stopPropagation(); await send('atlas.projects.update', { id, next: '' }); soon(0); return;
    case 'toggle': {
      const open = openOf(id);
      const exp = isExpanded(id);
      // A click on a closed project's name opens it, with its saved tabs; on an open one, or on an
      // empty one (nothing to open but a blank tab), it folds the row in or out.
      const saved = state.model.projects[id]?.tabs?.length;
      if (!open && saved) { expanded[id] = true; saveExpanded(); render(); await send('atlas.projects.open', { id }); return; }
      expanded[id] = !exp; saveExpanded(); render(); return;
    }
    case 'chev': { event.stopPropagation(); expanded[id] = !isExpanded(id); saveExpanded(); render(); return; }
    case 'menu': { event.stopPropagation(); if (menuFor === id) closeMenu(); else openMenu(id, el); return; }
    case 'tab': await send('atlas.projects.activateTab', { tabId: Number(el.dataset.tab) }); return;
    case 'closetab': event.stopPropagation(); await send('atlas.projects.closeTab', { tabId: Number(el.dataset.tab) }); return;
    case 'openproj': await send('atlas.projects.open', { id }); return;
    case 'ltab': await chrome.tabs.update(Number(el.dataset.tab), { active: true }); return;
    // Chrome's own new tab, at the end of this window's tab strip, as Chrome's + button opens it.
    case 'newtab': { const win = (await chrome.tabs.getCurrent().catch(() => null))?.windowId; await chrome.tabs.create(Number.isInteger(win) ? { windowId: win } : {}); return; }
    case 'pin': case 'unpin': event.stopPropagation(); await chrome.tabs.update(Number(el.dataset.tab), { pinned: a === 'pin' }); return;
    case 'lclose': event.stopPropagation(); await chrome.tabs.remove(Number(el.dataset.tab)); return;
    // Pages open in the note panel beside the site (content.js), not in a new tab.
    case 'page': await send('atlas.projects.openPage', { id, pageId: el.dataset.page, inPlace: true }); return;
    // A Page in no project, made the way Import makes one, opens in the note panel like any other.
    // A double click makes one Page, and a failure says so in the footer.
    case 'newloose': {
      if (makingPage) return;
      makingPage = true;
      try {
        const { createPage } = await import('../pages/pages-store.js');
        const { doc } = await createPage(chrome.runtime, chrome.storage.local, 'blank');
        await send('atlas.sidebar.set', { note: doc.id });
      } catch (e) {
        error = e?.message || 'Atlas could not make a Page.';
        renderFoot();
      } finally {
        makingPage = false;
      }
      return;
    }
    case 'lpage': await send('atlas.sidebar.set', { note: el.dataset.page }); return;
    case 'morenotes': expanded[NOTES_KEY] = expanded[NOTES_KEY] !== true; saveExpanded(); render(); return;
    case 'new': editing = { kind: 'new' }; render(); return;
    case 'result': await openResult(results[Number(el.dataset.n)]); return;
    case 'recall': await openRecall(el.dataset.page, el.dataset.block); return;
    // Opening by hand keeps the list wide for this note too, so a window that would tuck it again
    // (a note open at laptop width) still shows the list; the site moves over for both.
    case 'unfold': window.parent.postMessage({ atlasKeepWide: true }, '*'); if (sidebar.folded) await send('atlas.sidebar.set', { folded: false }); return;
    case 'searchfold': await act(strip.querySelector('[data-act="unfold"]'), event); setTimeout(() => q.focus(), 120); return;
    case 'hide': hideSidebar(); return;
    case 'importnotes': event.preventDefault(); await chrome.tabs.create({ url: chrome.runtime.getURL('pages/import.html') }); return;
    case 'settings': await chrome.tabs.create({ url: chrome.runtime.getURL('projects/settings.html') }); return;
    // The folded strip is too narrow to type in, so "+" adds a project at once and stays folded;
    // it can be renamed from its menu once the sidebar is open.
    case 'newfold': await send('atlas.projects.create', { title: freshName(), open: false, withTab: Boolean(hereSite()) && !hereId() }); soon(0); return;
    default:
  }
}

document.addEventListener('click', event => {
  const el = event.target.closest('[data-act]');
  if (!el || el.closest('.menu')) return;
  void act(el, event).catch(() => {});
});
document.addEventListener('keydown', event => {
  // A button inside a row (Pin, close, the project's menu) does its own thing on Enter, not the row's.
  const el = event.target.closest?.('button') ? null : event.target.closest?.('[data-act][role="button"]');
  if (el && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); void act(el, event).catch(() => {}); return; }
  // Alt+Up / Alt+Down moves a focused project row: the keyboard way to reorder.
  const row = event.target.closest?.('.prow');
  if (row && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    const from = state.model.order.indexOf(row.dataset.id);
    const to = from + (event.key === 'ArrowUp' ? -1 : 1);
    if (from < 0 || to < 0 || to >= state.model.order.length) return;
    void moveProject(row.dataset.id, to, true);
  }
});
// Folds the list back to its strip, and the site gets the room back.
$('#fold').addEventListener('click', () => {
  window.parent.postMessage({ atlasKeepWide: false }, '*');
  void send('atlas.sidebar.set', { folded: true }).catch(() => {});
});
$('#hide').addEventListener('click', hideSidebar);
$('#hide').title = HIDE_TIP;
// Remind me, at the bottom, is about the site in front.
$('#remind').addEventListener('click', event => {
  event.stopPropagation();
  if (document.querySelector('.remmenu')) { closeMenu(); return; }
  const tab = state?.here?.tabId;
  if (hereSite() && Number.isInteger(tab)) void remindTab(tab, event.currentTarget).catch(() => {});
});
$('#settings').addEventListener('click', () => void chrome.tabs.create({ url: chrome.runtime.getURL('projects/settings.html') }));

// ---- drag to reorder -------------------------------------------------------------------

const DRAG_TYPE = 'application/x-atlas-project';
let dragId = null;
let dropIndex = -1;
// While a project is dragged, its row leaves the list and a dashed slot shows where it will
// land; the pointer carries a lifted card with a grip (design round 4, "Reorder" frame).
const slot = document.createElement('div');
slot.className = 'slot';
slot.setAttribute('aria-hidden', 'true');

async function moveProject(id, toIndex, refocus = false) {
  // Show the new order at once, then let the service confirm it.
  const order = state.model.order.filter(x => x !== id);
  order.splice(toIndex, 0, id);
  state.model.order = order;
  render();
  if (refocus) list.querySelector(`.prow[data-id="${id}"]`)?.focus();
  try { await send('atlas.projects.move', { id, toIndex }); } catch { /* footer */ }
  soon(0);
}

function liftedCard(row) {
  const card = document.createElement('div');
  card.className = 'lifted';
  card.style.setProperty('--pc', row.closest('section.proj')?.style.getPropertyValue('--pc') || 'var(--c-grey)');
  const name = row.querySelector('.pname')?.textContent || '';
  const count = row.querySelector('.count')?.textContent || '';
  card.innerHTML = `${svg('grip', 'i grip')}<span class="dot"></span><span class="pname">${esc(name)}</span><span class="count">${esc(count)}</span>`;
  card.style.width = `${row.getBoundingClientRect().width}px`;
  document.body.append(card);
  return card;
}

list.addEventListener('dragstart', event => {
  const row = event.target.closest('.prow');
  if (!row) return;
  dragId = row.dataset.id;
  closeMenu();
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', nameOf(state.model.projects[dragId]));
  event.dataTransfer.setData(DRAG_TYPE, dragId);
  const card = liftedCard(row);
  try { event.dataTransfer.setDragImage(card, 22, card.offsetHeight / 2); } catch { /* default image */ }
  const section = row.closest('section.proj');
  // The slot takes the dragged project's color, as in the round 4 Reorder frame.
  slot.style.setProperty('--pc', section?.style.getPropertyValue('--pc') || 'var(--link)');
  // Chrome snapshots the drag image after this handler returns, so swap the row for the slot then.
  requestAnimationFrame(() => {
    card.remove();
    if (!dragId) return;
    // A dragover may already have placed the slot; only start it at the row's own place if not.
    if (!slot.isConnected) { section.before(slot); dropIndex = state.model.order.indexOf(dragId); }
    section.classList.add('dragging');
  });
});
list.addEventListener('dragover', event => {
  if (!dragId || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const sections = [...list.querySelectorAll('section.proj')].filter(s => s.dataset.proj !== dragId);
  let index = sections.length;
  for (let i = 0; i < sections.length; i++) {
    const r = sections[i].querySelector('.prow')?.getBoundingClientRect() || sections[i].getBoundingClientRect();
    if (event.clientY < r.top + r.height / 2) { index = i; break; }
  }
  if (index === dropIndex && slot.isConnected) return;
  dropIndex = index;
  if (sections[index]) sections[index].before(slot);
  else if (sections.length) sections.at(-1).after(slot);
});
list.addEventListener('drop', event => {
  if (!dragId || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
  event.preventDefault();
  const from = state.model.order.indexOf(dragId);
  const to = dropIndex;
  const id = dragId;
  endDrag();
  if (from >= 0 && to >= 0 && to !== from) void moveProject(id, to);
});
function endDrag() {
  dragId = null; dropIndex = -1; slot.remove();
  document.querySelectorAll('.lifted').forEach(c => c.remove());
  list.querySelectorAll('.dragging').forEach(r => r.classList.remove('dragging'));
  if (renderAfterDrag) { renderAfterDrag = false; render(); }
}
list.addEventListener('dragend', endDrag);

// An open tab dragged onto a project joins it (BLD-85). The project under the pointer is outlined.
const TAB_TYPE = 'application/x-atlas-tab';
let dropProj = null;
function markDrop(section) {
  if (dropProj === section) return;
  dropProj?.classList.remove('drop');
  dropProj = section;
  dropProj?.classList.add('drop');
}
list.addEventListener('dragstart', event => {
  const row = event.target.closest?.('.trow.loose, .tile');
  if (!row) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(TAB_TYPE, row.dataset.tab);
  event.dataTransfer.setData('text/plain', row.title);
});
list.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes(TAB_TYPE)) return;
  const section = event.target.closest?.('section.proj');
  markDrop(section);
  if (!section) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
});
list.addEventListener('dragleave', event => { if (!list.contains(event.relatedTarget)) markDrop(null); });
list.addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes(TAB_TYPE)) return;
  const section = event.target.closest?.('section.proj');
  markDrop(null);
  if (!section) return;
  event.preventDefault();
  const id = section.dataset.proj;
  const tabId = Number(event.dataTransfer.getData(TAB_TYPE));
  expanded[id] = true; saveExpanded();
  void send('atlas.projects.addTab', { id, tabId }).catch(() => {}).finally(() => soon(0));
});
list.addEventListener('dragend', () => markDrop(null));

// ---- live updates ----------------------------------------------------------------------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SIDEBAR_KEY]) {
    const next = normalizeSidebar(changes[SIDEBAR_KEY].newValue);
    const foldChanged = next.folded !== sidebar.folded;
    const noteChanged = next.note !== sidebar.note;
    sidebar = next;
    if (foldChanged) render();
    if (noteChanged) { renderRecall(); renderStrip(); }
  }
  pagesChanged(changes);
  if (changes[STORAGE_KEY] || changes[PREFS_KEY] || changes[REMINDERS_KEY] || Object.keys(changes).some(key => key.startsWith('atlas.page.'))) soon();
});
for (const ev of [chrome.tabs.onActivated, chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onMoved,
  chrome.tabs.onAttached, chrome.tabs.onDetached, chrome.tabGroups?.onUpdated, chrome.tabGroups?.onRemoved, chrome.tabGroups?.onCreated]) {
  ev?.addListener(() => soon());
}
chrome.tabs.onUpdated.addListener((tabId, change) => { if ('title' in change || 'url' in change || 'groupId' in change || 'pinned' in change) soon(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && dirty) refresh(); });
setInterval(() => { if (document.visibilityState === 'visible' && !q.value) renderFoot(); }, 30000);

const scanNotesFolder = () => void Folder.scanSavedFolder(chrome.storage.local).catch(() => {});
scanNotesFolder();
window.addEventListener('focus', scanNotesFolder);

refresh();
