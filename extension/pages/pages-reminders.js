// Reminders from dates written in a Page, and "From your notes" for the site being visited
// (BLD-67). No AI: Atlas reads dates ("before Friday", "Dec 5", "12/1") and site names in the
// person's own words. A reminder is a Chrome alarm plus a notification; clicking the
// notification opens the Page. The words never leave the computer.
//
// Reminders live under one storage key, one per line of writing:
//   atlas.reminders = { [id]: { id, pageId, blockId, text, phrase, at, createdAt, fired? } }
// Chrome may drop alarms on a browser restart, so starting the background arms every waiting
// reminder again; one whose time passed while Chrome was closed fires at once.

export const REMINDERS_KEY = 'atlas.reminders';
export const ALARM_PREFIX = 'atlas.reminder.';
const PAGE_PREFIX = 'atlas.page.';
const HOUR = 9;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRED_KEEP_MS = 30 * DAY_MS;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const WEEKDAY_WORD = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
// Words that turn a weekday into a deadline. A bare weekday ("Monday blues") is not one.
const TRIGGER = '(before|by|on|next|this|due|until|till|remind me(?: on)?)';
const LEAD = `(?:\\b(before|by|on|due|until|till)\\s+)?`;

const WEEKDAY_RE = new RegExp(`\\b${TRIGGER}\\s+${WEEKDAY_WORD}\\b`, 'gi');
const TOMORROW_RE = /\b(before\s+|by\s+)?tomorrow\b/gi;
const MONTH_DAY_RE = new RegExp(`${LEAD}\\b${MONTH_WORD}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b(?![:.,]?\\d)`, 'gi');
const DAY_MONTH_RE = new RegExp(`${LEAD}\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_WORD}(?:,?\\s+(\\d{4}))?\\b`, 'gi');
const SLASH_RE = new RegExp(`${LEAD}(?<![\\w/.:-])(\\d{1,2})/(\\d{1,2})(?:/(\\d{2}|\\d{4}))?(?![\\w/.-])`, 'gi');

const atHour = (date, hour = HOUR) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, 0, 0, 0);
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const dayIndex = word => WEEKDAYS.findIndex(day => day.startsWith(word.toLowerCase().slice(0, 3)));
const monthIndex = word => MONTHS.findIndex(month => month.startsWith(word.toLowerCase().slice(0, 3)));
const titleCase = word => word[0].toUpperCase() + word.slice(1);

// A real calendar day of this year, or next year's when it has passed (or is today after 9 AM).
function upcomingDate(month, day, now, year = null) {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const make = y => {
    const date = new Date(y, month, day);
    return date.getMonth() === month ? date : null;
  };
  if (year != null) return make(year);
  const current = new Date(now);
  const thisYear = make(current.getFullYear());
  if (thisYear && atHour(thisYear).getTime() > now) return thisYear;
  return make(current.getFullYear() + 1);
}

// The weekday's next 9 AM still ahead. from = 1 skips today ("next Friday" written on a Friday).
function upcomingWeekday(index, now, from = 0) {
  const today = new Date(now);
  for (let ahead = from; ahead <= 7 + from; ahead += 1) {
    const date = addDays(today, ahead);
    if (date.getDay() === index && atHour(date).getTime() > now) return date;
  }
  return null;
}

// "before X" reminds the morning before X; if that has passed, early on the day itself.
function reminderTime(date, before, now) {
  if (!date) return null;
  if (!before) return atHour(date).getTime();
  for (const option of [atHour(addDays(date, -1)), atHour(date, 8), atHour(date)]) {
    if (option.getTime() > now) return option.getTime();
  }
  return null;
}

const isBefore = word => /^before$/i.test(word || '');

// Every date phrase in the text, in reading order: [{ phrase, at, index }]. at is the moment
// the reminder fires (milliseconds), 9 AM local time on the day.
export function findDates(text, now = Date.now()) {
  const source = String(text || '');
  const found = [];
  const add = (match, phrase, at) => {
    if (at == null || at <= now) return;
    const end = match.index + match[0].length;
    if (found.some(item => match.index < item.end && end > item.index)) return;
    found.push({ phrase, at, index: match.index, end });
  };
  for (const match of source.matchAll(WEEKDAY_RE)) {
    const [, trigger, word] = match;
    const date = upcomingWeekday(dayIndex(word), now, /^next$/i.test(trigger) ? 1 : 0);
    const shown = titleCase(WEEKDAYS[dayIndex(word)]);
    const phrase = /^remind me/i.test(trigger) ? `on ${shown}` : `${trigger.toLowerCase()} ${shown}`;
    add(match, phrase, reminderTime(date, isBefore(trigger), now));
  }
  for (const match of source.matchAll(TOMORROW_RE)) {
    const tomorrow = addDays(new Date(now), 1);
    add(match, match[0].toLowerCase().replace(/\s+/g, ' '), reminderTime(tomorrow, Boolean(match[1]) && /before/i.test(match[1]), now));
  }
  for (const match of source.matchAll(MONTH_DAY_RE)) {
    const [, lead, word, day, year] = match;
    const month = monthIndex(word);
    const date = upcomingDate(month, Number(day), now, year ? Number(year) : null);
    add(match, `${lead ? `${lead.toLowerCase()} ` : 'on '}${MONTH_SHORT[month]} ${Number(day)}${year ? `, ${year}` : ''}`, reminderTime(date, isBefore(lead), now));
  }
  for (const match of source.matchAll(DAY_MONTH_RE)) {
    const [, lead, day, word, year] = match;
    const month = monthIndex(word);
    const date = upcomingDate(month, Number(day), now, year ? Number(year) : null);
    add(match, `${lead ? `${lead.toLowerCase()} ` : 'on '}${MONTH_SHORT[month]} ${Number(day)}${year ? `, ${year}` : ''}`, reminderTime(date, isBefore(lead), now));
  }
  for (const match of source.matchAll(SLASH_RE)) {
    const [, lead, m, d, y] = match;
    const month = Number(m) - 1;
    const day = Number(d);
    // "1/2" or "3/4" with no deadline word in front reads as a fraction, not a date.
    if (!lead && !y && month + 1 < day && day <= 9) continue;
    const year = y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null;
    const date = upcomingDate(month, day, now, year);
    add(match, `${lead ? `${lead.toLowerCase()} ` : 'on '}${MONTH_SHORT[month]} ${day}`, reminderTime(date, isBefore(lead), now));
  }
  return found.sort((a, b) => a.index - b.index).map(({ phrase, at, index }) => ({ phrase, at, index }));
}

const clock = date => `${((date.getHours() + 11) % 12) + 1}:${String(date.getMinutes()).padStart(2, '0')} ${date.getHours() < 12 ? 'AM' : 'PM'}`;

// "Thu 9:00 AM" within the coming week, "Sat, Dec 5, 9:00 AM" further out.
export function label(at, now = Date.now()) {
  const date = new Date(at);
  const days = Math.round((atHour(date, 0) - atHour(new Date(now), 0)) / DAY_MS);
  if (days >= 0 && days < 7) return `${DAY_SHORT[date.getDay()]} ${clock(date)}`;
  return `${DAY_SHORT[date.getDay()]}, ${MONTH_SHORT[date.getMonth()]} ${date.getDate()}, ${clock(date)}`;
}

// One writer at a time for the reminders key.
let chain = Promise.resolve();
function locked(task) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('atlas-reminders', task);
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

const readAll = async storage => (await storage.get(REMINDERS_KEY))[REMINDERS_KEY] || {};
const makeId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, '').slice(0, 16);

// The waiting reminders of one Page, by line: { [blockId]: record }.
export async function remindersFor(storage, pageId) {
  const out = {};
  for (const record of Object.values(await readAll(storage))) {
    if (record.pageId === pageId && !record.fired) out[record.blockId] = record;
  }
  return out;
}

// Sets the reminder for one line, replacing any earlier one for the same line.
export function setReminder(storage, alarms, { pageId, blockId, text, phrase, at }, { now = Date.now() } = {}) {
  if (typeof pageId !== 'string' || typeof blockId !== 'string') throw new Error('A reminder needs a page and a line.');
  if (!Number.isFinite(at) || at <= now) throw new Error('That time has already passed.');
  return locked(async () => {
    const all = await readAll(storage);
    for (const [id, record] of Object.entries(all)) {
      if (record.pageId === pageId && record.blockId === blockId && !record.fired) {
        delete all[id];
        await alarms.clear(ALARM_PREFIX + id);
      }
    }
    const record = { id: makeId(), pageId, blockId, text: String(text || '').slice(0, 500), phrase: String(phrase || '').slice(0, 80), at, createdAt: now };
    all[record.id] = record;
    await storage.set({ [REMINDERS_KEY]: all });
    await alarms.create(ALARM_PREFIX + record.id, { when: at });
    return record;
  });
}

export function clearReminder(storage, alarms, id) {
  return locked(async () => {
    const all = await readAll(storage);
    await alarms.clear(ALARM_PREFIX + id);
    if (!all[id]) return false;
    delete all[id];
    await storage.set({ [REMINDERS_KEY]: all });
    return true;
  });
}

const runsText = runs => (runs || []).map(run => run.text || '').join('');

function blockText(block) {
  if (!block) return '';
  if (Array.isArray(block.runs)) return runsText(block.runs);
  if (typeof block.text === 'string') return block.text;
  return '';
}

async function fireReminder(api, id) {
  const storage = api.storage.local;
  const record = (await readAll(storage))[id];
  if (!record || record.fired) return;
  const key = PAGE_PREFIX + record.pageId;
  const doc = (await storage.get(key))[key];
  if (!doc) { await clearReminder(storage, api.alarms, id); return; }
  const live = blockText((doc.blocks || []).find(block => block.id === record.blockId)).trim();
  await api.notifications.create(ALARM_PREFIX + id, {
    type: 'basic',
    iconUrl: api.runtime.getURL('icons/atlas-128.png'),
    title: (live || record.text || 'Reminder').slice(0, 120),
    message: `You asked to be reminded ${record.phrase}. From ${doc.title || 'Untitled'}.`,
    priority: 2
  });
  await locked(async () => {
    const all = await readAll(storage);
    if (!all[id]) return;
    all[id] = { ...all[id], fired: Date.now() };
    await storage.set({ [REMINDERS_KEY]: all });
  });
}

async function openReminder(api, notificationId) {
  const id = notificationId.slice(ALARM_PREFIX.length);
  const record = (await readAll(api.storage.local))[id];
  await api.notifications.clear?.(notificationId);
  if (!record) return;
  await api.tabs.create({ url: new URL(`chrome-extension://${api.runtime.id}/pages/page.html?id=${encodeURIComponent(record.pageId)}`).href });
  await clearReminder(api.storage.local, api.alarms, id);
}

// Arms every waiting reminder Chrome forgot, and drops fired ones older than a month.
async function rearm(api) {
  const storage = api.storage.local;
  const armed = new Set((await api.alarms.getAll()).map(alarm => alarm.name));
  const now = Date.now();
  await locked(async () => {
    const all = await readAll(storage);
    let changed = false;
    for (const [id, record] of Object.entries(all)) {
      if (record.fired) {
        if (now - record.fired > FIRED_KEEP_MS) { delete all[id]; changed = true; }
        continue;
      }
      if (!armed.has(ALARM_PREFIX + id)) await api.alarms.create(ALARM_PREFIX + id, { when: Math.max(record.at, now + 1000) });
    }
    if (changed) await storage.set({ [REMINDERS_KEY]: all });
  });
}

const started = new WeakSet();
const quietly = promise => { promise.catch(error => console.warn('[Atlas reminders]', error?.message || error)); };

export function initRemindersBackground(api) {
  if (!api?.alarms || !api?.notifications || started.has(api)) return false;
  started.add(api);
  api.alarms.onAlarm.addListener(alarm => {
    if (alarm?.name?.startsWith(ALARM_PREFIX)) quietly(fireReminder(api, alarm.name.slice(ALARM_PREFIX.length)));
  });
  api.notifications.onClicked.addListener(id => {
    if (typeof id === 'string' && id.startsWith(ALARM_PREFIX)) quietly(openReminder(api, id));
  });
  api.notifications.onClosed?.addListener((id, byUser) => {
    if (byUser && typeof id === 'string' && id.startsWith(ALARM_PREFIX)) quietly(clearReminder(api.storage.local, api.alarms, id.slice(ALARM_PREFIX.length)));
  });
  quietly(rearm(api));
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
