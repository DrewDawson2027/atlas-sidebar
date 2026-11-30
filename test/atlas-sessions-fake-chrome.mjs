// A small Chromium-shaped double for the lane C session modules. It models the
// pieces the sessions code touches: storage.local/session, windows, tabs, tab
// groups, alarms, bookmarks, downloads and runtime messaging.

export const EXTENSION_ID = 'oecbidblpdbkelkkdkkfmpddmgfjeejo';
export const extensionUrl = path => `chrome-extension://${EXTENSION_ID}/${path}`;

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function event() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) { listeners.push(listener); },
    removeListener(listener) { const i = listeners.indexOf(listener); if (i >= 0) listeners.splice(i, 1); },
    hasListeners() { return listeners.length > 0; },
    dispatch(...args) { return listeners.map(listener => listener(...args)); }
  };
}

function storageArea() {
  const data = new Map();
  const writes = [];
  return {
    data,
    writes,
    async get(keys) {
      const list = keys == null ? [...data.keys()] : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const key of list) if (data.has(key)) out[key] = clone(data.get(key));
      return out;
    },
    async set(items) {
      writes.push({ bytes: new TextEncoder().encode(JSON.stringify(items)).length, keys: Object.keys(items) });
      for (const [key, value] of Object.entries(items)) data.set(key, clone(value));
    },
    async remove(keys) {
      for (const key of [].concat(keys)) data.delete(key);
    }
  };
}

export class FakeTimers {
  #now = 0;
  #queue = [];
  #next = 1;
  setTimeout = (fn, ms) => { const id = this.#next++; this.#queue.push({ id, at: this.#now + ms, fn }); return id; };
  clearTimeout = id => { this.#queue = this.#queue.filter(item => item.id !== id); };
  pending() { return this.#queue.length; }
  advance(ms) {
    this.#now += ms;
    const due = this.#queue.filter(item => item.at <= this.#now).sort((a, b) => a.at - b.at);
    this.#queue = this.#queue.filter(item => item.at > this.#now);
    for (const item of due) item.fn();
  }
}

export function createFakeChrome({ incognitoWindows = false } = {}) {
  let nextWindowId = 1;
  let nextTabId = 1;
  let nextGroupId = 100;
  let nextBookmarkId = 10;
  const windows = new Map();
  const tabs = new Map();
  const groups = new Map();
  const alarms = new Map();
  const downloads = [];
  const calls = [];

  const tabEvents = { onCreated: event(), onRemoved: event(), onMoved: event(), onAttached: event(), onUpdated: event(), onActivated: event() };
  const windowEvents = { onRemoved: event(), onCreated: event() };

  function tabsOf(windowId) {
    return [...tabs.values()].filter(tab => tab.windowId === windowId).sort((a, b) => a.index - b.index);
  }
  function reindex(windowId) {
    const list = tabsOf(windowId);
    const pinned = list.filter(tab => tab.pinned);
    const rest = list.filter(tab => !tab.pinned);
    [...pinned, ...rest].forEach((tab, index) => { tab.index = index; });
  }
  function windowView(window, populate) {
    const view = { ...window };
    if (populate) view.tabs = tabsOf(window.id).map(tab => ({ ...tab }));
    return view;
  }
  function makeTab(windowId, { url = 'chrome://newtab/', title, pinned = false, active = false, index, seeded = false } = {}) {
    // Seeding models a tab the user already had; only extension-created tabs are refused.
    if (!seeded && /^javascript:/i.test(url)) throw new Error('Cannot create a javascript: tab.');
    const list = tabsOf(windowId);
    const tab = {
      id: nextTabId++, windowId, url, title: title ?? url, pinned, active, groupId: -1,
      index: Number.isInteger(index) ? index : list.length, incognito: false, status: 'complete'
    };
    for (const other of list) if (other.index >= tab.index) other.index += 1;
    if (active) for (const other of list) other.active = false;
    tabs.set(tab.id, tab);
    reindex(windowId);
    if (!list.some(other => other.active) && !active) tab.active = list.length === 0;
    return tab;
  }

  const storage = { local: storageArea(), session: storageArea(), onChanged: event() };

  const bookmarkRoot = {
    id: '0', title: '', children: [
      { id: '1', parentId: '0', title: 'Bookmarks bar', children: [] },
      { id: '2', parentId: '0', title: 'Other bookmarks', children: [] },
      { id: '3', parentId: '0', title: 'Mobile bookmarks', children: [] }
    ]
  };
  function findBookmark(id, node = bookmarkRoot) {
    if (node.id === id) return node;
    for (const child of node.children || []) {
      const found = findBookmark(id, child);
      if (found) return found;
    }
    return null;
  }
  const bookmarkEvents = { onCreated: event(), onChanged: event(), onRemoved: event(), onMoved: event() };

  const chrome = {
    calls,
    storage,
    runtime: {
      id: EXTENSION_ID,
      getURL: path => extensionUrl(path),
      onMessage: event(),
      onStartup: event(),
      onInstalled: event(),
      onSuspend: event(),
      getManifest: () => ({ version: '0.3.33' })
    },
    windows: {
      ...windowEvents,
      WINDOW_ID_NONE: -1,
      async getAll({ populate = false, windowTypes } = {}) {
        return [...windows.values()]
          .filter(window => !windowTypes || windowTypes.includes(window.type))
          .map(window => windowView(window, populate));
      },
      async get(id, { populate = false } = {}) {
        const window = windows.get(id);
        if (!window) throw new Error(`No window with id: ${id}.`);
        return windowView(window, populate);
      },
      async create({ url, left = 0, top = 0, width = 1200, height = 800, focused = true, type = 'normal', state } = {}) {
        calls.push(['windows.create', { url, left, top, width, height, focused, type, state }]);
        const window = { id: nextWindowId++, type, state: state || 'normal', focused, left, top, width, height, incognito: incognitoWindows && false };
        windows.set(window.id, window);
        const urls = url === undefined ? [undefined] : [].concat(url);
        urls.forEach((item, index) => {
          const tab = makeTab(window.id, item === undefined ? { active: index === 0 } : { url: item, active: index === 0 });
          tabEvents.onCreated.dispatch({ ...tab });
        });
        windowEvents.onCreated.dispatch({ ...window });
        return windowView(window, true);
      },
      async update(id, info) {
        const window = windows.get(id);
        if (!window) throw new Error(`No window with id: ${id}.`);
        Object.assign(window, info);
        return windowView(window, false);
      },
      async remove(id) {
        if (!windows.has(id)) throw new Error(`No window with id: ${id}.`);
        for (const tab of tabsOf(id)) {
          tabs.delete(tab.id);
          tabEvents.onRemoved.dispatch(tab.id, { windowId: id, isWindowClosing: true });
        }
        windows.delete(id);
        windowEvents.onRemoved.dispatch(id);
      }
    },
    tabs: {
      ...tabEvents,
      TAB_ID_NONE: -1,
      async create({ windowId, url, active = true, pinned = false, index } = {}) {
        calls.push(['tabs.create', { windowId, url, active, pinned }]);
        if (!windows.has(windowId)) throw new Error(`No window with id: ${windowId}.`);
        const tab = makeTab(windowId, { url: url ?? 'chrome://newtab/', active, pinned, index });
        tabEvents.onCreated.dispatch({ ...tab });
        return { ...tab };
      },
      async update(tabId, info) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        if (info.active) for (const other of tabsOf(tab.windowId)) other.active = false;
        Object.assign(tab, info);
        reindex(tab.windowId);
        tabEvents.onUpdated.dispatch(tabId, info, { ...tab });
        return { ...tab };
      },
      async query(filter = {}) {
        // lastFocusedWindow / currentWindow pick the focused window, as in Chrome.
        const { lastFocusedWindow, currentWindow, ...rest } = filter;
        const scoped = lastFocusedWindow || currentWindow ? [...windows.values()].find(w => w.focused)?.id : undefined;
        return [...tabs.values()].filter(tab => (scoped === undefined || tab.windowId === scoped) && Object.entries(rest).every(([key, value]) => tab[key] === value)).map(tab => ({ ...tab }));
      },
      async get(tabId) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        return { ...tab };
      },
      async remove(ids) {
        for (const id of [].concat(ids)) {
          const tab = tabs.get(id);
          if (!tab) continue;
          tabs.delete(id);
          reindex(tab.windowId);
          tabEvents.onRemoved.dispatch(id, { windowId: tab.windowId, isWindowClosing: false });
        }
      },
      async group({ tabIds, groupId, createProperties } = {}) {
        const ids = [].concat(tabIds);
        const first = tabs.get(ids[0]);
        if (!first) throw new Error('No tab.');
        let id = groupId;
        if (!Number.isInteger(id)) {
          id = nextGroupId++;
          groups.set(id, { id, windowId: createProperties?.windowId ?? first.windowId, title: '', color: 'grey', collapsed: false });
        }
        for (const tabId of ids) tabs.get(tabId).groupId = id;
        return id;
      }
    },
    tabGroups: {
      onUpdated: event(),
      TAB_GROUP_ID_NONE: -1,
      async query(filter = {}) {
        return [...groups.values()].filter(group => [...tabs.values()].some(tab => tab.groupId === group.id))
          .filter(group => Object.entries(filter).every(([key, value]) => group[key] === value)).map(group => ({ ...group }));
      },
      async update(groupId, info) {
        const group = groups.get(groupId);
        if (!group) throw new Error(`No group with id: ${groupId}.`);
        Object.assign(group, info);
        return { ...group };
      }
    },
    alarms: {
      onAlarm: event(),
      async get(name) { return alarms.get(name) ? { ...alarms.get(name) } : undefined; },
      async create(name, info) { alarms.set(name, { name, ...info }); },
      async getAll() { return [...alarms.values()]; },
      fire(name) { this.onAlarm.dispatch({ name }); }
    },
    bookmarks: {
      ...bookmarkEvents,
      root: bookmarkRoot,
      async getTree() { return [clone(bookmarkRoot)]; },
      async getChildren(id) { return clone(findBookmark(id)?.children || []); },
      async create({ parentId = '2', title = '', url, index } = {}) {
        const parent = findBookmark(parentId);
        if (!parent || !parent.children) throw new Error(`Can't find parent bookmark for id ${parentId}.`);
        const node = { id: String(nextBookmarkId++), parentId, title, dateAdded: Date.now() };
        if (url !== undefined) node.url = url; else node.children = [];
        if (Number.isInteger(index)) parent.children.splice(index, 0, node); else parent.children.push(node);
        node.index = parent.children.indexOf(node);
        bookmarkEvents.onCreated.dispatch(node.id, clone(node));
        return clone(node);
      },
      async remove() { throw new Error('Lane C code must never remove bookmarks.'); },
      async removeTree() { throw new Error('Lane C code must never remove bookmarks.'); }
    },
    downloads: {
      downloads,
      async download(options) { downloads.push(options); return downloads.length; }
    },
    // Test-side helpers (not Chromium API).
    model: { windows, tabs, groups, alarms },
    seed(layout) {
      // layout: [{ bounds, state, tabs: [{ url, title, pinned, active, group }] , groups: { key: { title, color, collapsed } } }]
      for (const spec of layout) {
        const window = { id: nextWindowId++, type: spec.type || 'normal', state: spec.state || 'normal', focused: Boolean(spec.focused), incognito: Boolean(spec.incognito), left: 10, top: 20, width: 1000, height: 700, ...(spec.bounds || {}) };
        windows.set(window.id, window);
        const keyToGroup = new Map();
        for (const tabSpec of spec.tabs) {
          const tab = makeTab(window.id, { url: tabSpec.url, title: tabSpec.title, pinned: tabSpec.pinned, active: tabSpec.active, seeded: true });
          if (tabSpec.group) {
            if (!keyToGroup.has(tabSpec.group)) {
              const id = nextGroupId++;
              groups.set(id, { id, windowId: window.id, ...spec.groups[tabSpec.group] });
              keyToGroup.set(tabSpec.group, id);
            }
            tab.groupId = keyToGroup.get(tabSpec.group);
          }
        }
      }
    }
  };
  return chrome;
}

export function senderForPage(path, { tab } = {}) {
  return { id: EXTENSION_ID, url: extensionUrl(path), origin: `chrome-extension://${EXTENSION_ID}`, ...(tab ? { tab } : {}) };
}

export function senderForContentScript(pageUrl) {
  return { id: EXTENSION_ID, url: pageUrl, origin: new URL(pageUrl).origin, tab: { id: 7, windowId: 1, url: pageUrl } };
}

export async function sendMessage(chrome, message, sender) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const respond = value => { if (!settled) { settled = true; resolve(value); } };
    const results = chrome.runtime.onMessage.dispatch(message, sender, respond);
    if (!results.some(result => result === true)) {
      setTimeout(() => { if (!settled) { settled = true; resolve(undefined); } }, 0);
    }
    setTimeout(() => { if (!settled) reject(new Error('no response')); }, 5000);
  });
}
