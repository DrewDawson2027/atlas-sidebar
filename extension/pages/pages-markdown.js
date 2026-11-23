// A Page written out as a Markdown file (BLD-65). This is what Atlas keeps in the folder the
// user picked, and what "Export as Markdown" downloads, so a Page opens in any notes app or text
// editor. Pure: no storage, no DOM. Pictures are written next to the file under images/, and
// the caller says what each picture's file is called (imageName).

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif' };

// Characters that would turn typed text into formatting are escaped, so the file reads back as typed.
const escapeInline = text => text.replace(/[\\`*_[\]~<]/g, '\\$&');
const escapeLine = text => escapeInline(text).replace(/^(\s*)([#>+-]|\d+\.)(?=\s|$)/, '$1\\$2');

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

// A paragraph that starts like a list or a heading is kept a paragraph.
const escapeStart = text => text.replace(/^(\s*)([#>+-]|\d+\.)(?=\s|$)/, '$1\\$2');

function titled(title, body) {
  if (!body.length && !title) return [];
  return title ? [`## ${escapeInline(title)}`, '', ...body] : body;
}

// Neighbouring bullets, or neighbouring to-dos, stay one list instead of a gap between every line.
const LIST_KINDS = new Set(['bullet', 'todo']);

// imageName names a picture's file under images/; imageHref, when given, is the whole address
// instead (the export puts each picture in the file as a data: URL).
export function toMarkdown(doc, { imageName = defaultImageName, imageHref = null } = {}) {
  const out = [`# ${doc.emoji ? `${doc.emoji} ` : ''}${escapeInline(doc.title || 'Untitled')}`];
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
