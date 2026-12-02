// Both backup formats use the same allowlist and model checks. Snapshots keep the raw bytes
// (including older schemas) so a failed restore can put back exactly what was live before it.
import * as Pages from '../pages/pages-model.js';
import { withPageLock } from '../pages/pages-store.js';
import { withImageLock } from '../pages/pages-images.js';
import * as Projects from '../projects/projects-model.js';
import * as Rail from '../native-rail/rail-model.js';
import { withRailLock } from '../native-rail/rail-store.js';
import { normalizeStoredTheme, THEME_LOCK } from '../themes/themes.js';
import { PREFIX as TRASH_PREFIX } from './trash.js';
import { hostile, object, projectId, select, turn, validId, withProjectLock } from './records.js';

const exact = new Set(['atlas.projects', 'atlas.reminders', 'atlas.prefs', 'atlas.rail', 'atlas.sidebar', 'atlas.welcome', 'atlas.theme']);
const prefixes = ['atlas.page.', 'atlas.pageLast.', 'atlas.pageImg.', TRASH_PREFIX];
export const covered = key => exact.has(key) || prefixes.some(prefix => key.startsWith(prefix));
export const readLiveData = storage => select(storage, covered);

// Order: Projects -> Page -> Images -> Rail -> reminders -> theme. Pages take Rail only
// after their Page lock; the sweep takes Images after Page, and never takes the safety lock.
export function withLiveLocks(projects, task) {
  return (projects?.withLock || withProjectLock)(() => withPageLock(() => withImageLock(() =>
    withRailLock(() => turn('atlas-reminders', () => turn(THEME_LOCK, task))))));
}

const bad = key => { throw new Error(`The backup has an invalid ${key} record.`); };

// Check even unknown records before ignoring them. An explicit stack avoids overflowing the
// call stack on deeply nested JSON. File size is checked before JSON parsing in backup-file.
export function checkKeys(value) {
  const stack = [[value, 0]];
  while (stack.length) {
    const [item, depth] = stack.pop();
    if (depth > 128) throw new Error('The backup contains too many nested fields.');
    if (Array.isArray(item)) {
      for (const child of item) if (child && typeof child === 'object') stack.push([child, depth + 1]);
    } else if (object(item)) {
      for (const key of Object.keys(item)) {
        if (hostile(key)) throw new Error('The backup contains an unsafe field name.');
        if (item[key] && typeof item[key] === 'object') stack.push([item[key], depth + 1]);
      }
    }
  }
}

function cleanProjectModel(value) {
  if (!object(value?.projects)) bad('projects');
  if (value.version > Projects.VERSION) throw new Error('These projects were saved by a newer version of Atlas.');
  return Projects.normalize(value);
}

const REPEATS = ['day', 'weekday', 'week', 'month', 'year'];
const when = value => Number.isSafeInteger(value) && value > 0;
const text = (value, length) => (typeof value === 'string' ? value.slice(0, length) : '');
const webUrl = value => {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
};

// Every kind of reminder: a line of a Page (the only kind before 0.5.0, saved with no kind), a tab, a site.
function cleanReminder(id, raw) {
  const kind = raw?.kind ?? 'line';
  if (!validId(id) || id !== raw?.id || !['line', 'tab', 'site'].includes(kind)) bad('reminders');
  if (kind === 'line' ? !validId(raw.pageId) || !validId(raw.blockId) : !webUrl(raw.url)) bad('reminders');
  if (kind === 'site' && raw.at === null ? false : !when(raw.at)) bad('reminders');
  const out = { id, ...(raw.kind !== undefined && { kind }), text: text(raw.text, 500), phrase: text(raw.phrase, 80), at: raw.at,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0 };
  if (kind === 'line') Object.assign(out, { pageId: raw.pageId, blockId: raw.blockId });
  else Object.assign(out, { url: raw.url, host: new URL(raw.url).hostname.toLowerCase().replace(/^www\./, '') });
  if (kind === 'tab') Object.assign(out, { title: text(raw.title, 200), why: text(raw.why, 200), ...(projectId(raw.projectId) && { projectId: raw.projectId }) });
  if (kind === 'site') out.scope = raw.scope === 'page' ? 'page' : 'site';
  for (const key of ['fired', 'due', 'done', 'opened']) if (when(raw[key])) out[key] = raw[key];
  const r = raw.repeat;
  if (object(r) && REPEATS.includes(r.every)) {
    const n = r.n ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > 9999) bad('reminders');
    out.repeat = { every: r.every, n };
    for (const [key, max] of [['weekday', 6], ['monthday', 31], ['hour', 23], ['minute', 59]]) if (Number.isInteger(r[key]) && r[key] >= 0 && r[key] <= max) out.repeat[key] = r[key];
    if (when(r.anchor)) out.repeat.anchor = r.anchor;
  }
  return out;
}

function cleanPage(value, id) {
  const doc = Pages.normalizeDoc(value);
  if (!doc || doc.id !== id || !validId(id)) bad('page');
  return doc;
}

function cleanTrash(value, id) {
  if (!validId(id) || value?.id !== id || !Number.isFinite(value.at)) bad('Recently removed');
  const { at, kind } = value;
  const title = Projects.cleanTitle(value.title);
  if (kind === 'page') {
    const doc = cleanPage(value.doc, value.doc?.id);
    let rail = null;
    if (value.rail?.kind === 'page') rail = Rail.normalizeModel({ schema: Rail.SCHEMA_VERSION, items: [value.rail] }).items.find(r => r.kind === 'page') || null;
    return { id, at, kind, title, doc, rail,
      ...(Number.isInteger(value.index) ? { index: value.index } : {}),
      ...(Rail.SECTION_IDS.includes(value.section) ? { section: value.section } : {}),
      ...(typeof value.parentId === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value.parentId) ? { parentId: value.parentId } : {}),
      projectIds: Array.isArray(value.projectIds) ? [...new Set(value.projectIds.filter(projectId))] : [],
      ...(validId(value.restoredId) ? { restoredId: value.restoredId } : {}) };
  }
  if (kind === 'project' && projectId(value.project?.id)) {
    const project = Projects.normalize({ projects: { [value.project.id]: value.project } }).projects[value.project.id];
    if (!project) bad('Recently removed project');
    return { id, at, kind, title, project, index: Number.isInteger(value.index) ? value.index : 0,
      ...(projectId(value.restoredId) ? { restoredId: value.restoredId } : {}) };
  }
  return bad('Recently removed');
}

// onBad decides what one unreadable reminder does: strict callers throw, the rest leave it out or as it was.
function cleanReminders(value, onBad) {
  const out = {};
  for (const [id, raw] of Object.entries(value)) {
    try { out[id] = cleanReminder(id, raw); } catch (error) { const kept = onBad(error, raw); if (kept !== undefined) out[id] = kept; }
  }
  return out;
}

function cleanValue(key, value, onBad) {
  if (key === 'atlas.projects') return cleanProjectModel(value);
  if (key === 'atlas.theme') {
    if (!object(value) && typeof value !== 'string') bad('theme');
    return normalizeStoredTheme(value);
  }
  if (exact.has(key) && !object(value)) bad(key);
  if (key === 'atlas.sidebar') return Projects.normalizeSidebar(value);
  if (key === 'atlas.welcome') return Projects.normalizeWelcome(value);
  if (key === 'atlas.prefs') return Object.fromEntries(['recall', 'remind'].filter(k => typeof value[k] === 'boolean').map(k => [k, value[k]]));
  if (key === 'atlas.rail') {
    if (value.schema !== Rail.SCHEMA_VERSION || !Array.isArray(value.items)) bad('rail');
    return Rail.normalizeModel(value);
  }
  if (key === 'atlas.reminders') return cleanReminders(value, onBad);
  if (key.startsWith('atlas.page.')) return cleanPage(value, key.slice('atlas.page.'.length));
  if (key.startsWith('atlas.pageLast.')) {
    if (!validId(key.slice('atlas.pageLast.'.length)) || !validId(value)) bad('last line');
    return value;
  }
  if (key.startsWith('atlas.pageImg.')) {
    const hash = key.slice('atlas.pageImg.'.length);
    if (!/^[0-9a-f]{32}$/.test(hash) || typeof value?.src !== 'string' || value.src.length > Pages.LIMITS.image ||
        !/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value.src)) bad('picture');
    return { src: value.src, savedAt: Number.isFinite(value.savedAt) ? value.savedAt : 0 };
  }
  return cleanTrash(value, key.slice(TRASH_PREFIX.length));
}

// One damaged record must never cost a person the rest. A saved copy is this computer's own data, checked
// by its hash, so a record that does not read goes back exactly as it was (`keep`). A backup file is from
// outside, so a page, picture, last line, removed item or reminder that does not read is left out (`skip`)
// and counted. Projects and the other single records still have to read, or nothing is restored.
export function normalizeData(data, { ignoreUnknown = false, checked = false, onBadRecord = 'throw', skipped = [] } = {}) {
  if (!object(data)) bad('data');
  if (!checked) checkKeys(data);
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (!covered(key)) { if (!ignoreUnknown) bad(key); continue; }
    const onBad = (error, raw) => {
      if (onBadRecord === 'keep') return raw;
      if (onBadRecord === 'throw') throw error;
      skipped.push(key);
      return undefined;
    };
    try { out[key] = cleanValue(key, value, onBad); } catch (error) {
      if (onBadRecord === 'skip' && exact.has(key)) throw error;
      const kept = onBad(error, value);
      if (kept !== undefined) out[key] = kept;
    }
  }
  return out;
}
