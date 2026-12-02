// Atlas Page, free-form writing (BLD-64). Paragraphs, headings, to-dos, bullets and callouts
// are each one contenteditable line of formatted text; dividers and images sit between them.
// The page model holds the text as runs ({ text, b, i, u, s, code, hl, href }); this file draws
// runs as DOM nodes (never innerHTML) and reads them back, so whatever the browser does inside
// an editable line, only plain text and the known marks are ever saved.
//
// Keys: Enter splits a line (an empty list line turns back into text), Shift+Enter breaks the
// line, Backspace at the start turns a line back into text or joins it onto the line above,
// arrows at the edge move between lines, "/" opens the block menu, and Markdown starts
// ("- ", "[] ", "# ", "---") turn a line into that block. Cmd+B, I, U, E (code), Shift+H
// (highlight) and K (link) format the selection; a toolbar offers the same over a selection.
import * as Model from './pages-model.js';
import * as Images from './pages-images.js';
import * as Md from './pages-markdown.js';
import { el, openPopover, toast, announce, blockIcon } from './page-ui.js';

const MARK_TAG = Object.freeze({ b: 'strong', i: 'em', u: 'u', s: 's', code: 'code', hl: 'mark' });
const TAG_MARK = Object.freeze({ STRONG: 'b', B: 'b', EM: 'i', I: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's', CODE: 'code', MARK: 'hl' });
const PLACEHOLDER = Object.freeze({
  para: "Write anything, or type '/' for blocks", heading: 'Heading', todo: 'To-do', bullet: 'List item', callout: 'Write a callout'
});
const CALLOUT_ICONS = ['💡', '📌', '⚠️', '✅', '❓', '🔥', '📚', '🗓️'];
export const SLASH_ITEMS = Object.freeze([
  { kind: 'para', label: 'Text', glyph: 'T', words: 'text paragraph plain' },
  { kind: 'heading', label: 'Heading', glyph: 'H', words: 'heading title h1 h2 h3' },
  { kind: 'todo', label: 'To-do list', glyph: '☐', words: 'todo to-do task check checkbox' },
  { kind: 'bullet', label: 'Bulleted list', glyph: '•', words: 'bullet list unordered ul' },
  { kind: 'table', label: 'Table', glyph: Model.BLOCK_GLYPH.table, words: 'table database grid sources' },
  { kind: 'image', label: 'Image', glyph: '▣', words: 'image picture photo screenshot' },
  { kind: 'callout', label: 'Callout', glyph: '💡', words: 'callout note tip box' },
  { kind: 'divider', label: 'Divider', glyph: '—', words: 'divider line rule separator hr' }
]);
const SHORTCUTS = [
  [/^[-*] $/, 'bullet'], [/^\[ ?\] $/, 'todo'], [/^# $/, 'heading', 1], [/^## $/, 'heading', 2], [/^### $/, 'heading', 3], [/^> $/, 'callout']
];
const SAVE_MS = 400;
const isMac = /Mac/.test(navigator.platform || navigator.userAgent);

// ---- Runs <-> DOM -----------------------------------------------------------------------

export function runsToNodes(runs) {
  const nodes = [];
  for (const run of runs) {
    const parts = run.text.split('\n');
    let inner = [];
    parts.forEach((part, index) => {
      if (index) inner.push(document.createElement('br'));
      if (part) inner.push(document.createTextNode(part));
    });
    for (const mark of Model.MARKS) {
      if (!run[mark]) continue;
      const wrap = document.createElement(MARK_TAG[mark]);
      wrap.append(...inner);
      inner = [wrap];
    }
    if (run.href) {
      const link = document.createElement('a');
      link.href = run.href;
      link.rel = 'noopener noreferrer';
      link.title = `${run.href} (${isMac ? '⌘' : 'Ctrl'}-click to open)`;
      link.append(...inner);
      inner = [link];
    }
    nodes.push(...inner);
  }
  // A line that ends in a break needs one more so the empty last line shows and takes the caret.
  if (runs.length && runs[runs.length - 1].text.endsWith('\n')) nodes.push(trailingBreak());
  return nodes;
}
const trailingBreak = () => { const br = document.createElement('br'); br.dataset.tail = 'true'; return br; };

export function readRuns(root) {
  const runs = [];
  const walk = (node, marks) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { if (child.data) runs.push({ text: child.data.replace(/ /g, ' '), ...marks }); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (child.tagName === 'BR') {
        if (child.dataset.tail !== 'true' && !(child === root.lastChild && !child.nextSibling && runs.length)) runs.push({ text: '\n', ...marks });
        continue;
      }
      const next = { ...marks };
      if (TAG_MARK[child.tagName]) next[TAG_MARK[child.tagName]] = true;
      if (child.tagName === 'A' && child.getAttribute('href')) next.href = child.getAttribute('href');
      // A block element the browser slipped in (a pasted <div>) starts a new line.
      if (/^(DIV|P|LI|H[1-6])$/.test(child.tagName) && runs.length && !runs[runs.length - 1].text.endsWith('\n')) runs.push({ text: '\n' });
      walk(child, next);
    }
  };
  walk(root, {});
  return Model.normalizeRuns(runs);
}

// Character offsets inside one editable line: text counts its characters, a <br> counts one.
function countIn(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data.length;
  if (node.nodeName === 'BR') return node.dataset?.tail === 'true' ? 0 : 1;
  let total = 0;
  for (const child of node.childNodes) total += countIn(child);
  return total;
}
function offsetOf(root, container, offset) {
  const range = document.createRange();
  range.setStart(root, 0);
  try { range.setEnd(container, offset); } catch { return 0; }
  return countIn(range.cloneContents());
}
export function caretOffsets(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  return { start: offsetOf(root, range.startContainer, range.startOffset), end: offsetOf(root, range.endContainer, range.endOffset) };
}
function pointAt(root, target) {
  let left = target;
  const find = node => {
    for (let index = 0; index < node.childNodes.length; index++) {
      const child = node.childNodes[index];
      if (child.nodeType === Node.TEXT_NODE) {
        if (left <= child.data.length) return [child, left];
        left -= child.data.length;
      } else if (child.nodeName === 'BR') {
        if (child.dataset.tail === 'true') continue;
        if (left === 0) return [node, index];
        left -= 1;
        if (left === 0) return [node, index + 1];
      } else {
        const found = find(child);
        if (found) return found;
      }
    }
    return null;
  };
  return find(root) || [root, root.childNodes.length - (root.lastChild?.dataset?.tail === 'true' ? 1 : 0)];
}
export function setCaret(root, start, end = start) {
  if (!root?.isConnected) return;
  if (document.activeElement !== root) root.focus({ preventScroll: true });
  const range = document.createRange();
  const [a, ao] = pointAt(root, Math.max(0, start));
  const [b, bo] = pointAt(root, Math.max(0, end));
  range.setStart(a, ao);
  range.setEnd(b, bo);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// ---- The editable line ------------------------------------------------------------------

const lineOf = id => document.querySelector(`[data-fk="rt:${CSS.escape(id)}"]`);
const liveBlock = (ctx, id) => ctx.doc()?.blocks.find(block => block.id === id) || null;
const timers = new Map();

function saveNow(ctx, id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const node = lineOf(id);
  if (!node || !liveBlock(ctx, id)) return;
  // Read the screen once: the op runs again later on the stored page and must give the same text.
  const runs = readRuns(node);
  // wire describes the change as plain data, so a Page that closes before the write lands can
  // hand it to the service worker (page.js, BLD-100).
  ctx.commit(doc => Model.setRuns(doc, id, runs), { render: false, wire: { op: 'runs', block: id, runs } });
}
// Saves every line still waiting on its timer. A redraw calls this first, so what was typed in
// the last moment is in the page before the page is drawn again.
export function flushSaves(ctx) {
  for (const id of [...timers.keys()]) saveNow(ctx, id);
}
// The lines still waiting on their timer, read from the screen now, as plain data. page.js hands
// them to the service worker as they are typed, so a Page that closes keeps them (BLD-100).
export function pendingEdits() {
  const out = [];
  for (const id of timers.keys()) {
    const node = lineOf(id);
    if (node) out.push({ op: 'runs', block: id, runs: readRuns(node) });
  }
  return out;
}
function saveSoon(ctx, id) {
  ctx.setEditing(true);
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => saveNow(ctx, id), SAVE_MS));
}
// Structural edits (split, join, turn into) start from what is on screen, so a pending save is
// folded into the same operation instead of racing it.
function onScreen(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const node = lineOf(id);
  return node ? readRuns(node) : null;
}
function redrawLine(node, runs, start, end = start) {
  node.replaceChildren(...runsToNodes(runs));
  setCaret(node, start, end);
}
function focusLine(id, offset = 0) {
  const node = lineOf(id);
  if (!node) return false;
  setCaret(node, offset === Infinity ? countIn(node) : offset);
  node.scrollIntoView({ block: 'nearest' });
  return true;
}

export function renderRich(block, ctx) {
  const wrap = el('div', `rb rb-${block.kind}`);
  wrap.dataset.blockId = block.id;
  wrap.dataset.kind = block.kind;
  const line = el('div', 'rt');
  line.contentEditable = 'true';
  line.spellcheck = true;
  line.dataset.fk = `rt:${block.id}`;
  line.dataset.rich = block.id;
  line.dataset.placeholder = PLACEHOLDER[block.kind];
  line.setAttribute('role', 'textbox');
  line.setAttribute('aria-multiline', 'true');
  line.setAttribute('aria-label', Model.BLOCK_LABEL[block.kind]);
  if (block.kind === 'heading') {
    wrap.classList.add(`level-${block.level}`);
    line.setAttribute('aria-roledescription', `heading ${block.level}`);
  }
  line.append(...runsToNodes(block.runs));
  if (block.kind === 'todo') {
    const box = el('button', 'todo-box');
    box.type = 'button';
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(block.done));
    box.setAttribute('aria-label', 'Done');
    box.addEventListener('click', () => {
      const live = liveBlock(ctx, block.id);
      if (!live) return;
      const runs = onScreen(block.id);
      ctx.commit(doc => Model.setDone(runs ? Model.setRuns(doc, block.id, runs) : doc, block.id, !live.done), { focus: `rt:${block.id}` });
    });
    if (block.done) wrap.classList.add('done');
    wrap.append(box);
  }
  if (block.kind === 'callout') {
    const icon = el('button', 'callout-icon', block.emoji);
    icon.type = 'button';
    icon.setAttribute('aria-label', `Callout icon ${block.emoji}. Change it.`);
    icon.addEventListener('click', () => calloutPicker(icon, block.id, ctx));
    wrap.append(icon);
  }
  wrap.append(line);
  wire(line, block.id, ctx);
  return wrap;
}

function calloutPicker(anchor, id, ctx) {
  openPopover({
    anchor, label: 'Callout icon', className: 'emoji', restore: () => lineOf(id),
    build(panel, close) {
      const grid = el('div', 'emoji-grid');
      for (const icon of CALLOUT_ICONS) {
        const button = el('button', 'icon-btn', icon);
        button.type = 'button';
        button.style.fontSize = '20px';
        button.setAttribute('aria-label', icon);
        button.addEventListener('click', () => { close(); ctx.commit(doc => Model.setCalloutEmoji(doc, id, icon), { focus: `rt:${id}` }); });
        grid.append(button);
      }
      panel.append(grid);
      queueMicrotask(() => grid.querySelector('button')?.focus());
    }
  });
}

function caretRect() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);
  const rects = range.getClientRects();
  return rects.length ? rects[0] : null;
}
function atEdgeLine(line, up) {
  const rect = caretRect();
  if (!rect) return true;
  const box = line.getBoundingClientRect();
  const height = parseFloat(getComputedStyle(line).lineHeight) || 24;
  return up ? rect.top - box.top < height * 0.75 : box.bottom - rect.bottom < height * 0.75;
}
function neighbour(ctx, id, step) {
  const blocks = ctx.doc().blocks.filter(block => !block.collapsed);
  let at = blocks.findIndex(block => block.id === id) + step;
  while (blocks[at] && !Model.RICH_KINDS.includes(blocks[at].kind)) at += step;
  return blocks[at] || null;
}
const ids = () => ({
  block: Model.makeId('block'), column: Model.makeId('col'), column2: Model.makeId('col'),
  row: Model.makeId('row'), view: Model.makeId('view'), item: Model.makeId('item')
});

function wire(line, id, ctx) {
  line.addEventListener('focus', () => ctx.setEditing(true));
  line.addEventListener('blur', () => {
    if (slash.open && slash.id === id) closeSlash();
    if (timers.has(id)) saveNow(ctx, id);
    ctx.setEditing(false);
  });
  line.addEventListener('input', event => onInput(event, line, id, ctx));
  line.addEventListener('keydown', event => onKey(event, line, id, ctx));
  line.addEventListener('paste', event => onPaste(event, line, id, ctx));
  line.addEventListener('drop', event => { event.preventDefault(); });
  line.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (link && (event.metaKey || event.ctrlKey)) { event.preventDefault(); ctx.openLink(link.href); }
  });
}

function onInput(event, line, id, ctx) {
  // An emptied line drops the stray <br> the browser leaves, so its placeholder shows again.
  if (!line.textContent && line.childNodes.length) line.replaceChildren();
  // Anything that is not plain typing (a drop, a spellcheck swap, browser formatting) is
  // redrawn from what would be saved, so the screen never holds markup the page will not keep.
  if (event.inputType && !/^(insertText|insertCompositionText|deleteContent|deleteWord|deleteSoftLine|deleteHardLine|insertReplacementText)/.test(event.inputType)) {
    const at = caretOffsets(line);
    redrawLine(line, readRuns(line), at?.start ?? 0);
  }
  const block = liveBlock(ctx, id);
  if (!block) return;
  const text = Model.runsText(readRuns(line));
  if (block.kind === 'para' && event.inputType === 'insertText') {
    if (text === '---') { turnInto(ctx, id, 'divider', { replaceText: true }); return; }
    for (const [pattern, kind, level] of SHORTCUTS) {
      if (!pattern.test(text)) continue;
      clearTimeout(timers.get(id));
      timers.delete(id);
      ctx.commit(doc => Model.setKind(Model.setRuns(doc, id, []), id, kind, level ? { level } : {}), { focus: `rt:${id}` });
      focusLine(id, 0);
      return;
    }
  }
  if (event.data === '/' && !slash.open) {
    const at = caretOffsets(line);
    const before = at ? text.slice(0, at.start - 1) : '';
    if (at && (!before || /\s$/.test(before))) openSlash(line, id, at.start - 1, ctx);
  } else if (slash.open && slash.id === id) {
    updateSlash(line);
  }
  saveSoon(ctx, id);
}

const markKey = event => {
  if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === 'h' ? 'hl' : key === 'x' ? 's' : null;
  return { b: 'b', i: 'i', u: 'u', e: 'code', k: 'link' }[key] || null;
};

function onKey(event, line, id, ctx) {
  if (event.isComposing) return;
  if (slash.open && slash.id === id && slashKey(event, ctx)) return;
  const mark = markKey(event);
  if (mark) {
    event.preventDefault();
    const at = caretOffsets(line);
    if (!at || at.start === at.end) return;
    if (mark === 'link') { linkPrompt(line, id, at, ctx); return; }
    // Formatting is saved at once, after any typing still waiting, so each is its own undo step.
    if (timers.has(id)) saveNow(ctx, id);
    redrawLine(line, Model.toggleMark(readRuns(line), at.start, at.end, mark), at.start, at.end);
    saveNow(ctx, id);
    return;
  }
  const at = caretOffsets(line);
  if (!at) return;
  const length = countIn(line);
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault();
    const runs = readRuns(line);
    const style = Model.sliceRuns(runs, Math.max(0, at.start - 1), at.start)[0] || {};
    const { text: _text, href: _href, ...marks } = style;
    redrawLine(line, Model.normalizeRuns([...Model.sliceRuns(runs, 0, at.start), { text: '\n', ...marks }, ...Model.sliceRuns(runs, at.end)]), at.start + 1);
    saveSoon(ctx, id);
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    const block = liveBlock(ctx, id);
    let runs = readRuns(line);
    if (at.end > at.start) runs = Model.normalizeRuns([...Model.sliceRuns(runs, 0, at.start), ...Model.sliceRuns(runs, at.end)]);
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (['bullet', 'todo'].includes(block?.kind) && !runs.length) {
      ctx.commit(doc => Model.setKind(Model.setRuns(doc, id, runs), id, 'para'), { focus: `rt:${id}` });
      focusLine(id, 0);
      return;
    }
    const next = Model.makeId('block');
    // At the start of a line with text the new empty line goes above, and the caret stays put.
    const stay = at.start === 0 && runs.length > 0;
    const target = stay ? id : next;
    if (ctx.commit(doc => Model.splitRich(Model.setRuns(doc, id, runs), id, at.start, next), { focus: `rt:${target}` })) focusLine(target, 0);
    else saveNow(ctx, id);
    return;
  }
  if (event.key === 'Backspace' && at.start === 0 && at.end === 0) {
    const block = liveBlock(ctx, id);
    if (!block) return;
    event.preventDefault();
    const runs = onScreen(id) || block.runs;
    if (block.kind !== 'para') {
      ctx.commit(doc => Model.setKind(Model.setRuns(doc, id, runs), id, 'para'), { focus: `rt:${id}` });
      focusLine(id, 0);
      return;
    }
    const merged = Model.mergeWithPrevious(Model.setRuns(ctx.doc(), id, runs), id);
    if (merged.focus) {
      ctx.commit(doc => Model.mergeWithPrevious(Model.setRuns(doc, id, runs), id).doc, { focus: `rt:${merged.focus.id}` });
      focusLine(merged.focus.id, merged.focus.offset);
    } else if (!runs.length && ctx.doc().blocks.findIndex(entry => entry.id === id) > 0) {
      // An empty line under a table or an image: remove the line and stay near where it was.
      // The first line of the page has nothing above it and stays.
      const above = neighbour(ctx, id, -1);
      ctx.commit(doc => Model.removeBlock(doc, id), { focus: above ? `rt:${above.id}` : null });
      if (above) focusLine(above.id, Infinity);
    }
    return;
  }
  const up = event.key === 'ArrowUp' || (event.key === 'ArrowLeft' && at.start === 0 && at.end === 0);
  const down = event.key === 'ArrowDown' || (event.key === 'ArrowRight' && at.start === length && at.end === length);
  if ((up || down) && !event.shiftKey && !event.metaKey && !event.altKey) {
    const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (vertical && !atEdgeLine(line, up)) return;
    const other = neighbour(ctx, id, up ? -1 : 1);
    if (!other) return;
    event.preventDefault();
    if (timers.has(id)) saveNow(ctx, id);
    focusLine(other.id, up ? Infinity : 0);
  }
}

const escapePasteText = text => text.replace(/[\\`*_[\]~|#>+.=-]/g, '\\$&');
const encodePasteHref = href => href.replace(/[()\s]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

// Copied HTML is read in an inert document and turned into the small Markdown subset Atlas knows.
// It is never inserted into the live editor, so markup from another site cannot execute here.
function htmlInlinePaste(node) {
  if (node.nodeType === Node.TEXT_NODE) return escapePasteText(node.data);
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  if (/^(UL|OL)$/.test(node.tagName)) return '';
  const inside = [...node.childNodes].map(htmlInlinePaste).join('');
  if (!inside) return '';
  if (/^(STRONG|B)$/.test(node.tagName)) return `**${inside}**`;
  if (/^(EM|I)$/.test(node.tagName)) return `*${inside}*`;
  if (/^(S|STRIKE|DEL)$/.test(node.tagName)) return `~~${inside}~~`;
  if (node.tagName === 'CODE') return `\`${inside.replace(/`/g, '\\`')}\``;
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') || '';
    return href ? `[${inside}](${encodePasteHref(href)})` : inside;
  }
  return inside;
}

function htmlListPaste(list, lines) {
  const ordered = list.tagName === 'OL';
  let number = 1;
  for (const item of [...list.children].filter(child => child.tagName === 'LI')) {
    const own = [...item.childNodes].filter(node => !(node.nodeType === Node.ELEMENT_NODE && /^(UL|OL)$/.test(node.tagName)));
    const text = own.map(htmlInlinePaste).join('').trim();
    const box = item.querySelector('input[type="checkbox"]');
    if (box) lines.push(`- [${box.checked ? 'x' : ' '}] ${text}`);
    else lines.push(`${ordered ? `${number}. ` : '- '}${text}`);
    number += 1;
    for (const nested of [...item.children].filter(child => /^(UL|OL)$/.test(child.tagName))) htmlListPaste(nested, lines);
  }
}

function htmlTablePaste(table, lines) {
  const rows = [...table.querySelectorAll('tr')].map(row =>
    [...row.querySelectorAll('th,td')].map(cell => htmlInlinePaste(cell).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()).join(' | ')
  ).filter(Boolean);
  if (!rows.length) return;
  lines.push(`| ${rows[0]} |`, `| ${rows[0].split('|').map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row => `| ${row} |`), '');
}

function htmlBlockPaste(node, lines) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = escapePasteText(node.data).trim();
    if (text) lines.push(text, '');
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const tag = node.tagName;
  if (/^H[1-3]$/.test(tag)) { lines.push(`${'#'.repeat(Number(tag[1]))} ${htmlInlinePaste(node)}`, ''); return; }
  if (tag === 'P' || tag === 'DIV') {
    if ([...node.children].some(child => /^(H[1-3]|P|DIV|UL|OL|TABLE|PRE|BLOCKQUOTE|HR)$/.test(child.tagName))) {
      for (const child of node.childNodes) htmlBlockPaste(child, lines);
    } else {
      const text = htmlInlinePaste(node).trim();
      if (text) lines.push(text, '');
    }
    return;
  }
  if (/^(UL|OL)$/.test(tag)) { htmlListPaste(node, lines); lines.push(''); return; }
  if (tag === 'BLOCKQUOTE') {
    const text = htmlInlinePaste(node).trim();
    if (text) lines.push(...text.split('\n').map(part => `> ${part}`), '');
    return;
  }
  if (tag === 'PRE') { lines.push('```', ...node.textContent.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n'), '```', ''); return; }
  if (tag === 'TABLE') { htmlTablePaste(node, lines); return; }
  if (tag === 'HR') { lines.push('---', ''); return; }
  for (const child of node.childNodes) htmlBlockPaste(child, lines);
}

function markdownFromHtml(html) {
  const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const lines = [];
  for (const child of parsed.body.childNodes) htmlBlockPaste(child, lines);
  return lines.join('\n');
}

// What a paste could not keep is said out loud, never cut silently (BLD-101).
const count = n => n.toLocaleString('en-US');
function pastedShort(kept, total) {
  toast(`Pasted the first ${count(kept)} of ${count(total)} lines. A Page holds up to ${count(Model.LIMITS.blocks)} blocks, so the rest was left out.`, null, { ms: 15000 });
}

// Plain text too long for one line becomes paragraphs (split at blank lines, and long ones at
// line ends), so all of it is kept; starts[i] is the line block i begins on.
function plainBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  const starts = [];
  let para = [];
  let from = 0;
  const flush = () => {
    if (!para.length) return;
    let at = from;
    for (const chunk of Md.paragraphChunks(para)) {
      blocks.push({ id: Model.makeId('block'), kind: 'para', runs: [{ text: chunk }] });
      starts.push(at);
      at += chunk.split('\n').length;
    }
    para = [];
  };
  lines.forEach((line, index) => {
    if (!line.trim()) { flush(); return; }
    if (!para.length) from = index;
    para.push(line);
  });
  flush();
  let total = lines.length;
  while (total > 0 && !lines[total - 1].trim()) total -= 1;
  return { blocks, starts, total };
}
// Puts pasted blocks below the line (in place of it when it is empty). A Page holds
// Model.LIMITS.blocks blocks: what does not fit is left out and the toast says how much was kept.
// source: { starts, total, cut } from the parser, to count kept lines. Returns true when the paste
// was handled (a full Page that takes nothing is handled too: it says so).
function insertPastedBlocks(ctx, line, id, blocks, source = {}) {
  if (!blocks.length) return false;
  const runs = readRuns(line);
  const empty = !runs.length;
  const room = Model.LIMITS.blocks - (ctx.doc()?.blocks.length || 0) + (empty ? 1 : 0);
  const total = source.total || 0;
  if (room <= 0) {
    toast(`This Page is full: it holds up to ${count(Model.LIMITS.blocks)} blocks, so nothing was pasted. Start a new Page for the rest.`, null, { ms: 15000 });
    return true;
  }
  const kept = blocks.slice(0, room);
  const last = kept[kept.length - 1].id;
  const done = ctx.commit(doc => {
    let next = Model.setRuns(doc, id, runs);
    let index = next.blocks.findIndex(entry => entry.id === id);
    if (index < 0) return doc;
    if (empty) {
      next = Model.removeBlock(next, id);
      if (index > next.blocks.length) index = next.blocks.length;
    } else index += 1;
    return Model.insertBlocks(next, kept, index);
  }, { focus: `rt:${last}` });
  if (done) {
    focusLine(last, Infinity);
    if (kept.length < blocks.length && total) pastedShort(source.starts?.[kept.length] ?? Math.round(total * kept.length / blocks.length), total);
    else if (source.cut) pastedShort(source.cut.line, source.cut.lines);
    else if (source.clipped) toast(`Pasted, but part of it was too long to keep whole (a table past ${count(Model.LIMITS.rows)} rows, or a very long line) and was shortened.`, null, { ms: 15000 });
    else announce('Pasted');
  }
  return done;
}

function onPaste(event, line, id, ctx) {
  const data = event.clipboardData;
  if (!data) return;
  event.preventDefault();
  // Excel, Numbers and Word put a picture preview next to the text they copy: the text wins.
  const hasText = [...data.types].some(type => type === 'text/plain' || type === 'text/html');
  const file = hasText ? null : [...data.files].find(item => item.type.startsWith('image/'));
  if (file) {
    const block = { ...Model.newBlock('image', ids()) };
    void imageFromFile(file).then(src => {
      if (!src) return;
      const index = ctx.doc().blocks.findIndex(entry => entry.id === id);
      ctx.commit(doc => Model.insertBlock(doc, { ...block, src }, index + 1), { focus: `rt:${id}` });
      announce('Image added');
    });
    return;
  }
  const text = (data.getData('text/plain') || '').replace(/\r\n?/g, '\n');
  const html = data.getData('text/html') || '';
  let markdown = '';
  // ChatGPT and Claude put Markdown in text/plain. When only HTML carries the structure,
  // read that structure from an inert copy instead of dropping it.
  if (Md.looksLikeMarkdown(text)) markdown = text;
  else if (/<(h[1-3]|ul|ol|table|pre|blockquote|hr)\b/i.test(html)) {
    const fromHtml = markdownFromHtml(html);
    if (Md.looksLikeMarkdown(fromHtml)) markdown = fromHtml;
  }
  if (markdown) {
    const parsed = Md.fromMarkdown(markdown, { keepFirstHeading: true });
    const lines = markdown.split('\n');
    let total = lines.length;
    while (total > 0 && !lines[total - 1].trim()) total -= 1;
    if (insertPastedBlocks(ctx, line, id, parsed.blocks, { starts: parsed.starts, total, cut: parsed.cut, clipped: parsed.clipped })) return;
  }
  // Single-line text, and multi-line text with no Markdown shape, paste exactly where the caret is.
  if (!text) return;
  const at = caretOffsets(line) || { start: 0, end: 0 };
  const runs = readRuns(line);
  const after = Model.runsText(runs).length - (at.end - at.start) + text.length;
  // More than one line holds: paragraphs below instead, so nothing is cut (BLD-101).
  if (after > Model.LIMITS.note && text.includes('\n')) {
    const plain = plainBlocks(text);
    if (insertPastedBlocks(ctx, line, id, plain.blocks, plain)) return;
  }
  const next = Model.normalizeRuns([...Model.sliceRuns(runs, 0, at.start), { text }, ...Model.sliceRuns(runs, at.end)]);
  redrawLine(line, next, Math.min(at.start + text.length, Model.runsText(next).length));
  saveSoon(ctx, id);
  if (after > Model.LIMITS.note) {
    toast(`Pasted ${count(Math.max(0, text.length - (after - Model.LIMITS.note)))} of ${count(text.length)} characters. One line holds up to ${count(Model.LIMITS.note)}, so the rest was left out.`, null, { ms: 15000 });
  }
}

// ---- Turning a line into another block ---------------------------------------------------

// From the "/" menu or a "---" shortcut: an empty line becomes the chosen block; a line with
// text keeps its text and the new block goes in below it.
function turnInto(ctx, id, kind, { replaceText = false, cut = null, extra = {} } = {}) {
  let runs = onScreen(id) || [];
  if (cut) runs = Model.normalizeRuns([...Model.sliceRuns(runs, 0, cut.start), ...Model.sliceRuns(runs, cut.end)]);
  if (replaceText) runs = [];
  const empty = !runs.length;
  const fresh = ids();
  if (Model.RICH_KINDS.includes(kind)) {
    if (empty) {
      ctx.commit(doc => Model.setKind(Model.setRuns(doc, id, runs), id, kind, extra), { focus: `rt:${id}` });
      focusLine(id, 0);
    } else {
      const block = { ...Model.newBlock(kind, fresh), ...extra };
      ctx.commit(doc => {
        const next = Model.setRuns(doc, id, runs);
        return Model.insertBlock(next, block, next.blocks.findIndex(entry => entry.id === id) + 1);
      }, { focus: `rt:${block.id}` });
      focusLine(block.id, 0);
    }
    return;
  }
  const block = Model.newBlock(kind, fresh);
  const after = kind === 'divider' ? Model.newBlock('para', { block: Model.makeId('block') }) : null;
  ctx.commit(doc => {
    let next = Model.setRuns(doc, id, runs);
    let index = next.blocks.findIndex(entry => entry.id === id);
    if (empty) { next = Model.removeBlock(next, id); index -= 1; }
    next = Model.insertBlock(next, block, index + 1);
    // A divider is never the last thing on the page: a line to keep writing on follows it.
    const below = next.blocks[index + 2];
    if (after && (!below || !Model.RICH_KINDS.includes(below.kind))) next = Model.insertBlock(next, after, index + 2);
    return next;
  }, { focus: after ? `rt:${after.id}` : kind === 'image' ? `img:${block.id}` : `bt:${block.id}` });
  if (after) {
    const below = ctx.doc().blocks[ctx.doc().blocks.findIndex(entry => entry.id === block.id) + 1];
    if (below && Model.RICH_KINDS.includes(below.kind)) focusLine(below.id, 0);
  }
  if (kind === 'table') ctx.renameBlock(block.id);
  if (kind === 'image') pickImage(block.id, ctx);
}

// ---- The "/" menu ----------------------------------------------------------------------

const slash = { open: false, id: null, from: 0, node: null, items: [], active: 0, ctx: null, line: null };

function openSlash(line, id, from, ctx) {
  closeSlash();
  const menu = el('div', 'slash');
  menu.id = 'slash-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Add to the page');
  menu.addEventListener('mousedown', event => event.preventDefault());
  Object.assign(slash, { open: true, id, from, node: menu, active: 0, ctx, line });
  line.setAttribute('aria-controls', menu.id);
  line.setAttribute('aria-expanded', 'true');
  line.setAttribute('aria-autocomplete', 'list');
  document.body.append(menu);
  updateSlash(line);
}

function slashQuery(line) {
  const at = caretOffsets(line);
  if (!at || at.start <= slash.from) return null;
  const text = Model.runsText(readRuns(line));
  if (text[slash.from] !== '/') return null;
  return { query: text.slice(slash.from + 1, at.start), end: at.start };
}

function updateSlash(line) {
  const found = slashQuery(line);
  if (!found || found.query.length > 24 || /\s\s/.test(found.query)) { closeSlash(); return; }
  const words = found.query.trim().toLowerCase();
  const items = SLASH_ITEMS.filter(item => !words || item.label.toLowerCase().includes(words) || item.words.includes(words));
  if (!items.length) { closeSlash(); return; }
  slash.items = items;
  slash.active = Math.min(slash.active, items.length - 1);
  const menu = slash.node;
  const head = el('div', 'slash-h', 'Add to the page');
  head.setAttribute('aria-hidden', 'true');
  const rows = items.map((item, index) => {
    const row = el('div', 'slash-i');
    row.id = `slash-${item.kind}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(index === slash.active));
    if (index === slash.active) row.classList.add('on');
    row.append(blockIcon(item.kind), el('span', '', item.label));
    row.addEventListener('mousemove', () => { if (slash.active !== index) { slash.active = index; updateSlash(line); } });
    row.addEventListener('click', () => chooseSlash());
    return row;
  });
  menu.replaceChildren(head, ...rows);
  line.setAttribute('aria-activedescendant', rows[slash.active].id);
  const rect = caretRect() || line.getBoundingClientRect();
  const view = document.documentElement;
  const box = menu.getBoundingClientRect();
  const below = rect.bottom + 6 + box.height < view.clientHeight - 8;
  menu.style.left = `${Math.max(8, Math.min(rect.left, view.clientWidth - box.width - 8))}px`;
  menu.style.top = `${below ? rect.bottom + 6 : Math.max(8, rect.top - box.height - 6)}px`;
  rows[slash.active].scrollIntoView({ block: 'nearest' });
}

function slashKey(event, ctx) {
  const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (move) {
    event.preventDefault();
    slash.active = (slash.active + move + slash.items.length) % slash.items.length;
    updateSlash(slash.line);
    return true;
  }
  if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); chooseSlash(ctx); return true; }
  if (event.key === 'Escape') { event.preventDefault(); closeSlash(); return true; }
  return false;
}

function chooseSlash() {
  const item = slash.items[slash.active];
  const { id, line, from, ctx } = slash;
  const found = slashQuery(line);
  closeSlash();
  if (!item || !found) return;
  // "/h1" and "/h3" pick the heading size; plain "/heading" gives the middle one.
  const level = item.kind === 'heading' ? Number(/^h([123])$/i.exec(found.query.trim())?.[1]) || null : null;
  turnInto(ctx, id, item.kind, { cut: { start: from, end: found.end }, extra: level ? { level } : {} });
}

export function closeSlash() {
  if (!slash.open) return;
  slash.node?.remove();
  slash.line?.removeAttribute('aria-controls');
  slash.line?.removeAttribute('aria-activedescendant');
  slash.line?.setAttribute('aria-expanded', 'false');
  Object.assign(slash, { open: false, id: null, node: null, items: [], line: null });
}

// ---- Formatting toolbar ----------------------------------------------------------------

const TOOLS = [
  ['b', 'B', 'Bold', 'B'], ['i', 'I', 'Italic', 'I'], ['u', 'U', 'Underline', 'U'], ['s', 'S', 'Strikethrough', '⇧X'],
  ['code', '</>', 'Code', 'E'], ['hl', 'A', 'Highlight', '⇧H'], ['link', '↗', 'Link', 'K']
];
let toolbar = null;
let toolCtx = null;

export function installToolbar(ctx) {
  toolCtx = ctx;
  document.addEventListener('selectionchange', () => requestAnimationFrame(placeToolbar));
  window.addEventListener('scroll', () => placeToolbar(), { passive: true });
}

function currentSelection() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return null;
  const line = sel.anchorNode?.parentElement?.closest?.('[data-rich]') || (sel.anchorNode?.dataset?.rich ? sel.anchorNode : null);
  if (!line || !line.contains(sel.focusNode)) return null;
  const at = caretOffsets(line);
  return at && at.end > at.start ? { line, id: line.dataset.rich, at } : null;
}

function placeToolbar() {
  if (toolbar?.dataset.mode === 'link') return;
  const found = currentSelection();
  if (!found || slash.open) { toolbar?.remove(); toolbar = null; return; }
  if (!toolbar) {
    toolbar = el('div', 'fmt');
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Format text');
    toolbar.addEventListener('mousedown', event => { if (event.target.tagName !== 'INPUT') event.preventDefault(); });
    document.body.append(toolbar);
  }
  const runs = Model.sliceRuns(readRuns(found.line), found.at.start, found.at.end);
  toolbar.replaceChildren(...TOOLS.map(([mark, glyph, label, key]) => {
    const button = el('button', `fmt-btn fmt-${mark}`, glyph);
    button.type = 'button';
    button.title = `${label} (${isMac ? '⌘' : 'Ctrl+'}${key})`;
    button.setAttribute('aria-label', label);
    const on = mark === 'link' ? runs.every(run => run.href) : runs.every(run => run[mark]);
    button.setAttribute('aria-pressed', String(Boolean(on)));
    button.addEventListener('click', () => {
      const live = currentSelection();
      if (!live) return;
      if (mark === 'link') { linkPrompt(live.line, live.id, live.at, toolCtx); return; }
      if (timers.has(live.id)) saveNow(toolCtx, live.id);
      redrawLine(live.line, Model.toggleMark(readRuns(live.line), live.at.start, live.at.end, mark), live.at.start, live.at.end);
      saveNow(toolCtx, live.id);
    });
    return button;
  }));
  const rect = getSelection().getRangeAt(0).getBoundingClientRect();
  const box = toolbar.getBoundingClientRect();
  const view = document.documentElement;
  toolbar.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - box.width / 2, view.clientWidth - box.width - 8))}px`;
  toolbar.style.top = `${rect.top - box.height - 8 < 8 ? rect.bottom + 8 : rect.top - box.height - 8}px`;
}

function linkPrompt(line, id, at, ctx) {
  placeToolbar();
  if (!toolbar) return;
  toolbar.dataset.mode = 'link';
  const current = Model.sliceRuns(readRuns(line), at.start, at.end).find(run => run.href)?.href || '';
  const input = el('input', 'fmt-link-input');
  input.type = 'url';
  input.placeholder = 'Paste a link, Enter to save';
  input.value = current;
  input.setAttribute('aria-label', 'Link address');
  // The line is looked up again when the box closes: a redraw while it was open replaces it.
  const done = (apply, { refocus = true } = {}) => {
    if (!toolbar) return;
    delete toolbar.dataset.mode;
    toolbar.remove();
    toolbar = null;
    const live = lineOf(id);
    if (!live || !liveBlock(ctx, id)) { ctx.setEditing(false); return; }
    if (apply) {
      const before = readRuns(live);
      const next = Model.setLink(before, at.start, at.end, input.value);
      if (input.value.trim() && next === before) toast('Atlas only links web and email addresses.');
      live.focus();
      if (timers.has(id)) saveNow(ctx, id);
      redrawLine(live, next, at.end);
      saveNow(ctx, id);
    } else if (refocus) setCaret(live, at.start, at.end);
    else ctx.setEditing(false);
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); done(true); }
    if (event.key === 'Escape') { event.preventDefault(); done(false); }
  });
  // Clicking somewhere else closes the box and leaves the caret where the click put it.
  input.addEventListener('blur', () => { if (toolbar?.dataset.mode === 'link') done(false, { refocus: false }); });
  toolbar.replaceChildren(input);
  input.focus();
  // Moving into the box blurred the line, which marks the page idle; it is not while the box is open.
  ctx.setEditing(true);
}

// ---- Divider and image ------------------------------------------------------------------

export function renderDivider(block, ctx) {
  const wrap = el('div', 'rb rb-divider');
  wrap.dataset.blockId = block.id;
  wrap.dataset.kind = 'divider';
  wrap.append(el('hr'), removeButton(block.id, 'Remove divider', ctx));
  return wrap;
}

function removeButton(id, label, ctx) {
  const button = el('button', 'icon-btn rb-remove', '×');
  button.type = 'button';
  button.dataset.fk = `rm:${id}`;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => ctx.deleteBlock(id));
  return button;
}

export function renderImage(block, ctx) {
  const wrap = el('figure', 'rb rb-image');
  wrap.dataset.blockId = block.id;
  wrap.dataset.kind = 'image';
  if (!block.src) {
    const add = el('button', 'image-add', 'Add an image');
    add.type = 'button';
    add.dataset.fk = `img:${block.id}`;
    add.addEventListener('click', () => pickImage(block.id, ctx));
    wrap.append(add, removeButton(block.id, 'Remove image', ctx));
    return wrap;
  }
  const img = el('img');
  showImage(img, block.src);
  img.alt = block.caption || 'Image';
  img.tabIndex = 0;
  img.dataset.fk = `img:${block.id}`;
  const caption = el('figcaption', 'image-cap', block.caption);
  caption.contentEditable = 'plaintext-only';
  caption.dataset.placeholder = 'Add a caption';
  caption.setAttribute('aria-label', 'Image caption');
  caption.addEventListener('focus', () => ctx.setEditing(true));
  caption.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); caption.blur(); } });
  caption.addEventListener('blur', () => {
    ctx.commit(doc => Model.setImage(doc, block.id, { caption: caption.textContent }), { render: false });
    ctx.setEditing(false);
  });
  const tools = el('div', 'image-tools');
  const replace = el('button', 'icon-btn', 'Replace');
  replace.type = 'button';
  replace.addEventListener('click', () => pickImage(block.id, ctx));
  tools.append(replace, removeButton(block.id, 'Remove image', ctx));
  wrap.append(img, caption, tools);
  return wrap;
}

function pickImage(id, ctx) {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const src = await imageFromFile(file);
    if (src) ctx.commit(doc => Model.setImage(doc, id, { src }), { focus: `img:${id}` });
  });
  input.click();
}

// A picture block keeps a reference (pages-images.js); the picture itself is read once and
// remembered here, so redrawing the page does not read it again or flicker.
const shown = new Map();
function showImage(img, src) {
  if (!Images.isImageRef(src)) { img.src = src; return; }
  if (shown.has(src)) { img.src = shown.get(src); return; }
  void Images.readImage(chrome.storage.local, src).then(data => {
    if (data) { shown.set(src, data); img.src = data; } else img.alt = 'This image is no longer saved';
  }).catch(() => {});
}

// Pictures are shrunk to at most 1600 px on the long side as WebP and stored under their own key,
// apart from the page, so typing on a page with pictures never rewrites them. Resolves with the
// reference the image block keeps, or '' when the picture could not be read or kept.
export async function imageFromFile(file) {
  const src = await shrinkImage(file);
  if (!src) return '';
  try {
    const ref = await Images.putImage(chrome.storage.local, src);
    if (ref) shown.set(ref, src);
    return ref;
  } catch {
    toast("Atlas couldn't save that image.");
    return '';
  }
}

async function shrinkImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    for (const [side, quality] of [[1600, 0.85], [1200, 0.7], [800, 0.6]]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const src = canvas.toDataURL('image/webp', quality);
      if (src.length <= Model.LIMITS.image) return src;
    }
    toast('That image is too large to keep on the page.');
  } catch {
    toast("Atlas couldn't read that image.");
  }
  return '';
}

// ---- Caret kept across a redraw ------------------------------------------------------------

export function saveCaret() {
  const line = document.activeElement?.closest?.('[data-rich]');
  if (!line) return null;
  const at = caretOffsets(line);
  return at ? { id: line.dataset.rich, ...at } : null;
}
export function restoreCaret(saved) {
  if (!saved) return;
  const line = lineOf(saved.id);
  if (line) setCaret(line, saved.start, saved.end);
}
export { focusLine };
