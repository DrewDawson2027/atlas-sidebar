// Small helpers shared by the Welcome back page and Settings > Welcome back (BLD-19).
import { COLORS } from './projects-model.js';

export async function send(type, payload = {}) {
  const answer = await chrome.runtime.sendMessage({ type, ...payload });
  if (!answer?.ok) throw new Error(answer?.error?.message || answer?.error || 'Atlas could not do that.');
  return answer;
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const color = name => `var(--c-${COLORS.includes(name) ? name : 'grey'})`;
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function favicon(url) {
  try {
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', url);
    u.searchParams.set('size', '32');
    return u.href;
  } catch { return ''; }
}

// "Today, 11:42 AM", "Yesterday, 10:58 PM", "Mon, 4:15 PM" within the week, else "Nov 9, 7:30 PM".
export function when(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(d)) / 86400000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })}, ${time}`;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date(now).getFullYear()) opts.year = 'numeric';
  return `${d.toLocaleDateString(undefined, opts)}, ${time}`;
}

// A Page that is open in the project's group is saved as a tab too; list it once, as a Page.
export function webTabs(project, pages = {}) {
  const own = new Set(project.pageIds.map(id => pages[id]?.url).filter(Boolean));
  return project.tabs.filter(t => !own.has(t.url));
}

export function counts(project, pages = {}) {
  const parts = [plural(webTabs(project, pages).length, 'tab')];
  if (project.pageIds.length) parts.push(plural(project.pageIds.length, 'Page'));
  return parts.join(' · ');
}

// "Chrome closed at 11:42 AM today." / "… yesterday." / "… on Monday at 4:15 PM." / "… on Nov 9 at 7:30 PM."
export function closedSentence(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > now) return '';
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(d)) / 86400000);
  if (days === 0) return `Chrome closed at ${time} today.`;
  if (days === 1) return `Chrome closed at ${time} yesterday.`;
  if (days < 7) return `Chrome closed on ${d.toLocaleDateString(undefined, { weekday: 'long' })} at ${time}.`;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date(now).getFullYear()) opts.year = 'numeric';
  return `Chrome closed on ${d.toLocaleDateString(undefined, opts)} at ${time}.`;
}

// A tab's name short enough for a sentence: the first part of its title ("Inbox (3) - Gmail" → "Inbox (3)").
export function shortName(tab) {
  const title = String(tab?.title || tab?.url || '').trim();
  const part = title.split(/\s+[-|–—·]\s+/).find(x => x.length >= 3) || title;
  return part.length > 32 ? `${part.slice(0, 31).trimEnd()}…` : part;
}

const and = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

// What makes an earlier point different from the project as it is now, in one sentence.
export function pointNote(point, current, pages = {}) {
  const urls = list => new Set(list.map(t => t.url));
  const now = urls(current.tabs);
  const then = urls(point.tabs);
  const closed = point.tabs.filter(t => !now.has(t.url));
  const added = current.tabs.filter(t => !then.has(t.url));
  const newPages = current.pageIds.filter(id => !point.pageIds.includes(id) && pages[id]);
  if (closed.length === 1) return `Has ${shortName(closed[0])}, which you closed later.`;
  if (closed.length > 1) return `Has ${plural(closed.length, 'tab')} you closed later.`;
  if (added.length && added.length <= 2) return `Before ${and(added.map(shortName))} ${added.length === 1 ? 'was' : 'were'} open.`;
  if (added.length) return `Before ${plural(added.length, 'tab')} you opened later.`;
  if (newPages.length === 1) return `Before the ${pages[newPages[0]].title} Page existed.`;
  if (newPages.length) return `Before ${plural(newPages.length, 'Page')} existed.`;
  return 'Same tabs, in a different order.';
}
