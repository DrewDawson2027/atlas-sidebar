import assert from 'node:assert/strict';
import test from 'node:test';
import { findDates, nextRepeat } from '../extension/pages/reminder-dates.js';

const at = (month, day, hour = 9, minute = 0, year = 2026) => +new Date(year, month - 1, day, hour, minute);
const wed = at(11, 18, 14);
const early = at(11, 18, 8);
const friday = at(11, 20, 21, 15);
const dec31 = at(12, 31, 17);

// Assert the whole hit: consuming just a date or just a clock isn't enough.
const phrases = [
  ['tomorrow at 3pm', at(11, 19, 15)],
  ['Dec 9 at 11:59pm', at(12, 9, 23, 59), 'on Dec 9 at 11:59pm'],
  ['on Friday 9:30', at(11, 20, 9, 30), 'on Friday at 9:30'],
  ['Friday noon', at(11, 20, 12), 'on Friday at noon'],
  ['by 5pm Dec 9', at(12, 9, 17), 'by Dec 9 at 5pm'],
  ['at 5pm', at(11, 18, 17)],
  ['remind me at 5pm', at(11, 18, 17), 'at 5pm', wed, undefined, 10],
  ['at 5pm', at(11, 21, 17), undefined, friday],
  ['at 5pm', at(11, 19, 17), undefined, at(11, 18, 17)],
  ['at 07:15', at(11, 19, 7, 15)],
  ['at 12am', at(11, 19, 0)],
  ['at 12 PM', at(11, 19, 12), 'at 12 pm'],
  ['in 2 hours', at(11, 18, 16)],
  ['in 20 min', at(11, 18, 14, 20)],
  ['in 3 days', at(11, 21, 14)],
  ['in 2 weeks', at(12, 2, 14)],
  ['ends in 7 days', at(11, 25, 14), 'in 7 days', wed, undefined, 5],
  ['in 1 hour', at(12, 31, 18), undefined, dec31],
  ['in 1 minute', at(11, 18, 14, 1)],
  ['in 1 week', at(1, 7, 17, 0, 2027), undefined, dec31],
  ['tonight', at(11, 18, 20)],
  ['tonight', at(11, 20, 22, 15), undefined, friday],
  ['this evening', at(11, 18, 18)],
  ['this afternoon', at(11, 18, 14), undefined, early],
  ['tomorrow morning', at(11, 19)],
  ['tomorrow afternoon', at(11, 19, 14)],
  ['tomorrow evening', at(11, 19, 18)],
  ['tomorrow night', at(11, 19, 20)],
  ['tomorrow morning at 8am', at(11, 19, 8)],
  ['next week', at(11, 23)],
  ['next week', at(1, 4, 9, 0, 2027), undefined, dec31],
  ['next month', at(12, 1)],
  ['next month', at(1, 1, 9, 0, 2027), undefined, dec31],
  ['at 5pm tomorrow', at(11, 19, 17), 'tomorrow at 5pm'],
  ['at 5pm 12/9', at(12, 9, 17), 'on Dec 9 at 5pm'],
  ['tonight at 9pm', at(11, 18, 21)],
  ['before 5pm Friday', at(11, 20, 16), 'before Friday at 5pm'],
  ['before Friday at 5pm', at(11, 20, 16)],
  ['before Friday', at(11, 19)],
  ['before tomorrow', at(11, 19, 8)],
  ['before tomorrow', at(11, 18), undefined, early],
  ['on Wednesday', at(11, 18), undefined, early],
  ['on Wednesday', at(11, 25)],
  ['on Wednesday at 5pm', at(11, 18, 17)],
  ['next Wednesday at 5pm', at(11, 25, 17)],
  ['this Fri at 4pm', at(11, 20, 16), 'this Friday at 4pm'],
  ['remind me Tuesday', at(11, 24), 'on Tuesday'],
  ['due Fri', at(11, 20), 'by Friday'],
  ['Dec 9, 2027 at 10am', at(12, 9, 10, 0, 2027), 'on Dec 9, 2027 at 10am'],
  ['9th of December at 8:05am', at(12, 9, 8, 5), 'on Dec 9 at 8:05am'],
  ['on 12/9 at 8:05am', at(12, 9, 8, 5), 'on Dec 9 at 8:05am'],
  ['12/9/27 noon', at(12, 9, 12, 0, 2027), 'on Dec 9 at noon'],
  ['Dec 31 at 6pm', at(12, 31, 18), 'on Dec 31 at 6pm', dec31],
  ['Dec 31 at 9am', at(12, 31, 9, 0, 2027), 'on Dec 31 at 9am', dec31],
  ['every Monday', at(11, 23), undefined, wed, { every: 'week', n: 1, weekday: 1 }],
  ['every weekday', at(11, 19), undefined, wed, { every: 'weekday', n: 1 }],
  ['every weekday', at(11, 23), undefined, friday, { every: 'weekday', n: 1 }],
  ['every day', at(11, 18), undefined, early, { every: 'day', n: 1 }],
  ['every day at 8am', at(11, 19, 8), undefined, wed, { every: 'day', n: 1 }],
  ['every week', at(11, 25), undefined, wed, { every: 'week', n: 1, weekday: 3 }],
  ['every month', at(1, 31, 9, 0, 2027), undefined, dec31, { every: 'month', n: 1, monthday: 31 }],
  ['every 2 weeks', at(12, 2), undefined, wed, { every: 'week', n: 2, weekday: 3 }],
  ['every Sat at noon', at(11, 21, 12), 'every Saturday at noon', wed, { every: 'week', n: 1, weekday: 6 }],
];
for (const [input, when, phrase = input, now = wed, repeat, index = 0] of phrases) {
  test(`finds ${input} from ${new Date(now).toISOString()}`, () => {
    assert.deepEqual(findDates(input, now), [{ phrase, at: when, index, ...(repeat && { repeat }) }]);
  });
}

for (const input of [
  'Wednesday meeting', 'Monday blues', 'Friday Night Lights', '3/4', 'version 1/2 of the plan',
  '10:1', '24:30', 'v1.2', 'version 1.2.3', 'version 12/24', 'v12/24', 'ratio 11/2', '$12/24', '$5.99',
  'call 415-555-0123', 'call +1 (415) 555-0123', 'at 5 people', 'section 4', 'room 3pm?', 'room 9:30',
  'at 10:1', 'at 25:10', 'at 13pm', 'at 7:60am', 'at $5pm', 'https://example.org/12/24',
  'add 1/16 inch', 'May 5-555-1234', 'next step', 'this afternoon', 'Feb 30', '32 January', 'Dec 9, 2025 at 3pm', 'in 0 days',
  'in 9999999999999 weeks', 'before 9/99', 'at 3pmish', '9/12/2026123',
]) {
  test(`ignores ${input}`, () => assert.deepEqual(findDates(input, wed), []));
}

test('separate dates keep reading order and the original offsets', () => {
  assert.deepEqual(findDates('Do A tomorrow at 3pm; also B on Friday 9:30.', wed), [
    { phrase: 'tomorrow at 3pm', at: at(11, 19, 15), index: 5 },
    { phrase: 'on Friday at 9:30', at: at(11, 20, 9, 30), index: 29 }
  ]);
});

test('monthly repeats clamp February but return to the 31st; weekdays skip weekends', () => {
  const monthly = { every: 'month', n: 1, monthday: 31 };
  const feb = nextRepeat(at(1, 31), monthly);
  assert.equal(feb, at(2, 28));
  assert.equal(nextRepeat(feb, monthly), at(3, 31));
  assert.equal(nextRepeat(at(1, 31), monthly, at(4, 1)), at(4, 30));
  assert.equal(nextRepeat(at(11, 20), { every: 'weekday', n: 1 }), at(11, 23));
  assert.equal(nextRepeat(at(11, 18), { every: 'week', n: 2, weekday: 3 }, at(12, 2, 11)), at(12, 16));
});

test('local dates and repeats hold their wall clock across LA spring and fall changes', () => {
  // Set TZ in this isolated test process, even for the run in the machine's default timezone.
  const zone = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    for (const [month, day, elapsed] of [[3, 7, 23], [10, 31, 25]]) {
      const start = at(month, day, 9);
      const end = +new Date(2026, month - 1, day + 1, 9);
      assert.equal(end - start, elapsed * 3600000);
      assert.equal(findDates('in 1 day', start)[0].at, end);
      assert.equal(findDates('tomorrow at 9am', start)[0].at, end);
      assert.equal(nextRepeat(start, { every: 'day', n: 1 }), end);
      assert.equal(findDates('in 24 hours', start)[0].at - start, 24 * 3600000);
    }
    const daily = { every: 'day', n: 1, hour: 2, minute: 30 };
    const gap = nextRepeat(at(3, 7, 2, 30), daily);
    assert.equal(gap, at(3, 8, 3, 30));
    assert.equal(nextRepeat(gap, daily), at(3, 9, 2, 30));
    assert.equal(nextRepeat(at(10, 31, 1, 30), { every: 'day', n: 1 }), at(11, 1, 1, 30));
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
