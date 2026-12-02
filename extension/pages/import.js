// Settings > Import notes (2026-12-01). Markdown and text files become ordinary Pages through
// the same store path as a new Page; nothing leaves the computer. Folder import walks subfolders,
// skips noise folders, and resolves pictures relative to each note so Obsidian-style exports open
// with their images intact.
import * as Model from './pages-model.js';
import * as Md from './pages-markdown.js';
import * as Store from './pages-store.js';

const $ = id => document.getElementById(id);
const LIMIT = 2 * 1024 * 1024;
const NOTE_EXT = /\.(md|markdown|txt)$/i;
const SKIP_DIRS = new Set(['node_modules', 'atlas trash']);
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const storage = chrome.storage.local;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function status(text, error = false) {
  const el = $('import-status');
  el.textContent = text;
  el.classList.toggle('err', error);
}
function setBusy(busy) {
  $('note-files').disabled = busy;
  $('note-folder').disabled = busy;
}
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fileTitle = name => name.replace(/\.(md|markdown|txt)$/i, '').trim() || 'Untitled';

function renderResults(imported, skipped) {
  $('import-results').hidden = !imported.length && !skipped.length;
  $('imported').innerHTML = imported.map(entry =>
    `<div class="result-row"><a href="${esc(entry.url)}" target="_blank" rel="noopener">${esc(entry.title)}</a>${
      entry.shortened ? `<span class="why short">${esc(entry.shortened)}</span>` : ''}</div>`).join('');
  $('skipped-box').hidden = !skipped.length;
  $('skipped').innerHTML = skipped.map(entry =>
    `<div class="result-row"><span class="why"><b>${esc(entry.name)}</b> — ${esc(entry.reason)}</span></div>`).join('');
}

const count = n => n.toLocaleString('en-US');
// A note too long for one Page is never cut silently (BLD-101): the result row says what was kept.
function shortenedNote(parsed) {
  if (parsed.cut) return `Shortened: kept the first ${count(parsed.cut.line)} of ${count(parsed.cut.lines)} lines (a Page holds up to ${count(Model.LIMITS.blocks)} blocks)`;
  if (parsed.clipped) return `Shortened: part of it was too long to keep whole (a table past ${count(Model.LIMITS.rows)} rows, or a very long line)`;
  return '';
}

async function createNote(text, fallbackTitle) {
  // Front matter (Obsidian properties) is kept on the Page as it was, not read in as text.
  const parsed = Md.fromMarkdown(text, { title: fallbackTitle, frontMatter: true });
  const made = await Store.createPage(chrome.runtime, storage, 'blank', { title: parsed.title });
  const shortened = shortenedNote(parsed);
  const front = parsed.frontMatter ? { frontMatter: parsed.frontMatter } : {};
  if (!parsed.blocks.length && !parsed.frontMatter) return { ...made, shortened };
  const doc = await Store.mutate(storage, made.doc.id, current => ({ ...current, emoji: parsed.emoji, ...front, ...(parsed.blocks.length ? { blocks: parsed.blocks } : {}) }));
  return { ...made, doc: doc || made.doc, shortened };
}

async function importEntries(entries) {
  const imported = [];
  const skipped = [];
  setBusy(true);
  status('Importing…');
  for (const entry of entries) {
    try {
      if (entry.file.size > LIMIT) {
        skipped.push({ name: entry.name, reason: 'over 2 MB' });
        continue;
      }
      let text = await entry.file.text();
      if (entry.resolveImages) text = await resolveImages(text, entry.resolveImages);
      const made = await createNote(text, fileTitle(entry.file.name));
      imported.push({ title: made.doc?.title || fileTitle(entry.file.name), url: made.url, shortened: made.shortened });
    } catch (error) {
      skipped.push({ name: entry.name, reason: error?.message || 'Atlas could not read it' });
    }
  }
  renderResults(imported, skipped);
  const short = imported.filter(entry => entry.shortened).length;
  status(imported.length
    ? `Imported ${plural(imported.length, 'note')}${short ? `; ${short} too long to keep whole, marked below` : ''}${skipped.length ? `; skipped ${skipped.length}` : ''}.`
    : skipped.length ? 'Nothing came in.' : '', !imported.length && skipped.length);
  setBusy(false);
}

$('note-files').addEventListener('change', async () => {
  const files = [...$('note-files').files].map(file => ({ file, name: file.name }));
  $('note-files').value = '';
  if (files.length) await importEntries(files);
});

function joinPath(base, name) { return base ? `${base}/${name}` : name; }
function normalizePath(path) {
  const out = [];
  for (const part of String(path || '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}
function parentPath(path) { return path.split('/').slice(0, -1).join('/'); }

async function collectFolder(dir, base = '', notes = [], files = new Map()) {
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith('.')) continue;
    const lower = name.toLowerCase();
    const path = joinPath(base, name);
    if (handle.kind === 'directory') {
      if (!SKIP_DIRS.has(lower)) await collectFolder(handle, path, notes, files);
      continue;
    }
    files.set(normalizePath(path).toLowerCase(), handle);
    if (NOTE_EXT.test(name)) notes.push({ path, handle });
  }
  return { notes, files };
}

const dataUrl = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
  reader.onerror = () => reject(reader.error || new Error('read failed'));
  reader.readAsDataURL(file);
});

async function resolveImages(text, resolve) {
  const matches = [...String(text).matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)];
  let out = String(text);
  for (const [whole, alt, src] of matches) {
    if (/^(data:|https?:)/i.test(src)) continue;
    const data = await resolve(src).catch(() => '');
    if (data) out = out.replace(whole, `![${alt}](${data})`);
  }
  return out;
}

$('note-folder').addEventListener('click', async () => {
  if (typeof showDirectoryPicker !== 'function') {
    status('This Chrome cannot choose a folder here. Choose files instead.', true);
    return;
  }
  let dir;
  try { dir = await showDirectoryPicker({ mode: 'read' }); } catch { return; }
  try {
    status('Reading the folder…');
    const { notes, files } = await collectFolder(dir);
    const entries = [];
    for (const note of notes) {
      const file = await note.handle.getFile();
      entries.push({
        file,
        name: note.path,
        resolveImages: async src => {
          const clean = normalizePath(src.split(/[?#]/)[0]);
          if (!IMAGE_EXT.test(clean)) return '';
          const path = normalizePath(joinPath(parentPath(note.path), clean)).toLowerCase();
          const handle = files.get(path);
          if (!handle) return '';
          const image = await handle.getFile();
          if (image.size > Model.LIMITS.image) return '';
          return dataUrl(image);
        }
      });
    }
    if (!entries.length) {
      status('That folder has no .md, .markdown or .txt files.', true);
      return;
    }
    await importEntries(entries);
  } catch (error) {
    status(error?.message || 'Atlas could not read that folder.', true);
    setBusy(false);
  }
});
