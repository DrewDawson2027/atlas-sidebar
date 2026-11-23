// Lane B (engineering/LANES.md). The rail model: one ordered list of items saved in
// chrome.storage.local under STORAGE_KEY. Pure functions only: every operation takes a
// model and returns a new one, so the rail page, the service worker and node --test share
// the same rules. Section headers live in the list; the items after a header belong to it
// until the next header, so reordering sections and items is one operation on one list.

export const STORAGE_KEY = 'atlas.rail';
export const SCHEMA_VERSION = 1;
export const LEGACY_STORAGE_KEY = 'atlas.layoutPlayground.v1';

export const ITEM_KINDS = Object.freeze(['site', 'page', 'group', 'chat', 'folder', 'section', 'tool']);
export const ACTIVATION_MODES = Object.freeze(['current-tab', 'new-tab', 'switch-or-open']);
export const MODES = Object.freeze(['rail', 'wide', 'hidden']);
export const SIDES = Object.freeze(['left', 'right']);
export const GROUP_COLORS = Object.freeze(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
export const MAX_ITEMS = 200;
export const MAX_CHILDREN = 50;
export const MAX_TITLE = 64;

// Every section the rail knows. `tool` is the single tool item a tool-only section carries.
// Defaults match reference screens 02 and 16: favorites, groups, then Tabs, Pages, Chats and Saved.
export const SECTIONS = Object.freeze([
  { id: 'favorites', title: 'Favorites', hidden: false },
  { id: 'tab-groups', title: 'Tab groups', hidden: false },
  { id: 'tab-list', title: 'Tabs', hidden: false, tool: 'tab-list' },
  { id: 'pages', title: 'Pages', hidden: false, tool: 'pages' },
  { id: 'chats', title: 'Chats', hidden: false, tool: 'chats' },
  { id: 'saved', title: 'Saved', hidden: false, tool: 'saved' },
  { id: 'home', title: 'Home', hidden: true, tool: 'home' },
  { id: 'restore-tabs', title: 'Restore tabs', hidden: true, tool: 'restore-tabs' },
  { id: 'routines', title: 'Routines', hidden: false, tool: 'routines' },
  { id: 'passwords', title: 'Passwords', hidden: true, tool: 'passwords' }
].map(Object.freeze));
export const SECTION_IDS = Object.freeze(SECTIONS.map(section => section.id));
export const TOOL_IDS = Object.freeze(SECTIONS.filter(section => section.tool).map(section => section.tool));
const SECTION_BY_ID = new Map(SECTIONS.map(section => [section.id, section]));

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const CONTROL = /[\u0000-\u001f\u007f]/g;

export function cleanTitle(value, fallback = '') {
  const text = typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '';
  return (text || fallback).slice(0, MAX_TITLE);
}

// http(s) only, no credentials, returned in the exact canonical form the background
// navigation handler requires (new URL(raw).href === raw).
export function canonicalUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return null;
  return url.href;
}

// Atlas pages are extension or atlas:// documents, so they get their own looser check.
function pageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (['http:', 'https:'].includes(url.protocol)) return canonicalUrl(value);
  if (url.protocol === 'atlas:') return url.href;
  // Only this extension's own pages: another extension's page is not an Atlas page.
  return url.protocol === 'chrome-extension:' && (!ownExtensionId || url.hostname === ownExtensionId) ? url.href : null;
}

// The rail page passes its runtime id once; the pure tests leave it unset.
let ownExtensionId = '';
export function setOwnExtensionId(id) { ownExtensionId = typeof id === 'string' ? id : ''; }

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

let counter = 0;
export function defaultMakeId(prefix = 'item') {
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) || `${Date.now().toString(36)}${(counter++).toString(36)}`;
  return `${prefix}-${random}`;
}

function sectionItem(id, hidden) {
  const spec = SECTION_BY_ID.get(id);
  return { id: `section-${id}`, kind: 'section', section: id, title: spec.title, hidden: hidden ?? spec.hidden };
}

function toolItem(tool) {
  const spec = SECTIONS.find(section => section.tool === tool);
  return { id: `tool-${tool}`, kind: 'tool', tool, title: spec.title };
}

export function createDefaultModel() {
  const items = [];
  for (const spec of SECTIONS) {
    items.push(sectionItem(spec.id));
    if (spec.tool) items.push(toolItem(spec.tool));
  }
  return { schema: SCHEMA_VERSION, items, prefs: defaultPrefs(), migrations: { ...CURRENT_MIGRATIONS } };
}

// One-time layout migrations, recorded in the stored model so each runs once. `tabsAbovePages`:
// the first layouts had Tabs hidden at the very end of the list; Tabs now belongs above Pages and shown.
const CURRENT_MIGRATIONS = Object.freeze({ tabsAbovePages: true });

function normalizeMigrations(value) {
  return isObject(value) && value.tabsAbovePages === true ? { ...CURRENT_MIGRATIONS } : {};
}

export function defaultPrefs() {
  return { mode: 'rail', activationMode: 'switch-or-open', side: 'left', autoHideFullscreen: false };
}

function normalizePrefs(value) {
  const source = isObject(value) ? value : {};
  return {
    mode: MODES.includes(source.mode) ? source.mode : 'rail',
    activationMode: ACTIVATION_MODES.includes(source.activationMode) ? source.activationMode : 'switch-or-open',
    side: SIDES.includes(source.side) ? source.side : 'left',
    autoHideFullscreen: source.autoHideFullscreen === true
  };
}

// What the rail asks the native host for. A pane or popover needs the room beside the
// icon column; the wide sidebar always has it. A full-screen page hides the rail only for
// as long as it stays full screen, and only when Settings asks for that (reference 20).
export function hostState({ mode = 'rail', open = false, fullscreen = false, autoHideFullscreen = false } = {}) {
  if (mode === 'hidden' || (fullscreen && autoHideFullscreen)) return 'hidden';
  return mode === 'wide' || open ? 'expanded' : 'collapsed';
}

// The widths the native host accepts (atlas_rail_registry.h: kMinRailWidth 52, kMaxRailWidth 364).
// The expanded column is 236 until asked, and the wide sidebar is the reference's 240 px (reference 19).
// A pane is the reference's 320 px panel (ref.css .panel, screen 16) beside the 52 px icon column. That is
// 372 px, 8 over what the native host accepts, so the host is asked for the most it takes (364) and the
// pane reads 312 px wide until kMaxRailWidth is raised to 372 (a native change, not made here).
export const MIN_HOST_WIDTH = 52;
export const MAX_HOST_WIDTH = 364;
export const WIDE_HOST_WIDTH = 240;
export const PANE_WIDTH = 320;
export const PANE_HOST_WIDTH = Math.min(MAX_HOST_WIDTH, MIN_HOST_WIDTH + PANE_WIDTH);
// atlas_extension_rail_host.h kExpandedWidth: the column a build without setWidth always has, and the
// one a pane steps down to. kMinimumContentWidth: the host collapses to the 52 px rail when the window
// is narrower than the column plus this much page (GetLayoutWidth).
export const EXPANDED_HOST_WIDTH = 236;
export const MIN_PAGE_WIDTH = 200;

// What the rail asks the host for. A popover floats over the page (an overlay, no reflow, 0 clears
// it); a pane takes room beside the icon column (reference 16 pushes the page); the wide sidebar is
// always expanded at its own width. A popover opened over a pane or the sidebar needs no overlay.
// Older builds lack setOverlayWidth / setWidth (canOverlay / canResize false): a popover then opens the
// 236 px expanded host as before, and a pane keeps that column. A pane asks for its full column only
// when the window (availableWidth) holds it plus MIN_PAGE_WIDTH; otherwise the host would collapse.
export function hostLayout({ mode = 'rail', pane = false, popoverWidth = 0, fullscreen = false, autoHideFullscreen = false,
  canOverlay = true, canResize = true, availableWidth = Infinity } = {}) {
  const state = hostState({ mode, open: pane || (popoverWidth > 0 && !canOverlay), fullscreen, autoHideFullscreen });
  if (state === 'hidden') return { state, width: null, overlay: 0 };
  if (mode === 'wide') return { state, width: canResize ? WIDE_HOST_WIDTH : null, overlay: 0 };
  if (pane) {
    const fits = availableWidth >= PANE_HOST_WIDTH + MIN_PAGE_WIDTH;
    return { state, width: canResize ? (fits ? PANE_HOST_WIDTH : EXPANDED_HOST_WIDTH) : null, overlay: 0 };
  }
  const overlay = canOverlay && popoverWidth > 0 ? Math.min(MAX_HOST_WIDTH, Math.max(MIN_HOST_WIDTH, Math.ceil(popoverWidth))) : 0;
  return { state, width: null, overlay };
}

// The order rule for reads of the legacy per-site flag (B16, B17). Reads go out one at a
// time: `sync()` sends its read only once the answer before it has been handed to `apply`,
// so answers are applied in the order the background read the flag. (Reads sent at once
// could be read by the background out of order, since it checks each sender before it
// reads, and an older flag applied last would look like a shortcut flip.) A sync asked for
// while another is still waiting to go out shares that one, so a burst of tab events sends
// one read. A read that fails answers null and applies nothing. `fresh(seq)` is the stale
// check: an answer no newer than one already handled is dropped. The caller's own write goes
// through `write(send)`: it marks before `send()` and moves the watermark once it answers,
// which drops every read sent before the write went out; a read sent while the write was on
// its way still counts. (`mark()` and `wrote(mark)` are that pair, for tests.)
export function createLegacySync({ read, apply }) {
  let sent = 0;
  let seen = 0;
  let queue = Promise.resolve();
  let waiting = null;
  function fresh(seq) {
    if (seq <= seen) return false;
    seen = seq;
    return true;
  }
  function sync() {
    if (waiting) return waiting;
    const next = queue.then(async () => {
      waiting = null;
      const seq = ++sent;
      const response = await new Promise(resolve => resolve(read())).catch(() => null);
      if (response && fresh(seq)) await apply(response);
    });
    waiting = next;
    queue = next.catch(() => {});
    return next;
  }
  function mark() { return sent; }
  function wrote(at = sent) { seen = Math.max(seen, at); }
  async function write(send) {
    const at = mark();
    const result = await send();
    wrote(at);
    return result;
  }
  return { sync, mark, wrote, write, fresh };
}

// The sections the Settings page switches together (reference 20).
export const SETTINGS_SWITCHES = Object.freeze([
  Object.freeze({ id: 'favorites', label: 'Show favorites', sections: Object.freeze(['favorites']) }),
  Object.freeze({ id: 'groups', label: 'Show groups', sections: Object.freeze(['tab-groups']) }),
  Object.freeze({ id: 'tools', label: 'Show Pages, Chats, Saved', sections: Object.freeze(['pages', 'chats', 'saved']) })
]);

// A switch reads as on while any of its sections shows, and turning it on or off sets
// every one of them.
export function switchShown(model, entry) {
  const hidden = new Map(sections(model).map(section => [section.section, section.hidden]));
  return entry.sections.some(id => hidden.get(id) === false);
}
export function setSwitch(model, entry, shown) {
  return entry.sections.reduce((next, id) => setSectionHidden(next, id, !shown), model);
}

// B13. The sidebar preset Settings > Sidebar edits (reference 20). It is a view over the
// fields that already hold each choice, prefs.mode, prefs.side, prefs.autoHideFullscreen
// and the section headers the three Show switches set, so every fact keeps one stored home
// and the rail, the import file and older builds read the same data.
const PRESET_SWITCHES = Object.freeze({ showFavorites: 'favorites', showGroups: 'groups', showPlaces: 'tools' });
export const PRESET_FIELDS = Object.freeze(['mode', 'position', 'showFavorites', 'showGroups', 'showPlaces', 'autoHideFullscreen']);

export function sidebarPreset(model) {
  const prefs = normalizePrefs(model?.prefs);
  const shown = id => switchShown(model, SETTINGS_SWITCHES.find(entry => entry.id === id));
  return {
    mode: prefs.mode,
    position: prefs.side,
    showFavorites: shown(PRESET_SWITCHES.showFavorites),
    showGroups: shown(PRESET_SWITCHES.showGroups),
    showPlaces: shown(PRESET_SWITCHES.showPlaces),
    autoHideFullscreen: prefs.autoHideFullscreen
  };
}

// Applies part of a preset. An unknown field or a wrong value is refused, not dropped.
export function setSidebarPreset(model, patch) {
  if (!isObject(patch)) throw new RailModelError('A sidebar preset is an object.');
  for (const [key, value] of Object.entries(patch)) {
    if (!PRESET_FIELDS.includes(key)) throw new RailModelError(`Unknown sidebar setting: ${key}.`);
    const ok = key === 'mode' ? MODES.includes(value) : key === 'position' ? SIDES.includes(value) : typeof value === 'boolean';
    if (!ok) throw new RailModelError(`That value can't be used for ${key}.`);
  }
  const prefs = {};
  if ('mode' in patch) prefs.mode = patch.mode;
  if ('position' in patch) prefs.side = patch.position;
  if ('autoHideFullscreen' in patch) prefs.autoHideFullscreen = patch.autoHideFullscreen;
  let next = setPrefs(model, prefs);
  for (const [key, id] of Object.entries(PRESET_SWITCHES)) {
    if (key in patch) next = setSwitch(next, SETTINGS_SWITCHES.find(entry => entry.id === id), patch[key]);
  }
  return next;
}

// One item, or null when it cannot be kept. `used` collects ids across the whole tree.
function normalizeItem(value, used, depth = 0) {
  if (!isObject(value) || !ITEM_KINDS.includes(value.kind)) return null;
  const kind = value.kind;
  let id = typeof value.id === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value.id) ? value.id : null;
  if (kind === 'section') {
    if (depth > 0 || !SECTION_BY_ID.has(value.section)) return null;
    const item = sectionItem(value.section, typeof value.hidden === 'boolean' ? value.hidden : undefined);
    item.title = cleanTitle(value.title === 'Tab list' ? '' : value.title, item.title);
    return used.has(item.id) ? null : (used.add(item.id), item);
  }
  if (kind === 'tool') {
    if (depth > 0 || !TOOL_IDS.includes(value.tool)) return null;
    const item = toolItem(value.tool);
    item.title = cleanTitle(value.title === 'Tab list' ? '' : value.title, item.title);
    return used.has(item.id) ? null : (used.add(item.id), item);
  }
  if (!id || used.has(id)) {
    let n = 1;
    do { id = `${kind}-${n++}`; } while (used.has(id));
  }
  let item = null;
  if (kind === 'site') {
    const url = canonicalUrl(value.url);
    if (!url) return null;
    item = { id, kind, title: cleanTitle(value.title, hostOf(url) || 'Site'), url };
    if (typeof value.icon === 'string' && value.icon.length <= 2048) item.icon = value.icon;
    if (ACTIVATION_MODES.includes(value.activationMode)) item.activationMode = value.activationMode;
  } else if (kind === 'page') {
    const url = pageUrl(value.url);
    if (!url) return null;
    item = { id, kind, title: cleanTitle(value.title, 'Page'), url };
    if (typeof value.emoji === 'string' && value.emoji.length <= 8) item.emoji = value.emoji;
  } else if (kind === 'chat') {
    if (typeof value.chatId !== 'string' || !value.chatId || value.chatId.length > 128) return null;
    item = { id, kind, title: cleanTitle(value.title, 'Chat'), chatId: value.chatId };
  } else if (kind === 'group' || kind === 'folder') {
    if (depth > 0) return null;
    item = { id, kind, title: cleanTitle(value.title, kind === 'group' ? 'Group' : 'Folder'), children: [] };
    if (typeof value.emoji === 'string' && value.emoji.length <= 8) item.emoji = value.emoji;
    if (kind === 'group') item.color = GROUP_COLORS.includes(value.color) ? value.color : 'grey';
    // A group may name the page item that collects its research ("Thesis Hub page").
    if (kind === 'group' && typeof value.pageId === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value.pageId)) item.pageId = value.pageId;
    if (value.collapsed === true) item.collapsed = true;
    used.add(id);
    for (const child of Array.isArray(value.children) ? value.children : []) {
      if (item.children.length >= MAX_CHILDREN) break;
      // Groups hold sites only (they open as tabs). Folders hold sites, pages and chats.
      if (kind === 'group' && child?.kind !== 'site') continue;
      const normalized = normalizeItem(child, used, depth + 1);
      if (normalized) item.children.push(normalized);
    }
    return item;
  }
  used.add(id);
  return item;
}

// Always returns a valid model. Unknown or damaged entries are dropped; every known
// section header exists exactly once (missing ones are appended, hidden by default
// state) and every tool sits in the list once.
export function normalizeModel(value) {
  if (!isObject(value) || value.schema !== SCHEMA_VERSION || !Array.isArray(value.items)) return createDefaultModel();
  const used = new Set();
  const items = [];
  let count = 0;
  for (const entry of value.items) {
    if (count >= MAX_ITEMS) break;
    const item = normalizeItem(entry, used);
    if (!item) continue;
    // Children count toward the cap too, so a big group is trimmed to what still fits.
    if (item.children && count + 1 + item.children.length > MAX_ITEMS) item.children.length = MAX_ITEMS - count - 1;
    items.push(item);
    count += 1 + (item.children?.length || 0);
  }
  // A list that does not start with a header would leave items without a section.
  if (items.length && items[0].kind !== 'section') {
    const favorites = items.findIndex(item => item.id === 'section-favorites');
    const header = favorites >= 0 ? items.splice(favorites, 1)[0] : (used.add('section-favorites'), sectionItem('favorites'));
    items.unshift(header);
  }
  for (const spec of SECTIONS) {
    if (!used.has(`section-${spec.id}`)) items.push(sectionItem(spec.id));
    if (spec.tool && !used.has(`tool-${spec.tool}`)) {
      const at = items.findIndex(item => item.id === `section-${spec.id}`);
      items.splice(at + 1, 0, toolItem(spec.tool));
    }
  }
  return { schema: SCHEMA_VERSION, items, prefs: normalizePrefs(value.prefs), migrations: normalizeMigrations(value.migrations) };
}

// One-time: a profile saved while Tabs was hidden at the end of the list (the first default) gets Tabs
// shown directly above Pages. Any other arrangement is the user's own and is left alone. Either way
// the model is marked so a user who hides or moves Tabs later keeps it that way.
export function migrateTabsAbovePages(model) {
  if (model.migrations?.tabsAbovePages) return model;
  const items = model.items.map(item => ({ ...item }));
  const starts = items.map((item, index) => (item.kind === 'section' ? index : -1)).filter(index => index >= 0);
  const tabs = starts.find(index => items[index].section === 'tab-list');
  if (tabs !== undefined && items[tabs].hidden === true && tabs === starts.at(-1)) {
    const block = items.splice(tabs, items.length - tabs);
    block[0].hidden = false;
    const pages = items.findIndex(item => item.kind === 'section' && item.section === 'pages');
    items.splice(pages >= 0 ? pages : items.length, 0, ...block);
  }
  return { ...model, items, migrations: { ...CURRENT_MIGRATIONS } };
}

// Today's rail lives in the layout playground state as `atlas.navigation-rail` widgets.
// The Home rail comes first, then any per-site or per-page rail, deduplicated by URL.
function legacyRailSettings(layoutState) {
  if (!isObject(layoutState)) return [];
  const documents = [layoutState.home, layoutState.global];
  for (const map of [layoutState.sites, layoutState.pages]) {
    if (isObject(map)) documents.push(...Object.values(map));
  }
  const found = [];
  for (const layout of documents) {
    const widgets = Array.isArray(layout?.widgets) ? layout.widgets : [];
    for (const widget of widgets) {
      if (widget?.type === 'atlas.navigation-rail' && isObject(widget.settings)) found.push(widget.settings);
    }
  }
  return found;
}

// First-run migration. Keeps every favorite the user had (title, address, icon id and
// how it opens), the Saved research toggle, and whether the rail was hidden.
// Layouts was a fixed row, not a user item, so it is not carried.
export function migrateLegacy(layoutState, { makeId = defaultMakeId } = {}) {
  const model = createDefaultModel();
  const all = legacyRailSettings(layoutState);
  if (!all.length) return { model, migrated: false, count: 0 };
  const seen = new Set();
  const sites = [];
  for (const settings of all) {
    for (const pin of Array.isArray(settings.pins) ? settings.pins : []) {
      const url = canonicalUrl(pin?.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const site = { id: makeId('site'), kind: 'site', title: cleanTitle(pin.title, hostOf(url)), url };
      if (typeof pin.icon === 'string' && /^[a-z-]{1,24}$/.test(pin.icon)) site.icon = `atlas-icon:${pin.icon}`;
      if (ACTIVATION_MODES.includes(pin.activationMode)) site.activationMode = pin.activationMode;
      sites.push(site);
    }
  }
  const home = all[0];
  let next = { ...model, items: [...model.items] };
  next.items.splice(1, 0, ...sites);
  if (home.showResearch === false) next = setSectionHidden(next, 'saved', true);
  if (home.hidden === true) next = setPrefs(next, { mode: 'hidden' });
  if (ACTIVATION_MODES.includes(home.activationMode)) next = setPrefs(next, { activationMode: home.activationMode });
  return { model: normalizeModel(next), migrated: true, count: sites.length };
}

// Reads the stored model, or migrates today's rail when none exists yet.
// `records` is the result of chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]).
// `write` is true when the caller should persist the returned model.
export function loadModel(records, options) {
  const stored = records?.[STORAGE_KEY];
  // A rail saved by a newer Atlas is shown as the default and never written over,
  // so going back to an older build does not throw the newer data away.
  if (isObject(stored) && Number.isInteger(stored.schema) && stored.schema > SCHEMA_VERSION) {
    return { model: createDefaultModel(), write: false, migrated: false, readOnly: true };
  }
  if (isObject(stored)) {
    const model = normalizeModel(stored);
    if (model.migrations.tabsAbovePages) return { model, write: false, migrated: false };
    return { model: normalizeModel(migrateTabsAbovePages(model)), write: true, migrated: false };
  }
  const { model, migrated } = migrateLegacy(records?.[LEGACY_STORAGE_KEY], options);
  return { model, write: true, migrated };
}

// ---- reading -----------------------------------------------------------------

export function findItem(model, id) {
  for (const [index, item] of model.items.entries()) {
    if (item.id === id) return { item, index, parent: null };
    for (const [childIndex, child] of (item.children || []).entries()) {
      if (child.id === id) return { item: child, index: childIndex, parent: item };
    }
  }
  return null;
}

export function sectionOf(model, id) {
  let current = null;
  for (const item of model.items) {
    if (item.kind === 'section') current = item.section;
    if (item.id === id || item.children?.some(child => child.id === id)) return current;
  }
  return null;
}

// The list grouped for rendering: [{ section, title, hidden, items }], in list order.
export function sections(model) {
  const out = [];
  for (const item of model.items) {
    if (item.kind === 'section') out.push({ section: item.section, id: item.id, title: item.title, hidden: item.hidden, items: [] });
    else out.at(-1)?.items.push(item);
  }
  return out;
}

export function visibleSections(model) {
  return sections(model).filter(section => !section.hidden);
}

export function hasUrl(model, url) {
  const canonical = canonicalUrl(url);
  return Boolean(canonical) && model.items.some(item => item.url === canonical || item.children?.some(child => child.url === canonical));
}

// ---- writing -----------------------------------------------------------------

function itemCount(model) {
  return model.items.reduce((total, item) => total + 1 + (item.children?.length || 0), 0);
}

function clone(model) {
  return { schema: SCHEMA_VERSION, prefs: { ...model.prefs }, migrations: { ...model.migrations }, items: model.items.map(item => (item.children ? { ...item, children: item.children.map(child => ({ ...child })) } : { ...item })) };
}

// Index just past the last item of a section (where a new item lands by default).
function sectionEnd(items, section) {
  const start = items.findIndex(item => item.kind === 'section' && item.section === section);
  if (start < 0) return -1;
  let end = start + 1;
  while (end < items.length && items[end].kind !== 'section') end++;
  return end;
}

function sectionStart(items, section) {
  return items.findIndex(item => item.kind === 'section' && item.section === section);
}

export class RailModelError extends Error {}

// Adds an item. `to` is { section, index } (index within the section, default end) or
// { parentId, index } to place it inside a group or folder. Returns { model, item }.
export function addItem(model, value, to = { section: 'favorites' }, { makeId = defaultMakeId } = {}) {
  if (!isObject(value) || ['section', 'tool'].includes(value.kind)) throw new RailModelError('Only sites, pages, groups, chats and folders can be added.');
  if (itemCount(model) + 1 + (value.children?.length || 0) > MAX_ITEMS) throw new RailModelError(`The rail holds at most ${MAX_ITEMS} items.`);
  const used = new Set();
  for (const item of model.items) { used.add(item.id); for (const child of item.children || []) used.add(child.id); }
  const draft = { ...value, id: makeId(value.kind) };
  if (draft.children) draft.children = draft.children.map(child => ({ ...child, id: makeId(child.kind) }));
  const item = normalizeItem(draft, used, to.parentId ? 1 : 0);
  if (!item) throw new RailModelError('That item is not valid.');
  if (item.url && hasUrl(model, item.url) && item.kind === 'site' && !to.parentId) throw new RailModelError('That site is already on the rail.');
  const next = clone(model);
  if (to.parentId) {
    const parent = next.items.find(entry => entry.id === to.parentId && entry.children);
    if (!parent) throw new RailModelError('That group no longer exists.');
    if (parent.kind === 'group' && item.kind !== 'site') throw new RailModelError('Groups hold sites only.');
    if (parent.children.length >= MAX_CHILDREN) throw new RailModelError('That group is full.');
    if (parent.children.some(child => child.url && child.url === item.url)) throw new RailModelError('That site is already in the group.');
    const at = clampIndex(to.index, parent.children.length);
    parent.children.splice(at, 0, item);
    return { model: next, item };
  }
  const section = SECTION_BY_ID.has(to.section) ? to.section : 'favorites';
  const start = sectionStart(next.items, section);
  const end = sectionEnd(next.items, section);
  const at = start + 1 + clampIndex(to.index, end - start - 1);
  next.items.splice(at, 0, item);
  return { model: next, item };
}

function clampIndex(index, length) {
  return Number.isInteger(index) ? Math.max(0, Math.min(index, length)) : length;
}

export function removeItem(model, id) {
  const found = findItem(model, id);
  if (!found) return model;
  if (['section', 'tool'].includes(found.item.kind)) throw new RailModelError('Sections and tools are hidden, not removed.');
  const next = clone(model);
  if (found.parent) {
    const parent = next.items.find(item => item.id === found.parent.id);
    parent.children.splice(found.index, 1);
  } else {
    next.items.splice(found.index, 1);
  }
  return next;
}

export function updateItem(model, id, patch) {
  const found = findItem(model, id);
  if (!found || !isObject(patch)) return model;
  const allowed = ['title', 'url', 'icon', 'emoji', 'color', 'pageId', 'collapsed', 'activationMode', 'hidden'];
  const next = clone(model);
  const container = found.parent ? next.items.find(item => item.id === found.parent.id).children : next.items;
  const merged = { ...container[found.index] };
  for (const key of allowed) if (key in patch) merged[key] = patch[key];
  if ('url' in patch && merged.kind === 'site') {
    const canonical = canonicalUrl(merged.url);
    const siblings = found.parent ? found.parent.children : model.items.flatMap(item => [item, ...(item.children || [])]);
    if (canonical && siblings.some(other => other.id !== merged.id && other.url === canonical)) {
      throw new RailModelError(found.parent ? 'That site is already in the group.' : 'That site is already on the rail.');
    }
  }
  if (merged.kind !== 'section') delete merged.hidden;
  const used = new Set();
  const item = normalizeItem(merged, used, found.parent ? 1 : 0);
  if (!item) throw new RailModelError('That change is not valid.');
  item.id = merged.id;
  container[found.index] = item;
  return next;
}

export function renameItem(model, id, title) {
  const clean = cleanTitle(title);
  if (!clean) throw new RailModelError('A name is required.');
  return updateItem(model, id, { title: clean });
}

export function setSectionHidden(model, section, hidden) {
  const next = clone(model);
  const header = next.items.find(item => item.kind === 'section' && item.section === section);
  if (!header) return model;
  header.hidden = Boolean(hidden);
  return next;
}

export function setPrefs(model, patch) {
  const next = clone(model);
  next.prefs = normalizePrefs({ ...next.prefs, ...(isObject(patch) ? patch : {}) });
  return next;
}

// Moves an item. `to` is one of:
//   { section, index }   index within that section's top-level items
//   { parentId, index }  into a group or folder
// Sections move as a block (header plus its items) with moveSection.
export function moveItem(model, id, to) {
  const found = findItem(model, id);
  if (!found || !isObject(to)) return model;
  if (found.item.kind === 'section') return moveSection(model, found.item.section, to.index);
  const item = found.item;
  if (to.parentId && (item.kind === 'tool' || item.children)) throw new RailModelError('Groups, folders and tools stay at the top level.');
  let next = clone(model);
  // Take it out.
  if (found.parent) next.items.find(entry => entry.id === found.parent.id).children.splice(found.index, 1);
  else next.items.splice(found.index, 1);
  if (to.parentId) {
    const parent = next.items.find(entry => entry.id === to.parentId && entry.children);
    if (!parent) throw new RailModelError('That group no longer exists.');
    if (parent.kind === 'group' && item.kind !== 'site') throw new RailModelError('Groups hold sites only.');
    if (parent.id !== found.parent?.id) {
      if (parent.children.length >= MAX_CHILDREN) throw new RailModelError('That group is full.');
      if (item.url && parent.children.some(child => child.url === item.url)) throw new RailModelError('That site is already in the group.');
    }
    parent.children.splice(clampIndex(to.index, parent.children.length), 0, { ...item });
    return next;
  }
  const section = SECTION_BY_ID.has(to.section) ? to.section : (sectionOf(model, id) || 'favorites');
  const start = sectionStart(next.items, section);
  const end = sectionEnd(next.items, section);
  next.items.splice(start + 1 + clampIndex(to.index, end - start - 1), 0, { ...item });
  return next;
}

// Moves a whole section (header and its items) to position `index` among sections.
export function moveSection(model, section, index) {
  const blocks = [];
  for (const item of model.items) {
    if (item.kind === 'section') blocks.push([item]);
    else blocks.at(-1).push(item);
  }
  const from = blocks.findIndex(block => block[0].section === section);
  if (from < 0) return model;
  const [block] = blocks.splice(from, 1);
  blocks.splice(clampIndex(index, blocks.length), 0, block);
  const next = clone({ ...model, items: blocks.flat() });
  return next;
}

// A site item from a chrome.tabs.Tab (drag a tab onto the rail, or "Pin to rail").
export function siteFromTab(tab) {
  const url = canonicalUrl(tab?.url);
  if (!url) return null;
  const site = { kind: 'site', title: cleanTitle(tab.title, hostOf(url)), url };
  if (typeof tab.favIconUrl === 'string' && /^(https?:|data:image\/)/.test(tab.favIconUrl) && tab.favIconUrl.length <= 2048) site.icon = tab.favIconUrl;
  return site;
}

// The ids of the sections in order, for the Customize popover.
export function sectionOrder(model) {
  return model.items.filter(item => item.kind === 'section').map(item => item.section);
}

// ---- chats (B4) ----------------------------------------------------------------
// Lane A writes chrome.storage.local['atlas.chats'] as [{ id, title, pinned, running,
// updatedAt }]. The rail only reads it, so anything malformed is dropped, never repaired.

export const CHATS_KEY = 'atlas.chats';
export const MAX_CHATS = 500;
export const RECENT_CHATS = 8;

export function normalizeChats(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const chats = [];
  for (const entry of value.slice(0, MAX_CHATS)) {
    if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const text = typeof entry.title === 'string' ? entry.title.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '';
    chats.push({
      id: entry.id,
      title: (text || 'Untitled chat').slice(0, 200),
      pinned: entry.pinned === true,
      running: entry.running === true,
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0
    });
  }
  return chats;
}

// Running first, then pinned, then the most recent others. A chat appears once:
// a running chat that is also pinned shows under Running.
export function chatGroups(chats, { recent = RECENT_CHATS } = {}) {
  const newest = (a, b) => b.updatedAt - a.updatedAt;
  const running = chats.filter(chat => chat.running).sort(newest);
  const pinned = chats.filter(chat => chat.pinned && !chat.running).sort(newest);
  const others = chats.filter(chat => !chat.pinned && !chat.running).sort(newest);
  return { running, pinned, recent: others.slice(0, recent), more: others.length > recent, total: chats.length };
}

// The wide sidebar's middle list (design spec section 3): Running and Pinned first, then the rest by
// calendar day, newest first. `query` keeps the chats whose title contains it, ignoring case.
// Empty groups are left out. WIDE_CHATS caps the dated rows; the Chats page has the full list.
export const WIDE_CHATS = 40;
export function chatDateGroups(chats, { now = Date.now(), query = '', limit = WIDE_CHATS } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  const wanted = needle ? chats.filter(chat => chat.title.toLowerCase().includes(needle)) : chats;
  const newest = (a, b) => b.updatedAt - a.updatedAt;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const yesterday = new Date(startOfToday);
  yesterday.setDate(yesterday.getDate() - 1);
  const week = new Date(startOfToday);
  week.setDate(week.getDate() - 7);
  const buckets = [
    { id: 'running', title: 'Running', chats: wanted.filter(chat => chat.running).sort(newest) },
    { id: 'pinned', title: 'Pinned', chats: wanted.filter(chat => chat.pinned && !chat.running).sort(newest) },
    { id: 'today', title: 'Today', chats: [] },
    { id: 'yesterday', title: 'Yesterday', chats: [] },
    { id: 'week', title: 'Previous 7 days', chats: [] },
    { id: 'earlier', title: 'Earlier', chats: [] }
  ];
  const [, , todayGroup, yesterdayGroup, weekGroup, earlierGroup] = buckets;
  let taken = 0;
  for (const chat of wanted.filter(entry => !entry.running && !entry.pinned).sort(newest)) {
    if (taken >= limit) break;
    taken += 1;
    if (chat.updatedAt >= today) todayGroup.chats.push(chat);
    else if (chat.updatedAt >= yesterday.getTime()) yesterdayGroup.chats.push(chat);
    else if (chat.updatedAt >= week.getTime()) weekGroup.chats.push(chat);
    else earlierGroup.chats.push(chat);
  }
  return buckets.filter(bucket => bucket.chats.length);
}

// ---- tab list (B5) ---------------------------------------------------------------
// The Other section shows this many rows beside groups, then "… N more" (reference 16).
export const OTHER_PREVIEW = 6;
const TAB_GROUP_COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);

function tabHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function tabTitle(tab) {
  return cleanTitle(tab.title, tabHost(tab.url || tab.pendingUrl || '') || 'New tab');
}

// Two tabs are duplicates when they show the same document (the fragment is ignored).
// The active tab is always the one kept.
export function duplicateTabs(tabs) {
  const keep = new Map();
  const ordered = [...tabs].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || a.index - b.index);
  const extra = [];
  for (const tab of ordered) {
    const url = (tab.url || '').split('#')[0];
    if (!url) continue;
    if (keep.has(url)) extra.push(tab);
    else keep.set(url, tab);
  }
  return extra.sort((a, b) => a.index - b.index);
}

// Sections in tab-strip order of each group's first tab, then the ungrouped tabs.
export function tabSections(tabs, groups = []) {
  const byId = new Map(groups.map(group => [group.id, group]));
  const sections = new Map();
  const other = { id: -1, title: 'Other', tabs: [], other: true };
  for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
    if (typeof tab.groupId !== 'number' || tab.groupId < 0) { other.tabs.push(tab); continue; }
    if (!sections.has(tab.groupId)) {
      const group = byId.get(tab.groupId);
      sections.set(tab.groupId, {
        id: tab.groupId,
        title: cleanTitle(group?.title, 'Group'),
        color: TAB_GROUP_COLORS.has(group?.color) ? group.color : 'grey',
        collapsed: Boolean(group?.collapsed),
        known: Boolean(group),
        tabs: []
      });
    }
    sections.get(tab.groupId).tabs.push(tab);
  }
  const list = [...sections.values()];
  if (other.tabs.length) list.push(other);
  return list;
}

// ---- background (B8) -------------------------------------------------------------
// Pure helpers for rail-background.js: learning a missing site icon from an open tab, and
// merging a rail model exported from another profile.

// The icon forms rail-icons.js draws. Anything else is never stored from a tab.
const STORABLE_ICON = /^(https:\/\/|data:image\/(png|gif|jpeg|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);)/i;

function documentKey(value) {
  const url = canonicalUrl(value);
  if (!url) return null;
  const parsed = new URL(url);
  parsed.hash = '';
  return parsed.href.replace(/\/$/, '');
}

// Gives every site that shows `tabUrl`'s document (fragment and trailing slash ignored)
// and has no icon yet the tab's favicon. An icon the user already has is never replaced.
// Returns the same model object when nothing changes.
export function withLearnedIcon(model, tabUrl, iconUrl) {
  const key = documentKey(tabUrl);
  if (!key || typeof iconUrl !== 'string' || iconUrl.length > 2048 || !STORABLE_ICON.test(iconUrl)) return model;
  const wants = item => item.kind === 'site' && !item.icon && documentKey(item.url) === key;
  if (!model.items.some(item => wants(item) || item.children?.some(wants))) return model;
  const next = clone(model);
  for (const item of next.items) {
    if (wants(item)) item.icon = iconUrl;
    for (const child of item.children || []) if (wants(child)) child.icon = iconUrl;
  }
  return next;
}

// Adds what `incoming` has and `model` lacks. Top-level sites and pages already on the
// rail (by address), chats already on it (by chat id) and anything over the item caps
// are skipped; a group or folder with the same kind and name gains the children it is
// missing, and any other group or folder comes over whole. Every incoming item counts once,
// in `added` or `skipped`; a same-named group counts as skipped, its new children as added.
// Preferences, section order and hidden sections stay local. Returns { model, added, skipped }.
export function mergeModel(model, incoming, { makeId = defaultMakeId } = {}) {
  const source = normalizeModel(incoming);
  let next = clone(model);
  let added = 0;
  let skipped = 0;
  const present = entry => (entry.url && hasUrl(next, entry.url))
    || (entry.kind === 'page' && next.items.some(item => item.url === entry.url || item.children?.some(child => child.url === entry.url)))
    || (entry.kind === 'chat' && next.items.some(item => item.chatId === entry.chatId || item.children?.some(child => child.chatId === entry.chatId)));
  // Ids are this profile's own; an imported icon is kept only in a form the rail draws, so a
  // bad one neither shows nor blocks the site from learning its real favicon.
  const strip = ({ id: _id, icon, ...rest }) => (typeof icon === 'string' && (STORABLE_ICON.test(icon) || /^atlas-icon:[a-z-]{1,24}$/.test(icon)) ? { ...rest, icon } : rest);
  let section = 'favorites';
  for (const item of source.items) {
    if (item.kind === 'section') { section = item.section; continue; }
    if (item.kind === 'tool') continue;
    if (!item.children) {
      if (present(item)) { skipped += 1; continue; }
      try { next = addItem(next, strip(item), { section }, { makeId }).model; added += 1; } catch { skipped += 1; }
      continue;
    }
    const title = item.title.toLowerCase();
    const twin = next.items.find(entry => entry.kind === item.kind && entry.title.toLowerCase() === title);
    if (twin) skipped += 1;
    if (!twin) {
      // A new group comes over whole. Its page link named an item id from the other
      // profile, so it is dropped rather than left pointing at the wrong page.
      // A repeated address or chat inside it is dropped, as adding it to a group would be.
      const { pageId: _pageId, ...group } = strip(item);
      const seen = new Set();
      const children = item.children.filter(child => {
        const key = child.url ? `u:${child.url}` : child.chatId ? `c:${child.chatId}` : null;
        if (key && seen.has(key)) return false;
        if (key) seen.add(key);
        return true;
      });
      skipped += item.children.length - children.length;
      try {
        next = addItem(next, { ...group, children: children.map(strip) }, { section }, { makeId }).model;
        added += 1 + children.length;
      } catch { skipped += 1 + children.length; }
      continue;
    }
    for (const child of item.children) {
      const inTwin = next.items.find(entry => entry.id === twin.id).children
        .some(other => (child.url && other.url === child.url) || (child.chatId && other.chatId === child.chatId));
      if (inTwin) { skipped += 1; continue; }
      try { next = addItem(next, strip(child), { parentId: twin.id }, { makeId }).model; added += 1; } catch { skipped += 1; }
    }
  }
  return { model: next, added, skipped };
}
