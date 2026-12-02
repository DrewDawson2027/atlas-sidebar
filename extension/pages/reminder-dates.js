// Read only date-shaped language, then resolve it in the local calendar. Calendar days
// and weeks are not multiples of 24 hours when the clocks change.
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY = 'sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?';
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const LEAD = '(?:\\b(before|by|on|due|until|till)\\s+)?';
const CLOCK = '(?:noon|(?:0?[1-9]|1[0-2])(?::[0-5]\\d)?[ \\t]*[ap]m|(?:[01]?\\d|2[0-3]):[0-5]\\d)\\b(?![:/]|[.,]\\d|[ \\t]*[ap]m\\b)';
const SUFFIX = new RegExp(`^\\s+(?:at\\s+)?(${CLOCK})`, 'i');
const MONTH_DAY = `\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b(?![:/]|[.,-]\\d)`;
const DAY_MONTH = `(?<![\\w./:$-])(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})(?:,?\\s+(\\d{4}))?\\b`;
const SLASH = '(?<![\\w/.$:-])(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?(?![\\w/.:-])';
const REPEAT = new RegExp(`\\bevery\\s+(?:(weekday|${WEEKDAY})|(?:(\\d{1,4})\\s+)?(day|week|month)s?)\\b`, 'gi');
const PARTS = { morning: 9, afternoon: 14, evening: 18, night: 20 };
const DEFAULT_CLOCK = { hour: 9, minute: 0 };

const wordIndex = (words, word) => words.findIndex(value => value.slice(0, 3).toLowerCase() === word.slice(0, 3).toLowerCase());
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const wallTime = (date, { hour, minute } = DEFAULT_CLOCK) => +new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
const civilDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
const weekend = date => date.getDay() === 0 || date.getDay() === 6;
const nextMonday = date => addDays(date, (8 - date.getDay()) % 7 || 7);

function readClock(value) {
  if (!value) return undefined;
  if (/^noon$/i.test(value)) return { hour: 12, minute: 0 };
  const [, h, m, meridiem] = /^(\d{1,2})(?::(\d{2}))?\s*([ap]m)?$/i.exec(value);
  return { hour: meridiem ? Number(h) % 12 + (/^pm$/i.test(meridiem) ? 12 : 0) : Number(h), minute: Number(m || 0) };
}

function upcomingWeekday(weekday, now, time, skipToday = false) {
  const today = new Date(now);
  const delta = (weekday - today.getDay() + 7) % 7;
  const day = addDays(today, delta);
  return (skipToday && !delta) || wallTime(day, time) <= now ? addDays(day, 7) : day;
}

function upcomingDate(month, day, year, now, time) {
  if (day < 1 || day > 31) return null;
  const make = y => {
    const date = new Date(y, month, day);
    return date.getMonth() === month ? date : null;
  };
  if (year != null) return year >= 100 ? make(year) : null;
  const y = new Date(now).getFullYear();
  const current = make(y);
  return current && wallTime(current, time) > now ? current : make(y + 1);
}

// "Before" a day means early enough to act; "before" a clock means one hour early.
function deadlineTime(date, lead, now, time, explicitClock) {
  if (!date) return null;
  if (lead !== 'before') return wallTime(date, time);
  if (explicitClock) return wallTime(date, time) - HOUR_MS;
  return [wallTime(addDays(date, -1)), wallTime(date, { hour: 8, minute: 0 }), wallTime(date, time)]
    .find(option => option > now);
}

const shownLead = (lead, fallback = 'on') => {
  if (lead === 'due') return 'by';
  return !lead || lead.startsWith('remind me') ? fallback : lead;
};
const clean = text => text.toLowerCase().replace(/\s+/g, ' ');

// Advance on the original local clock. A monthly series keeps its requested day even
// after clamping to February, and a clock in the spring gap returns to normal next time.
// `after` skips missed occurrences, but never returns the occurrence at `at` itself.
export function nextRepeat(at, repeat, after = at) {
  const date = new Date(at);
  const threshold = Math.max(at, after);
  const target = new Date(threshold);
  const n = repeat?.n;
  if (!Number.isInteger(n) || n < 1 || n > 9999 || !Number.isFinite(+target)) return null;
  const time = { hour: repeat.hour ?? date.getHours(), minute: repeat.minute ?? date.getMinutes() };
  if (repeat.every === 'month') {
    const monthday = repeat.monthday ?? date.getDate();
    const distance = (target.getFullYear() - date.getFullYear()) * 12 + target.getMonth() - date.getMonth();
    const occurrence = step => {
      const month = date.getMonth() + step * n;
      const last = new Date(date.getFullYear(), month + 1, 0).getDate();
      return wallTime(new Date(date.getFullYear(), month, Math.min(monthday, last)), time);
    };
    const step = Math.max(1, Math.floor(distance / n));
    const first = occurrence(step);
    return first > threshold ? first : occurrence(step + 1);
  }
  if (repeat.every === 'weekday' && n === 1) {
    let day = wallTime(target, time) > threshold ? target : addDays(target, 1);
    while (weekend(day)) day = addDays(day, 1);
    return wallTime(day, time);
  }
  if (repeat.every !== 'day' && repeat.every !== 'week') return null;
  const stride = n * (repeat.every === 'week' ? 7 : 1);
  const step = Math.max(1, Math.floor((civilDay(target) - civilDay(date)) / stride));
  const first = wallTime(addDays(date, step * stride), time);
  return first > threshold ? first : wallTime(addDays(date, (step + 1) * stride), time);
}

// Find complete phrases in reading order. A longer date+clock claims its span even
// if it is in the past, so the clock cannot fall back to a standalone reminder.
export function findDates(text, now = Date.now()) {
  const source = String(text || '');
  const today = new Date(now);
  const spans = [];
  function add(match, phrase, at, suffix = '', repeat) {
    const index = match.index;
    const end = index + match[0].length + suffix.length;
    if (spans.some(item => index < item.end && end > item.index)) return;
    spans.push({ index, end, phrase, at, ...(repeat && { repeat }) });
  }
  const suffixFor = match => SUFFIX.exec(source.slice(match.index + match[0].length));

  for (const match of source.matchAll(REPEAT)) {
    const [, word, count, unit] = match;
    const name = word?.toLowerCase();
    const suffix = suffixFor(match);
    const time = readClock(suffix?.[1]) || DEFAULT_CLOCK;
    const n = count ? Number(count) : 1;
    if (!n) { add(match, '', null, suffix?.[0]); continue; }
    const todayAt = wallTime(today, time);
    let at = todayAt;
    let repeat;
    let phrase = clean(match[0]);
    if (name && name !== 'weekday') {
      const weekday = wordIndex(WEEKDAYS, name);
      repeat = { every: 'week', n, weekday };
      at = wallTime(upcomingWeekday(weekday, now, time), time);
      phrase = `every ${WEEKDAYS[weekday]}`;
    } else {
      const every = name || unit.toLowerCase();
      repeat = { every, n };
      if (every === 'week') repeat.weekday = today.getDay();
      if (every === 'month') repeat.monthday = today.getDate();
      if (at <= now || (every === 'weekday' && weekend(today))) at = nextRepeat(todayAt, { ...repeat, ...time }, now);
    }
    const local = new Date(at);
    // Only include clock metadata in the hit if the first occurrence is in a DST gap.
    if (local.getHours() !== time.hour || local.getMinutes() !== time.minute) Object.assign(repeat, time);
    add(match, phrase + (suffix ? ` at ${clean(suffix[1])}` : ''), at, suffix?.[0], repeat);
  }

  function weekday(match, word, trigger, clock, suffix) {
    if (!trigger && !clock) return;
    const lead = trigger?.toLowerCase() === 'at' ? '' : clean(trigger || '');
    const time = readClock(clock);
    const index = wordIndex(WEEKDAYS, word);
    const date = upcomingWeekday(index, now, time, lead === 'next');
    add(match, `${shownLead(lead)} ${WEEKDAYS[index]}${clock ? ` at ${clean(clock)}` : ''}`,
      deadlineTime(date, lead, now, time, clock), suffix);
  }

  function monthDate(match, month, day, year, trigger, clock, suffix, showYear = true) {
    const lead = trigger?.toLowerCase() === 'at' ? '' : clean(trigger || '');
    const time = readClock(clock);
    const date = upcomingDate(month, +day, year ? +year : null, now, time);
    add(match, `${shownLead(lead)} ${MONTHS[month]} ${+day}${showYear && year ? `, ${year}` : ''}${clock ? ` at ${clean(clock)}` : ''}`,
      deadlineTime(date, lead, now, time, clock), suffix);
  }

  // A clock in front needs an introducer; after a date it can stand on its own.
  const clockFirst = `\\b(before|by|on|due|until|till|at)\\s+(${CLOCK})\\s+`;
  for (const m of source.matchAll(new RegExp(`${clockFirst}(${WEEKDAY})\\b`, 'gi'))) weekday(m, m[3], m[1], m[2]);
  for (const m of source.matchAll(new RegExp(clockFirst + MONTH_DAY, 'gi'))) monthDate(m, wordIndex(MONTHS, m[3]), m[4], m[5], m[1], m[2]);
  for (const m of source.matchAll(new RegExp(clockFirst + DAY_MONTH, 'gi'))) monthDate(m, wordIndex(MONTHS, m[4]), m[3], m[5], m[1], m[2]);
  const tomorrow = `tomorrow(?:\\s+(morning|afternoon|evening|night))?\\b`;
  function addTomorrow(match, lead, part, clock, suffix) {
    lead = clean(lead || '');
    if (lead === 'at' || lead === 'on') lead = '';
    const time = readClock(clock) || { hour: PARTS[clean(part || '')] ?? 9, minute: 0 };
    const phrase = `${lead ? `${shownLead(lead)} ` : ''}tomorrow${part ? ` ${clean(part)}` : ''}${clock ? ` at ${clean(clock)}` : ''}`;
    add(match, phrase, deadlineTime(addDays(today, 1), lead, now, time, clock), suffix);
  }
  for (const m of source.matchAll(new RegExp(clockFirst + tomorrow, 'gi'))) addTomorrow(m, m[1], m[3], m[2]);
  for (const m of source.matchAll(new RegExp(`\\b(?:(before|by)\\s+)?${tomorrow}`, 'gi'))) {
    const suffix = suffixFor(m);
    addTomorrow(m, m[1], m[2], suffix?.[1], suffix?.[0]);
  }
  // Let a concrete month/day claim its numbers before a bare weekday can consume them.
  for (const [pattern, dayFirst] of [[MONTH_DAY, false], [DAY_MONTH, true]]) {
    for (const m of source.matchAll(new RegExp(LEAD + pattern, 'gi'))) {
      const suffix = suffixFor(m);
      monthDate(m, wordIndex(MONTHS, m[dayFirst ? 3 : 2]), m[dayFirst ? 2 : 3], m[4], m[1], suffix?.[1], suffix?.[0]);
    }
  }
  const slashYear = y => y?.length === 2 ? String(2000 + +y) : y;
  for (const m of source.matchAll(new RegExp(clockFirst + SLASH, 'gi'))) {
    if (+m[3] >= 1 && +m[3] <= 12) monthDate(m, +m[3] - 1, m[4], slashYear(m[5]), m[1], m[2], '', false);
  }
  for (const m of source.matchAll(new RegExp(LEAD + SLASH, 'gi'))) {
    const [, lead, month, day, y] = m;
    const prefix = source.slice(Math.max(0, m.index - 32), m.index);
    const tail = source.slice(m.index + m[0].length);
    // Bare fractions and explicit ratio/version/price context aren't calendar dates.
    if ((!lead && !y && ((+month < +day && +day <= 9) || /^\s+(?:inch(?:es)?|cups?|tsp|tbsp|teaspoons?|tablespoons?|cm|mm|kg)\b/i.test(tail)))
      || /\b(?:ratio|version|fraction|price|v)\s+$/i.test(prefix)) continue;
    if (+month < 1 || +month > 12) continue;
    const suffix = SUFFIX.exec(tail);
    monthDate(m, +month - 1, day, slashYear(y), lead, suffix?.[1], suffix?.[0], false);
  }
  const trigger = 'before|by|on|next|this|due|until|till|remind\\s+me(?:\\s+on)?';
  for (const m of source.matchAll(new RegExp(`\\b(?:(${trigger})\\s+)?(${WEEKDAY})\\b`, 'gi'))) {
    const suffix = suffixFor(m);
    weekday(m, m[2], m[1], suffix?.[1], suffix?.[0]);
  }

  for (const match of source.matchAll(/\b(tonight|this\s+evening|this\s+afternoon|next\s+week|next\s+month)\b/gi)) {
    const phrase = clean(match[0]);
    const suffix = suffixFor(match);
    const time = readClock(suffix?.[1]);
    if (time && !phrase.startsWith('next ')) {
      add(match, `${phrase} at ${clean(suffix[1])}`, wallTime(today, time), suffix[0]);
      continue;
    }
    let at;
    if (phrase === 'tonight') {
      at = wallTime(today, { hour: 20, minute: 0 });
      if (at <= now) at = now + HOUR_MS;
    } else if (phrase === 'next week') at = wallTime(nextMonday(today));
    else if (phrase === 'next month') at = wallTime(new Date(today.getFullYear(), today.getMonth() + 1, 1));
    else at = wallTime(today, { hour: PARTS[phrase.slice(5)], minute: 0 });
    add(match, phrase, at);
  }
  for (const match of source.matchAll(/\bin\s+(\d{1,4})\s+(minutes?|mins?|hours?|days?|weeks?)\b/gi)) {
    const n = +match[1];
    if (!n) continue;
    const unit = clean(match[2]);
    const calendar = unit.startsWith('day') || unit.startsWith('week');
    const date = new Date(now);
    if (calendar) date.setDate(date.getDate() + n * (unit.startsWith('week') ? 7 : 1));
    add(match, clean(match[0]), calendar ? +date : now + n * (unit.startsWith('hour') ? HOUR_MS : 60000));
  }
  for (const match of source.matchAll(new RegExp(`\\bat\\s+(${CLOCK})`, 'gi'))) {
    const time = readClock(match[1]);
    const at = wallTime(today, time);
    add(match, `at ${clean(match[1])}`, at > now ? at : wallTime(addDays(today, 1), time));
  }
  return spans.filter(item => Number.isFinite(item.at) && item.at > now).sort((a, b) => a.index - b.index)
    .map(({ end, ...hit }) => hit);
}

// Keep the Page chip's time display independent of how the date was written.
export function label(at, now = Date.now()) {
  const date = new Date(at);
  const days = civilDay(date) - civilDay(new Date(now));
  const day = WEEKDAYS[date.getDay()]?.slice(0, 3);
  const clock = `${((date.getHours() + 11) % 12) + 1}:${String(date.getMinutes()).padStart(2, '0')} ${date.getHours() < 12 ? 'AM' : 'PM'}`;
  if (days >= 0 && days < 7) return `${day} ${clock}`;
  return `${day}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${clock}`;
}

export function presets(now = Date.now()) {
  const today = new Date(now);
  const saturday = addDays(today, (6 - today.getDay() + 7) % 7);
  return [
    { id: 'hour', label: 'In an hour', at: now + HOUR_MS },
    { id: 'tonight', label: 'Tonight', at: wallTime(today, { hour: 20, minute: 0 }) },
    { id: 'tomorrow', label: 'Tomorrow', at: wallTime(addDays(today, 1)) },
    { id: 'weekend', label: 'This weekend', at: wallTime(saturday) },
    { id: 'nextweek', label: 'Next week', at: wallTime(nextMonday(today)) }
  ].filter((item, i, all) => item.at > now && !all.slice(0, i).some(other => other.at === item.at && other.id !== 'hour'));
}
