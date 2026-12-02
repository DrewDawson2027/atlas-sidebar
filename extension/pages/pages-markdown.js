import * as Model from './pages-model.js';

// A Page written out as a Markdown file (BLD-65). This is what Atlas keeps in the folder the
// user picked, and what "Export as Markdown" downloads, so a Page opens in any notes app or text
// editor. Pure: no storage, no DOM. Pictures are written next to the file under images/, and
// the caller says what each picture's file is called (imageName).

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif' };

// Characters that would turn typed text into formatting are escaped, so the file reads back as typed.
const escapeInline = text => text.replace(/[\\`*_[\]~<]/g, '\\$&');
const escapeLine = text => escapeStart(escapeInline(text));

// A run's own text with its marks around it. Spaces at the edges stay outside the markers,
// because "** bold**" is not bold in Markdown.
function runText(run) {
  if (run.code) {
    const ticks = run.text.includes('`') ? '``' : '`';
    return wrapEdges(run.text, text => `${ticks}${text}${ticks}`);
  }
  let out = wrapEdges(escapeInline(run.text), text => {
    let inner = text;
    if (run.s) inner = `~~${inner}~~`;
    if (run.i) inner = `*${inner}*`;
    if (run.b) inner = `**${inner}**`;
    return inner;
  });
  return out;
}

function wrapEdges(text, wrap) {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  return match[2] ? match[1] + wrap(match[2]) + match[3] : text;
}

// encodeURIComponent leaves "(" and ")" alone, and a ")" would end the Markdown link early.
const encodeHrefChar = char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;

function inline(runs) {
  const parts = [];
  for (let index = 0; index < (runs || []).length; index += 1) {
    const run = runs[index];
    if (!run.href) { parts.push(runText(run)); continue; }
    // Neighbouring runs on the same link become one link, with each run's own marks inside it.
    const href = run.href;
    const inside = [];
    while (index < runs.length && runs[index].href === href) { inside.push(runText(runs[index])); index += 1; }
    index -= 1;
    parts.push(`[${inside.join('')}](${href.replace(/[()\s]/g, encodeHrefChar)})`);
  }
  return parts.join('').replace(/\n/g, '  \n');
}

const plainLines = text => String(text || '').split('\n').map(escapeLine);
const cell = value => escapeInline(String(value ?? '')).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function tableLines(block) {
  const columns = (block.columns || []).filter(column => !column.hidden);
  if (!columns.length) return [];
  const shown = (column, value) => {
    if (column.type === 'status') return (column.options || []).find(option => option.id === value)?.name ?? '';
    return value;
  };
  const row = values => `| ${values.join(' | ')} |`;
  return [
    row(columns.map(column => cell(column.name))),
    row(columns.map(() => '---')),
    ...(block.rows || []).map(entry => row(columns.map(column => cell(shown(column, entry.cells?.[column.id])))))
  ];
}

function blockLines(block, imageName, imageHref) {
  switch (block.kind) {
    case 'heading': return [`${'#'.repeat([1, 2, 3].includes(block.level) ? block.level : 2)} ${inline(block.runs)}`];
    case 'para': return [escapeStart(inline(block.runs))];
    case 'bullet': return [`- ${inline(block.runs)}`];
    case 'todo': return [`- [${block.done ? 'x' : ' '}] ${inline(block.runs)}`];
    case 'callout': return [`> ${block.emoji ? `${block.emoji} ` : ''}${inline(block.runs)}`.replace(/  \n/g, '  \n> ')];
    case 'divider': return ['---'];
    case 'image': {
      const name = block.src && !imageHref ? imageName(block.src) : '';
      const href = block.src ? (imageHref ? imageHref(block.src) : name && `images/${encodeURI(name)}`) : '';
      return href ? [`![${escapeInline(block.caption || '')}](${href})`] : [];
    }
    case 'text': return titled(block.title, plainLines(block.text));
    case 'list': return titled(block.title, (block.items || []).map(item => `- [${item.done ? 'x' : ' '}] ${escapeInline(item.text || '')}`));
    case 'table': return titled(block.title, tableLines(block));
    default: return [];
  }
}

// A paragraph that starts like a list, a heading or a divider is kept a paragraph. A number's
// "." or ")" is what gets the backslash: "\1." would read back with the backslash still in it.
function escapeStart(text) {
  return text
    .replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/, (whole, space, mark) => (/\d/.test(mark) ? `${space}${mark.slice(0, -1)}\\${mark.slice(-1)}` : `${space}\\${mark}`))
    .replace(/^(\s*)(-{3,}\s*)$/, '$1\\$2');
}

function titled(title, body) {
  if (!body.length && !title) return [];
  return title ? [`## ${escapeInline(title)}`, '', ...body] : body;
}

// One block's own Markdown lines joined, as toMarkdown writes them. The notes folder compares
// these block by block to tell an outside edit's changed blocks from untouched ones.
export function blockMarkdown(block, { imageName = defaultImageName } = {}) {
  return blockLines(block, imageName, null).join('\n');
}

// Neighbouring bullets, or neighbouring to-dos, stay one list instead of a gap between every line.
const LIST_KINDS = new Set(['bullet', 'todo']);

// imageName names a picture's file under images/; imageHref, when given, is the whole address
// instead (the export puts each picture in the file as a data: URL).
export function toMarkdown(doc, { imageName = defaultImageName, imageHref = null } = {}) {
  // Front matter the note came with goes back on top exactly as it was (BLD-108). Only whole
  // front matter is ever written, so this cannot write half of one.
  const front = typeof doc.frontMatter === 'string' && Model.frontMatterLength(doc.frontMatter) === doc.frontMatter.length ? doc.frontMatter : '';
  const out = [`${front}# ${doc.emoji ? `${doc.emoji} ` : ''}${escapeInline(doc.title || 'Untitled')}`];
  let previous = null;
  for (const block of doc.blocks || []) {
    const lines = blockLines(block, imageName, imageHref);
    if (!lines.length) continue;
    const joined = previous && LIST_KINDS.has(block.kind) && previous.kind === block.kind;
    out.push(...(joined ? lines : ['', ...lines]));
    previous = block;
  }
  return `${out.join('\n')}\n`;
}

// The file name for a picture when the caller gives none: its stored hash, or "image".
export function defaultImageName(src) {
  if (/^atlas-img:[0-9a-f]{32}$/.test(src)) return `${src.slice(10)}.png`;
  return src.startsWith('data:image/') ? `image.${extensionFor(src)}` : '';
}

export function extensionFor(dataUrl) {
  const type = /^data:([^;,]+)/.exec(String(dataUrl || ''))?.[1]?.toLowerCase();
  return TYPES[type] || 'png';
}

// A file name every system accepts, from the page title. taken holds names already used in the
// folder, in lower case; a clash gets the first characters of the page id.
export function fileNameFor(doc, { taken = new Set() } = {}) {
  let base = String(doc.title || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 80)
    .trim() || 'Untitled';
  if (RESERVED.test(base)) base = `${base} page`;
  const name = `${base}.md`;
  if (!taken.has(name.toLowerCase())) return name;
  return `${base} (${String(doc.id || '').slice(0, 6)}).md`;
}

// ---- Markdown back into a Page -------------------------------------------------------------

const MARK_DELIMITERS = [
  ['**', 'b'], ['__', 'b'], ['~~', 's'], ['*', 'i'], ['_', 'i']
];
const ESCAPABLE = /[\\`*_[\]{}()#+\-.!~<>|]/;
// A backslash before punctuation is the writer's escape, not part of the text.
const unescapeText = text => String(text || '').replace(/\\([\\`*_[\]{}()#+\-.!~<>|])/g, '$1');
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

// Where a bold or italic span opened at `at` ends, or -1. As in CommonMark the opener is not
// followed by a space and the closer not preceded by one, and here neither may touch a letter or
// digit outside the span, so snake_case names and 2*3*4 stay plain text.
function emphasisClose(source, at, delimiter) {
  const first = source[at + delimiter.length] || '';
  if (!first || SPACE.test(first) || WORD.test(source[at - 1] || '')) return -1;
  for (let close = source.indexOf(delimiter, at + delimiter.length); close > at + delimiter.length; close = source.indexOf(delimiter, close + 1)) {
    const last = source[close - 1];
    if (last === '\\' || SPACE.test(last)) continue;
    // A single "*" right before or after another one belongs to a "**" span inside.
    if (delimiter.length === 1 && (source[close + 1] === delimiter || last === delimiter)) continue;
    // "***both***": the bold closer is the last two, so the italic one inside it closes first.
    if (delimiter.length === 2) while (source[close + 2] === delimiter[0]) close += 1;
    if (WORD.test(source[close + delimiter.length] || '')) continue;
    return close;
  }
  return -1;
}

function pushRun(out, text, marks = {}) {
  if (!text) return;
  out.push({ text, ...marks });
}

function decodeHref(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// Small recursive inline reader: enough Markdown for what editors and AI answers actually copy,
// and deliberately lossless for plain text it does not understand.
export function inlineMarkdown(text, marks = {}, depth = 0) {
  const source = String(text || '');
  if (!source) return [];
  if (depth > 8) return [{ text: source.replace(/\\(?=[\\`*_[\]{}()#+\-.!~<>|])/g, ''), ...marks }];
  const out = [];
  let plain = '';
  let at = 0;
  const flush = () => { pushRun(out, plain, marks); plain = ''; };
  while (at < source.length) {
    const rest = source.slice(at);
    if (rest[0] === '\\' && rest.length > 1 && ESCAPABLE.test(rest[1])) {
      plain += rest[1];
      at += 2;
      continue;
    }
    if (rest[0] === '`') {
      const ticks = rest.startsWith('``') ? '``' : '`';
      const close = source.indexOf(ticks, at + ticks.length);
      if (close > at + ticks.length) {
        flush();
        pushRun(out, source.slice(at + ticks.length, close), { ...marks, code: true });
        at = close + ticks.length;
        continue;
      }
    }
    if (rest[0] === '[') {
      const labelEnd = source.indexOf(']', at + 1);
      if (labelEnd > at && source[labelEnd + 1] === '(') {
        const hrefEnd = source.indexOf(')', labelEnd + 2);
        if (hrefEnd > labelEnd + 2) {
          flush();
          const label = source.slice(at + 1, labelEnd);
          const href = decodeHref(source.slice(labelEnd + 2, hrefEnd));
          // Links are real link runs. normalizeRuns drops an unsafe scheme but keeps the text.
          out.push(...inlineMarkdown(label || href, { ...marks, href }, depth + 1));
          at = hrefEnd + 1;
          continue;
        }
      }
    }
    const auto = /^<((?:https?:|mailto:)[^>\s]+)>/.exec(rest);
    if (auto) {
      flush();
      pushRun(out, auto[1], { ...marks, href: decodeHref(auto[1]) });
      at += auto[0].length;
      continue;
    }
    let matched = false;
    for (const [delimiter, mark] of MARK_DELIMITERS) {
      if (!rest.startsWith(delimiter)) continue;
      const close = mark === 's' ? source.indexOf(delimiter, at + delimiter.length) : emphasisClose(source, at, delimiter);
      if (close <= at + delimiter.length) continue;
      flush();
      out.push(...inlineMarkdown(source.slice(at + delimiter.length, close), { ...marks, [mark]: true }, depth + 1));
      at = close + delimiter.length;
      matched = true;
      break;
    }
    if (matched) continue;
    plain += rest[0];
    at += 1;
  }
  flush();
  return Model.normalizeRuns(out);
}

const blank = line => /^\s*$/.test(line);
const headingLine = line => /^(#{1,6})\s+(.+?)\s*$/.exec(line);
const todoLine = line => /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
const bulletLine = line => /^\s*(?:[-*+]\s+|(\d+)[.)]\s+)(.*)$/.exec(line);
const quoteLine = line => /^\s*>\s?(.*)$/.exec(line);
const dividerLine = line => /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
const fenceLine = line => /^\s*(```|~~~)/.exec(line);
const tableStart = (lines, at) => {
  if (!lines[at]?.includes('|') || !lines[at + 1]) return false;
  const cells = splitTableRow(lines[at + 1]);
  return cells.length > 0 && cells.every(cell => /^\s*:?-{3,}:?\s*$/.test(cell));
};

function splitTableRow(line) {
  let text = String(line || '').trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  const cells = [];
  let cell = '';
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\' && text[at + 1] === '|') { cell += '|'; at += 1; continue; }
    if (text[at] === '|') { cells.push(cell.trim()); cell = ''; continue; }
    cell += text[at];
  }
  cells.push(cell.trim());
  return cells;
}

const imageLine = line => {
  const match = /^!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)\s*$/.exec(String(line || '').trim());
  return match ? { alt: match[1], src: decodeHref(match[2]) } : null;
};
const EMOJI_START = /^(\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?)*)\s+/u;
function splitEmoji(text) {
  const match = EMOJI_START.exec(String(text || ''));
  return match ? { emoji: match[1], text: text.slice(match[0].length) } : { emoji: '', text };
}

// The two spaces that mark a Markdown line break are the break, not text: kept, they would grow
// by two more on every save and read of the same file.
function rich(kind, text, extra = {}) {
  return { id: Model.makeId('block'), kind, ...extra, runs: inlineMarkdown(String(text || '').replace(/[ \t]+\n/g, '\n')) };
}

// Cells are plain text: the writer's escapes come off here, or they would double on every save.
function tableBlock(lines) {
  const header = splitTableRow(lines[0]).slice(0, Model.LIMITS.columns).map(unescapeText);
  if (!header.length) return null;
  const columns = header.map((name, index) => ({ id: `c${index + 1}`, name: name || `Column ${index + 1}`, type: 'text' }));
  const rows = [];
  for (const line of lines.slice(2)) {
    if (rows.length >= Model.LIMITS.rows) break;
    const values = splitTableRow(line);
    const cells = {};
    columns.forEach((column, index) => {
      const value = unescapeText(values[index] || '');
      if (value) cells[column.id] = value.slice(0, Model.LIMITS.cell);
    });
    rows.push({ id: Model.makeId('row'), cells });
  }
  const view = Model.makeId('view');
  return { id: Model.makeId('block'), kind: 'table', title: '', collapsed: false, columns, rows, views: [{ id: view, name: 'All' }], view };
}

function looksSpecial(lines, at) {
  const line = lines[at];
  return blank(line) || headingLine(line) || todoLine(line) || bulletLine(line) || quoteLine(line) || dividerLine(line) || fenceLine(line) || tableStart(lines, at) || imageLine(line);
}

// A paragraph longer than one line may hold is split at line ends (or, for one very long line,
// at the limit) so none of it is cut.
export function paragraphChunks(paragraph) {
  const max = Model.LIMITS.note;
  const chunks = [];
  let current = [];
  let size = 0;
  for (let line of paragraph) {
    while (line.length > max) { if (current.length) { chunks.push(current.join('\n')); current = []; size = 0; } chunks.push(line.slice(0, max)); line = line.slice(max); }
    if (current.length && size + 1 + line.length > max) { chunks.push(current.join('\n')); current = []; size = 0; }
    size += (current.length ? 1 : 0) + line.length;
    current.push(line);
  }
  if (current.length) chunks.push(current.join('\n'));
  return chunks;
}

// The front matter a whole file starts with, with "\n" line ends, or '' (BLD-108). One too big for
// a Page counts as none, so it reads as text, as before, rather than being cut.
export function frontMatterOf(text) {
  const normalized = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const length = Model.frontMatterLength(normalized);
  return length && length <= Model.LIMITS.frontMatter ? normalized.slice(0, length) : '';
}

// Reads the lines into blocks, at most Model.LIMITS.blocks of them. When the page fills up
// before the text ends, cut says where: { line, lines } (0-based line where reading stopped, and
// how many lines the text has), so the caller can say how much was kept rather than cut silently
// (BLD-101). starts[i] is the line blocks[i] came from.
function parseBlocks(source, { firstHeadingIsTitle = true, withFrontMatter = false } = {}) {
  // A byte order mark is how the file is stored, not text: kept, it would hide the title line.
  const normalized = String(source || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  const starts = [];
  let title = '';
  let emoji = '';
  let at = 0;
  let cutAt = -1;
  let clipped = false;
  const push = (block, line) => {
    if (blocks.length >= Model.LIMITS.blocks) { if (cutAt < 0) cutAt = line; return; }
    blocks.push(block);
    starts.push(line);
  };
  // A whole file's front matter (BLD-108) is kept apart, as it is, and the title is the line after it.
  const frontMatter = withFrontMatter && firstHeadingIsTitle ? frontMatterOf(normalized) : '';
  if (frontMatter) at = frontMatter.split('\n').length - 1;
  if (firstHeadingIsTitle) {
    const first = headingLine(lines[at] || '');
    if (first && first[1] === '#') {
      const split = splitEmoji(first[2]);
      emoji = split.emoji;
      title = split.text;
      at += 1;
    }
  }
  while (at < lines.length && cutAt < 0) {
    const start = at;
    const line = lines[at];
    if (blank(line)) { at += 1; continue; }
    const fence = fenceLine(line);
    if (fence) {
      const marker = fence[1];
      at += 1;
      while (at < lines.length && !lines[at].trimStart().startsWith(marker)) {
        push({ id: Model.makeId('block'), kind: 'para', runs: [{ text: lines[at], code: true }] }, at);
        at += 1;
      }
      at += 1;
      continue;
    }
    if (tableStart(lines, at)) {
      const tableLines = [lines[at], lines[at + 1]];
      at += 2;
      while (at < lines.length && lines[at].includes('|') && !blank(lines[at])) { tableLines.push(lines[at]); at += 1; }
      const table = tableBlock(tableLines);
      if (table && table.rows.length < tableLines.length - 2) clipped = true;
      if (table) push(table, start);
      continue;
    }
    const image = imageLine(line);
    if (image) {
      if (/^data:image\//i.test(image.src)) push({ id: Model.makeId('block'), kind: 'image', src: image.src, caption: image.alt }, start);
      else if (image.alt.trim()) push(rich('para', image.alt), start);
      at += 1;
      continue;
    }
    const heading = headingLine(line);
    if (heading) {
      push(rich('heading', heading[2], { level: Math.min(3, heading[1].length) }), start);
      at += 1;
      continue;
    }
    const todo = todoLine(line);
    if (todo) {
      push(rich('todo', todo[2], { done: todo[1].toLowerCase() === 'x' }), start);
      at += 1;
      continue;
    }
    const bullet = bulletLine(line);
    if (bullet) {
      push(rich('bullet', bullet[2]), start);
      at += 1;
      continue;
    }
    const quote = quoteLine(line);
    if (quote) {
      const parts = [];
      while (at < lines.length) {
        const more = quoteLine(lines[at]);
        if (!more) break;
        parts.push(more[1]);
        at += 1;
      }
      const split = splitEmoji(parts.join('\n'));
      push(rich('callout', split.text, { emoji: split.emoji || '💡' }), start);
      continue;
    }
    if (dividerLine(line)) {
      push({ id: Model.makeId('block'), kind: 'divider' }, start);
      at += 1;
      continue;
    }
    const paragraph = [line];
    at += 1;
    while (at < lines.length && !looksSpecial(lines, at)) { paragraph.push(lines[at]); at += 1; }
    let from = start;
    for (const chunk of paragraphChunks(paragraph)) {
      push(rich('para', chunk), from);
      from += chunk.split('\n').length;
    }
  }
  let total = lines.length;
  while (total > 0 && blank(lines[total - 1])) total -= 1;
  return { title, emoji, frontMatter, blocks, starts, clipped, cut: cutAt < 0 ? null : { line: cutAt, lines: total } };
}

// Reads Markdown back into schema-2 rich blocks. The first "# " line is the Page title; callers
// that paste into the middle of a Page pass keepFirstHeading so it stays a heading block. Odd or
// oversized input is clamped by the model normalizer rather than throwing. frontMatter: true (the
// notes folder, which writes the file back) keeps a whole file's front matter apart as
// frontMatter, '' when there is none; other callers read it as text, as they always did.
export function fromMarkdown(text, { title = 'Untitled', keepFirstHeading = false, frontMatter = false } = {}) {
  const parsed = parseBlocks(text, { firstHeadingIsTitle: !keepFirstHeading, withFrontMatter: frontMatter });
  const doc = Model.normalizeDoc({
    schema: 2,
    id: Model.makeId('page'),
    rev: 0,
    title: parsed.title || title || 'Untitled',
    emoji: parsed.emoji,
    blocks: parsed.blocks,
    frontMatter: parsed.frontMatter
  });
  const blocks = doc?.blocks || [];
  // cut: the page filled up and reading stopped at a line. clipped: something inside a block
  // was shortened (a table past its row limit, an over-long heading). Either way the caller says
  // so (BLD-101). starts lines up with blocks only when the model kept every block.
  const textOf = list => list.reduce((sum, block) => sum + (Array.isArray(block.runs) ? Model.runsText(block.runs).length : 0), 0);
  const clipped = parsed.clipped || blocks.length < parsed.blocks.length || textOf(blocks) < textOf(parsed.blocks);
  return {
    title: doc?.title || 'Untitled', emoji: doc?.emoji || '', frontMatter: doc?.frontMatter || '', blocks,
    starts: blocks.length === parsed.blocks.length ? parsed.starts : null,
    cut: parsed.cut, clipped
  };
}

// Paste detection shared by page-rich: one marker line is enough, but a single unmarked line is
// still ordinary text and keeps the old inline paste path.
export function looksLikeMarkdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  return lines.length > 1 && lines.some((line, index) =>
    headingLine(line) || todoLine(line) || bulletLine(line) || quoteLine(line) || dividerLine(line) || fenceLine(line) || tableStart(lines, index)
  );
}
