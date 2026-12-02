// Atlas Page model (reference screens 04 and 05, SURFACE_CONTRACT section 3). A page is a
// template with named data slots: title, icon, banner, blocks (table, text, list), and for a
// table its columns, rows, views, add-column and add-row. Every movable part has a stable id
// (direction rules 16 and 17), and every operation here is pure: it takes the page and ids it
// is given, looks the part up by id in that page, and returns a new page, or the same page
// when an id is gone. The controller makes the ids before it applies an operation, so the
// same operation can be replayed on the stored page with the same result.

// Schema 2 (BLD-64) adds the free-form blocks and the cover. Schema-1 pages read as they are.
export const SCHEMA = 2;
const READABLE_SCHEMAS = Object.freeze([1, 2]);
export const COLUMN_TYPES = Object.freeze(['text', 'person', 'number', 'status', 'link', 'date']);
export const TYPE_LABEL = Object.freeze({ text: 'Text', person: 'Person', number: 'Number', status: 'Status', link: 'Link', date: 'Date' });
export const TYPE_GLYPH = Object.freeze({ text: 'Aa', person: '@', number: '#', status: '◉', link: '↗', date: '▦' });
export const COLORS = Object.freeze(['grey', 'blue', 'green', 'orange', 'red', 'purple', 'yellow']);
// Rich blocks hold runs of formatted text and are what free typing makes; the table, notes and
// checklist blocks are the older boxed kinds and keep working as they did.
export const RICH_KINDS = Object.freeze(['para', 'heading', 'todo', 'bullet', 'callout']);
export const BLOCK_KINDS = Object.freeze(['table', 'text', 'list', ...RICH_KINDS, 'divider', 'image']);
export const BLOCK_LABEL = Object.freeze({
  table: 'Table', text: 'Notes', list: 'Checklist', para: 'Text', heading: 'Heading', todo: 'To-do list',
  bullet: 'Bulleted list', callout: 'Callout', divider: 'Divider', image: 'Image'
});
export const BLOCK_GLYPH = Object.freeze({
  table: '▯', text: '✎', list: '✓', para: 'T', heading: 'H', todo: '☐', bullet: '•', callout: '💡', divider: '—', image: '▣'
});
export const COVERS = Object.freeze(['gray', 'blue', 'green', 'yellow', 'pink', 'purple']);
export const MARKS = Object.freeze(['b', 'i', 'u', 's', 'code', 'hl']);
export const LIMITS = Object.freeze({ title: 64, name: 60, cell: 500, note: 20000, rows: 500, columns: 30, blocks: 5000, options: 20, views: 12, items: 200, image: 3_000_000, caption: 300, frontMatter: 20000 });

// YAML front matter at the very top of a Markdown file, as Obsidian writes its properties (BLD-108):
// a "---" first line, up to the next "---" or "..." line, with any blank lines after it. Resolves
// with its length in characters, or 0 when the text does not start with whole front matter. Takes
// text with plain "\n" line ends.
const FENCE_OPEN = /^---[ \t]*$/;
const FENCE_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;
// Every line between the fences must read as YAML properties: "key:", a comment, a "- item" or an
// indented line under a key, or blank. Writing between two "---" lines is text, not properties.
const PROPERTY = /^(?:"[^"]*"|'[^']*'|[\p{L}\p{N}_][\p{L}\p{N}_ .\/-]{0,60}):(?:[ \t]|$)/u;
function readsAsProperties(body) {
  let keyed = false;
  for (const line of body.split('\n')) {
    if (/^[ \t]*(?:#.*)?$/.test(line)) continue;
    if (PROPERTY.test(line)) { keyed = true; continue; }
    if (!keyed || !/^(?:[ \t]+\S|- |-$)/.test(line)) return false;
  }
  return true;
}
export function frontMatterLength(text) {
  const source = String(text || '');
  let end = source.indexOf('\n');
  if (end < 0 || !FENCE_OPEN.test(source.slice(0, end))) return 0;
  for (let at = end + 1; at < source.length; at = end + 1) {
    end = source.indexOf('\n', at);
    if (end < 0) return 0;
    if (!FENCE_CLOSE.test(source.slice(at, end))) continue;
    if (!readsAsProperties(source.slice(source.indexOf('\n') + 1, at))) return 0;
    // The blank lines after the closing line belong to it, so the title line follows as it did.
    for (let next = end + 1; ; next = end + 1) {
      end = source.indexOf('\n', next);
      if (end < 0 || !/^[ \t]*$/.test(source.slice(next, end))) return next;
    }
  }
  return 0;
}
// A Page keeps front matter only whole: exactly one front matter block, "\n" line ends, within
// the limit. Anything else is dropped whole, never cut, since a cut one would write broken YAML.
const frontMatterOf = value => (typeof value === 'string' && value.length <= LIMITS.frontMatter
  && !value.includes('\r') && frontMatterLength(value) === value.length ? value : '');

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const CONTROL = /[\u0000-\u001f\u007f]/g;

export function cleanText(value, max = LIMITS.cell) {
  return typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

let counter = 0;
export function makeId(prefix = 'id') {
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) || `${Date.now().toString(36)}${(counter++).toString(36)}`;
  return `${prefix}-${random}`;
}

const clone = value => structuredClone(value);

// Runs `change` on a copy and returns it, or the page itself when `change` returns false.
function edit(doc, change) {
  const next = clone(doc);
  return change(next) === false ? doc : next;
}
const blockOf = (doc, id) => doc.blocks.find(block => block.id === id);
const tableOf = (doc, id) => { const block = blockOf(doc, id); return block?.kind === 'table' ? block : null; };
const columnOf = (table, id) => table.columns.find(column => column.id === id);
const rowOf = (table, id) => table.rows.find(row => row.id === id);
const clampIndex = (index, length) => (Number.isInteger(index) ? Math.max(0, Math.min(index, length)) : length);

// ---- Normalising what storage hands back ---------------------------------------------

function normalizeOptions(value, used) {
  const out = [];
  for (const option of Array.isArray(value) ? value : []) {
    const id = cleanText(option?.id, 60);
    const name = cleanText(option?.name, LIMITS.name);
    if (!id || !name || used.has(id) || out.length >= LIMITS.options) continue;
    used.add(id);
    out.push({ id, name, color: COLORS.includes(option.color) ? option.color : 'grey' });
  }
  return out;
}

function normalizeCell(type, value, options) {
  if (type === 'status') return options.some(option => option.id === value) ? value : '';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value) ? value : (value === '' || value == null ? '' : toNumber(value));
  if (type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  return cleanText(typeof value === 'number' ? String(value) : value);
}

function normalizeTable(raw, id) {
  const usedColumns = new Set();
  const columns = [];
  for (const column of Array.isArray(raw.columns) ? raw.columns : []) {
    const cid = cleanText(column?.id, 60);
    const name = cleanText(column?.name, LIMITS.name);
    if (!cid || !name || usedColumns.has(cid) || columns.length >= LIMITS.columns) continue;
    usedColumns.add(cid);
    const type = COLUMN_TYPES.includes(column.type) ? column.type : 'text';
    const entry = { id: cid, name, type };
    if (column.hidden === true) entry.hidden = true;
    if (type === 'status') entry.options = normalizeOptions(column.options, new Set());
    columns.push(entry);
  }
  if (!columns.length) columns.push({ id: makeId('col'), name: 'Name', type: 'text' });
  const usedRows = new Set();
  const rows = [];
  for (const row of Array.isArray(raw.rows) ? raw.rows : []) {
    const rid = cleanText(row?.id, 60);
    if (!rid || usedRows.has(rid) || rows.length >= LIMITS.rows) continue;
    usedRows.add(rid);
    const cells = {};
    for (const column of columns) {
      const value = normalizeCell(column.type, row.cells?.[column.id], column.options || []);
      if (value !== '') cells[column.id] = value;
    }
    rows.push({ id: rid, cells });
  }
  const usedViews = new Set();
  const views = [];
  for (const view of Array.isArray(raw.views) ? raw.views : []) {
    const vid = cleanText(view?.id, 60);
    const name = cleanText(view?.name, LIMITS.name);
    if (!vid || !name || usedViews.has(vid) || views.length >= LIMITS.views) continue;
    usedViews.add(vid);
    const entry = { id: vid, name };
    if (view.group && usedColumns.has(view.group)) entry.group = view.group;
    if (isObject(view.within) && usedColumns.has(view.within.column) && Number.isInteger(view.within.days)) {
      entry.within = { column: view.within.column, days: Math.max(0, Math.min(366, view.within.days)) };
    }
    if (isObject(view.sort) && usedColumns.has(view.sort.column)) entry.sort = { column: view.sort.column, dir: view.sort.dir === 'desc' ? 'desc' : 'asc' };
    if (isObject(view.filter) && usedColumns.has(view.filter.column)) entry.filter = { column: view.filter.column, value: cleanText(String(view.filter.value ?? ''), LIMITS.cell) };
    views.push(entry);
  }
  if (!views.length) views.push({ id: makeId('view'), name: 'All' });
  return {
    id, kind: 'table', title: cleanText(raw.title, LIMITS.name), collapsed: raw.collapsed === true,
    columns, rows, views, view: views.some(view => view.id === raw.view) ? raw.view : views[0].id
  };
}

function normalizeBlock(raw, used) {
  if (!isObject(raw)) return null;
  const id = cleanText(raw.id, 60);
  if (!id || used.has(id) || !BLOCK_KINDS.includes(raw.kind)) return null;
  used.add(id);
  if (raw.kind === 'table') return normalizeTable(raw, id);
  if (RICH_KINDS.includes(raw.kind)) return richBlock(id, raw.kind, raw, normalizeRuns(raw.runs));
  if (raw.kind === 'divider') return { id, kind: 'divider' };
  if (raw.kind === 'image') {
    return { id, kind: 'image', src: imageSrc(raw.src), caption: cleanText(raw.caption, LIMITS.caption) };
  }
  if (raw.kind === 'text') {
    return { id, kind: 'text', title: cleanText(raw.title, LIMITS.name), collapsed: raw.collapsed === true, text: typeof raw.text === 'string' ? raw.text.slice(0, LIMITS.note) : '' };
  }
  const usedItems = new Set();
  const items = [];
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    const iid = cleanText(item?.id, 60);
    if (!iid || usedItems.has(iid) || items.length >= LIMITS.items) continue;
    usedItems.add(iid);
    items.push({ id: iid, text: cleanText(item.text), done: item.done === true });
  }
  return { id, kind: 'list', title: cleanText(raw.title, LIMITS.name), collapsed: raw.collapsed === true, items };
}

// ---- Rich text --------------------------------------------------------------------------

const RUN_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;
const IMAGE_DATA = /^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i;
// A picture is kept as a reference to its own storage entry (pages-images.js); a data: URL is
// still read, from pages saved before pictures moved out and from export files.
const IMAGE_REF = /^atlas-img:[0-9a-f]{32}$/;
const imageSrc = value => (typeof value === 'string' && (IMAGE_REF.test(value) || (value.length <= LIMITS.image && IMAGE_DATA.test(value))) ? value : '');

// Only web and mail links are kept; anything else (javascript:, data:, file:) is dropped.
export function safeHref(value) {
  const text = cleanText(value, 2048);
  if (/^mailto:/i.test(text)) {
    try { const url = new URL(text); return url.pathname.includes('@') ? url.href : null; } catch { return null; }
  }
  return linkHref(text);
}

const marksOf = run => {
  const marks = {};
  for (const mark of MARKS) if (run[mark] === true) marks[mark] = true;
  const href = run.href ? safeHref(run.href) : null;
  if (href) marks.href = href;
  return marks;
};
const sameMarks = (a, b) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete('text');
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
};

// Cleans a run list: text only (never markup), known marks only, safe links only, empty runs
// dropped, neighbours with the same marks joined, and the block capped at LIMITS.note.
export function normalizeRuns(value) {
  const runs = [];
  let room = LIMITS.note;
  for (const raw of Array.isArray(value) ? value : []) {
    if (!isObject(raw) || typeof raw.text !== 'string' || room <= 0) continue;
    const text = raw.text.replace(RUN_CONTROL, ' ').slice(0, room);
    if (!text) continue;
    room -= text.length;
    const run = { text, ...marksOf(raw) };
    const last = runs[runs.length - 1];
    if (last && sameMarks(last, run)) last.text += text;
    else runs.push(run);
  }
  return runs;
}

export const runsText = runs => (Array.isArray(runs) ? runs.map(run => run.text).join('') : '');

// The runs between two character offsets, marks kept.
export function sliceRuns(runs, start = 0, end = Infinity) {
  const out = [];
  let at = 0;
  for (const run of runs) {
    const from = Math.max(start, at);
    const to = Math.min(end, at + run.text.length);
    if (to > from) out.push({ ...run, text: run.text.slice(from - at, to - at) });
    at += run.text.length;
  }
  return normalizeRuns(out);
}

function restyle(runs, start, end, change) {
  if (!(end > start)) return runs;
  const middle = sliceRuns(runs, start, end).map(run => change({ ...run }));
  return normalizeRuns([...sliceRuns(runs, 0, start), ...middle, ...sliceRuns(runs, end)]);
}

// Bold, italic and the rest: marks the range, or unmarks it when every character has the mark.
export function toggleMark(runs, start, end, mark) {
  if (!MARKS.includes(mark) || !(end > start)) return runs;
  const all = sliceRuns(runs, start, end).every(run => run[mark] === true);
  return restyle(runs, start, end, run => { if (all) delete run[mark]; else run[mark] = true; return run; });
}

// Links the range to a web or mail address, or unlinks it for an empty value.
export function setLink(runs, start, end, value) {
  const href = cleanText(value, 2048) ? safeHref(value) : '';
  if (href === null) return runs;
  return restyle(runs, start, end, run => { if (href) run.href = href; else delete run.href; return run; });
}

function richBlock(id, kind, raw, runs) {
  if (kind === 'heading') return { id, kind, level: [1, 2, 3].includes(raw.level) ? raw.level : 2, runs };
  if (kind === 'todo') return { id, kind, done: raw.done === true, runs };
  if (kind === 'callout') return { id, kind, emoji: cleanText(raw.emoji, 8) || '💡', runs };
  return { id, kind, runs };
}

export function blockPlainText(block) {
  if (RICH_KINDS.includes(block?.kind)) return runsText(block.runs);
  if (block?.kind === 'text') return block.text || '';
  if (block?.kind === 'list') return (block.items || []).map(item => item.text).filter(Boolean).join(' ');
  if (block?.kind === 'image') return block.caption || '';
  return '';
}

function timestamp(value) {
  const time = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() ? Number(value) || Date.parse(value) : 0;
  return Number.isFinite(time) && time > 0 ? time : 0;
}

export function normalizeDoc(value) {
  if (!isObject(value) || !READABLE_SCHEMAS.includes(value.schema)) return null;
  const id = cleanText(value.id, 60);
  if (!id) return null;
  const frontMatter = frontMatterOf(value.frontMatter);
  const used = new Set();
  const blocks = [];
  for (const block of Array.isArray(value.blocks) ? value.blocks : []) {
    const entry = blocks.length < LIMITS.blocks ? normalizeBlock(block, used) : null;
    if (entry) blocks.push(entry);
  }
  return {
    schema: SCHEMA, id, rev: Number.isInteger(value.rev) && value.rev >= 0 ? value.rev : 0,
    title: cleanText(value.title, LIMITS.title) || 'Untitled', emoji: cleanText(value.emoji, 8),
    cover: COVERS.includes(value.cover) ? value.cover : '',
    bannerDismissed: value.bannerDismissed === true, blocks,
    // The note's front matter from its file, kept as it is and written back above the title.
    ...(frontMatter ? { frontMatter } : {}),
    ...(timestamp(value.createdAt) ? { createdAt: timestamp(value.createdAt) } : {}),
    ...(timestamp(value.updatedAt) || timestamp(value.createdAt)
      ? { updatedAt: timestamp(value.updatedAt) || timestamp(value.createdAt) } : {})
  };
}

// ---- Default pages -------------------------------------------------------------------

const day = (now, plus) => {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + plus);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

// Screen 04: the Sources table of a thesis, one reading list, notes and a weekly review.
export function thesisHub({ now = new Date() } = {}) {
  const status = [
    { id: 'o-toread', name: 'To read', color: 'grey' },
    { id: 'o-reading', name: 'Reading', color: 'blue' },
    { id: 'o-done', name: 'Done', color: 'green' }
  ];
  const row = (n, title, author, year, option, link, due) => ({
    id: `r-${n}`, cells: { 'c-title': title, 'c-author': author, 'c-year': year, 'c-status': option, 'c-link': link, ...(due ? { 'c-due': due } : {}) }
  });
  return {
    schema: SCHEMA, id: 'thesis-hub', rev: 0, title: 'Thesis Hub', emoji: '📚', bannerDismissed: false,
    blocks: [
      {
        id: 'b-sources', kind: 'table', title: 'Sources', collapsed: false,
        columns: [
          { id: 'c-title', name: 'Title', type: 'text' },
          { id: 'c-author', name: 'Author', type: 'person' },
          { id: 'c-year', name: 'Year', type: 'number' },
          { id: 'c-status', name: 'Status', type: 'status', options: status },
          { id: 'c-link', name: 'Link', type: 'link' },
          { id: 'c-due', name: 'Due date', type: 'date', hidden: true }
        ],
        rows: [
          row(1, 'Exclusionary zoning and the housing gap', 'J. Levine', 2006, 'o-reading', 'jstor.org', day(now, 2)),
          row(2, 'Golden Gates', 'C. Dougherty', 2020, 'o-reading', 'scholar.google.com', day(now, 5)),
          row(3, 'The Color of Law', 'R. Rothstein', 2017, 'o-done', 'zotero.org'),
          row(4, 'Evicted', 'M. Desmond', 2016, 'o-toread', 'jstor.org'),
          row(5, 'Arbitrary Lines', 'M. N. Gray', 2022, 'o-toread', 'scholar.google.com')
        ],
        views: [
          { id: 'v-all', name: 'All sources' },
          { id: 'v-status', name: 'By status', group: 'c-status' },
          { id: 'v-due', name: 'Due this week', within: { column: 'c-due', days: 7 } }
        ],
        view: 'v-all'
      },
      {
        id: 'b-reading', kind: 'table', title: 'Reading list', collapsed: true,
        columns: [{ id: 'c-name', name: 'Title', type: 'text' }, { id: 'c-note', name: 'Why', type: 'text' }],
        rows: [], views: [{ id: 'v-reading', name: 'All' }], view: 'v-reading'
      },
      { id: 'b-notes', kind: 'text', title: 'Notes', collapsed: true, text: '' },
      {
        id: 'b-review', kind: 'list', title: 'Weekly review', collapsed: true,
        items: [
          { id: 'i-1', text: 'Read one source end to end', done: false },
          { id: 'i-2', text: 'Add what I learned to Notes', done: false }
        ]
      }
    ]
  };
}

export function blankPage({ id, title = 'Untitled', emoji = '📄' }) {
  return { schema: SCHEMA, id, rev: 0, title: cleanText(title, LIMITS.title) || 'Untitled', emoji, bannerDismissed: true, blocks: [] };
}

export function newBlock(kind, ids) {
  if (RICH_KINDS.includes(kind)) return richBlock(ids.block, kind, {}, []);
  if (kind === 'divider') return { id: ids.block, kind };
  if (kind === 'image') return { id: ids.block, kind, src: '', caption: '' };
  if (kind === 'text') return { id: ids.block, kind, title: 'Notes', collapsed: false, text: '' };
  if (kind === 'list') return { id: ids.block, kind, title: 'Checklist', collapsed: false, items: [{ id: ids.item, text: '', done: false }] };
  return {
    id: ids.block, kind: 'table', title: 'Table', collapsed: false,
    columns: [{ id: ids.column, name: 'Name', type: 'text' }, { id: ids.column2, name: 'Notes', type: 'text' }],
    rows: [{ id: ids.row, cells: {} }], views: [{ id: ids.view, name: 'All' }], view: ids.view
  };
}

// ---- Page and block operations -------------------------------------------------------

export const setTitle = (doc, title) => {
  const clean = cleanText(title, LIMITS.title);
  return clean && clean !== doc.title ? edit(doc, next => { next.title = clean; }) : doc;
};
export const setEmoji = (doc, emoji) => (cleanText(emoji, 8) === doc.emoji ? doc : edit(doc, next => { next.emoji = cleanText(emoji, 8); }));
export const dismissBanner = doc => (doc.bannerDismissed ? doc : edit(doc, next => { next.bannerDismissed = true; }));

export function insertBlock(doc, block, index) {
  if (doc.blocks.length >= LIMITS.blocks || blockOf(doc, block?.id)) return doc;
  const entry = normalizeBlock(clone(block), new Set(doc.blocks.map(other => other.id)));
  if (!entry) return doc;
  return edit(doc, next => { next.blocks.splice(clampIndex(index, next.blocks.length), 0, entry); });
}
// Several blocks at once (a big paste): one copy of the page instead of one per block. Blocks
// past LIMITS.blocks, or with an id already used, are left out; the caller counts what went in.
export function insertBlocks(doc, blocks, index) {
  const used = new Set(doc.blocks.map(other => other.id));
  const entries = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (doc.blocks.length + entries.length >= LIMITS.blocks) break;
    const entry = normalizeBlock(clone(block), used);
    if (entry) entries.push(entry);
  }
  if (!entries.length) return doc;
  return edit(doc, next => { next.blocks.splice(clampIndex(index, next.blocks.length), 0, ...entries); });
}
export const removeBlock = (doc, blockId) => edit(doc, next => {
  const at = next.blocks.findIndex(block => block.id === blockId);
  if (at < 0) return false;
  next.blocks.splice(at, 1);
});
export const renameBlock = (doc, blockId, title) => edit(doc, next => {
  const block = blockOf(next, blockId);
  if (!block) return false;
  block.title = cleanText(title, LIMITS.name);
});
export const moveBlock = (doc, blockId, toIndex) => edit(doc, next => {
  const from = next.blocks.findIndex(block => block.id === blockId);
  if (from < 0) return false;
  const to = clampIndex(toIndex, next.blocks.length - 1);
  if (to === from) return false;
  const [block] = next.blocks.splice(from, 1);
  next.blocks.splice(to, 0, block);
});
export const setCollapsed = (doc, blockId, collapsed) => edit(doc, next => {
  const block = blockOf(next, blockId);
  if (!block || block.collapsed === Boolean(collapsed)) return false;
  block.collapsed = Boolean(collapsed);
});
export const setText = (doc, blockId, text) => edit(doc, next => {
  const block = blockOf(next, blockId);
  if (block?.kind !== 'text') return false;
  block.text = String(text).slice(0, LIMITS.note);
});

// ---- Free-form blocks ---------------------------------------------------------------------

const richOf = (doc, id) => { const block = blockOf(doc, id); return RICH_KINDS.includes(block?.kind) ? block : null; };

export const setRuns = (doc, blockId, runs) => edit(doc, next => {
  const block = richOf(next, blockId);
  if (!block) return false;
  const clean = normalizeRuns(runs);
  if (JSON.stringify(clean) === JSON.stringify(block.runs)) return false;
  block.runs = clean;
});

// Turn into: a rich block becomes another rich kind and keeps its text.
export function setKind(doc, blockId, kind, extra = {}) {
  const block = richOf(doc, blockId);
  if (!block || !RICH_KINDS.includes(kind)) return doc;
  const made = richBlock(block.id, kind, { ...block, ...extra }, block.runs);
  if (JSON.stringify(made) === JSON.stringify(block)) return doc;
  return edit(doc, next => { next.blocks[next.blocks.findIndex(other => other.id === blockId)] = made; });
}

export const setDone = (doc, blockId, done) => edit(doc, next => {
  const block = blockOf(next, blockId);
  if (block?.kind !== 'todo' || block.done === Boolean(done)) return false;
  block.done = Boolean(done);
});
export const setCalloutEmoji = (doc, blockId, emoji) => edit(doc, next => {
  const block = blockOf(next, blockId);
  const clean = cleanText(emoji, 8) || '💡';
  if (block?.kind !== 'callout' || block.emoji === clean) return false;
  block.emoji = clean;
});
export const setCover = (doc, cover) => {
  const clean = cover === '' ? '' : COVERS.includes(cover) ? cover : null;
  return clean === null || clean === (doc.cover || '') ? doc : edit(doc, next => { next.cover = clean; });
};
export const setImage = (doc, blockId, { src, caption } = {}) => edit(doc, next => {
  const block = blockOf(next, blockId);
  if (block?.kind !== 'image') return false;
  if (src !== undefined) block.src = imageSrc(src);
  if (caption !== undefined) block.caption = cleanText(caption, LIMITS.caption);
});

// Enter: the text after the caret moves to a new block below. Lists and to-dos continue as a new
// item (a new to-do starts unchecked); after a heading or callout comes plain text.
export function splitRich(doc, blockId, offset, newId) {
  const block = richOf(doc, blockId);
  if (!block || blockOf(doc, newId) || doc.blocks.length >= LIMITS.blocks) return doc;
  const kind = ['bullet', 'todo'].includes(block.kind) ? block.kind : 'para';
  // At the very start of a line with text, an empty line goes in above and this one is left
  // as it is, so a heading stays a heading and a checked to-do stays checked.
  if (offset <= 0 && runsText(block.runs)) {
    return edit(doc, next => {
      next.blocks.splice(next.blocks.findIndex(other => other.id === blockId), 0, richBlock(newId, kind, {}, []));
    });
  }
  const tail = richBlock(newId, kind, {}, sliceRuns(block.runs, offset));
  return edit(doc, next => {
    const at = next.blocks.findIndex(other => other.id === blockId);
    next.blocks[at].runs = sliceRuns(block.runs, 0, offset);
    next.blocks.splice(at + 1, 0, tail);
  });
}

// Backspace at the start of a block: join it onto the rich block above (the caret lands where
// the two meet), or remove a divider above. Anything else above (a table, an image) stays put.
export function mergeWithPrevious(doc, blockId) {
  const at = doc.blocks.findIndex(block => block.id === blockId);
  const block = doc.blocks[at];
  const above = doc.blocks[at - 1];
  if (!RICH_KINDS.includes(block?.kind) || !above) return { doc, focus: null };
  if (above.kind === 'divider') {
    return { doc: edit(doc, next => { next.blocks.splice(at - 1, 1); }), focus: { id: blockId, offset: 0 } };
  }
  if (!RICH_KINDS.includes(above.kind)) return { doc, focus: null };
  const offset = runsText(above.runs).length;
  return {
    doc: edit(doc, next => {
      next.blocks[at - 1].runs = normalizeRuns([...above.runs, ...block.runs]);
      next.blocks.splice(at, 1);
    }),
    focus: { id: above.id, offset }
  };
}

// A quick note from the sidebar: each non-blank line becomes a paragraph at the bottom of the
// Page, and the last one ends with a link to the web page it was written on. A blank last
// line (what a new Page starts with) is filled rather than left above the note. Returns the
// page unchanged for an empty note or when the note would take it past the block limit.
export function appendNote(doc, text, { makeId: nextId = () => makeId('block'), source = null } = {}) {
  const lines = (typeof text === 'string' ? text : '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return doc;
  const last = doc.blocks.at(-1);
  const fill = last?.kind === 'para' && !runsText(last.runs).trim();
  if (doc.blocks.length - (fill ? 1 : 0) + lines.length > LIMITS.blocks) return doc;
  const used = new Set(doc.blocks.map(block => block.id));
  const blocks = lines.map(line => {
    let id = nextId();
    while (used.has(id)) id = makeId('block');
    used.add(id);
    return richBlock(id, 'para', {}, normalizeRuns([{ text: line }]));
  });
  const href = source?.url ? linkHref(source.url) : null;
  if (href) {
    const tail = blocks.at(-1);
    tail.runs = normalizeRuns([...tail.runs, { text: ' · ' }, { text: hostOfLink(href), href }]);
  }
  return edit(doc, next => {
    if (fill) next.blocks.pop();
    next.blocks.push(...blocks);
  });
}

// Checklist items.
const listOf =(doc, id) => { const block = blockOf(doc, id); return block?.kind === 'list' ? block : null; };
export const addItem = (doc, blockId, itemId, text = '') => edit(doc, next => {
  const list = listOf(next, blockId);
  if (!list || list.items.length >= LIMITS.items || list.items.some(item => item.id === itemId)) return false;
  list.items.push({ id: itemId, text: cleanText(text), done: false });
});
export const setItem = (doc, blockId, itemId, patch) => edit(doc, next => {
  const item = listOf(next, blockId)?.items.find(entry => entry.id === itemId);
  if (!item) return false;
  if ('text' in patch) item.text = cleanText(patch.text);
  if ('done' in patch) item.done = Boolean(patch.done);
});
export const removeItem = (doc, blockId, itemId) => edit(doc, next => {
  const list = listOf(next, blockId);
  const at = list ? list.items.findIndex(item => item.id === itemId) : -1;
  if (at < 0) return false;
  list.items.splice(at, 1);
});

// ---- Table cells ---------------------------------------------------------------------

export function toNumber(value) {
  const text = typeof value === 'string' ? value.replace(/[,\s]/g, '') : value;
  if (text === '' || text == null) return '';
  const number = Number(text);
  return Number.isFinite(number) ? number : '';
}

export function setCell(doc, blockId, rowId, columnId, value) {
  return edit(doc, next => {
    const table = tableOf(next, blockId);
    const row = table && rowOf(table, rowId);
    const column = table && columnOf(table, columnId);
    if (!row || !column) return false;
    const clean = normalizeCell(column.type, column.type === 'number' ? toNumber(value) : value, column.options || []);
    if ((row.cells[columnId] ?? '') === clean) return false;
    if (clean === '') delete row.cells[columnId]; else row.cells[columnId] = clean;
  });
}

export function insertRow(doc, blockId, row, index) {
  return edit(doc, next => {
    const table = tableOf(next, blockId);
    if (!table || table.rows.length >= LIMITS.rows || !row?.id || rowOf(table, row.id)) return false;
    const cells = {};
    for (const column of table.columns) {
      const value = normalizeCell(column.type, row.cells?.[column.id], column.options || []);
      if (value !== '') cells[column.id] = value;
    }
    table.rows.splice(clampIndex(index, table.rows.length), 0, { id: row.id, cells });
  });
}
export const addRow = (doc, blockId, rowId, cells = {}, index) => insertRow(doc, blockId, { id: rowId, cells }, index);
export const removeRow = (doc, blockId, rowId) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const at = table ? table.rows.findIndex(row => row.id === rowId) : -1;
  if (at < 0) return false;
  table.rows.splice(at, 1);
});
export function duplicateRow(doc, blockId, rowId, newId) {
  const source = rowOf(tableOf(doc, blockId) || { rows: [] }, rowId);
  if (!source) return doc;
  const at = tableOf(doc, blockId).rows.indexOf(source);
  return insertRow(doc, blockId, { id: newId, cells: clone(source.cells) }, at + 1);
}
export const moveRow = (doc, blockId, rowId, toIndex) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const from = table ? table.rows.findIndex(row => row.id === rowId) : -1;
  if (from < 0) return false;
  const to = clampIndex(toIndex, table.rows.length - 1);
  if (to === from) return false;
  const [row] = table.rows.splice(from, 1);
  table.rows.splice(to, 0, row);
});

// ---- Table columns -------------------------------------------------------------------

function uniqueName(table, wanted, exceptId) {
  const base = cleanText(wanted, LIMITS.name) || 'Column';
  const taken = new Set(table.columns.filter(column => column.id !== exceptId).map(column => column.name.toLowerCase()));
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base} ${n}`.slice(0, LIMITS.name);
  return name;
}

export function nextColumnName(doc, blockId, base = 'Column') {
  const table = tableOf(doc, blockId);
  return table ? uniqueName(table, base) : base;
}

export function insertColumn(doc, blockId, column, index, values = {}) {
  return edit(doc, next => {
    const table = tableOf(next, blockId);
    if (!table || table.columns.length >= LIMITS.columns || !column?.id || columnOf(table, column.id)) return false;
    if (!cleanText(column.name, LIMITS.name)) return false;
    const entry = normalizeTable({ columns: [{ ...column, name: uniqueName(table, column.name, column.id) }], rows: [], views: [] }, 'x').columns[0];
    if (entry.id !== column.id) return false;
    table.columns.splice(clampIndex(index, table.columns.length), 0, entry);
    for (const row of table.rows) {
      const value = normalizeCell(entry.type, values[row.id], entry.options || []);
      if (value !== '') row.cells[entry.id] = value;
    }
  });
}
export const addColumn = (doc, blockId, columnId, name, type = 'text', optionIds = []) => insertColumn(doc, blockId, {
  id: columnId, name: name || 'Column', type: COLUMN_TYPES.includes(type) ? type : 'text',
  ...(type === 'status' ? { options: ['To do', 'Doing', 'Done'].map((label, at) => ({ id: optionIds[at] || `${columnId}-o${at}`, name: label, color: ['grey', 'blue', 'green'][at] })) } : {})
});

export const renameColumn = (doc, blockId, columnId, name) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const column = table && columnOf(table, columnId);
  const clean = cleanText(name, LIMITS.name);
  if (!column || !clean) return false;
  const unique = uniqueName(table, clean, columnId);
  if (unique === column.name) return false;
  column.name = unique;
});

// Changing the type keeps what still means something: numbers parse, a status keeps the
// option whose name matches the old text, anything else is shown as text.
export const setColumnType = (doc, blockId, columnId, type, optionIds = []) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const column = table && columnOf(table, columnId);
  if (!column || !COLUMN_TYPES.includes(type) || column.type === type) return false;
  const label = row => {
    const value = row.cells[columnId];
    if (value == null || value === '') return '';
    if (column.type === 'status') return column.options.find(option => option.id === value)?.name || '';
    return String(value);
  };
  const labels = new Map(table.rows.map(row => [row.id, label(row)]));
  column.type = type;
  delete column.options;
  if (type === 'status') {
    column.options = [];
    for (const text of new Set([...labels.values()].filter(Boolean))) {
      if (column.options.length >= LIMITS.options) break;
      column.options.push({ id: optionIds[column.options.length] || `${columnId}-o${column.options.length}`, name: cleanText(text, LIMITS.name), color: COLORS[column.options.length % COLORS.length] });
    }
  }
  for (const row of table.rows) {
    const text = labels.get(row.id);
    let value = text;
    if (type === 'status') value = column.options.find(option => option.name === text)?.id || '';
    else if (type === 'number') value = toNumber(text);
    else if (type === 'date') value = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
    if (value === '' || value == null) delete row.cells[columnId]; else row.cells[columnId] = value;
  }
});

export const removeColumn = (doc, blockId, columnId) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const at = table ? table.columns.findIndex(column => column.id === columnId) : -1;
  if (at < 0 || table.columns.length < 2) return false;
  table.columns.splice(at, 1);
  for (const row of table.rows) delete row.cells[columnId];
  for (const view of table.views) {
    if (view.group === columnId) delete view.group;
    if (view.within?.column === columnId) delete view.within;
    if (view.sort?.column === columnId) delete view.sort;
    if (view.filter?.column === columnId) delete view.filter;
  }
});
export const setColumnHidden = (doc, blockId, columnId, hidden) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const column = table && columnOf(table, columnId);
  if (!column || Boolean(column.hidden) === Boolean(hidden)) return false;
  if (hidden && table.columns.filter(entry => !entry.hidden).length < 2) return false;
  if (hidden) column.hidden = true; else delete column.hidden;
});
export const moveColumn = (doc, blockId, columnId, toIndex) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const from = table ? table.columns.findIndex(column => column.id === columnId) : -1;
  if (from < 0) return false;
  const to = clampIndex(toIndex, table.columns.length - 1);
  if (to === from) return false;
  const [column] = table.columns.splice(from, 1);
  table.columns.splice(to, 0, column);
});

// Status options: replaced as a list. A cell holding an option that is gone is cleared.
export const setOptions = (doc, blockId, columnId, options) => edit(doc, next => {
  const table = tableOf(next, blockId);
  const column = table && columnOf(table, columnId);
  if (column?.type !== 'status') return false;
  const clean = normalizeOptions(options, new Set());
  if (JSON.stringify(clean) === JSON.stringify(column.options)) return false;
  column.options = clean;
  for (const row of table.rows) if (row.cells[columnId] && !clean.some(option => option.id === row.cells[columnId])) delete row.cells[columnId];
});

// ---- Table views ---------------------------------------------------------------------

export const setView = (doc, blockId, viewId) => edit(doc, next => {
  const table = tableOf(next, blockId);
  if (!table || table.view === viewId || !table.views.some(view => view.id === viewId)) return false;
  table.view = viewId;
});
export const addView = (doc, blockId, viewId, name = 'View') => edit(doc, next => {
  const table = tableOf(next, blockId);
  if (!table || table.views.length >= LIMITS.views || table.views.some(view => view.id === viewId)) return false;
  table.views.push({ id: viewId, name: cleanText(name, LIMITS.name) || 'View' });
  table.view = viewId;
});
export const renameView = (doc, blockId, viewId, name) => edit(doc, next => {
  const view = tableOf(next, blockId)?.views.find(entry => entry.id === viewId);
  const clean = cleanText(name, LIMITS.name);
  if (!view || !clean) return false;
  view.name = clean;
});
export const removeView = (doc, blockId, viewId) => edit(doc, next => {
  const table = tableOf(next, blockId);
  if (!table || table.views.length < 2) return false;
  const at = table.views.findIndex(view => view.id === viewId);
  if (at < 0) return false;
  table.views.splice(at, 1);
  if (table.view === viewId) table.view = table.views[0].id;
});

// Sort and filter belong to the active view. columnId null clears.
const activeView = table => table.views.find(view => view.id === table.view) || table.views[0];
export const setSort = (doc, blockId, columnId, dir = 'asc') => edit(doc, next => {
  const table = tableOf(next, blockId);
  const view = table && activeView(table);
  if (!view || (columnId && !columnOf(table, columnId))) return false;
  if (!columnId) { if (!view.sort) return false; delete view.sort; return true; }
  if (view.sort?.column === columnId && view.sort.dir === dir) return false;
  view.sort = { column: columnId, dir: dir === 'desc' ? 'desc' : 'asc' };
});
export const setFilter = (doc, blockId, columnId, value = '') => edit(doc, next => {
  const table = tableOf(next, blockId);
  const view = table && activeView(table);
  if (!view || (columnId && !columnOf(table, columnId))) return false;
  if (!columnId) { if (!view.filter) return false; delete view.filter; return true; }
  view.filter = { column: columnId, value: cleanText(String(value), LIMITS.cell) };
});

// What a cell is compared and filtered by: a status shows its option name.
export function cellText(table, row, columnId) {
  const column = columnOf(table, columnId);
  const value = row.cells[columnId];
  if (value == null || value === '') return '';
  if (column?.type === 'status') return column.options.find(option => option.id === value)?.name || '';
  return String(value);
}

// The rows a view shows: [{ group: option|null, rows }]. "within" keeps rows whose date is
// from today to `days` days ahead; "group" splits by the options of a status column.
export function visibleRows(table, now = new Date()) {
  const view = table.views.find(entry => entry.id === table.view) || table.views[0];
  let rows = table.rows;
  if (view?.within) {
    const from = day(now, 0);
    const to = day(now, view.within.days);
    rows = rows.filter(row => { const value = row.cells[view.within.column]; return value && value >= from && value <= to; });
  }
  if (view?.filter) {
    const { column: filterColumn, value } = view.filter;
    rows = rows.filter(row => cellText(table, row, filterColumn) === value);
  }
  if (view?.sort) {
    const sortColumn = columnOf(table, view.sort.column);
    const factor = view.sort.dir === 'desc' ? -1 : 1;
    const rank = row => {
      const value = row.cells[sortColumn.id];
      if (sortColumn.type === 'status') return sortColumn.options.findIndex(option => option.id === value);
      return value;
    };
    rows = [...rows].sort((a, b) => {
      const left = rank(a); const right = rank(b);
      const leftEmpty = left === undefined || left === '' || left === -1;
      const rightEmpty = right === undefined || right === '' || right === -1;
      if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? 0 : leftEmpty ? 1 : -1;
      if (typeof left === 'number' && typeof right === 'number') return (left - right) * factor;
      return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' }) * factor;
    });
  }
  const column = view?.group && columnOf(table, view.group);
  if (!column?.options) return [{ group: null, rows }];
  const groups = column.options.map(option => ({ group: option, rows: rows.filter(row => row.cells[column.id] === option.id) }));
  const rest = rows.filter(row => !column.options.some(option => option.id === row.cells[column.id]));
  if (rest.length) groups.push({ group: { id: '', name: 'No status', color: 'grey' }, rows: rest });
  return groups;
}

// ---- Links ---------------------------------------------------------------------------

export function linkHref(value) {
  const text = cleanText(value, 2048);
  if (!text) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch { return null; }
}
export function linkLabel(value) {
  const href = linkHref(value);
  if (!href) return cleanText(value);
  const url = new URL(href);
  const host = url.hostname.replace(/^www\./, '');
  return url.pathname.length > 1 || url.search ? `${host}${url.pathname.replace(/\/$/, '')}` : host;
}
export function hostOfLink(value) {
  const href = linkHref(value);
  return href ? new URL(href).hostname.replace(/^www\./, '') : '';
}

// Adds a source for a tab to the first table that has a link column. Returns the page
// unchanged when the table is full, has no link column, or already lists that address.
export function addSource(doc, { rowId, url, title }) {
  const table = doc.blocks.find(block => block.kind === 'table' && block.columns.some(column => column.type === 'link'));
  const href = linkHref(url);
  if (!table || !href) return doc;
  const linkColumn = table.columns.find(column => column.type === 'link');
  if (table.rows.some(row => linkHref(row.cells[linkColumn.id]) === href)) return doc;
  const first = table.columns.find(column => column.type === 'text');
  const cells = { [linkColumn.id]: href };
  if (first) cells[first.id] = cleanText(title) || hostOfLink(href);
  const status = table.columns.find(column => column.type === 'status');
  if (status?.options?.[0]) cells[status.id] = status.options[0].id;
  return insertRow(doc, table.id, { id: rowId, cells });
}

// Open tabs that are not yet a source: http(s) tabs whose address is in no link cell.
export function missingSources(doc, tabs) {
  const table = doc.blocks.find(block => block.kind === 'table' && block.columns.some(column => column.type === 'link'));
  if (!table) return [];
  const linkColumn = table.columns.find(column => column.type === 'link');
  const known = new Set(table.rows.map(row => linkHref(row.cells[linkColumn.id])).filter(Boolean));
  // A host-only cell ("jstor.org") stands for the whole site; a full address stands for itself.
  const knownHosts = new Set(table.rows.filter(row => {
    const href = linkHref(row.cells[linkColumn.id]);
    return href && new URL(href).pathname === '/' && !new URL(href).search;
  }).map(row => hostOfLink(row.cells[linkColumn.id])));
  const seen = new Set();
  const out = [];
  for (const tab of tabs) {
    const href = linkHref(tab?.url);
    if (!href || seen.has(href) || known.has(href) || knownHosts.has(hostOfLink(href))) continue;
    seen.add(href);
    out.push({ url: href, title: cleanText(tab.title) || hostOfLink(href) });
  }
  return out;
}

// ---- Undo ---------------------------------------------------------------------------------

const PAGE_FIELDS = ['title', 'emoji', 'cover', 'bannerDismissed'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Undo one change, given the page just before and just after it. Only what that change touched
// goes back: a block it edited returns to its old self, a block it added goes, a block it removed
// comes back next to its old neighbour, and blocks it moved return to their old order. Blocks the
// change did not touch keep whatever they hold now, so a later edit, here or in another tab,
// stays. Swapping `before` and `after` redoes the change. Returns `current` when nothing differs.
export function revertChange(current, before, after) {
  const was = new Map(before.blocks.map(block => [block.id, block]));
  const now = new Map(after.blocks.map(block => [block.id, block]));
  const out = edit(current, next => {
    for (const field of PAGE_FIELDS) if (!same(before[field], after[field])) next[field] = clone(before[field]);
    let blocks = [];
    for (const block of next.blocks) {
      if (!was.has(block.id) && now.has(block.id)) continue;
      const old = was.get(block.id);
      blocks.push(old && now.has(block.id) && !same(old, now.get(block.id)) ? clone(old) : block);
    }
    before.blocks.forEach((block, index) => {
      if (now.has(block.id) || blocks.some(other => other.id === block.id) || blocks.length >= LIMITS.blocks) return;
      const prev = before.blocks.slice(0, index).reverse().find(other => blocks.some(kept => kept.id === other.id));
      blocks.splice(prev ? blocks.findIndex(kept => kept.id === prev.id) + 1 : 0, 0, clone(block));
    });
    const order = list => list.filter(block => was.has(block.id) && now.has(block.id)).map(block => block.id);
    if (!same(order(before.blocks), order(after.blocks))) {
      const rank = new Map(before.blocks.map((block, index) => [block.id, index]));
      const slots = blocks.map((block, index) => (rank.has(block.id) ? index : -1)).filter(index => index >= 0);
      const sorted = slots.map(index => blocks[index]).sort((a, b) => rank.get(a.id) - rank.get(b.id));
      blocks = blocks.slice();
      slots.forEach((slot, i) => { blocks[slot] = sorted[i]; });
    }
    next.blocks = blocks;
  });
  if (out === current) return current;
  const normal = normalizeDoc(out);
  const body = ({ rev, updatedAt, ...rest }) => rest;
  return normal && !same(body(normal), body(normalizeDoc(current) || current)) ? normal : current;
}
