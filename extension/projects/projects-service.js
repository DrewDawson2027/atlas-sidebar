// Atlas projects, service-worker side (BLD-19). background.js calls initProjectsBackground() once.
//
// What it owns:
//   - the saved projects (chrome.storage.local 'atlas.projects'), changed only under one lock;
//   - the live map of Chrome tab group id -> project id (chrome.storage.session), rebuilt by
//     mirroring Chrome's tab groups into the model a moment after any tab or group change;
//   - the messages the on-page sidebar, the Welcome back page, the projects Home and the
//     settings page send ('atlas.projects.*', 'atlas.welcome.*', 'atlas.sidebar.*');
//   - Welcome back at startup: bring back the projects the setting says, offer the rest;
//   - the toolbar button and Alt+Shift+S, which show or hide the sidebar.
//
// Every message must come from this extension. Sidebar layout changes ('atlas.sidebar.set') may
// also come from Atlas's own content script on a website, which can only send a width, a fold
// or a shown flag. Everything else must come from one of Atlas's own pages.
import * as M from './projects-model.js';
import * as Trash from '../safety/trash.js';
import { projectId as validProjectId, same, select, PROJECT_LOCK, withProjectLock } from '../safety/records.js';
import * as Pages from '../pages/pages-store.js';
import { appendNote } from '../pages/pages-model.js';
import { SESSION_KEY as AGENT_TABS_KEY } from '../agent-tabs/agent-tabs-model.js';

export const LOCK = PROJECT_LOCK;
export const PENDING_KEY = 'atlas.welcome.pending'; // chrome.storage.session: { offer: [ids], restored: [ids], at }
export const WELCOME_PATH = 'projects/welcome.html';
// Atlas's new tab page, retired 2026-11-30 (Drew: Chrome's own new tab, so Chrome adds no
// "Atlas / Customize Chrome" bar). Tabs still showing it after an update count as blank.
export const NEWTAB_PATH = 'newtab/newtab.html';
export const SYNC_DELAY_MS = 400;
// Groups of removed projects Chrome would not ungroup yet (a tab was mid-drag). They are never mirrored back
// into a project, and every sync tries again. Session only: a list of group ids.
export const RELEASE_KEY = 'atlas.projects.release';
const RELEASE_RETRY_MS = 2000;
const RELEASE_TRIES = 30;
// When Chrome was last seen running, for Welcome back's "Chrome closed at 11:42 AM today".
// A service worker hears nothing when Chrome quits, so a one-minute alarm and every sync
// write { at, boot, prev } here; boot is a random id kept in chrome.storage.session, which
// Chrome empties on each start, so a new boot moves the old `at` into `prev`.
export const SEEN_KEY = 'atlas.projects.seen';
export const BOOT_KEY = 'atlas.projects.boot';
export const SEEN_ALARM = 'atlas.projects.seen';

const PAGE_MESSAGES = new Set([
  'atlas.projects.state', 'atlas.projects.open', 'atlas.projects.create', 'atlas.projects.update',
  'atlas.projects.move', 'atlas.projects.setRestore', 'atlas.projects.remove', 'atlas.projects.close',
  'atlas.projects.activateTab', 'atlas.projects.closeTab', 'atlas.projects.openTab', 'atlas.projects.addTab', 'atlas.projects.newPage',
  'atlas.projects.openPage', 'atlas.projects.quickNote', 'atlas.projects.restoreMany',
  'atlas.welcome.get', 'atlas.welcome.set', 'atlas.welcome.pending', 'atlas.welcome.dismiss',
  'atlas.sidebar.set',
]);

class Refusal extends Error {}
const refuse = message => { throw new Refusal(message); };

export function createProjectsService({
  api = globalThis.chrome,
  locks = globalThis.navigator?.locks,
  now = () => Date.now(),
  makeId = M.makeId,
  delayMs = SYNC_DELAY_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
} = {}) {
  const withLock = task => withProjectLock(task, { locks });
  const local = api.storage.local;
  const session = api.storage.session || api.storage.local;
  const newTabPage = () => api.runtime.getURL(NEWTAB_PATH);
  const extensionOrigin = () => api.runtime.getURL('');
  let timer = null;
  let releaseTries = 0;
  let releaseTimer = null;
  let paused = 0; // while Atlas itself opens or closes a project, mirroring waits

  async function readModel() {
    return M.normalize((await local.get(M.STORAGE_KEY))[M.STORAGE_KEY]);
  }
  async function readLive() {
    const raw = (await session.get(M.LIVE_KEY))[M.LIVE_KEY];
    const live = {};
    if (raw && typeof raw === 'object') for (const [gid, pid] of Object.entries(raw)) if (/^\d+$/.test(gid) && validProjectId(pid)) live[gid] = pid;
    return live;
  }
  async function writeLive(live) {
    await session.set({ [M.LIVE_KEY]: live });
  }

  // Change the saved model under the lock. op(model, live) returns { model?, live?, result? }.
  function transact(op) {
    return withLock(() => change(op));
  }
  async function change(op, { verify = false } = {}) { // only ever called while holding the lock
    const model = await readModel();
    const live = await readLive();
    const out = (await op(model, live)) || {};
    if (out.model && JSON.stringify(out.model) !== JSON.stringify(model)) await local.set({ [M.STORAGE_KEY]: out.model });
    if (out.live && JSON.stringify(out.live) !== JSON.stringify(live)) await writeLive(out.live);
    if (verify && ((out.model && !same(out.model, await readModel())) || (out.live && !same(out.live, await readLive())))) {
      throw new Error('Could not verify the open projects after restoring.');
    }
    return out.result;
  }

  // What Chrome has open right now, limited to normal, non-incognito windows.
  async function snapshot() {
    const windows = await api.windows.getAll({ windowTypes: ['normal'] });
    const normal = new Set(windows.filter(w => !w.incognito).map(w => w.id));
    const groups = (await api.tabGroups.query({})).filter(g => normal.has(g.windowId));
    const tabs = (await api.tabs.query({})).filter(t => normal.has(t.windowId));
    const skip = await agentGroupIds();
    return { windows, groups, tabs, skip: [...skip, ...await releasing()], hidden: skip };
  }
  async function releasing() {
    const raw = (await session.get(RELEASE_KEY))[RELEASE_KEY];
    return (Array.isArray(raw) ? raw : []).filter(Number.isInteger);
  }
  // Held lock only. Ungroups what a removed project left behind, and forgets each group once it is gone.
  async function releaseGroups() {
    const ids = await releasing();
    if (!ids.length) return;
    const held = (await api.tabs.query({})).filter(tab => ids.includes(tab.groupId));
    // One group at a time, so one Chrome still holds does not keep the others waiting.
    for (const id of ids) {
      const own = held.filter(tab => tab.groupId === id);
      if (own.length) await api.tabs.ungroup(own.map(tab => tab.id)).catch(() => {});
    }
    const still = new Set((await api.tabs.query({})).map(tab => tab.groupId));
    const left = ids.filter(id => still.has(id));
    if (left.length !== ids.length) await session.set({ [RELEASE_KEY]: left });
    // A drag can last a while, so try a set number of times; after that the next tab change tries again.
    releaseTries = left.length ? releaseTries + 1 : 0;
    if (releaseTimer !== null) clearTimer(releaseTimer);
    releaseTimer = left.length && releaseTries <= RELEASE_TRIES
      ? setTimer(() => { releaseTimer = null; void syncNow().catch(() => {}); }, RELEASE_RETRY_MS) : null;
  }
  // Groups the background-chat feature made for its chats (agent-tabs persists them per window).
  async function agentGroupIds() {
    try {
      const table = (await session.get(AGENT_TABS_KEY))[AGENT_TABS_KEY];
      return (Array.isArray(table?.chats) ? table.chats : []).flatMap(c => (Array.isArray(c?.groups) ? c.groups : []).map(pair => pair?.[1])).filter(Number.isInteger);
    } catch { return []; }
  }

  // The snapshot is taken under the lock, after the paused check, so a project removed or closed while
  // a sync waits is never rebuilt from tabs read before the removal.
  async function syncLocked({ beforeRestore } = {}) {
    await releaseGroups();
    const { groups, tabs, skip } = await snapshot();
    await change((model, live) => {
      const expected = new Map();
      // A backup need not contain every project that is open now. Keep its bound group and
      // record rather than adopting it under a new id or opening a second set of tabs.
      if (beforeRestore) for (const group of groups) {
        const id = live[String(group.id)];
        if (!id) continue;
        if (!M.get(model, id)) model = M.restoreProject(model, M.get(beforeRestore, id) || { id }, { id });
        expected.set(String(group.id), id);
      }
      const synced = M.syncLive(model, { groups, tabs, live, skip }, { now: now(), makeId, newTabPage: newTabPage() });
      for (const [gid, id] of expected) {
        if (synced.live[gid] !== id) refuse('An open tab group could not be kept. Close it before restoring.');
      }
      return synced;
    }, { verify: Boolean(beforeRestore) });
  }

  async function syncNow() {
    if (paused > 0) return;
    const ran = await withLock(async () => {
      if (paused > 0) return false;
      await syncLocked();
      return true;
    });
    if (ran) await markSeen().catch(() => {});
  }

  async function bootId() {
    const have = (await session.get(BOOT_KEY))[BOOT_KEY];
    if (typeof have === 'string' && have) return have;
    const made = makeId();
    await session.set({ [BOOT_KEY]: made });
    return made;
  }
  async function markSeen() {
    const boot = await bootId();
    const old = (await local.get(SEEN_KEY))[SEEN_KEY];
    const prev = old && old.boot !== boot ? old.at : (Number.isFinite(old?.prev) ? old.prev : null);
    await local.set({ [SEEN_KEY]: { at: now(), boot, prev } });
  }
  // The last moment the previous run of Chrome was seen, or null when Atlas never saw one.
  async function closedAt() {
    const seen = (await local.get(SEEN_KEY))[SEEN_KEY];
    if (!seen || typeof seen !== 'object') return null;
    const at = seen.boot === await bootId() ? seen.prev : seen.at;
    return Number.isFinite(at) && at > 0 ? at : null;
  }

  function scheduleSync() {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => { timer = null; void syncNow().catch(() => {}); }, delayMs);
  }

  async function paused_(task) {
    paused += 1;
    try { return await task(); } finally { paused -= 1; scheduleSync(); }
  }

  // ---- reading -------------------------------------------------------------------------

  async function sidebar() { return M.normalizeSidebar((await local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY]); }
  async function welcome() { return M.normalizeWelcome((await local.get(M.WELCOME_KEY))[M.WELCOME_KEY]); }

  async function pagesFor(model) {
    const out = {};
    const ids = [...new Set(M.ordered(model).flatMap(project => project.pageIds))];
    const docs = await Promise.all(ids.map(pageId => Pages.read(local, pageId).catch(() => null)));
    ids.forEach((pageId, i) => {
      const doc = docs[i];
      if (doc) out[pageId] = { id: pageId, title: doc.title || 'Untitled', emoji: doc.emoji || '', url: Pages.pageUrl(api.runtime, pageId), updatedAt: doc.updatedAt || 0 };
    });
    return out;
  }

  // Every open sidebar asks for state after the same tab event; they share one read of Chrome's tabs
  // instead of each taking its own. syncNow() keeps its own fresh snapshot under the lock.
  let pendingSnapshot = null;
  function sharedSnapshot() {
    pendingSnapshot ??= snapshot().finally(() => { pendingSnapshot = null; });
    return pendingSnapshot;
  }

  const blankTab = t => { const u = t.url || t.pendingUrl || ''; return !u || u === newTabPage() || /^(chrome:\/\/(newtab|new-tab-page)\/?|about:blank)$/i.test(u); };
  const tabRow = t => ({ id: t.id, title: t.title || t.url || t.pendingUrl || 'New tab', url: t.url || t.pendingUrl || '', favIconUrl: safeIcon(t.favIconUrl), active: Boolean(t.active), pinned: Boolean(t.pinned) });

  async function state(sender) {
    const { windows, groups, tabs, hidden: agentGroups } = await sharedSnapshot();
    const model = await readModel();
    const live = await readLive();
    const open = {};
    for (const group of groups) {
      const pid = live[String(group.id)];
      if (!pid || !model.projects[pid]) continue;
      open[pid] = {
        groupId: group.id,
        windowId: group.windowId,
        tabs: tabs.filter(t => t.groupId === group.id).sort((a, b) => a.index - b.index).map(tabRow),
      };
    }
    // The window's other tabs, the ones in no project, so the sidebar shows every tab a person has
    // open and not only the projects (BLD-85). Background-chat groups stay out, as they do of projects.
    const inProject = new Set(Object.values(open).map(o => o.groupId));
    const hidden = new Set(agentGroups);
    const win = Number.isInteger(sender?.tab?.windowId) ? sender.tab.windowId : (windows.find(w => w.focused && !w.incognito) || windows.find(w => !w.incognito))?.id;
    // A new tab is listed as soon as it opens, as New Tab, the way Chrome's tab strip shows it
    // (Drew, 2026-11-29: "when you add a new tab it doesn't show until you search something"). It is
    // marked blank so the sidebar draws a plain page icon for it and never Atlas's own.
    const loose = tabs.filter(t => t.windowId === win && !inProject.has(t.groupId) && !hidden.has(t.groupId))
      .sort((a, b) => a.index - b.index).map(t => (blankTab(t) ? { ...tabRow(t), title: 'New Tab', blank: true, favIconUrl: '' } : tabRow(t)));
    const here = sender?.tab ? { tabId: sender.tab.id, windowId: sender.tab.windowId, groupId: sender.tab.groupId ?? -1, url: sender.tab.url || '' } : null;
    return { ok: true, model, open, loose, here, pages: await pagesFor(model), sidebar: await sidebar(), welcome: await welcome() };
  }

  // ---- opening and closing -------------------------------------------------------------

  async function targetWindow(sender) {
    const fromSender = sender?.tab?.windowId;
    if (Number.isInteger(fromSender)) {
      try { const w = await api.windows.get(fromSender); if (w && w.type === 'normal' && !w.incognito) return w.id; } catch { /* closed */ }
    }
    const windows = (await api.windows.getAll({ windowTypes: ['normal'] })).filter(w => !w.incognito);
    const focused = windows.find(w => w.focused) || windows[0];
    if (focused) return focused.id;
    return (await api.windows.create({ focused: true })).id;
  }

  // Open one project: focus its group when it is already open, or rebuild the group from the
  // saved tabs. A project with no saved tabs opens one new tab (its Home). Only one open per
  // project runs at a time: a second click (a double-click, or a click while Welcome back is
  // still bringing projects back) waits for the first and then just focuses the group it made.
  const opening = new Map();
  function openProject(id, sender, options) {
    const busy = opening.get(id);
    const run = (busy ? busy.catch(() => {}) : Promise.resolve()).then(() => openOne(id, sender, options));
    const tail = run.finally(() => { if (opening.get(id) === tail) opening.delete(id); });
    tail.catch(() => {});
    opening.set(id, tail);
    return run;
  }

  async function openOne(id, sender, { focus = true } = {}) {
    const model = await readModel();
    const project = M.get(model, id) || refuse('That project is gone.');
    const live = await readLive();
    const groups = await api.tabGroups.query({});
    const existing = groups.find(g => live[String(g.id)] === id);
    if (existing) {
      if (focus) {
        const tabs = (await api.tabs.query({ windowId: existing.windowId })).filter(t => t.groupId === existing.id);
        const pick = tabs.find(t => t.active) || tabs[0];
        if (existing.collapsed) await api.tabGroups.update(existing.id, { collapsed: false });
        if (pick) await api.tabs.update(pick.id, { active: true });
        await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
      }
      return { groupId: existing.id, opened: false };
    }
    return paused_(async () => {
      const windowId = await targetWindow(sender);
      // An empty project opens on Chrome's own new tab page.
      const urls = project.tabs.length ? project.tabs : [{ url: 'chrome://newtab/' }];
      const made = [];
      for (const [index, tab] of urls.entries()) {
        made.push(await api.tabs.create({ windowId, url: tab.url, active: focus && index === 0, pinned: false }));
      }
      // Tabs are made without the lock, so a big project never holds up the rest of Atlas. Grouping, naming and
      // mapping happen under it, and only if a restore or remove has not taken the project away meanwhile.
      const groupId = await withLock(async () => {
        const current = M.get(await readModel(), id);
        if (!current) {
          await api.tabs.remove(made.map(t => t.id)).catch(() => {});
          refuse('That project is gone.');
        }
        const gid = await api.tabs.group({ tabIds: made.map(t => t.id), createProperties: { windowId } });
        await change((m, l) => ({ live: { ...Object.fromEntries(Object.entries(l).filter(([, pid]) => pid !== id)), [String(gid)]: id } }));
        await api.tabGroups.update(gid, { title: M.displayTitle(current), color: current.color, collapsed: false });
        return gid;
      });
      if (focus) await api.windows.update(windowId, { focused: true }).catch(() => {});
      return { groupId, opened: true };
    });
  }

  // Save the group one last time, then close its tabs. The project stays in the sidebar.
  async function closeProject(id) {
    await syncNow();
    const live = await readLive();
    const groupId = Object.entries(live).find(([, pid]) => pid === id)?.[0];
    if (!groupId) return { closed: false };
    return paused_(async () => {
      const tabs = (await api.tabs.query({})).filter(t => String(t.groupId) === groupId);
      const windowId = tabs[0]?.windowId;
      // Closing every tab of the only window would quit Chrome's window: keep one new tab.
      if (Number.isInteger(windowId)) {
        const all = await api.tabs.query({ windowId });
        if (all.length === tabs.length) await api.tabs.create({ windowId, active: true });
      }
      await transact((m, l) => { const next = { ...l }; delete next[groupId]; return { live: next }; });
      await api.tabs.remove(tabs.map(t => t.id));
      return { closed: true };
    });
  }

  // Put one website tab into a project (BLD-78). An open project takes it into its group. A
  // closed project with saved tabs is opened first, beside the tab, so nothing saved is lost.
  // An empty closed project becomes a new group holding just this tab. The tab stays where the
  // person is looking; a project it was in before keeps its other tabs.
  async function addTabTo(id, tabId, { show = true } = {}) {
    const project = M.get(await readModel(), id) || refuse('That project is gone.');
    const tab = await api.tabs.get(intOr(tabId)).catch(() => refuse('That tab is gone.'));
    if (!/^https?:/i.test(tab.url || tab.pendingUrl || '')) refuse('Only a website tab can go in a project.');
    const live = await readLive();
    let group = (await api.tabGroups.query({})).find(g => live[String(g.id)] === id);
    if (group && tab.groupId === group.id) return { groupId: group.id, added: false };
    if (!group && project.tabs.length) {
      const { groupId } = await openProject(id, { tab }, { focus: false });
      group = { id: groupId };
    }
    const groupId = await paused_(async () => {
      if (group) {
        await api.tabs.group({ tabIds: [tab.id], groupId: group.id });
        return group.id;
      }
      return withLock(async () => {
        const gid = await api.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
        await change((m, l) => ({ live: { ...Object.fromEntries(Object.entries(l).filter(([, pid]) => pid !== id)), [String(gid)]: id } }));
        await api.tabGroups.update(gid, { title: M.displayTitle(project), color: project.color, collapsed: false });
        return gid;
      });
    });
    // Moving a group can switch tabs; the tab you are on stays the one you see. A tab dragged in from
    // the open tabs is not the one you are on, so it is not brought forward.
    if (show) await api.tabs.update(tab.id, { active: true }).catch(() => {});
    await syncNow().catch(() => {});
    return { groupId, added: true };
  }

  // ---- welcome back --------------------------------------------------------------------

  async function startupRestore({ settle } = {}) {
    if (typeof settle === 'function') await settle().catch(() => {});
    await syncNow();
    const model = await readModel();
    const live = await readLive();
    const plan = M.restorePlan(model, await welcome(), Object.values(live));
    const restored = [];
    for (const id of plan.auto) {
      try { await openProject(id, null, { focus: false }); restored.push(id); } catch { /* one bad project never stops the rest */ }
    }
    await session.set({ [PENDING_KEY]: { offer: plan.offer, restored, at: now() } });
    if (plan.showPage) {
      const windowId = await targetWindow(null);
      await api.tabs.create({ windowId, url: api.runtime.getURL(WELCOME_PATH), active: true });
    }
    return { ...plan, restored };
  }

  // ---- messages ------------------------------------------------------------------------

  const str = (v, name) => (typeof v === 'string' ? v : refuse(`${name} is missing.`));
  const projectId = v => (typeof v === 'string' && /^p_[a-z0-9_]{1,40}$/i.test(v) ? v : refuse('That project is gone.'));
  const intOr = v => (Number.isInteger(v) ? v : refuse('That tab is gone.'));

  async function tabInProject(tabId) {
    const tab = await api.tabs.get(intOr(tabId)).catch(() => refuse('That tab is gone.'));
    const live = await readLive();
    if (!live[String(tab.groupId)]) refuse('That tab is not in a project.');
    return tab;
  }

  // A new project takes the color fewest projects have, in a fixed order, so the first few never match.
  const PICK = ['blue', 'purple', 'green', 'orange', 'pink', 'cyan', 'red', 'yellow'];
  function nextColor(model) {
    const used = new Map(PICK.map(c => [c, 0]));
    for (const p of M.ordered(model)) if (used.has(p.color)) used.set(p.color, used.get(p.color) + 1);
    return PICK.reduce((best, c) => (used.get(c) < used.get(best) ? c : best), PICK[0]);
  }

  const handlers = {
    'atlas.projects.state': (msg, sender) => state(sender),
    'atlas.projects.open': async (msg, sender) => ({ ok: true, ...(await openProject(projectId(msg.id), sender)) }),
    'atlas.projects.create': async (msg, sender) => {
      const title = M.cleanTitle(msg.title) || refuse('Give the project a name.');
      const project = await transact(model => {
        const color = M.COLORS.includes(msg.color) ? msg.color : nextColor(model);
        const made = M.create(model, { title, color }, { id: makeId(), now: now() });
        return { model: made.model, result: made.project };
      });
      // Made while on a website that is in no project: the project starts with that tab (BLD-78).
      let added = false;
      if (msg.withTab === true && Number.isInteger(sender?.tab?.id) && /^https?:/i.test(sender.tab.url || '')
        && !(await readLive())[String(sender.tab.groupId)]) {
        await addTabTo(project.id, sender.tab.id);
        added = true;
      } else if (msg.open !== false) await openProject(project.id, sender);
      return { ok: true, id: project.id, added };
    },
    'atlas.projects.update': async msg => {
      const id = projectId(msg.id);
      const patch = {};
      if (msg.title !== undefined) patch.title = M.cleanTitle(str(msg.title, 'A name')) || refuse('Give the project a name.');
      if (msg.next !== undefined) patch.next = M.cleanTitle(str(msg.next, 'The next step'), 200);
      if (msg.color !== undefined) patch.color = M.COLORS.includes(msg.color) ? msg.color : refuse('Pick one of Chrome\'s group colors.');
      await withLock(async () => {
        await change(model => ({ model: M.update(model, id, patch, { now: now() }) }));
        const groupId = Object.entries(await readLive()).find(([, pid]) => pid === id)?.[0];
        if (groupId && (patch.title || patch.color)) await api.tabGroups.update(Number(groupId), { ...(patch.title ? { title: patch.title } : {}), ...(patch.color ? { color: patch.color } : {}) }).catch(() => {});
      });
      return { ok: true };
    },
    'atlas.projects.move': async msg => {
      const id = projectId(msg.id);
      await transact(model => ({ model: M.move(model, id, Number.isInteger(msg.toIndex) ? msg.toIndex : refuse('Where should it go?')) }));
      return { ok: true };
    },
    'atlas.projects.setRestore': async msg => {
      const id = projectId(msg.id);
      await transact(model => ({ model: M.setRestore(model, id, msg.restore) }));
      return { ok: true };
    },
    // Removes the project from Atlas. Its open tabs stay open, out of any group.
    'atlas.projects.remove': async msg => {
      const id = projectId(msg.id);
      await withLock(async () => {
        const before = await readModel();
        if (!M.get(before, id)) return;
        const live = await readLive();
        const { groups, tabs, skip } = await snapshot();
        // Capture the group's latest tabs under the same lock, before it can be ungrouped.
        const synced = M.syncLive(before, { groups, tabs, live, skip }, { now: now(), makeId, newTabPage: newTabPage() });
        const project = M.get(synced.model, id);
        const groupIds = Object.keys(synced.live).filter(gid => synced.live[gid] === id);
        const openTabs = tabs.filter(tab => groupIds.includes(String(tab.groupId)));
        const index = synced.model.order.indexOf(id);
        const prior = (await Trash.list(local)).find(row => row.kind === 'project' && !row.restoredId
          && row.index === index && same(row.project, project));
        if (!prior) await Trash.put(local, { id: globalThis.crypto.randomUUID(), kind: 'project', at: now(),
          title: M.displayTitle(project), project, index });
        // Checkpoint the fresh tabs before ungrouping. If interrupted here, the next
        // attempt uses the same trash row even though Chrome no longer has the group.
        if (openTabs.length) {
          if (!same(synced.model, before)) await local.set({ [M.STORAGE_KEY]: synced.model });
          // Chrome refuses while a tab is being dragged, or if one just closed. Try what is left once more, then go on:
          // the project is already in Recently removed, and its tabs stay open either way.
          await api.tabs.ungroup(openTabs.map(tab => tab.id)).catch(async () => {
            await new Promise(resolve => setTimeout(resolve, 250));
            const left = (await api.tabs.query({})).filter(tab => groupIds.includes(String(tab.groupId)));
            if (left.length) await api.tabs.ungroup(left.map(tab => tab.id));
          }).catch(() => {});
        }
        // A group Chrome still holds is marked before its project goes, so no sync makes it a project again.
        const stuck = new Set((await api.tabs.query({})).map(tab => tab.groupId));
        const held = groupIds.map(Number).filter(gid => stuck.has(gid));
        if (held.length) {
          await session.set({ [RELEASE_KEY]: [...new Set([...await releasing(), ...held])] });
          releaseTries = 0;
          scheduleSync();
        }
        // The link to the group goes first: with no link, a marked group is left alone even if Atlas stops here.
        if (!same(live, synced.live) || groupIds.length) {
          await writeLive(Object.fromEntries(Object.entries(synced.live).filter(([, pid]) => pid !== id)));
        }
        await local.set({ [M.STORAGE_KEY]: M.remove(synced.model, id) });
      });
      return { ok: true };
    },
    'atlas.projects.close': async msg => ({ ok: true, ...(await closeProject(projectId(msg.id))) }),
    'atlas.projects.activateTab': async msg => {
      const tab = await tabInProject(msg.tabId);
      await api.tabs.update(tab.id, { active: true });
      await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { ok: true };
    },
    'atlas.projects.openTab': async (msg, sender) => {
      const url = str(msg.url, 'The address');
      if (!/^https?:\/\//i.test(url) || url.length > 4096) refuse('Atlas can only open a website.');
      await openInProject(projectId(msg.id), url, sender);
      return { ok: true };
    },
    'atlas.projects.closeTab': async msg => {
      const tab = await tabInProject(msg.tabId);
      await api.tabs.remove(tab.id);
      return { ok: true };
    },
    // "Add this tab": the tab the sidebar is drawn in joins the project, or, dragged from the
    // sidebar's open tabs, the tab named by tabId.
    'atlas.projects.addTab': async (msg, sender) => {
      const id = projectId(msg.id);
      const tabId = msg.tabId === undefined ? sender?.tab?.id : msg.tabId;
      if (!Number.isInteger(tabId)) refuse('Open a website first.');
      return { ok: true, ...(await addTabTo(id, tabId, { show: tabId === sender?.tab?.id })) };
    },
    'atlas.projects.newPage': async (msg, sender) => {
      const id = projectId(msg.id);
      const { doc, url } = await withLock(async () => {
        if (!M.get(await readModel(), id)) refuse('That project is gone.');
        const created = await Pages.createPage(api.runtime, local, 'blank');
        await change(m => ({ model: M.addPage(m, id, created.doc.id) }));
        return created;
      });
      if (msg.inPlace) await setSidebar({ note: doc.id });
      else await openInProject(id, url, sender);
      return { ok: true, pageId: doc.id };
    },
    'atlas.projects.openPage': async (msg, sender) => {
      const id = projectId(msg.id);
      const model = await readModel();
      const project = M.get(model, id) || refuse('That project is gone.');
      if (!project.pageIds.includes(msg.pageId)) refuse('That page is not in this project.');
      if (msg.inPlace) await setSidebar({ note: msg.pageId });
      else await openInProject(id, Pages.pageUrl(api.runtime, msg.pageId), sender);
      return { ok: true };
    },
    // A note typed in the sidebar: added to the bottom of the project's Page (the one the
    // sidebar names, or a new "Notes" Page when the project has none) with a link to the site
    // it was typed on, and saved as that Page's last line so opening it lands there. The Page
    // is not opened; the sidebar offers that.
    'atlas.projects.quickNote': async (msg, sender) => {
      const id = projectId(msg.id);
      const text = typeof msg.text === 'string' ? msg.text.slice(0, 20000) : '';
      if (!text.trim()) refuse('Type a note first.');
      const project = M.get(await readModel(), id) || refuse('That project is gone.');
      let pageId = msg.pageId ?? null;
      if (pageId !== null && !project.pageIds.includes(pageId)) refuse('That page is not in this project.');
      // No Page chosen: the project's Page changed most recently, or a new "Notes" Page.
      if (pageId === null) {
        let best = null;
        for (const candidate of project.pageIds) {
          const doc = await Pages.read(local, candidate);
          if (doc && (!best || (doc.updatedAt || 0) > (best.updatedAt || 0))) best = doc;
        }
        pageId = best?.id ?? null;
      }
      if (pageId === null) {
        pageId = await withLock(async () => {
          if (!M.get(await readModel(), id)) refuse('That project is gone.');
          const { doc } = await Pages.createPage(api.runtime, local, 'blank', { title: 'Notes' });
          await change(m => ({ model: M.addPage(m, id, doc.id) }));
          return doc.id;
        });
      }
      const source = /^https?:/i.test(sender?.tab?.url || '') ? { url: sender.tab.url, title: sender.tab.title || '' } : null;
      // Whether the note landed is decided inside the page lock, on the copy the note was added
      // to: an editor save in another tab can move the revision without the note being added.
      let added = null;
      const stored = await Pages.mutate(local, pageId, doc => {
        const next = appendNote(doc, text, { source });
        added = next !== doc ? next.blocks.at(-1)?.id ?? null : null;
        return next;
      });
      if (!stored) refuse('That page is gone.');
      if (!added || !stored.blocks.some(block => block.id === added)) refuse('That page is full.');
      await Pages.writeLastBlock(local, pageId, added);
      return { ok: true, pageId, title: stored.title || 'Untitled' };
    },
    'atlas.projects.restoreMany': async (msg, sender) => {
      const ids = Array.isArray(msg.ids) ? msg.ids.map(projectId) : refuse('Pick the projects to bring back.');
      // from: { [projectId]: at } brings a project back from one of its earlier points.
      const from = msg.from && typeof msg.from === 'object' ? msg.from : {};
      const opened = [];
      const missed = [];
      for (const id of ids) {
        try {
          const at = from[id];
          if (Number.isFinite(at) && !Object.values(await readLive()).includes(id)) {
            await transact(model => ({ model: M.rewind(model, id, at, { now: now() }) }));
          }
          await openProject(id, sender, { focus: false });
          opened.push(id);
        } catch { missed.push(id); /* one bad project never stops the rest */ }
      }
      await session.set({ [PENDING_KEY]: { offer: [], restored: opened, at: now() } });
      return { ok: true, opened, missed };
    },
    'atlas.welcome.get': async () => ({ ok: true, welcome: await welcome() }),
    'atlas.welcome.set': async msg => {
      if (!M.WELCOME_MODES.includes(msg.mode)) refuse('Pick ask, all or none.');
      await local.set({ [M.WELCOME_KEY]: M.normalizeWelcome({ mode: msg.mode, summaryAfterAll: msg.summaryAfterAll === true }) });
      return { ok: true };
    },
    'atlas.welcome.pending': async () => {
      const pending = (await session.get(PENDING_KEY))[PENDING_KEY] || { offer: [], restored: [] };
      const model = await readModel();
      const live = Object.values(await readLive());
      const pick = ids => (Array.isArray(ids) ? ids : []).map(id => model.projects[id]).filter(Boolean)
        .map(p => ({ id: p.id, title: M.displayTitle(p), color: p.color, tabs: p.tabs.length, pages: p.pageIds.length, restore: p.restore, updatedAt: p.updatedAt, open: live.includes(p.id) }));
      return { ok: true, offer: pick(pending.offer), restored: pick(pending.restored), welcome: await welcome(), closedAt: await closedAt() };
    },
    'atlas.welcome.dismiss': async () => { await session.set({ [PENDING_KEY]: { offer: [], restored: [], at: now() } }); return { ok: true }; },
    'atlas.sidebar.set': async (msg, sender) => {
      await setSidebar(msg, { site: !fromExtensionPage(sender) });
      return { ok: true };
    },
  };

  // A website's content script may move, fold or resize the panels and close the note, but
  // only Atlas's own pages choose which note is shown.
  function setSidebar(msg, { site = false } = {}) {
    return withLock(async () => {
      const next = { ...await sidebar() };
      if (typeof msg.shown === 'boolean') next.shown = msg.shown;
      if (typeof msg.folded === 'boolean') next.folded = msg.folded;
      if (Number.isFinite(msg.width)) next.width = msg.width;
      if (Number.isFinite(msg.noteWidth)) next.noteWidth = msg.noteWidth;
      if (typeof msg.bare === 'boolean') next.bare = msg.bare;
      if (msg.note === null || (!site && typeof msg.note === 'string')) next.note = msg.note;
      await local.set({ [M.SIDEBAR_KEY]: M.normalizeSidebar(next) });
    });
  }

  const fromExtensionPage = sender => typeof sender?.url === 'string' && sender.url.startsWith(extensionOrigin());

  async function openInProject(id, url, sender) {
    const { groupId } = await openProject(id, sender, { focus: false });
    const tabs = (await api.tabs.query({})).filter(t => t.groupId === groupId);
    const already = tabs.find(t => (t.url || t.pendingUrl) === url);
    if (already) {
      await api.tabs.update(already.id, { active: true });
      return;
    }
    const windowId = tabs[0]?.windowId ?? await targetWindow(sender);
    await paused_(async () => {
      const tab = await api.tabs.create({ windowId, url, active: true });
      await api.tabs.group({ tabIds: [tab.id], groupId });
    });
  }

  // A tab reminder coming due: its tab opens behind what the person is doing, in its project when that
  // project is open. A closed project stays closed, so one reminder never brings back all its tabs.
  async function openTabQuietly(url, id) {
    const live = await readLive();
    const groupId = id ? Number(Object.entries(live).find(([, pid]) => pid === id)?.[0]) : NaN;
    const group = Number.isInteger(groupId) ? (await api.tabs.query({})).filter(t => t.groupId === groupId) : [];
    if (group.some(t => (t.url || t.pendingUrl) === url)) return true;
    const windows = group.length ? null : (await api.windows.getAll({ windowTypes: ['normal'] })).filter(w => !w.incognito);
    const windowId = group[0]?.windowId ?? (windows.find(w => w.focused) || windows[0])?.id;
    if (!Number.isInteger(windowId)) return false;
    await paused_(async () => {
      const tab = await api.tabs.create({ windowId, url, active: false });
      if (group.length) await api.tabs.group({ tabIds: [tab.id], groupId });
    });
    return true;
  }

  function trusted(sender, type) {
    if (!sender || sender.id !== api.runtime.id) return false;
    const fromPage = typeof sender.url === 'string' && sender.url.startsWith(extensionOrigin());
    if (fromPage) return true;
    // Atlas's content script on a website may only move the sidebar.
    return type === 'atlas.sidebar.set' && Boolean(sender.tab);
  }

  function onMessage(message, sender, respond) {
    const type = message?.type;
    if (typeof type !== 'string' || !PAGE_MESSAGES.has(type)) return false;
    if (!trusted(sender, type)) { respond({ ok: false, error: { message: 'Atlas only answers its own pages.', refusal: true } }); return false; }
    Promise.resolve().then(() => handlers[type](message, sender))
      .then(respond, error => respond({ ok: false, error: { message: error?.message || 'Something went wrong.', refusal: error instanceof Refusal || error instanceof M.ProjectsError } }));
    return true;
  }

  function toggleSidebar() {
    return withLock(async () => {
      const current = await sidebar();
      await local.set({ [M.SIDEBAR_KEY]: M.normalizeSidebar({ ...current, shown: !current.shown }) });
      return !current.shown;
    });
  }

  async function clickedToolbar(tab) {
    const url = tab?.url || tab?.pendingUrl || '';
    // The sidebar is drawn on websites and on a Page in its own tab, so there the button shows or
    // hides it.
    if (!url || url.split(/[?#]/)[0] === api.runtime.getURL(Pages.PAGE_PATH)) return toggleSidebar();
    if (/^https?:/i.test(url)) {
      if (!api.scripting?.executeScript || !Number.isInteger(tab?.id)) return toggleSidebar();
      // The button shows or hides the sidebar only where it is drawn: hiding it from a page that shows
      // nothing would turn Atlas off on every site out of sight (BLD-103). The page answers for itself,
      // since the content script sets its flag only on an HTML page it draws on.
      let probe = null;
      try {
        const found = await api.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({ live: globalThis.__atlasOnPageSidebar === true, html: /html/i.test(document.contentType || 'text/html') }),
        });
        probe = found?.[0]?.result || null;
      } catch {
        // Chrome keeps add-ons out of this page: the Web Store, a network error page.
      }
      if (probe?.live) return toggleSidebar();
      if (probe?.html) {
        // Tabs already open when Atlas was installed or updated have no declared content script. A click
        // there puts one in and always shows the sidebar; the toggle's hidden state would look broken.
        try {
          await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['onpage/content.js'] });
          await setSidebar({ shown: true });
          return true;
        } catch {
          // The page went away or became one Atlas cannot draw on: open the latest Page below.
        }
      }
      // A PDF, a JSON or plain-text page, or one Chrome keeps add-ons out of: nothing can be drawn
      // there, so the button opens your latest Page, as it does on Chrome's own pages.
    }
    // Chrome keeps add-ons off its own pages (its new tab, settings, the Web Store), and Atlas's
    // Settings, Welcome back and Import pages carry no sidebar, so there the button opens your
    // latest Page in its own tab instead, where the sidebar shows; with no Pages yet it starts one.
    await setSidebar({ shown: true });
    const pageId = await latestPageId();
    const target = pageId ? Pages.pageUrl(api.runtime, pageId) : (await Pages.createPage(api.runtime, local, 'blank')).url;
    await api.tabs.create({ ...(Number.isInteger(tab?.windowId) ? { windowId: tab.windowId } : {}), url: target, active: true });
    return true;
  }
  async function latestPageId() {
    const all = await select(local, key => key.startsWith(Pages.KEY_PREFIX));
    let best = null;
    for (const [key, doc] of Object.entries(all || {})) {
      if (!key.startsWith(Pages.KEY_PREFIX) || !doc || typeof doc !== 'object') continue;
      const id = key.slice(Pages.KEY_PREFIX.length);
      if (Pages.validId(id) && (!best || (doc.updatedAt || 0) > best.at)) best = { id, at: doc.updatedAt || 0 };
    }
    return best?.id || null;
  }

  function onRemoved(tabId, info) {
    if (info?.isWindowClosing) return; // Chrome is closing a window: keep the saved tabs as they were
    scheduleSync();
  }
  function onUpdated(tabId, change) {
    if (change && ('url' in change || 'title' in change || 'groupId' in change || 'pinned' in change || change.status === 'complete')) scheduleSync();
  }

  function listen() {
    api.runtime.onMessage.addListener(onMessage);
    api.tabs.onCreated?.addListener(scheduleSync);
    api.tabs.onRemoved?.addListener(onRemoved);
    api.tabs.onUpdated?.addListener(onUpdated);
    api.tabs.onMoved?.addListener(scheduleSync);
    api.tabs.onAttached?.addListener(scheduleSync);
    api.tabs.onDetached?.addListener(scheduleSync);
    api.tabGroups?.onCreated?.addListener(scheduleSync);
    api.tabGroups?.onUpdated?.addListener(scheduleSync);
    api.tabGroups?.onRemoved?.addListener(scheduleSync);
    api.tabGroups?.onMoved?.addListener(scheduleSync);
    // The toolbar button always does something you can see. On a website it shows or hides the
    // sidebar; Chrome keeps add-ons off its own pages (settings, the Web Store, its new
    // tab), so there it opens your latest Page in its own tab, with the sidebar showing.
    api.action?.onClicked?.addListener(tab => { void clickedToolbar(tab).catch(() => {}); });
    // Alt+Shift+S does the same as the toolbar button for the tab in front, so on Chrome's new tab it
    // opens your latest Page instead of hiding the sidebar on every site out of sight.
    api.commands?.onCommand?.addListener(command => {
      if (command !== 'toggle-sidebar') return;
      void api.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => clickedToolbar(tab)).catch(() => {});
    });
    api.alarms?.onAlarm?.addListener(alarm => { if (alarm?.name === SEEN_ALARM) void markSeen().catch(() => {}); });
    if (api.alarms?.get) {
      void (async () => { if (!(await api.alarms.get(SEEN_ALARM))) await api.alarms.create(SEEN_ALARM, { periodInMinutes: 1 }); })().catch(() => {});
    }
  }

  return { listen, onMessage, withLock, syncNow, syncLocked, markSeen, closedAt, scheduleSync, startupRestore, openProject, closeProject, openTabQuietly, toggleSidebar, state, readModel, readLive, handlers };
}

function safeIcon(url) {
  return typeof url === 'string' && /^(https:|data:image\/)/.test(url) && url.length < 8192 ? url : '';
}

let service = null;
export function initProjectsBackground({ api = globalThis.chrome, projects, settle, beforeStart, beforeUpgrade } = {}) {
  if (service) return service;
  service = projects || createProjectsService({ api });
  service.listen();
  api.runtime.onStartup.addListener(() => Promise.resolve().then(() => beforeStart?.())
    .then(() => service.startupRestore({ settle })).catch(() => {}));
  api.runtime.onInstalled.addListener(details => (async () => {
    await beforeStart?.();
    if (details?.reason === 'update') await beforeUpgrade?.();
    await service.syncNow().catch(() => {});
    // A tab that is still loading can hold its injection open, so nothing waits for it.
    void injectIntoOpenTabs(api).catch(() => {});
    // A --load-extension browser reports install on each start, never onStartup.
    if (details?.reason === 'install' && (await service.readModel().catch(() => null))?.order.length) await service.startupRestore({ settle }).catch(() => {});
    if (details?.reason === 'update') {
      await narrowOldDefaults(api.storage.local).catch(() => {});
      await retireOldNewTab(api).catch(() => {});
    }
  })().catch(() => {}));
  // The IDB recovery check also lets the update event register its snapshot before mirroring.
  void Promise.resolve().then(() => beforeStart?.()).then(() => beforeUpgrade?.()).then(() => service.syncNow()).catch(() => {});
  return service;
}
// Chrome does not run a newly installed or updated extension's declared content scripts in tabs that
// were already open. Injection is per tab because some pages refuse it; one failure must not keep the
// sidebar out of every other tab.
export async function injectIntoOpenTabs(api = chrome) {
  if (!api.scripting?.executeScript || !api.tabs?.query) return;
  const tabs = await api.tabs.query({});
  await Promise.all(tabs.map(async tab => {
    const url = tab?.url || tab?.pendingUrl || '';
    if (!/^https?:/i.test(url) || tab.discarded || !Number.isInteger(tab.id)) return;
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['onpage/content.js'] }).catch(() => {});
  }));
}

export async function narrowOldDefaults(storage = chrome.storage.local) {
  const KEY = 'atlas.sidebar';
  const ONCE = 'atlas.sidebar.layout';
  const got = await storage.get([KEY, ONCE]);
  const stored = got[KEY];
  if (!stored || typeof stored !== 'object') { await storage.set({ [ONCE]: 2 }); return; }
  const next = { ...stored };
  if (stored.width === 300) next.width = M.SIDEBAR_DEFAULT;
  if (stored.noteWidth === 400 || stored.noteWidth === 340) next.noteWidth = M.NOTE_DEFAULT;
  // 2026-11-28: the list starts as its strip and opens on hover. Moved over once, so someone who
  // pins it open afterwards keeps it open through later updates.
  if ((got[ONCE] || 0) < 2) next.folded = true;
  const changed = next.width !== stored.width || next.noteWidth !== stored.noteWidth || next.folded !== stored.folded;
  await storage.set(changed ? { [KEY]: next, [ONCE]: 2 } : { [ONCE]: 2 });
}
// 0.4.1 retired Atlas's new tab page (Drew, 2026-11-30). A tab still showing it after the update
// would be a missing page, so it becomes Chrome's own new tab, and the old page's shortcuts go.
export async function retireOldNewTab(api = chrome) {
  const old = api.runtime.getURL(NEWTAB_PATH);
  const tabs = await api.tabs.query({});
  for (const tab of tabs) {
    if ((tab.url || tab.pendingUrl || '').split(/[?#]/)[0] === old) await api.tabs.update(tab.id, { url: 'chrome://newtab/' }).catch(() => {});
  }
  await api.storage.local.remove(['atlas.ntp.shortcuts', 'atlas.ntp.hidden']);
}
export const toggleSidebar = () => (service ? service.toggleSidebar() : Promise.resolve(false));
