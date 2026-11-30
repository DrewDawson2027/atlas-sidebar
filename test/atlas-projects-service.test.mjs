// BLD-19: the projects service against the Chromium-shaped fake. It checks that Chrome tab
// groups become saved projects, that a project outlives its group, that Welcome back follows
// the setting at startup, and that only Atlas's own pages can drive it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeChrome, senderForPage, senderForContentScript, sendMessage, extensionUrl } from './atlas-sessions-fake-chrome.mjs';
import { createProjectsService, retireOldNewTab, NEWTAB_PATH, PENDING_KEY, WELCOME_PATH, SEEN_KEY, SEEN_ALARM } from '../extension/projects/projects-service.js';
import * as M from '../extension/projects/projects-model.js';

const SIDEBAR = senderForPage('onpage/sidebar.html', { tab: { id: 1, windowId: 1, groupId: -1 } });

function setup(layout, opts = {}) {
  const chrome = createFakeChrome();
  if (layout) chrome.seed(layout);
  chrome.action = { onClicked: { listeners: [], addListener(fn) { this.listeners.push(fn); } } };
  chrome.commands = { onCommand: { listeners: [], addListener(fn) { this.listeners.push(fn); } } };
  chrome.tabs.ungroup = async ids => { for (const id of [].concat(ids)) chrome.model.tabs.get(id).groupId = -1; };
  let n = 0;
  const timers = [];
  const service = createProjectsService({
    api: chrome,
    locks: null,
    now: () => 1000,
    makeId: () => `p_test${++n}`,
    setTimer: fn => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
    ...opts,
  });
  service.listen();
  return { chrome, service, timers };
}

const send = (chrome, message, sender = SIDEBAR) => sendMessage(chrome, message, sender);
const saved = async chrome => M.normalize((await chrome.storage.local.get(M.STORAGE_KEY))[M.STORAGE_KEY]);

const TWO_GROUPS = [{
  focused: true,
  tabs: [
    { url: 'https://a.com', title: 'A', group: 'r', active: true },
    { url: 'https://b.com', title: 'B', group: 'r' },
    { url: 'https://c.com', title: 'C', group: 't' },
    { url: 'https://loose.com', title: 'Loose' },
  ],
  groups: { r: { title: 'Research', color: 'blue' }, t: { title: 'Trip', color: 'green' } },
}];

test('sync turns each open tab group into a saved project and keeps it after the group closes', async () => {
  const { chrome, service } = setup(TWO_GROUPS);
  await service.syncNow();
  let model = await saved(chrome);
  assert.deepEqual(M.ordered(model).map(p => [p.title, p.color, p.tabs.map(t => t.url)]), [
    ['Research', 'blue', ['https://a.com', 'https://b.com']],
    ['Trip', 'green', ['https://c.com']],
  ]);
  // Close the Trip group's only tab, as a person would.
  const trip = [...chrome.model.tabs.values()].find(t => t.url === 'https://c.com');
  await chrome.tabs.remove(trip.id);
  await service.syncNow();
  model = await saved(chrome);
  assert.equal(M.ordered(model)[1].tabs[0].url, 'https://c.com', 'the project keeps its last tabs');
  assert.equal(Object.values(await service.readLive()).length, 1);
});

test('a window closing does not trim saved tabs, and tab events schedule one sync', async () => {
  const { chrome, service, timers } = setup(TWO_GROUPS);
  await service.syncNow();
  timers.length = 0;
  const [first] = [...chrome.model.tabs.values()];
  chrome.tabs.onRemoved.dispatch(first.id, { windowId: 1, isWindowClosing: true });
  assert.equal(timers.length, 0, 'window closing is ignored');
  chrome.tabs.onUpdated.dispatch(first.id, { title: 'new' }, first);
  chrome.tabs.onUpdated.dispatch(first.id, { audible: true }, first);
  assert.equal(timers.length, 1, 'only a change worth saving schedules a sync');
});

test('open rebuilds a closed project as a named, colored group and binds it', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://x.com', active: true }], groups: {} }]);
  await chrome.storage.local.set({ [M.STORAGE_KEY]: M.create(M.emptyModel(), { title: 'Thesis', color: 'purple', tabs: [{ url: 'https://1.com', title: '1' }, { url: 'https://2.com', title: '2' }] }, { id: 'p_thesis' }).model });
  const out = await send(chrome, { type: 'atlas.projects.open', id: 'p_thesis' });
  assert.equal(out.ok, true);
  assert.equal(out.opened, true);
  const group = chrome.model.groups.get(out.groupId);
  assert.deepEqual([group.title, group.color], ['Thesis', 'purple']);
  const tabs = [...chrome.model.tabs.values()].filter(t => t.groupId === out.groupId).map(t => t.url);
  assert.deepEqual(tabs, ['https://1.com', 'https://2.com']);
  assert.deepEqual(await service.readLive(), { [out.groupId]: 'p_thesis' });
  // Opening again focuses instead of duplicating.
  const again = await send(chrome, { type: 'atlas.projects.open', id: 'p_thesis' });
  assert.equal(again.opened, false);
  assert.equal([...chrome.model.tabs.values()].filter(t => t.groupId === out.groupId).length, 2);
});

test('two opens at once (a double-click, or a click during Welcome back) build one group and one project', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://x.com', active: true }], groups: {} }]);
  await chrome.storage.local.set({ [M.STORAGE_KEY]: M.create(M.emptyModel(), { title: 'Thesis', color: 'purple', tabs: [{ url: 'https://1.com', title: '1' }, { url: 'https://2.com', title: '2' }] }, { id: 'p_thesis' }).model });
  const [a, b] = await Promise.all([
    send(chrome, { type: 'atlas.projects.open', id: 'p_thesis' }),
    send(chrome, { type: 'atlas.projects.open', id: 'p_thesis' }),
  ]);
  assert.deepEqual([a.opened, b.opened], [true, false]);
  assert.equal(a.groupId, b.groupId);
  await service.syncNow();
  assert.deepEqual([...chrome.model.tabs.values()].map(t => t.url).sort(), ['https://1.com', 'https://2.com', 'https://x.com']);
  const model = await saved(chrome);
  assert.deepEqual(M.ordered(model).map(p => p.id), ['p_thesis']);
});

test('close saves, closes the group tabs, keeps the project, and never closes the last window', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://a.com', group: 'g', active: true }], groups: { g: { title: 'Solo', color: 'red' } } }]);
  await service.syncNow();
  const [id] = (await saved(chrome)).order;
  const out = await send(chrome, { type: 'atlas.projects.close', id });
  assert.equal(out.closed, true);
  const left = [...chrome.model.tabs.values()];
  assert.equal(left.length, 1, 'a new tab keeps the window open');
  assert.equal(left[0].groupId ?? -1, -1);
  assert.equal((await saved(chrome)).projects[id].tabs[0].url, 'https://a.com');
});

test('create, rename, recolor, reorder, restore choice and remove', async () => {
  const { chrome, service } = setup(TWO_GROUPS);
  await service.syncNow();
  const made = await send(chrome, { type: 'atlas.projects.create', title: '  Job hunt ', color: 'orange' });
  assert.equal(made.ok, true);
  let model = await saved(chrome);
  assert.equal(model.projects[made.id].title, 'Job hunt');
  const live = await service.readLive();
  const gid = Object.entries(live).find(([, p]) => p === made.id)[0];
  assert.equal(chrome.model.groups.get(Number(gid)).title, 'Job hunt', 'a new project opens as its own group');
  const inGroup = [...chrome.model.tabs.values()].filter(t => t.groupId === Number(gid)).map(t => t.url);
  assert.deepEqual(inGroup, ['chrome://newtab/'], 'an empty project opens on Chrome\'s own new tab, never an empty Atlas Home');

  await send(chrome, { type: 'atlas.projects.update', id: made.id, title: 'Jobs', color: 'cyan' });
  assert.deepEqual([chrome.model.groups.get(Number(gid)).title, chrome.model.groups.get(Number(gid)).color], ['Jobs', 'cyan']);
  await send(chrome, { type: 'atlas.projects.move', id: made.id, toIndex: 0 });
  await send(chrome, { type: 'atlas.projects.setRestore', id: made.id, restore: 'always' });
  model = await saved(chrome);
  assert.equal(model.order[0], made.id);
  assert.equal(model.projects[made.id].restore, 'always');
  const bad = await send(chrome, { type: 'atlas.projects.setRestore', id: made.id, restore: 'sometimes' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.refusal, true);

  const research = model.order.find(id => model.projects[id].title === 'Research');
  await send(chrome, { type: 'atlas.projects.remove', id: research });
  model = await saved(chrome);
  assert.equal(model.projects[research], undefined);
  assert.ok([...chrome.model.tabs.values()].some(t => t.url === 'https://a.com' && t.groupId === -1), 'its tabs stay open, ungrouped');
});

test('a project made from the sidebar is only saved: no tab and no group open', async () => {
  const { chrome, service } = setup(TWO_GROUPS);
  await service.syncNow();
  const before = chrome.model.tabs.size;
  const made = await send(chrome, { type: 'atlas.projects.create', title: 'Essay', open: false });
  assert.equal(made.ok, true);
  assert.equal((await saved(chrome)).projects[made.id].title, 'Essay');
  assert.equal(chrome.model.tabs.size, before, 'no new tab');
  assert.ok(!Object.values(await service.readLive()).includes(made.id), 'no group');
});

test('a new Page made in place opens beside the site, not in a new tab', async () => {
  const { chrome, service } = setup(TWO_GROUPS);
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const before = chrome.model.tabs.size;
  const out = await send(chrome, { type: 'atlas.projects.newPage', id: research, inPlace: true });
  assert.equal(out.ok, true);
  assert.deepEqual((await saved(chrome)).projects[research].pageIds, [out.pageId]);
  assert.equal(chrome.model.tabs.size, before, 'no new tab');
  assert.equal((await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY].note, out.pageId, 'the note panel shows it');

  await send(chrome, { type: 'atlas.sidebar.set', note: null });
  const again = await send(chrome, { type: 'atlas.projects.openPage', id: research, pageId: out.pageId, inPlace: true });
  assert.equal(again.ok, true);
  assert.equal(chrome.model.tabs.size, before, 'opening it again adds no tab');
  assert.equal((await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY].note, out.pageId);
});

test('a new Page joins the project and opens inside its group', async () => {
  const { chrome, service } = setup(TWO_GROUPS);
  await service.syncNow();
  const model = await saved(chrome);
  const research = model.order[0];
  const out = await send(chrome, { type: 'atlas.projects.newPage', id: research });
  assert.equal(out.ok, true);
  assert.deepEqual((await saved(chrome)).projects[research].pageIds, [out.pageId]);
  const gid = Number(Object.entries(await service.readLive()).find(([, p]) => p === research)[0]);
  assert.ok([...chrome.model.tabs.values()].some(t => t.groupId === gid && t.url.includes(`id=${out.pageId}`)));
  const st = await send(chrome, { type: 'atlas.projects.state' });
  assert.equal(st.pages[out.pageId].title, 'Untitled');
  assert.equal(st.open[research].tabs.length, 3);
});

test('only Atlas pages may drive projects; a website content script may only move the sidebar', async () => {
  const { chrome } = setup(TWO_GROUPS);
  const site = senderForContentScript('https://evil.example/');
  const denied = await send(chrome, { type: 'atlas.projects.create', title: 'x' }, site);
  assert.equal(denied.ok, false);
  const other = await send(chrome, { type: 'atlas.projects.state' }, { id: 'someone-else', url: 'chrome-extension://someone-else/x.html' });
  assert.equal(other.ok, false);
  const moved = await send(chrome, { type: 'atlas.sidebar.set', width: 9999, folded: true, evil: 1 }, site);
  assert.equal(moved.ok, true);
  assert.deepEqual((await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY], { shown: true, folded: true, width: M.SIDEBAR_MAX, note: null, noteWidth: M.NOTE_DEFAULT, bare: false });
  // A website may close the note panel or resize it, but never choose which page it shows.
  await chrome.storage.local.set({ [M.SIDEBAR_KEY]: { note: 'page-mine' } });
  await send(chrome, { type: 'atlas.sidebar.set', note: 'page-other', noteWidth: 500 }, site);
  let s = (await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY];
  assert.deepEqual([s.note, s.noteWidth], ['page-mine', 500]);
  await send(chrome, { type: 'atlas.sidebar.set', note: null }, site);
  s = (await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY];
  assert.equal(s.note, null);
  assert.equal(await sendMessage(chrome, { type: 'atlas.unrelated' }, SIDEBAR), undefined, 'other messages are left to other listeners');
});

test('the toolbar button flips shown', async () => {
  const { chrome } = setup();
  chrome.action.onClicked.listeners[0]();
  await new Promise(r => setTimeout(r, 0));
  assert.equal((await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY].shown, false);
});

// Drew, 2026-11-26: clicking the Atlas button on a Chrome page did nothing he could see.
// A Chrome page, its own new tab included (Atlas replaces no new tab since 2026-11-30), opens your
// latest Page in its own tab, or starts one when there are none.
test('the toolbar button: a website flips shown, a Chrome page opens your latest Page with the sidebar', async () => {
  const { chrome } = setup([{ focused: true, tabs: [{ url: 'https://a.com', active: true }, { url: 'chrome://settings/' }], groups: {} }]);
  const [site, settings] = [...chrome.model.tabs.values()];
  const shown = async () => (await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY]?.shown;
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
  const newest = () => [...chrome.model.tabs.values()].at(-1);
  chrome.action.onClicked.listeners[0](site); await tick();
  assert.equal(await shown(), false, 'a website toggles it off');
  let before = chrome.model.tabs.size;
  chrome.action.onClicked.listeners[0](settings); await tick();
  assert.equal(await shown(), true, 'a Chrome page turns it on');
  assert.equal(chrome.model.tabs.size, before + 1, 'and opens a tab');
  assert.match(newest().url, /\/pages\/page\.html\?id=page-/, 'with a new Page when there are none');
  await chrome.storage.local.set({ 'atlas.page.old': { id: 'old', title: 'Old', blocks: [], updatedAt: 5 }, 'atlas.page.new': { id: 'new', title: 'New', blocks: [], updatedAt: 9e15 } });
  before = chrome.model.tabs.size;
  chrome.action.onClicked.listeners[0]({ ...site, url: 'chrome://new-tab-page/' }); await tick();
  assert.equal(chrome.model.tabs.size, before + 1, 'the new tab is a Chrome page too');
  assert.match(newest().url, /\/pages\/page\.html\?id=new$/, 'and opens the latest Page');
  assert.equal(await shown(), true);
  before = chrome.model.tabs.size;
  chrome.action.onClicked.listeners[0]({ ...site, url: 'chrome://newtab/' }); await tick();
  assert.equal(chrome.model.tabs.size, before + 1, 'chrome://newtab/ is Chrome\'s page as well');
  assert.match(newest().url, /\/pages\/page\.html\?id=new$/);
  assert.equal(await shown(), true);
});

// Code review, 2026-11-30: with Atlas's new tab gone, the button and Alt+Shift+S toggle only where the
// sidebar is drawn (websites and a Page in its own tab). Chrome's new tab and Atlas's Settings open the
// latest Page instead, so neither hides the sidebar out of sight.
test('the button and the shortcut toggle only where the sidebar shows', async () => {
  const { chrome } = setup([{ focused: true, tabs: [{ url: 'chrome://newtab/', active: true }], groups: {} }]);
  const shown = async () => (await chrome.storage.local.get(M.SIDEBAR_KEY))[M.SIDEBAR_KEY]?.shown;
  const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); };
  const newest = () => [...chrome.model.tabs.values()].at(-1);
  await chrome.storage.local.set({ 'atlas.page.new': { id: 'new', title: 'New', blocks: [], updatedAt: 9e15 } });
  let before = chrome.model.tabs.size;
  chrome.commands.onCommand.listeners[0]('toggle-sidebar'); await tick();
  assert.equal(chrome.model.tabs.size, before + 1, 'the shortcut on Chrome\'s new tab opens a tab');
  assert.match(newest().url, /\/pages\/page\.html\?id=new$/, 'with the latest Page');
  assert.notEqual(await shown(), false, 'and leaves the sidebar on');
  const [first] = [...chrome.model.tabs.values()];
  before = chrome.model.tabs.size;
  chrome.action.onClicked.listeners[0]({ ...first, url: chrome.runtime.getURL('projects/settings.html') }); await tick();
  assert.equal(chrome.model.tabs.size, before + 1, 'Atlas\'s Settings has no sidebar, so the button opens the latest Page');
  assert.notEqual(await shown(), false);
  before = chrome.model.tabs.size;
  chrome.action.onClicked.listeners[0]({ ...first, url: chrome.runtime.getURL('pages/page.html') + '?id=new' }); await tick();
  assert.equal(await shown(), false, 'a Page in its own tab toggles like a website');
  assert.equal(chrome.model.tabs.size, before, 'without opening a tab');
});

// A tab left on the retired new tab page after the update goes to Chrome's own new tab, and the old
// page's shortcuts are removed.
test('updating retires the old new tab page and its shortcuts', async () => {
  const { chrome } = setup([{ focused: true, tabs: [{ url: 'https://a.com', active: true }, { url: 'chrome://newtab/' }], groups: {} }]);
  const [, blank] = [...chrome.model.tabs.values()];
  chrome.model.tabs.get(blank.id).url = chrome.runtime.getURL(NEWTAB_PATH);
  await chrome.storage.local.set({ 'atlas.ntp.shortcuts': [{ url: 'https://x.com', title: 'X' }], 'atlas.ntp.hidden': ['https://y.com'], keep: 1 });
  await retireOldNewTab(chrome);
  assert.equal(chrome.model.tabs.get(blank.id).url, 'chrome://newtab/');
  assert.equal(chrome.model.tabs.get([...chrome.model.tabs.keys()][0]).url, 'https://a.com', 'other tabs stay');
  const left = await chrome.storage.local.get(['atlas.ntp.shortcuts', 'atlas.ntp.hidden', 'keep']);
  assert.deepEqual(left, { keep: 1 });
});

// Drew, 2026-11-26: three projects made together all came out pink.
test('new projects each get a different color until the colors run out', async () => {
  const { chrome } = setup();
  for (const title of ['One', 'Two', 'Three', 'Four']) await send(chrome, { type: 'atlas.projects.create', title });
  const model = await saved(chrome);
  const made = model.order.map(id => model.projects[id].color);
  assert.equal(new Set(made).size, 4, `four colors, saw ${made}`);
  assert.deepEqual(made.slice(0, 2).sort(), ['blue', 'purple'].sort());
});

async function startupWith(welcome, restoreOf = {}) {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'chrome://newtab/', active: true }], groups: {} }]);
  let model = M.emptyModel();
  for (const [id, title, restore] of [['p_f', 'Follow', 'follow'], ['p_a', 'Always', 'always'], ['p_n', 'Never', 'never']]) {
    model = M.create(model, { title, color: 'blue', tabs: [{ url: `https://${id}.com` }], restore: restoreOf[id] || restore }, { id }).model;
  }
  await chrome.storage.local.set({ [M.STORAGE_KEY]: model, [M.WELCOME_KEY]: welcome });
  const plan = await service.startupRestore();
  const urls = [...chrome.model.tabs.values()].map(t => t.url);
  return { chrome, service, plan, urls };
}

test('startup, ask: always-projects come back, the rest are offered on the Welcome back page', async () => {
  const { chrome, plan, urls } = await startupWith({ mode: 'ask' });
  assert.deepEqual(plan.restored, ['p_a']);
  assert.ok(urls.includes('https://p_a.com'));
  assert.ok(!urls.includes('https://p_f.com'));
  assert.ok(urls.includes(extensionUrl(WELCOME_PATH)), 'the Welcome back page opens');
  const pending = await sendMessage(chrome, { type: 'atlas.welcome.pending' }, senderForPage(WELCOME_PATH));
  assert.deepEqual(pending.offer.map(p => p.title), ['Follow']);
  assert.deepEqual(pending.restored.map(p => p.title), ['Always']);
  const back = await sendMessage(chrome, { type: 'atlas.projects.restoreMany', ids: ['p_f'] }, senderForPage(WELCOME_PATH));
  assert.deepEqual(back.opened, ['p_f']);
  assert.deepEqual((await chrome.storage.session.get(PENDING_KEY))[PENDING_KEY].offer, []);
});

test('startup, all: everything but never comes back; summary page only when asked for', async () => {
  const plain = await startupWith({ mode: 'all' });
  assert.deepEqual(plain.plan.restored, ['p_f', 'p_a']);
  assert.ok(!plain.urls.includes(extensionUrl(WELCOME_PATH)));
  assert.ok(!plain.urls.includes('https://p_n.com'));
  const summary = await startupWith({ mode: 'all', summaryAfterAll: true });
  assert.ok(summary.urls.includes(extensionUrl(WELCOME_PATH)));
});

test('startup, none: only always-projects; a group Chrome restored itself is not opened twice', async () => {
  const none = await startupWith({ mode: 'none' });
  assert.deepEqual(none.plan.restored, ['p_a']);
  assert.ok(!none.urls.includes(extensionUrl(WELCOME_PATH)));

  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://p_a.com', group: 'g', active: true }], groups: { g: { title: 'Always', color: 'blue' } } }]);
  await chrome.storage.local.set({ [M.STORAGE_KEY]: M.create(M.emptyModel(), { title: 'Always', color: 'blue', tabs: [{ url: 'https://p_a.com' }], restore: 'always' }, { id: 'p_a' }).model });
  const plan = await service.startupRestore();
  assert.deepEqual(plan.restored, []);
  assert.equal([...chrome.model.tabs.values()].length, 1);
});

test('Arc import creates projects without opening them, and welcome settings validate', async () => {
  const { chrome } = setup();
  const out = await send(chrome, { type: 'atlas.projects.importArc', spaces: [{ title: 'Personal', color: 'purple', tabs: [{ url: 'https://news.com', title: 'News', pinned: true }, { url: 'javascript:x' }] }, null, { title: '', tabs: [] }] });
  assert.equal(out.ids.length, 2);
  const model = await saved(chrome);
  assert.deepEqual(model.projects[out.ids[0]].tabs, [{ url: 'https://news.com', title: 'News', pinned: true }]);
  assert.equal(model.projects[out.ids[1]].title, 'Arc space');
  assert.equal([...chrome.model.groups.values()].length, 0);
  assert.equal((await send(chrome, { type: 'atlas.welcome.set', mode: 'often' })).ok, false);
  await send(chrome, { type: 'atlas.welcome.set', mode: 'all', summaryAfterAll: true });
  assert.deepEqual((await send(chrome, { type: 'atlas.welcome.get' })).welcome, { mode: 'all', summaryAfterAll: true });
});

test('Welcome back can bring a project back from an earlier point', async () => {
  const { chrome } = await startupWith({ mode: 'ask' });
  let model = M.normalize((await chrome.storage.local.get(M.STORAGE_KEY))[M.STORAGE_KEY]);
  model = M.update(model, 'p_f', { tabs: [{ url: 'https://later.com' }] }, { now: 50000000 });
  await chrome.storage.local.set({ [M.STORAGE_KEY]: model });
  const back = await sendMessage(chrome, { type: 'atlas.projects.restoreMany', ids: ['p_f'], from: { p_f: 50000000 } }, senderForPage(WELCOME_PATH));
  assert.deepEqual(back.opened, ['p_f']);
  const urls = [...chrome.model.tabs.values()].map(t => t.url);
  assert.ok(urls.includes('https://p_f.com'), 'the earlier tabs open');
  assert.ok(!urls.includes('https://later.com'));
  const after = (await saved(chrome)).projects.p_f;
  assert.deepEqual(after.history[0].tabs.map(t => t.url), ['https://later.com'], 'the last session stays one click away');
  // A point that is gone does not stop the restore list; that project is reported as missed.
  const bad = await sendMessage(chrome, { type: 'atlas.projects.restoreMany', ids: ['p_n'], from: { p_n: 42 } }, senderForPage(WELCOME_PATH));
  assert.deepEqual([bad.opened, bad.missed], [[], ['p_n']]);
});

test('the close time comes from the last heartbeat of the previous Chrome run', async () => {
  let clock = 1000;
  const { chrome, service } = setup(null, { now: () => clock });
  await service.markSeen();
  clock = 61000;
  await service.markSeen();
  assert.equal(await service.closedAt(), null, 'no earlier run yet');
  assert.ok(await chrome.alarms.get(SEEN_ALARM), 'the one-minute heartbeat is set');
  // Chrome quits: session storage empties. On the next start, closedAt is the last beat.
  await chrome.storage.session.remove(['atlas.projects.boot']);
  clock = 90000000;
  assert.equal(await service.closedAt(), 61000, 'before the first beat of the new run');
  await service.markSeen();
  assert.equal(await service.closedAt(), 61000, 'and after it');
  assert.equal((await chrome.storage.local.get(SEEN_KEY))[SEEN_KEY].prev, 61000);
  const pending = await sendMessage(chrome, { type: 'atlas.welcome.pending' }, senderForPage(WELCOME_PATH));
  assert.equal(pending.closedAt, 61000);
});

test('a sync already reading tabs when a project is removed does not bring it back', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://a.com', group: 'g', active: true }], groups: { g: { title: 'Research', color: 'blue' } } }]);
  await service.syncNow();
  const id = (await service.readModel()).order[0];
  const query = chrome.tabs.query;
  let release, reached;
  const ready = new Promise(r => { reached = r; });
  let hold = true;
  chrome.tabs.query = async (...args) => {
    const result = await query(...args);
    if (hold) { hold = false; reached(); await new Promise(r => { release = r; }); }
    return result;
  };
  const sync = service.syncNow();
  await ready; // the sync has read the tabs and is waiting, with the group still open
  const removed = service.handlers['atlas.projects.remove']({ id });
  await new Promise(r => setTimeout(r, 20));
  release();
  await sync;
  await removed;
  await service.syncNow();
  assert.deepEqual((await service.readModel()).order, [], 'the removed project stays removed');
});

// BLD-78: the site you are on can go into a project from the sidebar, and a project made while
// on a site starts with it, so its Quick note box shows at once.
const sidebarIn = (chrome, url) => {
  const tab = [...chrome.model.tabs.values()].find(t => t.url === url);
  return senderForPage('onpage/sidebar.html', { tab: { ...tab } });
};

test('a project made while on a website in no project starts with that tab', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [{ url: 'https://en.wikipedia.org/wiki/Lisbon', title: 'Lisbon', active: true }], groups: {} }]);
  const out = await send(chrome, { type: 'atlas.projects.create', title: 'Lisbon trip', open: false, withTab: true }, sidebarIn(chrome, 'https://en.wikipedia.org/wiki/Lisbon'));
  assert.equal(out.ok, true);
  assert.equal(out.added, true);
  const tab = [...chrome.model.tabs.values()][0];
  assert.ok(tab.groupId >= 0, 'the tab is now in a group');
  assert.equal(chrome.model.tabs.size, 1, 'no blank tab was opened');
  assert.deepEqual(await service.readLive(), { [tab.groupId]: out.id });
  assert.equal(chrome.model.groups.get(tab.groupId).title, 'Lisbon trip');
  assert.deepEqual((await saved(chrome)).projects[out.id].tabs.map(t => t.url), ['https://en.wikipedia.org/wiki/Lisbon']);
  const state = await send(chrome, { type: 'atlas.projects.state' }, sidebarIn(chrome, 'https://en.wikipedia.org/wiki/Lisbon'));
  assert.equal(state.here.groupId, tab.groupId, 'the sidebar now sees its tab in the project');
  assert.equal(state.here.url, 'https://en.wikipedia.org/wiki/Lisbon');
});

test('Add this tab joins an open project, opens a closed one beside it first, and starts an empty one', async () => {
  const { chrome, service } = setup([{ focused: true, tabs: [
    { url: 'https://a.com', title: 'A', group: 'r' },
    { url: 'https://site.com', title: 'Site', active: true },
    { url: 'chrome://newtab/', title: 'New tab' },
  ], groups: { r: { title: 'Research', color: 'blue' } } }]);
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const site = () => [...chrome.model.tabs.values()].find(t => t.url === 'https://site.com');

  // Open project: the tab joins its group.
  let out = await send(chrome, { type: 'atlas.projects.addTab', id: research }, sidebarIn(chrome, 'https://site.com'));
  assert.equal(out.added, true);
  assert.equal(site().groupId, out.groupId);
  assert.deepEqual((await saved(chrome)).projects[research].tabs.map(t => t.url), ['https://a.com', 'https://site.com']);
  // Again: nothing changes.
  out = await send(chrome, { type: 'atlas.projects.addTab', id: research }, sidebarIn(chrome, 'https://site.com'));
  assert.equal(out.added, false);

  // Empty closed project: a new group with only this tab; Research keeps its other tab.
  await chrome.storage.local.set({ [M.STORAGE_KEY]: M.create(await saved(chrome), { title: 'Empty', color: 'red' }, { id: 'p_empty' }).model });
  out = await send(chrome, { type: 'atlas.projects.addTab', id: 'p_empty' }, sidebarIn(chrome, 'https://site.com'));
  assert.equal(out.added, true);
  assert.equal(site().groupId, out.groupId);
  assert.equal(chrome.model.groups.get(out.groupId).title, 'Empty');
  let model = await saved(chrome);
  assert.deepEqual(model.projects.p_empty.tabs.map(t => t.url), ['https://site.com']);
  assert.deepEqual(model.projects[research].tabs.map(t => t.url), ['https://a.com']);

  // Closed project with saved tabs: those come back, and the tab joins them.
  await chrome.storage.local.set({ [M.STORAGE_KEY]: M.create(await saved(chrome), { title: 'Saved', color: 'green', tabs: [{ url: 'https://1.com', title: '1' }] }, { id: 'p_saved' }).model });
  out = await send(chrome, { type: 'atlas.projects.addTab', id: 'p_saved' }, sidebarIn(chrome, 'https://site.com'));
  assert.equal(out.added, true);
  model = await saved(chrome);
  assert.deepEqual(model.projects.p_saved.tabs.map(t => t.url).sort(), ['https://1.com', 'https://site.com']);
  assert.ok(site().active, 'the tab you are on stays the one you see');

  // Not a website: refused.
  const refused = await send(chrome, { type: 'atlas.projects.addTab', id: research }, sidebarIn(chrome, 'chrome://newtab/'));
  assert.equal(refused.ok, false);
});

// Hands-on test, 2026-11-26: Gmail and an NBA search were open, and the sidebar showed only
// "New project · 1 tab", so the tabs a person has open were nowhere in it (BLD-85). The state now
// carries this window's tabs that are in no project, in tab order, and Add this tab takes any of them.
test('the sidebar gets this window\'s tabs that are in no project, and any of them can join a project', async () => {
  const { chrome, service } = setup([
    { focused: true, tabs: [
      { url: 'https://a.com', title: 'A', group: 'r' },
      { url: 'https://mail.google.com/', title: 'Gmail', active: true },
      { url: 'https://www.google.com/search?q=nba', title: 'nba - Google Search' },
      { url: 'chrome://newtab/', title: 'New Tab' },
    ], groups: { r: { title: 'Research', color: 'blue' } } },
    { tabs: [{ url: 'https://other-window.com', title: 'Elsewhere' }], groups: {} },
  ]);
  await service.syncNow();
  const research = (await saved(chrome)).order[0];
  const state = await send(chrome, { type: 'atlas.projects.state' }, sidebarIn(chrome, 'https://mail.google.com/'));
  // A new tab shows at once, as New Tab, marked blank so no site icon is drawn (Drew, 2026-11-29).
  assert.deepEqual(state.loose.map(t => t.title), ['Gmail', 'nba - Google Search', 'New Tab'], 'only this window, only tabs in no project, in tab order, new tab included');
  assert.deepEqual(state.loose.map(t => Boolean(t.blank)), [false, false, true]);
  assert.equal(state.loose[2].favIconUrl, '');
  assert.equal(state.loose[0].active, true);
  assert.ok(!state.open[research].tabs.some(t => t.title === 'Gmail'));

  const nba = state.loose[1];
  const out = await send(chrome, { type: 'atlas.projects.addTab', id: research, tabId: nba.id }, sidebarIn(chrome, 'https://mail.google.com/'));
  assert.equal(out.added, true);
  const after = await send(chrome, { type: 'atlas.projects.state' }, sidebarIn(chrome, 'https://mail.google.com/'));
  assert.deepEqual(after.loose.map(t => t.title), ['Gmail', 'New Tab']);
  assert.ok(after.open[research].tabs.some(t => t.title === 'nba - Google Search'));
  assert.equal([...chrome.model.tabs.values()].find(t => t.url === 'https://mail.google.com/').active, true, 'the tab you are on stays the one you see');
});
