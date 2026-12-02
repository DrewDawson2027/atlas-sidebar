// Atlas projects (BLD-19). A project is a named set of tabs, shown in Chrome as one tab
// group and in the Atlas sidebar as one row. Atlas saves every project here so it outlives
// its tab group: closing the group, quitting Chrome or picking "Bring nothing back" leaves
// the project in the sidebar, and opening it later rebuilds the group.
//
// Pure functions only. Every operation takes a model and returns a new one, so the
// sidebar page, the service worker, the Welcome back page and node --test share one set
// of rules. Storage and Chrome calls live in projects-service.js.

import { isAgentGroupTitle } from '../agent-tabs/agent-tabs-model.js';

export const STORAGE_KEY = 'atlas.projects';
export const LIVE_KEY = 'atlas.projects.live'; // chrome.storage.session: { [groupId]: projectId }
export const WELCOME_KEY = 'atlas.welcome';
export const SIDEBAR_KEY = 'atlas.sidebar';
export const VERSION = 1;

export const COLORS = Object.freeze(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
export const RESTORE = Object.freeze(['follow', 'always', 'never']);
export const WELCOME_MODES = Object.freeze(['ask', 'all', 'none']);
export const MAX_PROJECTS = 100;
export const MAX_TABS = 200;
export const MAX_TITLE = 80;
export const MAX_URL = 4096;
export const UNTITLED = 'Untitled project';
// Earlier points a project can be brought back from (Welcome back's "restore from" list).
// A point is the project's tabs as they were just before a change, kept at most one per
// HISTORY_GAP_MS so a busy hour leaves a few useful points instead of dozens of near copies.
export const MAX_HISTORY = 3;
export const HISTORY_GAP_MS = 20 * 60 * 1000;

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 240;
export const STRIP_WIDTH = 52;
// The note panel: one Page written beside the site, next to the rail.
export const NOTE_MIN = 260;
export const NOTE_MAX = 720;
export const NOTE_DEFAULT = 300;
const NOTE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const CONTROL = /[\u0000-\u001f\u007f]/g;

export class ProjectsError extends Error {}

export function cleanTitle(value, max = MAX_TITLE) {
  return typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function displayTitle(project) {
  return cleanTitle(project?.title) || UNTITLED;
}

// Names compare without case or spacing so "Trip to Lisbon " and "trip to lisbon" are the
// same project after Chrome restores a group under a new id.
export function titleKey(value) {
  return cleanTitle(value).toLowerCase();
}

export function makeId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `p_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

// A tab worth saving: a real page the extension can reopen. New tab pages, Chrome's own
// pages and script urls are skipped.
export function savableUrl(url, { newTabPage = '' } = {}) {
  if (typeof url !== 'string' || !url || url.length > MAX_URL) return false;
  if (/^(javascript|view-source|devtools|chrome-error|chrome|edge|about|data|blob|file):/i.test(url)) return false;
  if (newTabPage && url.split(/[?#]/)[0] === newTabPage) return false;
  return /^(https?|chrome-extension):/i.test(url);
}

export function cleanTab(tab, options) {
  if (!isObject(tab)) return null;
  const url = typeof tab.url === 'string' && tab.url ? tab.url : (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
  if (!savableUrl(url, options)) return null;
  const out = { url, title: cleanTitle(tab.title, 200) || url };
  if (tab.pinned === true) out.pinned = true;
  return out;
}

export function emptyModel() {
  return { version: VERSION, order: [], projects: {} };
}

const cleanTabs = value => (Array.isArray(value) ? value.map(tab => cleanTab(tab)).filter(Boolean).slice(0, MAX_TABS) : []);
const cleanPageIds = value => (Array.isArray(value)
  ? [...new Set(value.filter(p => typeof p === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(p)))]
  : []);
// History points compare addresses only: a title that loads in or ticks ("Inbox (3)" to "Inbox (4)") is not a new state.
const samePlaces = (a, b) => a.length === b.length && a.every((t, i) => t.url === b[i].url && Boolean(t.pinned) === Boolean(b[i].pinned));
const sameTabs = (a, b) => a.length === b.length && a.every((t, i) => t.url === b[i].url && t.title === b[i].title && Boolean(t.pinned) === Boolean(b[i].pinned));

function cleanHistory(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value
    .filter(h => isObject(h) && Number.isFinite(h.at) && h.at > 0)
    .map(h => ({ at: h.at, tabs: cleanTabs(h.tabs), pageIds: cleanPageIds(h.pageIds) }))
    .filter(h => h.tabs.length && !seen.has(h.at) && seen.add(h.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_HISTORY);
}

function cleanProject(value, id) {
  if (!isObject(value)) return null;
  const tabs = cleanTabs(value.tabs);
  const pageIds = cleanPageIds(value.pageIds);
  return {
    id,
    title: cleanTitle(value.title),
    next: cleanTitle(value.next, 200),
    color: COLORS.includes(value.color) ? value.color : 'grey',
    tabs,
    pageIds,
    restore: RESTORE.includes(value.restore) ? value.restore : 'follow',
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : 0,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    history: cleanHistory(value.history),
  };
}

export function normalize(value) {
  if (!isObject(value) || !isObject(value.projects)) return emptyModel();
  const projects = {};
  for (const [id, raw] of Object.entries(value.projects)) {
    if (!/^p_[a-z0-9_]{1,40}$/i.test(id)) continue;
    const project = cleanProject(raw, id);
    if (project) projects[id] = project;
    if (Object.keys(projects).length >= MAX_PROJECTS) break;
  }
  const seen = new Set();
  const order = (Array.isArray(value.order) ? value.order : []).filter(id => typeof id === 'string' && Object.hasOwn(projects, id) && !seen.has(id) && seen.add(id));
  for (const id of Object.keys(projects)) if (!seen.has(id)) order.push(id);
  return { version: VERSION, order, projects };
}

export function ordered(model) {
  return model.order.map(id => model.projects[id]).filter(Boolean);
}

export function get(model, id) {
  return Object.hasOwn(model.projects, id) ? model.projects[id] : null;
}

function put(model, project) {
  const projects = { ...model.projects, [project.id]: project };
  const order = model.order.includes(project.id) ? model.order : [...model.order, project.id];
  return { ...model, order, projects };
}

export function create(model, { title = '', color = 'grey', tabs = [], restore = 'follow' } = {}, { id = makeId(), now = Date.now(), newTabPage = '' } = {}) {
  if (model.order.length >= MAX_PROJECTS) throw new ProjectsError(`Atlas keeps up to ${MAX_PROJECTS} projects.`);
  const project = cleanProject({ title, color, tabs: tabs.map(t => cleanTab(t, { newTabPage })).filter(Boolean), restore, createdAt: now, updatedAt: now }, id);
  return { model: put(model, project), project };
}

// Recently removed restores the entire record, not just the fields for a new project.
export function restoreProject(model, project, { id = project?.id, index } = {}) {
  if (model.order.length >= MAX_PROJECTS) throw new ProjectsError(`Atlas keeps up to ${MAX_PROJECTS} projects. Remove one before restoring this project.`);
  const clean = cleanProject(project, id);
  if (typeof id !== 'string' || !/^p_[a-z0-9_]{1,40}$/i.test(id) || !clean || get(model, id)) throw new ProjectsError('This removed project could not be restored.');
  return move(put(model, clean), id, index);
}

// A change to a project's tabs keeps what they were as an earlier point, unless the newest
// point is under HISTORY_GAP_MS old or already holds those tabs.
function remember(current, nextTabs, now) {
  const history = current.history || [];
  if (!current.tabs.length || samePlaces(cleanTabs(nextTabs), current.tabs)) return history;
  const last = history[0];
  if (last && (now - last.at < HISTORY_GAP_MS || samePlaces(last.tabs, current.tabs))) return history;
  return [{ at: now, tabs: current.tabs, pageIds: current.pageIds }, ...history];
}

export function update(model, id, patch, { now = Date.now() } = {}) {
  const current = model.projects[id];
  if (!current) throw new ProjectsError('That project is gone.');
  const { history: _ignored, ...rest } = patch;
  const history = 'tabs' in rest ? remember(current, rest.tabs, now) : current.history;
  const next = cleanProject({ ...current, ...rest, history, updatedAt: now, createdAt: current.createdAt }, id);
  return put(model, next);
}

// Bring a project back to an earlier point: its tabs become that point's tabs, and the tabs
// it had become a point of their own, so the choice can be undone the same way. Pages are
// never dropped; a Page made after that point stays in the project. So does its next step.
export function rewind(model, id, at, { now = Date.now() } = {}) {
  const current = model.projects[id];
  if (!current) throw new ProjectsError('That project is gone.');
  const point = (current.history || []).find(h => h.at === at);
  if (!point) throw new ProjectsError('That earlier point is gone.');
  const rest = current.history.filter(h => h !== point);
  const history = current.tabs.length && !sameTabs(point.tabs, current.tabs)
    ? [{ at: now, tabs: current.tabs, pageIds: current.pageIds }, ...rest] : rest;
  return put(model, cleanProject({ ...current, tabs: point.tabs, history, updatedAt: now }, id));
}

export function remove(model, id) {
  if (!model.projects[id]) return model;
  const projects = { ...model.projects };
  delete projects[id];
  return { ...model, order: model.order.filter(x => x !== id), projects };
}

export function move(model, id, toIndex) {
  const from = model.order.indexOf(id);
  if (from < 0) throw new ProjectsError('That project is gone.');
  const order = model.order.filter(x => x !== id);
  const index = Math.max(0, Math.min(order.length, Number.isInteger(toIndex) ? toIndex : order.length));
  order.splice(index, 0, id);
  return { ...model, order };
}

export function setRestore(model, id, restore) {
  if (!RESTORE.includes(restore)) throw new ProjectsError('Pick follow, always or never.');
  return update(model, id, { restore });
}

export function addPage(model, id, pageId) {
  const project = model.projects[id];
  if (!project) throw new ProjectsError('That project is gone.');
  return project.pageIds.includes(pageId) ? model : update(model, id, { pageIds: [...project.pageIds, pageId] });
}

export function removePage(model, pageId) {
  let next = model;
  for (const project of ordered(model)) {
    if (project.pageIds.includes(pageId)) next = update(next, project.id, { pageIds: project.pageIds.filter(p => p !== pageId) });
  }
  return next;
}

// Which saved project a live tab group belongs to. A bound group keeps its project. An
// unbound group (Chrome restored it under a new id after a restart, or Atlas just opened it)
// takes a saved project that no other live group holds: one with the same name, or, for an
// unnamed group, an unnamed one whose saved tabs it mostly shares. Ties go to the project
// whose saved tabs match best, then the same color, then sidebar order. `groupTabs` is the
// group's tabs as saved tabs ({ url }).
export function matchGroup(model, group, live, groupTabs = []) {
  const bound = live[String(group.id)];
  if (bound && model.projects[bound]) return bound;
  const held = new Set(Object.values(live));
  const free = ordered(model).filter(p => !held.has(p.id));
  const urls = new Set(groupTabs.map(t => t?.url).filter(Boolean));
  const share = p => {
    if (!urls.size || !p.tabs.length) return 0;
    let both = 0;
    for (const url of new Set(p.tabs.map(t => t.url))) if (urls.has(url)) both += 1;
    return both / Math.max(urls.size, p.tabs.length);
  };
  const key = titleKey(group.title);
  const pool = key
    ? free.filter(p => titleKey(p.title) === key)
    : free.filter(p => !titleKey(p.title) && share(p) >= 0.5);
  if (!pool.length) return null;
  const rank = p => [share(p), p.color === group.color ? 1 : 0];
  let best = pool[0];
  for (const p of pool.slice(1)) {
    const [a1, a2] = rank(p);
    const [b1, b2] = rank(best);
    if (a1 > b1 || (a1 === b1 && a2 > b2)) best = p;
  }
  return best.id;
}

// Mirror the live tab groups of every normal window into the model. `groups` and `tabs`
// are what chrome.tabGroups.query({}) and chrome.tabs.query({}) return, limited to normal
// windows. Returns the new model and the new live map. A saved project whose group is
// not open keeps its last tabs. A live group whose tabs are all unsavable (new tab pages)
// keeps the saved list rather than wiping it.
export function syncLive(model, { groups, tabs, live, skip = [] }, { now = Date.now(), makeId: newId = makeId, newTabPage = '' } = {}) {
  let next = model;
  const nextLive = {};
  const byGroup = new Map();
  for (const tab of [...tabs].sort((a, b) => (a.windowId - b.windowId) || (a.index - b.index))) {
    if (!Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
    if (!byGroup.has(tab.groupId)) byGroup.set(tab.groupId, []);
    byGroup.get(tab.groupId).push(tab);
  }
  // A background chat's own group (agent-tabs: grey, title ending in its mark, or listed in its session
  // table before the title lands) is the chat's, never a user project, unless it was already one.
  const agentGroups = new Set([...skip].map(String));
  for (const group of groups) {
    if (!live[String(group.id)] && (agentGroups.has(String(group.id)) || isAgentGroupTitle(group.title))) continue;
    const liveSoFar = { ...live, ...nextLive };
    for (const [gid, pid] of Object.entries(live)) if (!groups.some(g => String(g.id) === gid)) delete liveSoFar[gid];
    const saved = (byGroup.get(group.id) || []).map(tab => cleanTab(tab, { newTabPage })).filter(Boolean).slice(0, MAX_TABS);
    let id = matchGroup(next, group, liveSoFar, saved);
    if (!id) {
      if (next.order.length >= MAX_PROJECTS) continue;
      const made = create(next, { title: group.title || '', color: group.color, tabs: [] }, { id: newId(), now, newTabPage });
      next = made.model;
      id = made.project.id;
    }
    const current = next.projects[id];
    const patch = {};
    if (cleanTitle(group.title) && cleanTitle(group.title) !== current.title) patch.title = group.title;
    if (COLORS.includes(group.color) && group.color !== current.color) patch.color = group.color;
    if (saved.length && !sameTabs(saved, current.tabs)) patch.tabs = saved;
    if (Object.keys(patch).length) next = update(next, id, patch, { now });
    nextLive[String(group.id)] = id;
  }
  return { model: next, live: nextLive };
}

// Welcome back. `welcome` is the saved setting ({ mode, summaryAfterAll }). Returns which
// saved projects come back by themselves, which ones the Welcome back page offers, and
// whether that page opens at all. Projects already open are left alone.
export function normalizeWelcome(value) {
  const mode = WELCOME_MODES.includes(value?.mode) ? value.mode : 'ask';
  return { mode, summaryAfterAll: value?.summaryAfterAll === true };
}

export function restorePlan(model, welcome, openIds = []) {
  const { mode, summaryAfterAll } = normalizeWelcome(welcome);
  const open = new Set(openIds);
  const auto = [];
  const offer = [];
  for (const project of ordered(model)) {
    if (open.has(project.id) || !project.tabs.length) continue;
    if (project.restore === 'never') continue;
    if (project.restore === 'always' || mode === 'all') auto.push(project.id);
    else if (mode === 'ask') offer.push(project.id);
  }
  const showPage = mode === 'ask' ? offer.length > 0 : (mode === 'all' && summaryAfterAll && auto.length > 0);
  return { auto, offer, showPage };
}

export function normalizeSidebar(value) {
  const width = Number.isFinite(value?.width) ? Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, value.width))) : SIDEBAR_DEFAULT;
  const note = typeof value?.note === 'string' && NOTE_ID.test(value.note) ? value.note : null;
  const noteWidth = Number.isFinite(value?.noteWidth) ? Math.round(Math.max(NOTE_MIN, Math.min(NOTE_MAX, value.noteWidth))) : NOTE_DEFAULT;
  // bare: with a note open, only the note shows, without the project strip (Drew, 2026-11-28).
  return { shown: value?.shown !== false, folded: value?.folded !== false, width, note, noteWidth, bare: value?.bare === true };
}

// Pixels the sidebar takes from the page.
export function sidebarSpace(sidebar) {
  const s = normalizeSidebar(sidebar);
  if (!s.shown) return 0;
  if (s.note && s.bare) return s.noteWidth;
  return (s.folded ? STRIP_WIDTH : s.width) + (s.note ? s.noteWidth : 0);
}
