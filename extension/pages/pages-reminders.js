// One local queue for line, tab, and site reminders. The Page still offers dates in its
// own writing; the worker owns delivery. A due reminder is work to do, not a receipt
// for a notification that may already have been dismissed.
import { findDates, nextRepeat } from './reminder-dates.js';
export { findDates, label, nextRepeat, presets } from './reminder-dates.js';

export const REMINDERS_KEY = 'atlas.reminders';
export const ALARM_PREFIX = 'atlas.reminder.';
const PAGE_PREFIX = 'atlas.page.';
const TRASH_PREFIX = 'atlas.trash.';
const SUMMARY_ID = `${ALARM_PREFIX}summary`;
const HOUR_MS = 3600000;
const FIRED_KEEP_MS = 30 * 24 * HOUR_MS;
const MAX_TIME = 8640000000000000;

// Page windows and the worker share this lock. Persist a claim before a Chrome side
// effect so a second wake-up won't deliver the same occurrence again.
let chain = Promise.resolve();
function locked(task) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('atlas-reminders', task);
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

const note = error => console.warn('[Atlas reminders]', error?.message || error);
const readAll = async storage => {
  const saved = (await storage.get(REMINDERS_KEY))[REMINDERS_KEY];
  return Object.assign(Object.create(null), saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {});
};
const save = (storage, all) => storage.set({ [REMINDERS_KEY]: all });
const makeId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, '').slice(0, 16);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(id) && !Object.hasOwn(Object.prototype, id) && id !== 'summary';
const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
const short = (value, length) => typeof value === 'string' ? value.slice(0, length) : '';
const timeValue = at => Number.isSafeInteger(at) && at >= -MAX_TIME && at <= MAX_TIME;
const kindOf = record => record.kind ?? 'line';
const pending = record => record && record.done == null && record.fired == null;
const validWhen = (at, now) => {
  if (!timeValue(at) || at <= now) throw new Error('Choose a reminder time in the future.');
  return at;
};

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value);
    return url.href.length <= 4096 && /^https?:$/.test(url.protocol) && url.hostname ? url : null;
  } catch { return null; }
}

const clearAlarm = (alarms, id) => alarms?.clear?.(ALARM_PREFIX + id);
const arm = (alarms, id, at) => alarms?.create(ALARM_PREFIX + id, { when: at });
const clearNotice = (api, id) => api.notifications?.clear?.(ALARM_PREFIX + id);

// Keep the Page's existing storage/alarms entry points. It passes the chosen phrase
// and timestamp, not a repeat rule, so recover that rule from the same date hit.
export async function remindersFor(storage, pageId) {
  const out = {};
  for (const record of Object.values(await readAll(storage))) {
    if (pending(record) && kindOf(record) === 'line' && record.pageId === pageId && validId(record.blockId)) out[record.blockId] = record;
  }
  return out;
}

function anchored(repeat, at, resetClock = false) {
  const date = new Date(at);
  const { every, n } = repeat;
  return {
    every, n,
    ...(every === 'month' && { monthday: (resetClock ? undefined : repeat.monthday) ?? date.getDate() }),
    ...(every === 'week' && { weekday: (resetClock ? undefined : repeat.weekday) ?? date.getDay() }),
    hour: (resetClock ? undefined : repeat.hour) ?? date.getHours(),
    minute: (resetClock ? undefined : repeat.minute) ?? date.getMinutes(),
    anchor: at
  };
}

export function setReminder(storage, alarms, args, { now = Date.now() } = {}) {
  const [pageId, blockId] = ['pageId', 'blockId'].map(key => own(args, key));
  if (!validId(pageId) || !validId(blockId)) throw new Error('A reminder needs a page and a line.');
  const at = validWhen(own(args, 'at'), now);
  const text = short(own(args, 'text'), 500);
  const phrase = short(own(args, 'phrase'), 80);
  // A chip painted before midnight may still carry yesterday's weekly anchor.
  const repeatAt = reference => findDates(phrase, reference).find(hit => hit.repeat && hit.at === at)?.repeat;
  const repeat = /^every\b/i.test(phrase) && (repeatAt(now) || repeatAt(at - 1));
  return locked(async () => {
    const all = await readAll(storage);
    const replaced = [];
    for (const [id, record] of Object.entries(all)) {
      if (pending(record) && kindOf(record) === 'line' && record.pageId === pageId && record.blockId === blockId) {
        delete all[id];
        replaced.push(id);
      }
    }
    const record = { id: makeId(), kind: 'line', pageId, blockId, text, phrase, at, createdAt: now };
    if (repeat) record.repeat = anchored(repeat, at);
    all[record.id] = record;
    await save(storage, all);
    for (const id of replaced) await clearAlarm(alarms, id);
    await arm(alarms, record.id, at);
    return record;
  });
}

export function clearReminder(storage, alarms, id) {
  return erase(storage, alarms, id);
}

async function erase(storage, alarms, id, api) {
  if (!validId(id)) return false;
  return locked(async () => {
    const all = await readAll(storage);
    if (!all[id]) return false;
    delete all[id];
    await save(storage, all);
    await clearAlarm(alarms, id);
    if (api) await clearNotice(api, id);
    return true;
  });
}

// Add only known fields. An address is rejected rather than truncated to a different
// destination; the matching host is always derived from that address.
async function insert(api, fields) {
  return locked(async () => {
    const storage = api.storage.local;
    const all = await readAll(storage);
    const record = { id: makeId(), ...fields, createdAt: Date.now() };
    all[record.id] = record;
    await save(storage, all);
    if (record.at !== null) await arm(api.alarms, record.id, record.at);
    return record;
  });
}

export async function addTab(args, api = globalThis.chrome) {
  const url = webUrl(own(args, 'url'));
  if (!url) throw new Error('A tab reminder needs a valid web address.');
  const projectId = own(args, 'projectId');
  if (projectId != null && !validId(projectId)) throw new Error('That project ID is not valid.');
  const title = short(own(args, 'title'), 200);
  const why = short(own(args, 'why'), 200);
  return insert(api, { kind: 'tab', url: url.href, host: bareHost(url.hostname), title, why, text: why || title, phrase: '',
    ...(projectId && { projectId }), at: validWhen(own(args, 'at'), Date.now()) });
}

export async function addSite(args, api = globalThis.chrome) {
  const url = webUrl(own(args, 'url'));
  if (!url) throw new Error('A site reminder needs a valid web address.');
  const scope = own(args, 'scope');
  if (scope !== 'site' && scope !== 'page') throw new Error('Choose a site or a page.');
  const text = short(own(args, 'text'), 500).trim();
  if (!text) throw new Error('Write what to remember on this site.');
  return insert(api, { kind: 'site', url: url.href, host: bareHost(url.hostname), scope, text, phrase: '', at: null });
}

// Finishing a series advances from its scheduled occurrence, not from when it was
// opened, snoozed, or marked done. Rescheduling explicitly sets a new anchor.
export function done(id, api = globalThis.chrome) { return changeTime(api, id, 'done'); }
export function snooze(id, until, api = globalThis.chrome) { return changeTime(api, id, 'snooze', until); }
export function reschedule(id, at, api = globalThis.chrome) { return changeTime(api, id, 'reschedule', at); }
export function remove(id, api = globalThis.chrome) { return erase(api.storage.local, api.alarms, id, api); }

async function changeTime(api, id, action, when, fromNotice = false) {
  if (!validId(id)) return false;
  const now = Date.now();
  if (action !== 'done') validWhen(when, now);
  return locked(async () => {
    const storage = api.storage.local;
    const all = await readAll(storage);
    const current = all[id];
    if (!pending(current) || (fromNotice && current.due == null)) return false;
    const { due, opened, ...record } = current;
    if (action === 'done') {
      if (record.repeat) {
        const at = nextRepeat(record.repeat.anchor ?? record.at, record.repeat, now);
        if (!timeValue(at)) throw new Error('The next reminder time is out of range.');
        record.repeat = anchored(record.repeat, at);
        record.at = at;
      } else record.done = now;
    } else {
      if (record.repeat) record.repeat = action === 'reschedule'
        ? anchored(record.repeat, when, true)
        : anchored(record.repeat, record.repeat.anchor ?? record.at);
      record.at = when;
    }
    all[id] = record;
    await save(storage, all);
    await clearAlarm(api.alarms, id);
    if (record.done == null && kindOf(record) !== 'site') await arm(api.alarms, id, record.at);
    await clearNotice(api, id);
    return true;
  });
}

// Read the live pages, and which Pages wait in Recently removed, so a reminder does not mistake a paused
// Page for a permanently deleted one. A restored overdue reminder enters the next batch.
async function pageRows(storage, records) {
  const ids = new Set(records.filter(record => kindOf(record) === 'line' && typeof record.pageId === 'string').map(record => record.pageId));
  return ids.size ? storage.get([...ids].map(id => PAGE_PREFIX + id)) : {};
}
async function trashedPages(storage) {
  const keys = typeof storage.getKeys === 'function' ? (await storage.getKeys()).filter(key => key.startsWith(TRASH_PREFIX)) : null;
  const rows = keys ? (keys.length ? await storage.get(keys) : {}) : await storage.get(null);
  return new Set(Object.entries(rows).filter(([key, row]) => key.startsWith(TRASH_PREFIX) && row?.kind === 'page').map(([, row]) => row.doc?.id));
}

const byTime = (a, b) => a.at - b.at || a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id));

export async function list(storage, { now = Date.now() } = {}) {
  const records = Object.values(await readAll(storage)).filter(pending).sort(byTime);
  const rows = await pageRows(storage, records);
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const buckets = { overdue: [], today: [], later: [], waitingOnSite: [] };
  for (const record of records) {
    const kind = kindOf(record);
    if (kind === 'line' && !rows[PAGE_PREFIX + record.pageId]) continue;
    if (kind === 'site') buckets.waitingOnSite.push(record);
    else if (record.due != null || record.at <= now) buckets.overdue.push(record);
    else if (record.at < +midnight) buckets.today.push(record);
    else buckets.later.push(record);
  }
  return buckets;
}

const exactPage = url => `${url.origin}${url.pathname}${url.search}`;

export async function dueForSite(storage, url) {
  const page = webUrl(url);
  if (!page) return [];
  const host = bareHost(page.hostname);
  const names = new Set([host, ...siteNames(host)]);
  const now = Date.now();
  return Object.values(await readAll(storage)).filter(record => {
    if (!pending(record) || kindOf(record) !== 'site' || (record.at !== null && record.at > now)) return false;
    const saved = webUrl(record.url);
    if (!saved) return false;
    return record.scope === 'page' ? exactPage(saved) === exactPage(page) : names.has(bareHost(saved.hostname));
  }).sort(byTime);
}

const runsText = runs => (runs || []).map(run => run.text || '').join('');

function blockText(block) {
  if (!block) return '';
  if (Array.isArray(block.runs)) return runsText(block.runs);
  if (typeof block.text === 'string') return block.text;
  return '';
}

// Claim all reminders due in this wake, not just the alarm that happened to wake us.
// This also makes missed alarms behave the same on restart and after system sleep.
async function claimDue(api) {
  return locked(async () => {
    const storage = api.storage.local;
    const all = await readAll(storage);
    const now = Date.now();
    const entries = Object.entries(all);
    const rows = await pageRows(storage, entries.map(([, record]) => record).filter(pending));
    let trashed = null;
    const waiting = new Map();
    const claimed = [];
    let changed = false;
    for (const [id, record] of entries) {
      if (!record || !validId(id) || id !== record.id) continue;
      const ended = record.fired ?? record.done;
      if (ended != null && now - ended >= FIRED_KEEP_MS) {
        delete all[id];
        changed = true;
      }
      if (!pending(record) || kindOf(record) === 'site' || !timeValue(record.at)) continue;
      let doc;
      if (kindOf(record) === 'line') {
        doc = rows[PAGE_PREFIX + record.pageId];
        if (!doc) {
          trashed ||= await trashedPages(storage);
          if (!trashed.has(record.pageId)) {
            delete all[id];
            changed = true;
          }
          continue;
        }
      } else if (kindOf(record) !== 'tab') continue;
      if (record.due != null) continue;
      if (record.at > now) waiting.set(ALARM_PREFIX + id, record.at);
      else {
        const due = { ...record, due: now };
        all[id] = due;
        claimed.push({ record: due, doc });
        changed = true;
      }
    }
    if (changed) await save(storage, all);

    // Reconcile after the write. A dropped alarm, or one firing just before its
    // requested time, gets rebuilt without churning the unaffected alarms.
    try {
      for (const alarm of await api.alarms?.getAll?.() || []) {
        if (!alarm.name.startsWith(ALARM_PREFIX)) continue;
        if (!waiting.has(alarm.name)) await api.alarms.clear?.(alarm.name);
        else if ((alarm.scheduledTime ?? alarm.when) === waiting.get(alarm.name)) waiting.delete(alarm.name);
      }
      for (const [name, when] of waiting) await api.alarms?.create(name, { when });
    } catch (error) { note(error); }
    return claimed.sort((a, b) => byTime(a.record, b.record));
  });
}

let tabOpener;
export function setTabOpener(fn) {
  if (fn != null && typeof fn !== 'function') throw new TypeError('The tab opener must be a function.');
  tabOpener = fn;
}

// The project service can supply a group-aware opener. Until then only use an
// existing normal window; never create or focus a window just to deliver a reminder.
async function openInactive(api, { url }) {
  const windows = (await api.windows.getAll({ windowTypes: ['normal'] })).filter(window => !window.incognito);
  const target = windows.find(window => window.focused) || windows[0];
  if (!target) throw new Error('No window is available for the tab reminder.');
  return api.tabs.create({ windowId: target.id, url, active: false });
}

async function openDueTab(api, record) {
  const url = webUrl(record.url);
  if (!url) return;
  const result = await (tabOpener || (args => openInactive(api, args)))({ url: url.href, projectId: record.projectId });
  if (result === false) throw new Error('The reminder tab could not be opened.');
  const storage = api.storage.local;
  await locked(async () => {
    const all = await readAll(storage);
    const current = all[record.id];
    if (!pending(current) || current.due !== record.due || current.at !== record.at) return;
    all[record.id] = { ...current, opened: Date.now() };
    await save(storage, all);
  });
}

function noticeOptions(api, title, message) {
  return { type: 'basic', iconUrl: api.runtime.getURL('icons/atlas-128.png'), title, message, priority: 2, requireInteraction: true };
}

async function notify(api, { record, doc }) {
  if (!api.notifications?.create) return;
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];
  const live = blockText(blocks.find(block => block?.id === record.blockId)).trim();
  const title = (live || record.title || record.text || 'Reminder').slice(0, 120);
  const message = doc ? `You asked to be reminded ${record.phrase}. From ${short(doc.title, 200) || 'Untitled'}.`
    : record.why || record.url || 'This reminder is waiting in Atlas.';
  const options = noticeOptions(api, title, message);
  if (api.notifications.onButtonClicked?.addListener) options.buttons = [{ title: 'Snooze 1 hour' }, { title: 'Done' }];
  await api.notifications.create(ALARM_PREFIX + record.id, options);
}

async function deliver(api, claimed) {
  const tabs = claimed.filter(({ record }) => kindOf(record) === 'tab');
  if (tabs.length === 1) {
    try { await openDueTab(api, tabs[0].record); } catch (error) { note(error); }
  }
  for (const item of claimed.slice(0, 3)) {
    try { await notify(api, item); } catch (error) { note(error); }
  }
  if (claimed.length > 3 && api.notifications?.create) {
    try { await api.notifications.create(SUMMARY_ID, noticeOptions(api, 'Atlas reminders', `${claimed.length - 3} reminders are waiting in Atlas`)); }
    catch (error) { note(error); }
  }
}

export async function rearm(api = globalThis.chrome) {
  if (!api?.storage?.local) return;
  await deliver(api, await claimDue(api));
}

async function openReminder(api, id) {
  const record = (await readAll(api.storage.local))[id];
  await clearNotice(api, id);
  if (!record || record.done != null || (record.due == null && record.fired == null)) return;
  if (kindOf(record) === 'line' && typeof record.pageId === 'string') {
    const page = await api.storage.local.get(PAGE_PREFIX + record.pageId);
    if (page[PAGE_PREFIX + record.pageId]) await api.tabs.create({ url: api.runtime.getURL(`pages/page.html?id=${encodeURIComponent(record.pageId)}`) });
  } else if (kindOf(record) === 'tab') {
    const url = webUrl(record.url);
    if (!url) return;
    // Atlas may have opened it behind you already: go to that tab, or open it again if it was closed.
    const there = record.opened == null ? null : (await api.tabs.query({})).find(tab => (tab.url || tab.pendingUrl) === url.href);
    if (!there) { await api.tabs.create({ url: url.href }); return; }
    await api.tabs.update(there.id, { active: true });
    await api.windows?.update(there.windowId, { focused: true }).catch(() => {});
  }
}

const started = new WeakSet();
const notificationRecordId = id => typeof id === 'string' && id.startsWith(ALARM_PREFIX) && validId(id.slice(ALARM_PREFIX.length))
  ? id.slice(ALARM_PREFIX.length) : null;

export function initRemindersBackground(api = globalThis.chrome) {
  if (!api?.alarms || !api.storage?.local || started.has(api)) return false;
  started.add(api);
  api.alarms.onAlarm.addListener(alarm => {
    if (notificationRecordId(alarm?.name)) return rearm(api).catch(note);
  });
  api.notifications?.onClicked?.addListener(name => {
    const id = notificationRecordId(name);
    if (id) return openReminder(api, id).catch(note);
  });
  api.notifications?.onButtonClicked?.addListener((name, button) => {
    const id = notificationRecordId(name);
    if (!id) return;
    if (button === 0) return changeTime(api, id, 'snooze', Date.now() + HOUR_MS, true).catch(note);
    if (button === 1) return changeTime(api, id, 'done', undefined, true).catch(note);
  });
  // Dismissal is not an action on the reminder. Never register an onClosed handler.
  void rearm(api).catch(note);
  return true;
}

// ---- "From your notes" -----------------------------------------------------------------

const bareHost = value => String(value || '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
function hostOf(href) {
  try { return bareHost(new URL(href).hostname); } catch { return ''; }
}
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The lines of writing that link to or name a site, newest Page first, at most `limit`:
// [{ pageId, blockId, title, emoji, text, updatedAt }].
// Shared hosting where every subdomain is someone else's site: naming the parent never means them.
const SHARED_HOSTS = new Set(['github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'web.app',
  'firebaseapp.com', 'appspot.com', 'herokuapp.com', 'blogspot.com', 'wordpress.com', 'azurewebsites.net', 'cloudfront.net',
  'amazonaws.com', 'glitch.me', 'repl.co', 'onrender.com', 'fly.dev', 'notion.site', 'carrd.co', 'webflow.io', 'wixsite.com']);
// A two-label name like co.uk or com.au is a country's suffix, not a site.
const countrySuffix = name => /^(?:co|com|org|net|gov|edu|ac|ne|or|go|gob|nic|mil)\.[a-z]{2}$/.test(name);

// The names a note may use for a site: its own host and each parent domain down to the site's
// own domain, so "wikipedia.org" counts on en.wikipedia.org (BLD-80). A country suffix (co.uk)
// or shared hosting (github.io) is never a parent, so it never pulls in unrelated sites.
export function siteNames(host) {
  const site = bareHost(host);
  if (!site.includes('.')) return [];
  if (/^[\d.]+$/.test(site)) return [site]; // an IP address has no parents
  const labels = site.split('.');
  const names = [site];
  for (let i = 1; i <= labels.length - 2; i += 1) {
    const parent = labels.slice(i).join('.');
    if (countrySuffix(parent) || SHARED_HOSTS.has(parent)) break;
    names.push(parent);
  }
  return names;
}

// A link to one page of a site (en.wikipedia.org/wiki/Lisbon) is about that page, not the whole
// site, so with the page's own address (`url`) it only counts there. A link to a site's front page,
// or the site named in writing, still counts anywhere on the site.
function pageKey(href) {
  try { const u = new URL(href); return `${bareHost(u.hostname)}${u.pathname.replace(/\/+$/, '')}${u.hostname.endsWith('youtube.com') && u.searchParams.get('v') ? `?v=${u.searchParams.get('v')}` : ''}`; } catch { return ''; }
}
function deepLink(href) {
  try { const u = new URL(href); return u.pathname.replace(/\/+$/, '') !== '' || (u.hostname.endsWith('youtube.com') && u.searchParams.has('v')); } catch { return false; }
}

export async function notesForDomain(storage, host, { limit = 3, url = '' } = {}) {
  const site = bareHost(host);
  if (!site || !site.includes('.')) return [];
  const names = siteNames(site);
  const known = new Set(names);
  const here = url ? pageKey(url) : '';
  const linksHere = href => known.has(hostOf(href)) && (!here || !deepLink(href) || pageKey(href) === here);
  const named = new RegExp(`(?<![\\w.-])(?:www\\.)?(?:${names.map(escapeRe).join('|')})(?![\\w-]|\\.[a-z])`, 'i');
  const keys = typeof storage.getKeys === 'function'
    ? (await storage.getKeys()).filter(key => key.startsWith(PAGE_PREFIX))
    : null;
  const all = keys ? (keys.length ? await storage.get(keys) : {}) : await storage.get(null);
  const docs = Object.entries(all)
    .filter(([key, doc]) => key.startsWith(PAGE_PREFIX) && doc && Array.isArray(doc.blocks))
    .map(([key, doc]) => ({ id: key.slice(PAGE_PREFIX.length), doc }))
    .sort((a, b) => (b.doc.updatedAt || 0) - (a.doc.updatedAt || 0));
  const out = [];
  const push = (id, doc, blockId, text) => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    out.push({ pageId: id, blockId, title: doc.title || 'Untitled', emoji: doc.emoji || '', text: clean.slice(0, 240), updatedAt: doc.updatedAt || 0 });
  };
  for (const { id, doc } of docs) {
    for (const block of doc.blocks) {
      if (out.length >= limit) return out;
      if (Array.isArray(block.runs)) {
        const text = runsText(block.runs);
        const linked = block.runs.filter(run => run.href && known.has(hostOf(run.href)));
        // The words of the line, without the link labels, decide whether it names the site in writing.
        const said = runsText(block.runs.filter(run => !run.href));
        if (linked.some(run => linksHere(run.href)) || named.test(said)) push(id, doc, block.id, text);
      } else if (block.kind === 'table') {
        const links = new Set((block.columns || []).filter(column => column.type === 'link').map(column => column.id));
        const textColumn = (block.columns || []).find(column => column.type === 'text');
        for (const row of block.rows || []) {
          const cells = row.cells || {};
          const hit = Object.entries(cells).some(([column, value]) => typeof value === 'string'
            && (links.has(column) ? (known.has(hostOf(value)) ? linksHere(value) : named.test(value)) : named.test(value)));
          if (hit && out.length < limit) push(id, doc, block.id, (textColumn && cells[textColumn.id]) || block.title);
        }
      } else if (block.kind === 'list') {
        for (const item of block.items || []) if (named.test(item.text || '') && out.length < limit) push(id, doc, block.id, item.text);
      } else if (typeof block.text === 'string' && named.test(block.text)) {
        push(id, doc, block.id, block.text);
      }
    }
  }
  return out.slice(0, limit);
}

// ---- search inside Pages (BLD-79) ------------------------------------------------------
// The lines of writing in one block: a paragraph, heading or to-do is one line; a list gives
// one per item; a table gives one per row (its cells joined), so a word in any cell is found.
function blockLines(block) {
  if (!block) return [];
  if (Array.isArray(block.runs)) return [runsText(block.runs)];
  if (block.kind === 'table') {
    return (block.rows || []).map(row => Object.values(row.cells || {}).filter(value => typeof value === 'string').join(' · '));
  }
  if (block.kind === 'list') return (block.items || []).map(item => item.text || '');
  return typeof block.text === 'string' ? [block.text] : [];
}

// Pages whose title and writing hold every word, newest first, each with the first line that
// holds them all (or, when the words are spread over several lines, the first line with one):
// [{ pageId, blockId, text }]. Words are matched without case, as the sidebar's search does.
export async function searchPages(storage, query, { limit = 20 } = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const keys = typeof storage.getKeys === 'function' ? (await storage.getKeys()).filter(key => key.startsWith(PAGE_PREFIX)) : null;
  const all = keys ? (keys.length ? await storage.get(keys) : {}) : await storage.get(null);
  const docs = Object.entries(all)
    .filter(([key, doc]) => key.startsWith(PAGE_PREFIX) && doc && Array.isArray(doc.blocks))
    .map(([key, doc]) => ({ id: key.slice(PAGE_PREFIX.length), doc }))
    .sort((a, b) => (b.doc.updatedAt || 0) - (a.doc.updatedAt || 0));
  const out = [];
  for (const { id, doc } of docs) {
    if (out.length >= limit) break;
    const lines = [];
    for (const block of doc.blocks) for (const line of blockLines(block)) {
      const clean = String(line || '').replace(/\s+/g, ' ').trim();
      if (clean) lines.push({ blockId: block.id, text: clean, lower: clean.toLowerCase() });
    }
    const whole = `${String(doc.title || '').toLowerCase()}\n${lines.map(line => line.lower).join('\n')}`;
    if (!words.every(word => whole.includes(word))) continue;
    const best = lines.find(line => words.every(word => line.lower.includes(word)))
      || lines.find(line => words.some(word => line.lower.includes(word)));
    // Matched on the title alone: the sidebar already lists it by name, with no line to quote.
    if (!best) continue;
    out.push({ pageId: id, blockId: best.blockId, text: best.text.slice(0, 200) });
  }
  return out;
}
