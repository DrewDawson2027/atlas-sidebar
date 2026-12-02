// An outside edit to a Page's .md file, brought into the Page block by block (BLD-98). Markdown
// cannot carry block ids (reminders and recall point at them), hidden table columns and their
// data, column types, extra table views, underline or highlight. So the Page is never rebuilt from
// the file: blocks whose Markdown is unchanged are kept exactly as they are, and only the blocks
// the edit touched are replaced, keeping their ids and whatever the new text still allows. When a
// touched block holds structure that cannot be merged safely, mergeOutsideEdit returns null and
// the caller keeps the Page as it is and brings the file in as a "(from folder)" copy instead.
// Pure: no storage, no DOM.
import * as Model from './pages-model.js';
import * as Md from './pages-markdown.js';

const SIMPLE = new Set([...Model.RICH_KINDS, 'divider', 'image']);
// The block diff is quadratic in the changed middle; past this many cells the file is brought in
// as a copy rather than merged.
const MAX_CELLS = 1_000_000;

// A block's Markdown, the unit both sides are compared in. A picture is compared by the file it
// points at and its caption, since its stored form and its file differ.
function unitKey(block, imageKey) {
  if (block.kind === 'image') return `\u0000image\u0000${imageKey(block)}\u0000${block.caption || ''}`;
  return Md.blockMarkdown(block);
}

// What one Page block reads back as: its own Markdown parsed again. A titled table, text or
// checklist comes back as a heading plus its body, so one block can be several units.
function unitsOf(block, imageKey) {
  if (block.kind === 'image') return imageKey(block) ? [{ key: unitKey(block, imageKey), block }] : [];
  const text = Md.blockMarkdown(block);
  if (!text.trim()) return [];
  return Md.fromMarkdown(text, { keepFirstHeading: true }).blocks.map(unit => ({ key: unitKey(unit, imageKey), block: unit }));
}

// For each item of a, the index of its partner in b (a longest common subsequence by key), or -1.
// null when the changed middle is too large to compare.
export function matchKeys(a, b) {
  const match = new Int32Array(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) { match[start] = start; start += 1; }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; match[endA] = endB; }
  const n = endA - start;
  const m = endB - start;
  if (!n || !m) return match;
  if (n * m > MAX_CELLS) return null;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[start + i] === b[start + j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[start + i] === b[start + j]) { match[start + i] = start + j; i += 1; j += 1; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
    else j += 1;
  }
  return match;
}

// Underline and highlight are not Markdown. They stay on the text the edit left alone: the
// unchanged start and end of the block.
const CARRIED = [['u', 1], ['hl', 2]];
function keepMarks(oldRuns, newRuns) {
  if (!oldRuns.some(run => run.u || run.hl)) return newRuns;
  const before = Model.runsText(oldRuns);
  const after = Model.runsText(newRuns);
  const oldFlags = new Uint8Array(before.length);
  let at = 0;
  for (const run of oldRuns) {
    const bits = CARRIED.reduce((sum, [mark, bit]) => sum | (run[mark] ? bit : 0), 0);
    oldFlags.fill(bits, at, at + run.text.length);
    at += run.text.length;
  }
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const flags = new Uint8Array(after.length);
  flags.set(oldFlags.subarray(0, prefix), 0);
  if (suffix) flags.set(oldFlags.subarray(before.length - suffix), after.length - suffix);
  const out = [];
  at = 0;
  for (const run of newRuns) {
    for (let i = 0; i < run.text.length;) {
      let j = i + 1;
      while (j < run.text.length && flags[at + j] === flags[at + i]) j += 1;
      const piece = { ...run, text: run.text.slice(i, j) };
      for (const [mark, bit] of CARRIED) { if (flags[at + i] & bit) piece[mark] = true; else delete piece[mark]; }
      out.push(piece);
      i = j;
    }
    at += run.text.length;
  }
  return Model.normalizeRuns(out);
}

const category = block => (Model.RICH_KINDS.includes(block.kind) ? 'rich' : block.kind);

// Touched plain blocks (text, dividers, pictures) take the file's version, keeping the old ids:
// first for blocks whose words are unchanged (a kind or mark change), then in order.
function pairSimple(members, units) {
  const free = new Set(members);
  const partner = new Map();
  units.forEach((unit, index) => {
    if (category(unit) !== 'rich') return;
    const text = Model.runsText(unit.runs);
    const same = members.find(block => free.has(block) && category(block) === 'rich' && Model.runsText(block.runs) === text);
    if (same) { free.delete(same); partner.set(index, same); }
  });
  units.forEach((unit, index) => {
    if (partner.has(index)) return;
    const next = members.find(block => free.has(block) && category(block) === category(unit));
    if (next) { free.delete(next); partner.set(index, next); }
  });
  return units.map((unit, index) => {
    const old = partner.get(index);
    if (!old) return unit;
    return category(unit) === 'rich' ? { ...unit, id: old.id, runs: keepMarks(old.runs, unit.runs) } : { ...unit, id: old.id };
  });
}

const plainTable = table => table.columns.every(column => column.type === 'text' && !column.hidden)
  && table.views.length === 1 && !table.views[0].sort && !table.views[0].filter && !table.views[0].group && !table.views[0].within;
const shown = (column, value) => (column.type === 'status'
  ? (column.options || []).find(option => option.id === value)?.name ?? ''
  : Model.cleanText(value == null ? '' : String(value)));

// A cell typed in the file, as the column's own kind of value; undefined when it does not fit
// (a status name the column does not have, a date that is not a date), which is not merged.
function cellValue(column, text) {
  if (!text) return '';
  if (column.type === 'status') return (column.options || []).find(option => option.name === text)?.id;
  if (column.type === 'number') { const number = Model.toNumber(text); return number === '' ? undefined : number; }
  if (column.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined;
  return text;
}

// A table edited in the file. With the same visible columns, rows the edit did not touch are kept
// whole (hidden cells included), edited rows keep their ids and hidden cells, and the columns,
// types, options and views stay. A table with nothing Markdown cannot carry may change columns.
function mergeTable(old, parsed, title) {
  const visible = old.columns.filter(column => !column.hidden);
  const sameHeader = parsed.columns.length === visible.length && visible.every((column, index) => column.name === parsed.columns[index].name);
  if (!sameHeader && !plainTable(old)) return null;
  const columns = sameHeader ? visible : parsed.columns.map((column, index) => ({ ...column, id: old.columns[index]?.id || column.id }));
  const values = parsed.rows.map(row => parsed.columns.map(column => Model.cleanText(row.cells?.[column.id] ?? '')));
  const oldKeys = old.rows.map(row => (sameHeader ? visible.map(column => shown(column, row.cells?.[column.id])) : old.columns.map(column => shown(column, row.cells?.[column.id]))).join('\u0001'));
  const match = matchKeys(oldKeys, values.map(row => row.join('\u0001')));
  if (!match) return null;
  const rows = [];
  const spare = [];
  let next = 0;
  const fill = end => {
    for (; next < end; next += 1) {
      const base = spare.shift();
      const cells = base && sameHeader ? { ...base.cells } : {};
      for (const [index, column] of columns.entries()) {
        const value = cellValue(column, values[next][index]);
        if (value === undefined) return false;
        if (value === '') delete cells[column.id];
        else cells[column.id] = value;
      }
      rows.push({ id: base?.id || Model.makeId('row'), cells });
    }
    spare.length = 0;
    return true;
  };
  for (const [index, row] of old.rows.entries()) {
    if (match[index] < 0) { spare.push(row); continue; }
    if (!fill(match[index])) return null;
    rows.push(row);
    next = match[index] + 1;
  }
  if (!fill(values.length)) return null;
  if (sameHeader) return { ...old, title, rows };
  const view = old.views[0];
  return { ...old, title, columns, rows, views: [{ id: view.id, name: view.name }], view: view.id };
}

// The units of a titled table, text or checklist: the heading just before its body, when the
// block has a title, and the run of body units.
function bodyRun(block, units, kind) {
  const at = units.findIndex(unit => unit.kind === kind);
  if (at < 0) return null;
  let end = at + (kind === 'table' ? 1 : 0);
  if (kind !== 'table') while (end < units.length && units[end].kind === kind) end += 1;
  const titled = Boolean(block.title) && at > 0 && units[at - 1].kind === 'heading';
  return { start: titled ? at - 1 : at, at, end, title: titled ? Model.cleanText(Model.runsText(units[at - 1].runs), Model.LIMITS.name) : '' };
}

function mergeStructured(block, units) {
  const kind = { table: 'table', list: 'todo', text: 'para' }[block.kind];
  const run = bodyRun(block, units, kind);
  if (!run) {
    // The whole block went from the file. A table carrying more than Markdown shows is kept.
    if (block.kind === 'table' && !plainTable(block)) return null;
    if (block.title && units.length === 1 && units[0].kind === 'heading') {
      const title = Model.cleanText(Model.runsText(units[0].runs), Model.LIMITS.name);
      if (block.kind === 'list') return [{ ...block, title, items: [] }];
      if (block.kind === 'text') return [{ ...block, title, text: '' }];
    }
    return pairSimple([], units);
  }
  if (block.kind === 'table' && units.filter(unit => unit.kind === 'table').length > 1) return null;
  const body = units.slice(run.at, run.end);
  let merged;
  if (block.kind === 'table') {
    merged = mergeTable(block, body[0], run.title);
    if (!merged) return null;
  } else if (block.kind === 'text') {
    merged = { ...block, title: run.title, text: body.map(unit => Model.runsText(unit.runs)).join('\n\n') };
  } else {
    const free = new Set(block.items);
    const items = body.map(unit => ({ text: Model.cleanText(Model.runsText(unit.runs)), done: unit.done === true }));
    const ids = items.map(item => {
      const same = block.items.find(old => free.has(old) && old.text === item.text);
      if (same) free.delete(same);
      return same?.id;
    });
    merged = {
      ...block, title: run.title,
      items: items.map((item, index) => {
        let id = ids[index];
        if (!id) { const next = block.items.find(old => free.has(old)); if (next) { free.delete(next); id = next.id; } }
        return { id: id || Model.makeId('item'), ...item };
      })
    };
  }
  return [...pairSimple([], units.slice(0, run.start)), merged, ...pairSimple([], units.slice(run.end))];
}

// Touched blocks between two untouched ones, against the file's units in the same place.
function mergeCluster(members, units) {
  if (members.every(block => SIMPLE.has(block.kind))) return pairSimple(members, units);
  if (members.length !== 1) return null;
  return mergeStructured(members[0], units);
}

// The Page's blocks with the file's edit brought in, or null when that is not safe.
// parsed is Md.fromMarkdown(file); imageKey(block) names the file a picture block points at.
//
// Both sides become units (above) and are matched. Between two matched units is a gap: the old
// units there were changed or removed, the new ones changed or added. A block with an old unit in
// a gap, or a gap inside it, is touched; blocks a gap joins are merged together, against all the
// new units from their first to their last (matched ones included, so a table's unchanged title
// comes along). A gap of only new units between two blocks is new blocks there. Every block no
// gap touches is kept exactly as it was.
export function mergeOutsideEdit(doc, parsed, { imageKey = () => '' } = {}) {
  const blocks = doc.blocks || [];
  const before = [];
  const owner = [];
  blocks.forEach((block, index) => {
    for (const unit of unitsOf(block, imageKey)) { before.push(unit); owner.push(index); }
  });
  const after = (parsed.blocks || []).map(block => ({ key: unitKey(block, imageKey), block }));
  const match = matchKeys(before.map(unit => unit.key), after.map(unit => unit.key));
  if (!match) return null;

  const clusterOf = new Int32Array(blocks.length).fill(-1);
  const clusters = [];
  const inserts = new Map();
  const touch = (low, high, from, to) => {
    let cluster = clusterOf[low] >= 0 ? clusters[clusterOf[low]] : null;
    if (!cluster) { cluster = { low, high, from, to }; clusters.push(cluster); }
    cluster.high = Math.max(cluster.high, high);
    cluster.from = Math.min(cluster.from, from);
    cluster.to = Math.max(cluster.to, to);
    for (let index = low; index <= high; index += 1) clusterOf[index] = clusters.indexOf(cluster);
  };
  let lastOld = -1;
  let lastNew = -1;
  for (let at = 0; at <= before.length; at += 1) {
    if (at < before.length && match[at] < 0) continue;
    const newAt = at < before.length ? match[at] : after.length;
    if (at > lastOld + 1) touch(owner[lastOld + 1], owner[at - 1], lastNew + 1, newAt);
    else if (newAt > lastNew + 1) {
      const left = lastOld >= 0 ? owner[lastOld] : -1;
      const right = at < before.length ? owner[at] : blocks.length;
      if (left >= 0 && left === right) touch(left, left, lastNew + 1, newAt);
      else inserts.set(right, [...(inserts.get(right) || []), ...after.slice(lastNew + 1, newAt).map(unit => unit.block)]);
    }
    lastOld = at;
    lastNew = newAt;
  }
  // A touched block's unchanged units belong to its merge too.
  before.forEach((unit, at) => {
    const cluster = clusters[clusterOf[owner[at]]];
    if (cluster && match[at] >= 0) { cluster.from = Math.min(cluster.from, match[at]); cluster.to = Math.max(cluster.to, match[at] + 1); }
  });

  const out = [];
  for (let index = 0; index < blocks.length;) {
    out.push(...(inserts.get(index) || []));
    const cluster = clusters[clusterOf[index]];
    if (!cluster) { out.push(blocks[index]); index += 1; continue; }
    const members = [];
    const empty = [];
    for (let at = cluster.low; at <= cluster.high; at += 1) {
      (owner.includes(at) ? members : empty).push(blocks[at]);
      if (at > index) out.push(...(inserts.get(at) || []));
    }
    const merged = mergeCluster(members, after.slice(cluster.from, cluster.to).map(unit => unit.block));
    if (!merged) return null;
    out.push(...merged, ...empty);
    index = cluster.high + 1;
  }
  out.push(...(inserts.get(blocks.length) || []));
  return out;
}
