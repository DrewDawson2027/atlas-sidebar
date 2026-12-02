import assert from 'node:assert/strict';
import test from 'node:test';
import * as R from '../extension/pages/pages-reminders.js';
import { initPagesBackground, rearm as rearmAfterRestore } from '../extension/pages/pages-background.js';
import { createFakeChrome, senderForContentScript, senderForPage } from './atlas-sessions-fake-chrome.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const NOON = +new Date(2026, 10, 18, 12);
const URL = 'https://example.com/tasks';
const pageKey = 'atlas.page.p';
const doc = { id: 'p', title: 'Project notes', blocks: [{ id: 'b', text: 'Live reminder line' }] };

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    async dispatch(...args) { await Promise.all(listeners.map(fn => fn(...args))); }
  };
}

function fixture(t, start = NOON) {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const api = createFakeChrome();
  const shown = [];
  api.alarms.clear = async name => api.model.alarms.delete(name);
  api.notifications = {
    onClicked: event(), onClosed: event(), onButtonClicked: event(),
    async create(id, options) { shown.push({ id, ...options }); return id; },
    async clear() { return true; }
  };
  api.seed([{ focused: true, tabs: [{ url: 'https://current.example/', active: true }] }]);
  const create = api.tabs.create.bind(api.tabs);
  api.tabs.create = info => create({ windowId: 1, ...info });
  const storage = api.storage.local;
  return {
    api, storage, shown,
    advance: time => { now = time; },
    records: async () => (await storage.get(R.REMINDERS_KEY))[R.REMINDERS_KEY] || {},
    seed: async (...records) => storage.set({ [R.REMINDERS_KEY]: Object.fromEntries(records.map(record => [record.id, record])) }),
    wake: id => Promise.all(api.alarms.onAlarm.dispatch({ name: R.ALARM_PREFIX + id })),
    line: async (at, extra = {}) => {
      await storage.set({ [pageKey]: doc });
      return R.setReminder(storage, api.alarms, { pageId: 'p', blockId: 'b', text: 'line', phrase: 'tomorrow', at, ...extra });
    }
  };
}

const tab = (id, at, extra = {}) => ({ id, kind: 'tab', url: URL, host: 'example.com', text: 'Review', phrase: '', at, createdAt: at - DAY, ...extra });
const line = (id, at, extra = {}) => ({ id, pageId: 'p', blockId: 'b', text: 'line', phrase: 'tomorrow', at, createdAt: at - DAY, ...extra });

const send = (api, message, sender) => new Promise((resolve, reject) => {
  // Unlike the shared helper, this doesn't leave a five-second timer alive per message.
  const timer = setTimeout(() => reject(new Error(`No response for ${message.type}`)), 1000);
  api.runtime.onMessage.dispatch(message, sender, value => { clearTimeout(timer); resolve(value); });
});

test('dismissing a due notification makes no storage change, and clicking opens the Page but keeps it due', async t => {
  const f = fixture(t);
  const at = NOON + HOUR;
  const record = await f.line(at);
  R.initRemindersBackground(f.api);
  await R.rearm(f.api);
  f.advance(at);
  await f.wake(record.id);
  const [notice] = f.shown;
  assert.deepEqual(notice.buttons, [{ title: 'Snooze 1 hour' }, { title: 'Done' }]);
  assert.equal(notice.requireInteraction, true);
  assert.equal(notice.title, 'Live reminder line');
  const before = await f.records();
  const count = f.storage.writes.length;
  await f.api.notifications.onClosed.dispatch(notice.id, true);
  await f.api.notifications.onClosed.dispatch(notice.id, false);
  assert.deepEqual(await f.records(), before);
  assert.equal(f.storage.writes.length, count);
  await f.api.notifications.onClicked.dispatch(notice.id);
  assert.match((await f.api.tabs.query({ active: true }))[0].url, /\/pages\/page.html\?id=p$/);
  assert.deepEqual(await f.records(), before);
});

test('buttons snooze and finish; actions also work without notification buttons', async t => {
  const f = fixture(t);
  const record = await f.line(NOON + HOUR);
  R.initRemindersBackground(f.api);
  await R.rearm(f.api);
  f.advance(NOON + HOUR);
  await f.wake(record.id);
  await f.api.notifications.onButtonClicked.dispatch(f.shown[0].id, 0);
  const snoozed = (await f.records())[record.id];
  assert.equal(snoozed.at, NOON + 2 * HOUR);
  assert.equal(snoozed.due, undefined);
  assert.equal((await f.api.alarms.get(R.ALARM_PREFIX + record.id)).when, snoozed.at);
  f.advance(snoozed.at);
  await f.wake(record.id);
  assert.equal(f.shown.length, 2);
  await f.api.notifications.onButtonClicked.dispatch(f.shown[1].id, 1);
  assert.ok((await f.records())[record.id].done);
  assert.deepEqual(await R.remindersFor(f.storage, 'p'), {});
  assert.equal(await f.api.alarms.get(R.ALARM_PREFIX + record.id), undefined);

  const noButtons = fixture(t, snoozed.at);
  delete noButtons.api.notifications.onButtonClicked;
  await noButtons.storage.set({ [pageKey]: doc });
  await noButtons.seed(line('old', NOON));
  await R.rearm(noButtons.api);
  assert.equal(noButtons.shown.length, 1);
  assert.equal(noButtons.shown[0].buttons, undefined);
  await R.done('old', noButtons.api);
  assert.ok((await noButtons.records()).old.done);
});

test('line caller need not forward repeat; Done rolls the series forward after a snooze and skips missed cycles', async t => {
  const jan = +new Date(2026, 0, 31, 8);
  const f = fixture(t, jan);
  const [found] = R.findDates('Check payroll every month at 8am', jan);
  const record = await f.line(found.at, { text: 'Check payroll every month at 8am', phrase: found.phrase });
  assert.equal(record.at, +new Date(2026, 1, 28, 8));
  assert.equal(record.repeat.monthday, 31);
  f.advance(record.at);
  await R.rearm(f.api);
  await R.snooze(record.id, +new Date(2026, 2, 2, 10), f.api);
  f.advance(+new Date(2026, 2, 2, 10));
  await R.rearm(f.api);
  await R.done(record.id, f.api);
  assert.equal((await f.records())[record.id].at, +new Date(2026, 2, 31, 8));
  assert.equal((await f.records())[record.id].due, undefined);
  await R.reschedule(record.id, +new Date(2026, 2, 27, 12), f.api);
  f.advance(+new Date(2026, 4, 28, 15));
  await R.done(record.id, f.api);
  assert.equal((await f.records())[record.id].at, +new Date(2026, 5, 27, 12));
});

test('worker start claims 12 missed reminders with three notices and one summary, then re-arms future alarms', async t => {
  const f = fixture(t);
  await f.storage.set({ [pageKey]: doc });
  await f.seed(...Array.from({ length: 12 }, (_, n) => line(`r${n}`, NOON - (12 - n) * HOUR)), line('later', NOON + HOUR));
  assert.equal(R.initRemindersBackground(f.api), true);
  await R.rearm(f.api);
  // The init sweep and explicit rearm can race; the notification claim is shared.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.shown.length, 4);
  assert.equal(f.shown[3].message, '9 reminders are waiting in Atlas');
  assert.equal(Object.values(await f.records()).filter(record => record.due).length, 12);
  assert.equal((await f.api.alarms.get(R.ALARM_PREFIX + 'later')).when, NOON + HOUR);
  f.api.model.alarms.clear();
  await R.rearm(f.api);
  assert.equal(f.shown.length, 4);
  assert.equal((await f.api.alarms.get(R.ALARM_PREFIX + 'later')).when, NOON + HOUR);
});

test('two wake-ups claim before side effects, even when notification delivery is slow', async t => {
  const f = fixture(t);
  const record = await f.line(NOON + HOUR);
  let release, entered;
  const blocked = new Promise(resolve => { release = resolve; });
  const creating = new Promise(resolve => { entered = resolve; });
  const create = f.api.notifications.create;
  f.api.notifications.create = async (...args) => { entered(); await blocked; return create(...args); };
  R.initRemindersBackground(f.api);
  await R.rearm(f.api);
  f.advance(record.at);
  const first = f.wake(record.id);
  await creating;
  try {
    assert.equal((await f.records())[record.id].due, record.at);
    await f.wake(record.id);
  } finally {
    release();
  }
  await first;
  assert.equal(f.shown.length, 1);
});

test('notification delivery failure is noted and does not undo or retry the claim', async t => {
  const f = fixture(t);
  const warn = t.mock.method(console, 'warn', () => {});
  await f.storage.set({ [pageKey]: doc });
  await f.seed(line('r', NOON));
  let attempts = 0;
  f.api.notifications.create = async () => {
    attempts++;
    throw new Error('unavailable');
  };
  await R.rearm(f.api);
  assert.equal((await f.records()).r.due, NOON);
  assert.match(warn.mock.calls[0].arguments.join(' '), /unavailable/);
  await R.rearm(f.api);
  assert.equal(attempts, 1);
});

test('two newly due tabs open none; one later tab is handed to the opener once and stays due', async t => {
  const f = fixture(t);
  const open = t.mock.fn(async () => ({ id: 23 }));
  R.setTabOpener(open);
  t.after(() => R.setTabOpener());
  await f.seed(tab('a', NOON), tab('b', NOON - 1), tab('c', NOON + HOUR, { projectId: 'proj1', why: 'Pick up reading' }));
  await R.rearm(f.api);
  assert.equal(open.mock.callCount(), 0);
  assert.deepEqual((await R.list(f.storage)).overdue.map(record => record.id), ['b', 'a']);
  f.advance(NOON + HOUR);
  await Promise.all([R.rearm(f.api), R.rearm(f.api)]);
  assert.deepEqual(open.mock.calls.map(call => call.arguments), [[{ url: URL, projectId: 'proj1' }]]);
  const { c } = await f.records();
  assert.equal(c.opened, NOON + HOUR);
  assert.equal(c.due, NOON + HOUR);
  assert.equal(c.why, 'Pick up reading');
});

test('default tab opener opens inactive without focusing a window', async t => {
  const f = fixture(t);
  await f.seed(tab('a', NOON));
  await R.rearm(f.api);
  const tabs = await f.api.tabs.query({});
  assert.deepEqual(tabs.map(t => [t.url, t.active]), [['https://current.example/', true], [URL, false]]);
  assert.ok(!f.api.calls.some(([method]) => method === 'windows.create'));
});

test('opener failure keeps the URL and marks the reminder due without another attempt', async t => {
  const f = fixture(t);
  t.mock.method(console, 'warn', () => {});
  const open = t.mock.fn(async () => { throw new Error('There is no window'); });
  R.setTabOpener(open);
  t.after(() => R.setTabOpener());
  await f.seed(tab('a', NOON));
  await R.rearm(f.api);
  await R.rearm(f.api);
  assert.equal(open.mock.callCount(), 1);
  const { a } = await f.records();
  assert.equal(a.url, URL);
  assert.equal(a.due, NOON);
  assert.equal(a.opened, undefined);
  assert.equal(f.shown.length, 1);
});

test('site reminders use note host boundaries; exact page scope keeps the query but ignores fragments', async t => {
  const f = fixture(t);
  const add = (url, scope, text = scope) => R.addSite({ url, scope, text }, f.api);
  const parent = await add('https://www.wikipedia.org/a', 'site');
  const exact = await add('https://en.wikipedia.org/wiki/Lisbon?q=1#intro', 'page');
  const tenant = await add('https://abc.github.io/', 'site');
  await add('https://github.io/', 'site');
  await add('https://co.uk/', 'site');
  const ids = async url => (await R.dueForSite(f.storage, url)).map(record => record.id).sort();
  assert.deepEqual(await ids('https://en.wikipedia.org/wiki/Lisbon?q=1#links'), [parent.id, exact.id].sort());
  assert.deepEqual(await ids('https://en.wikipedia.org/wiki/Lisbon?q=2'), [parent.id]);
  assert.deepEqual(await ids('https://en.wikipedia.org/wiki/Porto'), [parent.id]);
  assert.deepEqual(await ids('https://abc.github.io/foo'), [tenant.id]);
  assert.deepEqual(await ids('https://www.dev.abc.github.io/foo'), [tenant.id]);
  assert.deepEqual(await ids('https://abc.github.io.evil.test/foo'), []);
  assert.deepEqual(await ids('https://xyz.github.io/'), []);
  assert.deepEqual(await ids('https://shop.example.co.uk/'), []);
  await R.done(parent.id, f.api);
  assert.deepEqual(await ids('https://en.wikipedia.org/wiki/Porto'), []);
  assert.equal((await R.list(f.storage)).waitingOnSite.length, 4);
  assert.deepEqual(await f.api.alarms.getAll(), []);
});

test('listing sorts by time, uses local midnight, and excludes done records', async t => {
  const f = fixture(t);
  await f.seed(tab('later', +new Date(2026, 10, 19)), tab('today2', NOON + 2 * HOUR),
    tab('now', NOON), tab('today1', NOON + HOUR), tab('earlier', NOON - HOUR), tab('done', NOON, { done: NOON }));
  const result = await R.list(f.storage, { now: NOON });
  assert.deepEqual(Object.fromEntries(Object.entries(result).map(([k, v]) => [k, v.map(record => record.id)])), {
    overdue: ['earlier', 'now'], today: ['today1', 'today2'], later: ['later'], waitingOnSite: []
  });
});

test('presets hide elapsed and overlapping choices', () => {
  const morning = +new Date(2026, 10, 18, 8);
  const at = (d, h) => +new Date(2026, 10, d, h);
  assert.deepEqual(R.presets(morning).map(({ id, at }) => [id, at]), [
    ['hour', at(18, 9)], ['tonight', at(18, 20)], ['tomorrow', at(19, 9)], ['weekend', at(21, 9)], ['nextweek', at(23, 9)]
  ]);
  assert.deepEqual(R.presets(at(20, 21)).map(item => item.id), ['hour', 'tomorrow', 'nextweek']);
  assert.ok(R.presets(at(21, 8)).every(item => item.at > at(21, 8) && typeof item.label === 'string'));
});

test('0.4.2 fixtures are unchanged unless an unfired one actually fires or an old fired record expires', async t => {
  const f = fixture(t);
  await f.storage.set({ [pageKey]: doc });
  const waiting = line('legacy', NOON + HOUR);
  const fired = line('fired', NOON - 29 * DAY, { fired: NOON - 29 * DAY });
  const stale = line('stale', NOON - 31 * DAY, { fired: NOON - 31 * DAY });
  await f.seed(waiting, fired, stale);
  await R.rearm(f.api);
  assert.deepEqual(await f.records(), { legacy: waiting, fired });
  assert.deepEqual(await R.remindersFor(f.storage, 'p'), { b: waiting });
  assert.equal(f.shown.length, 0);
  f.advance(waiting.at);
  await R.rearm(f.api);
  assert.deepEqual((await f.records()).legacy, { ...waiting, due: waiting.at });
  assert.deepEqual((await f.records()).fired, fired);
  assert.ok(!('kind' in (await f.records()).legacy));
});

test('a trashed Page pauses reminders until the restoration callback; a missing Page loses them', async t => {
  const f = fixture(t);
  const paused = line('paused', NOON, { pageId: 'p' });
  await f.seed(paused, line('gone', NOON, { pageId: 'q' }));
  // Recently removed rows have an id of their own, not the Page's.
  await f.storage.set({ 'atlas.trash.row1': { kind: 'page', doc }, 'atlas.trash.row2': { kind: 'page', doc: { id: 'another' } } });
  await R.rearm(f.api);
  assert.deepEqual(await f.records(), { paused });
  assert.equal(f.shown.length, 0);
  assert.deepEqual((await R.list(f.storage)).overdue, []);
  await f.storage.set({ [pageKey]: doc });
  await f.storage.remove('atlas.trash.row1');
  await rearmAfterRestore(f.api);
  assert.equal(f.shown.length, 1);
  assert.equal((await f.records()).paused.due, NOON);
});

test('hostile fields are rejected or capped without coercing objects or honoring inherited keys', async t => {
  const f = fixture(t);
  const at = NOON + HOUR;
  for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'https://example.com/' + 'a'.repeat(4096), { toString() { throw Error('coerced'); } }]) {
    await assert.rejects(async () => R.addTab({ url, at }, f.api), /address|URL|page/i);
    await assert.rejects(async () => R.addSite({ url, scope: 'site', text: 'x' }, f.api), /address|URL|page/i);
  }
  for (const bad of ['123', NaN, Infinity, 1e40, NOON - 1, null]) {
    await assert.rejects(async () => R.addTab({ url: URL, at: bad }, f.api), /time/i);
  }
  await assert.rejects(async () => R.addSite({ url: URL, scope: '__proto__', text: 'x' }, f.api), /site|page/i);
  await assert.rejects(async () => R.addTab(Object.create({ url: URL, at }), f.api));
  const input = JSON.parse('{"url":"https://www.example.com/tasks","__proto__":{"kind":"site","host":"evil.test"},"host":"evil.test"}');
  const created = await R.addTab({ ...input, at, title: 'a'.repeat(9000), why: 'b'.repeat(9000) }, f.api);
  assert.equal(created.host, 'example.com');
  assert.equal(created.kind, 'tab');
  assert.equal(created.why.length, 200);
  assert.equal(created.title.length, 200);
  assert.ok(!Object.hasOwn(created, '__proto__'));
  for (const id of ['__proto__', 'constructor', 'toString', 'x'.repeat(500)]) {
    assert.equal(await R.remove(id, f.api), false);
    assert.equal(await R.done(id, f.api), false);
    assert.equal(await R.snooze(id, at, f.api), false);
  }
  assert.equal({}.host, undefined);
  assert.deepEqual(Object.keys(await f.records()), [created.id]);
});

test('reminder messages refuse website content scripts and accept only same-extension pages', async t => {
  const f = fixture(t);
  initPagesBackground(f.api);
  const own = senderForPage('pages/page.html');
  const site = senderForContentScript(URL);
  const commands = ['list', 'addTab', 'addSite', 'done', 'snooze', 'reschedule', 'remove', 'presets', 'forSite'];
  for (const action of commands) {
    const message = { type: `atlas.reminders.${action}`, url: URL, text: 'Check tasks', scope: 'page', at: NOON + HOUR };
    for (const sender of [site, { ...own, url: `${own.url.split('/pages')[0]}.evil.test/pages/page.html` }, { ...own, id: 'different' }]) {
      assert.equal((await send(f.api, message, sender)).error.refusal, true, action);
    }
  }
  assert.deepEqual(await f.records(), {});
  const ask = (action, args) => send(f.api, { type: `atlas.reminders.${action}`, ...args }, own);
  const added = await ask('addTab', { url: URL, at: NOON + HOUR });
  const siteReply = await ask('addSite', { url: URL, text: 'Check tasks', scope: 'page' });
  const id = added.reminder.id;
  assert.equal(added.ok, true);
  assert.equal(siteReply.ok, true);
  assert.deepEqual((await ask('forSite', { url: URL })).reminders.map(record => record.id), [siteReply.reminder.id]);
  assert.deepEqual((await ask('list')).today.map(record => record.id), [id]);
  assert.ok((await ask('presets')).presets.length > 0);
  assert.equal((await ask('snooze', { id, until: NOON + 2 * HOUR })).updated, true);
  assert.equal((await ask('reschedule', { id, at: NOON + 3 * HOUR })).updated, true);
  assert.equal((await ask('done', { id })).updated, true);
  assert.equal((await ask('remove', { id })).removed, true);
  assert.equal((await ask('addTab', { url: 'javascript:alert(1)', at: NOON + HOUR })).ok, false);
});

test('reminder writes happen before alarm creation or cancellation', async t => {
  const f = fixture(t);
  const originalCreate = f.api.alarms.create;
  const originalClear = f.api.alarms.clear;
  f.api.alarms.create = async (name, alarm) => {
    const id = name.slice(R.ALARM_PREFIX.length);
    assert.equal((await f.records())[id].at, alarm.when);
    return originalCreate(name, alarm);
  };
  f.api.alarms.clear = async name => {
    const id = name.slice(R.ALARM_PREFIX.length);
    assert.equal((await f.records())[id], undefined);
    return originalClear(name);
  };
  await f.line(NOON + HOUR);
  const second = await f.line(NOON + 2 * HOUR);
  await R.remove(second.id, f.api);
});

test('a stale button callback cannot finish the next occurrence of a repeating reminder', async t => {
  const f = fixture(t);
  const [hit] = R.findDates('every day at 1pm', NOON);
  const reminder = await f.line(hit.at, { phrase: hit.phrase });
  R.initRemindersBackground(f.api);
  f.advance(hit.at);
  await R.rearm(f.api);
  const [notice] = f.shown;
  await Promise.all([
    f.api.notifications.onButtonClicked.dispatch(notice.id, 1),
    f.api.notifications.onButtonClicked.dispatch(notice.id, 1)
  ]);
  assert.equal((await f.records())[reminder.id].at, hit.at + DAY);
});

test('a snoozed site reminder waits for its time and a matching visit, not a notification', async t => {
  const f = fixture(t);
  const site = await R.addSite({ url: URL, scope: 'site', text: 'Check tasks' }, f.api);
  await R.snooze(site.id, NOON + HOUR, f.api);
  assert.deepEqual(await R.dueForSite(f.storage, URL), []);
  f.advance(NOON + HOUR);
  await R.rearm(f.api);
  assert.deepEqual((await R.dueForSite(f.storage, URL)).map(record => record.id), [site.id]);
  assert.equal(f.shown.length, 0);
  assert.deepEqual(await f.api.alarms.getAll(), []);
});

test('a repeat selected before midnight still repeats if the Page sends it later', async t => {
  const saturday = +new Date(2026, 0, 31, 21);
  const sunday = +new Date(2026, 1, 1, 8);
  const f = fixture(t, sunday);
  const [hit] = R.findDates('every week at 8am', saturday);
  const record = await f.line(hit.at, { phrase: hit.phrase });
  assert.equal(record.repeat.weekday, 6);
  f.advance(record.at);
  await R.done(record.id, f.api);
  assert.equal((await f.records())[record.id].at, +new Date(2026, 1, 14, 8));
});

test('a repeat in the LA spring gap recovers its wall time after it fires', async t => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const start = +new Date(2026, 2, 7, 1);
  const f = fixture(t, start);
  const [hit] = R.findDates('every day at 2:30am', start);
  const record = await f.line(hit.at, { phrase: hit.phrase });
  for (const [day, hour] of [[7, 2], [8, 3], [9, 2]]) {
    const current = (await f.records())[record.id];
    assert.equal(current.at, +new Date(2026, 2, day, hour, 30));
    f.advance(current.at);
    await R.rearm(f.api);
    await R.done(record.id, f.api);
  }
});

test('clicking the popup of a tab reminder goes to the tab Atlas opened, or opens it again', async t => {
  const f = fixture(t);
  await f.seed(tab('one', NOON + HOUR));
  R.initRemindersBackground(f.api);
  f.advance(NOON + HOUR);
  await f.wake('one');
  const mine = () => [...f.api.model.tabs.values()].filter(x => x.url === URL);
  assert.equal(mine().length, 1, 'opened behind');
  assert.equal(mine()[0].active, false);
  await f.api.notifications.onClicked.dispatch(R.ALARM_PREFIX + 'one');
  assert.equal(mine().length, 1, 'no second copy');
  assert.equal(mine()[0].active, true, 'it comes forward');
  f.api.model.tabs.delete(mine()[0].id);
  await f.api.notifications.onClicked.dispatch(R.ALARM_PREFIX + 'one');
  assert.equal(mine().length, 1, 'closed since: opened again');
});
