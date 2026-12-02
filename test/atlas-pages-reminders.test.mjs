// Reminders from dates written in a Page, and "From your notes" for the site being visited
// (BLD-67). No AI: Atlas reads dates and site names in the person's own words. Runs in Node.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as R from '../extension/pages/pages-reminders.js';
import { createFakeChrome } from './atlas-sessions-fake-chrome.mjs';

// Wednesday 2026-11-18, 14:00 local time.
const WED = new Date(2026, 10, 18, 14, 0).getTime();
const at = (month, day, hour = 9, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const first = (text, now = WED) => R.findDates(text, now)[0] || null;

test('a weekday after before/by/on/next/remind me becomes a reminder at 9 AM', () => {
  assert.equal(first('Email Sam by Friday').at, at(11, 20));
  assert.equal(first('call mom on thursday').at, at(11, 19));
  assert.equal(first('remind me Tuesday to pay rent').at, at(11, 24));
  assert.equal(first('next Monday: dentist').at, at(11, 23));
  assert.equal(first('Due Fri').at, at(11, 20));
  assert.equal(first('Email Sam by Friday').phrase, 'by Friday');
});

test('"before" a day reminds the day before at 9 AM', () => {
  const found = first('Ask Professor Kim about the 2006 data before Friday');
  assert.equal(found.at, at(11, 19));
  assert.equal(found.phrase, 'before Friday');
});

test('"before" tomorrow, once the day-before 9 AM has passed, reminds that morning at 8 AM', () => {
  assert.equal(first('submit before Thursday').at, at(11, 19, 8));
});

test('today\'s weekday after 9 AM rolls to next week', () => {
  assert.equal(first('gym on Wednesday').at, at(11, 25));
  assert.equal(first('gym on Wednesday', at(11, 18, 8)).at, at(11, 18), 'before 9 AM it is today');
});

test('tomorrow, month-name dates and m/d dates are found; past dates roll to next year', () => {
  assert.equal(first('finish draft tomorrow').at, at(11, 19));
  assert.equal(first('Exam on December 5th').at, at(12, 5));
  assert.equal(first('Exam Dec 5').at, at(12, 5));
  assert.equal(first('trip 3 January').at, at(1, 3, 9, 0, 2027));
  assert.equal(first('rent due 12/1').at, at(12, 1));
  assert.equal(first('party 11/2').at, at(11, 2, 9, 0, 2027), 'a passed m/d means next year');
  assert.equal(first('before Dec 5').at, at(12, 4));
});

test('plain words are not dates', () => {
  for (const text of ['I like Friday Night Lights', 'on my way', 'Monday blues', 'version 1/2 of the plan', 'today was fine', 'march forward', 'may I ask']) {
    assert.equal(first(text), null, text);
  }
});

test('label reads like the chip: weekday and time this week, date further out', () => {
  assert.equal(R.label(at(11, 19), WED), 'Thu 9:00 AM');
  assert.equal(R.label(at(11, 19, 8), WED), 'Thu 8:00 AM');
  assert.equal(R.label(at(12, 5), WED), 'Sat, Dec 5, 9:00 AM');
});

function fakeApi() {
  const chrome = createFakeChrome();
  const shown = [];
  const opened = [];
  chrome.runtime = { ...(chrome.runtime || {}), id: 'atlas', getURL: path => `chrome-extension://atlas/${path.replace(/^\//, '')}` };
  chrome.alarms.clear = async name => chrome.model.alarms.delete(name);
  const onClicked = { listeners: [], addListener(fn) { this.listeners.push(fn); } };
  const onClosed = { listeners: [], addListener(fn) { this.listeners.push(fn); } };
  chrome.notifications = {
    shown, onClicked, onClosed,
    async create(id, options) { shown.push({ id, ...options }); return id; },
    async clear() { return true; }
  };
  const create = chrome.tabs.create?.bind(chrome.tabs);
  chrome.tabs.create = async info => { opened.push(info.url); return create({ windowId: 1, ...info }); };
  return { chrome, shown, opened, onClicked, onClosed };
}

const seedPage = (chrome, doc) => chrome.storage.local.set({ [`atlas.page.${doc.id}`]: { schema: 2, rev: 1, emoji: '📚', cover: '', updatedAt: doc.updatedAt || WED, ...doc } });

test('setting a reminder stores it and arms a Chrome alarm; the alarm shows a notification and a click opens the Page', async t => {
  let now = WED;
  t.mock.method(Date, 'now', () => now);
  const { chrome, shown, opened, onClicked } = fakeApi();
  chrome.seed([{ focused: true, tabs: [{ active: true }] }]);
  await seedPage(chrome, { id: 'th', title: 'Thesis Hub', blocks: [{ id: 'b1', kind: 'todo', done: false, runs: [{ text: 'Ask Professor Kim about the 2006 data before Friday' }] }] });
  R.initRemindersBackground(chrome);
  const found = first('Ask Professor Kim about the 2006 data before Friday');
  const record = await R.setReminder(chrome.storage.local, chrome.alarms, { pageId: 'th', blockId: 'b1', text: 'Ask Professor Kim about the 2006 data before Friday', phrase: found.phrase, at: found.at }, { now: WED });
  const alarm = await chrome.alarms.get(`${R.ALARM_PREFIX}${record.id}`);
  assert.equal(alarm.when, at(11, 19));
  assert.deepEqual(Object.keys(await R.remindersFor(chrome.storage.local, 'th')), ['b1']);

  now = record.at;
  chrome.alarms.fire(`${R.ALARM_PREFIX}${record.id}`);
  for (let tries = 0; tries < 50 && !shown.length; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Ask Professor Kim about the 2006 data before Friday');
  assert.equal(shown[0].message, 'You asked to be reminded before Friday. From Thesis Hub.');
  assert.equal(shown[0].iconUrl, 'chrome-extension://atlas/icons/atlas-128.png');

  onClicked.listeners[0](shown[0].id);
  for (let tries = 0; tries < 50 && !opened.length; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(opened, ['chrome-extension://atlas/pages/page.html?id=th']);
  assert.equal((await R.remindersFor(chrome.storage.local, 'th')).b1.due, record.at, 'clicking leaves it due');
});

test('one reminder per line: setting it again replaces the old alarm, and clearing removes both', async () => {
  const { chrome } = fakeApi();
  const one = await R.setReminder(chrome.storage.local, chrome.alarms, { pageId: 'p', blockId: 'b', text: 'x by Friday', phrase: 'by Friday', at: at(11, 20) }, { now: WED });
  const two = await R.setReminder(chrome.storage.local, chrome.alarms, { pageId: 'p', blockId: 'b', text: 'x by Monday', phrase: 'by Monday', at: at(11, 23) }, { now: WED });
  assert.equal(await chrome.alarms.get(`${R.ALARM_PREFIX}${one.id}`), undefined);
  assert.equal((await chrome.alarms.get(`${R.ALARM_PREFIX}${two.id}`)).when, at(11, 23));
  await R.clearReminder(chrome.storage.local, chrome.alarms, two.id);
  assert.equal(await chrome.alarms.get(`${R.ALARM_PREFIX}${two.id}`), undefined);
  assert.deepEqual(await R.remindersFor(chrome.storage.local, 'p'), {});
});

test('a reminder for a line that was deleted still fires with the words saved when it was set', async t => {
  let now = WED;
  t.mock.method(Date, 'now', () => now);
  const { chrome, shown } = fakeApi();
  await seedPage(chrome, { id: 'g', title: 'Groceries', blocks: [] });
  R.initRemindersBackground(chrome);
  const record = await R.setReminder(chrome.storage.local, chrome.alarms, { pageId: 'g', blockId: 'gone', text: 'buy milk tomorrow', phrase: 'tomorrow', at: at(11, 19) }, { now: WED });
  now = record.at;
  chrome.alarms.fire(`${R.ALARM_PREFIX}${record.id}`);
  for (let tries = 0; tries < 50 && !shown.length; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(shown[0].title, 'buy milk tomorrow');
  assert.equal(shown[0].message, 'You asked to be reminded tomorrow. From Groceries.');
});

test('notesForDomain finds the lines that link to or name the site, newest Page first', async () => {
  const { chrome } = fakeApi();
  await seedPage(chrome, {
    id: 'th', title: 'Thesis Hub', updatedAt: WED,
    blocks: [
      { id: 'a', kind: 'para', runs: [{ text: 'Levine says zoning is the main driver. See ' }, { text: 'the paper', href: 'https://www.jstor.org/stable/123' }] },
      { id: 'b', kind: 'para', runs: [{ text: 'nothing about it here' }] },
      { id: 't', kind: 'table', title: 'Sources', collapsed: false, columns: [{ id: 'n', name: 'Title', type: 'text' }, { id: 'l', name: 'Link', type: 'link' }],
        rows: [{ id: 'r', cells: { n: 'Golden Gates', l: 'https://scholar.google.com/x' } }], views: [], view: null }
    ]
  });
  await seedPage(chrome, { id: 'old', title: 'Reading list', updatedAt: WED - 86400000, blocks: [{ id: 'c', kind: 'bullet', runs: [{ text: 'check jstor.org for the 2006 data' }] }] });
  await seedPage(chrome, { id: 'no', title: 'Trip', blocks: [{ id: 'd', kind: 'para', runs: [{ text: 'notjstor.org is a different site' }] }] });

  const notes = await R.notesForDomain(chrome.storage.local, 'jstor.org');
  assert.deepEqual(notes.map(note => [note.pageId, note.blockId, note.text]), [
    ['th', 'a', 'Levine says zoning is the main driver. See the paper'],
    ['old', 'c', 'check jstor.org for the 2006 data']
  ]);
  assert.equal(notes[0].title, 'Thesis Hub');
  const scholar = await R.notesForDomain(chrome.storage.local, 'www.scholar.google.com');
  assert.deepEqual(scholar.map(note => [note.pageId, note.text]), [['th', 'Golden Gates']]);
  assert.deepEqual(await R.notesForDomain(chrome.storage.local, 'example.com'), []);
  assert.deepEqual(await R.notesForDomain(chrome.storage.local, ''), []);
});

test('a note naming a site without its subdomain counts there, and never on an unrelated site (BLD-80)', async () => {
  const { chrome } = fakeApi();
  await seedPage(chrome, { id: 'w', title: 'Lisbon', updatedAt: WED, blocks: [
    { id: 'a', kind: 'para', runs: [{ text: 'check reviews on wikipedia.org' }] },
    { id: 'b', kind: 'para', runs: [{ text: 'the ' }, { text: 'portal', href: 'https://www.wikipedia.org/' }] },
    { id: 'c', kind: 'para', runs: [{ text: 'fr.wikipedia.org has the French one' }] }
  ] });
  await seedPage(chrome, { id: 'u', title: 'UK', updatedAt: WED - 1, blocks: [
    { id: 'd', kind: 'para', runs: [{ text: 'prices on co.uk sites vary' }] },
    { id: 'e', kind: 'para', runs: [{ text: 'my blog lives on github.io' }] }
  ] });
  const en = await R.notesForDomain(chrome.storage.local, 'en.wikipedia.org');
  assert.deepEqual(en.map(note => note.blockId), ['a', 'b'], 'the bare name and a link to the parent count; another subdomain does not');
  assert.deepEqual((await R.notesForDomain(chrome.storage.local, 'wikipedia.org')).map(note => note.blockId), ['a', 'b']);
  assert.deepEqual(await R.notesForDomain(chrome.storage.local, 'shop.example.co.uk'), [], 'a country suffix is not a site');
  assert.deepEqual(await R.notesForDomain(chrome.storage.local, 'drew.github.io'), [], 'shared hosting is not a site');
  assert.deepEqual(R.siteNames('en.m.wikipedia.org'), ['en.m.wikipedia.org', 'm.wikipedia.org', 'wikipedia.org']);
  assert.deepEqual(R.siteNames('www.bbc.co.uk'), ['bbc.co.uk']);
  assert.deepEqual(R.siteNames('127.0.0.1'), ['127.0.0.1']);
  assert.deepEqual(R.siteNames('localhost'), []);
});

test('after a browser restart that dropped alarms, starting the background arms every waiting reminder again', async () => {
  const { chrome } = fakeApi();
  await seedPage(chrome, { id: 'p', blocks: [] });
  // A time still ahead of the real clock: a past one would be processed immediately.
  const later = Date.now() + 3 * 86400000;
  await chrome.storage.local.set({ [R.REMINDERS_KEY]: { r1: { id: 'r1', pageId: 'p', blockId: 'b', text: 'x by Friday', phrase: 'by Friday', at: later } } });
  R.initRemindersBackground(chrome);
  let alarm;
  for (let tries = 0; tries < 50 && !alarm; tries += 1) {
    alarm = await chrome.alarms.get(`${R.ALARM_PREFIX}r1`);
    if (!alarm) await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(alarm?.when, later);
});

test('a year written after a month name is kept', () => {
  assert.equal(first('Visa renewal due Jan 15, 2028').at, at(1, 15, 9, 0, 2028));
  assert.equal(first('trip 3 January 2028').at, at(1, 3, 9, 0, 2028));
  assert.equal(first('Exam on December 5th').at, at(12, 5), 'no year still means the coming one');
});

test('"next" a weekday written on that weekday means next week, not today', () => {
  assert.equal(first('send draft next Wednesday', at(11, 18, 8)).at, at(11, 25));
  assert.equal(first('gym on Wednesday', at(11, 18, 8)).at, at(11, 18), '"on" the same morning is still today');
});
