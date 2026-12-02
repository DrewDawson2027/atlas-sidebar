// Pages kept as Markdown files in a folder on the user's computer (BLD-65). The user picks the
// folder once (showDirectoryPicker); Atlas remembers it in IndexedDB and, after each saved
// change, rewrites that Page's .md file there, with its pictures in an images/ folder beside it.
//
// Chrome keeps the folder's write access only for the session unless the user chose "Allow on
// every visit". After a restart a remembered folder answers "prompt": nothing is written until
// the user clicks Reconnect once (requestPermission needs a click), and Chrome then offers to
// remember the choice for good. The pages themselves always stay in Atlas storage; the folder
// is a copy, so losing access never loses a note.
//
// The folder is also read back, so notes other apps drop there become Pages. Rules that keep the
// user's own files safe (BLD-95..98):
// - A file is written only after its Page was edited in Atlas, and only while the file still
//   holds exactly what Atlas last saw (a content hash). Opening or reading a Page writes nothing.
// - A file Atlas did not create is never renamed, moved or deleted; it keeps its name even when
//   the Page's title changes. It is rewritten after an Atlas edit only if Atlas can carry it
//   whole (carriesWhole), with its front matter, line ends and byte order mark as they were
//   (BLD-108); otherwise (nested lists and the like) it is left as it is for good and the Page
//   gets a file of its own. Outside edits to a file let go of that way stay in that file only.
// - A file changed outside Atlas is never overwritten. If its Page has not changed, the edit is
//   merged into the Page block by block (pages-folder-merge.js); otherwise, or when merging would
//   lose what Markdown cannot carry, the file becomes a "(from folder)" Page that owns it from then
//   on, and the original Page keeps its content and gets a file of its own on its next edit.
// - The same bytes with a new timestamp change nothing.
// - Every record belongs to one folder: picking another folder or stopping clears them.

import * as Images from './pages-images.js';
import * as Merge from './pages-folder-merge.js';
import * as Model from './pages-model.js';
import * as Md from './pages-markdown.js';
import * as Store from './pages-store.js';

// Which file each Page is kept in: { pageId: name }.
export const FILES_KEY = 'atlas.pageFiles';
// What Atlas last saw in each mapped file: { pageId: { hash, lastModified, size, rev, time, own } }.
// hash is the SHA-256 of the file's text; rev and time are the Page's revision and updatedAt
// when Page and file last agreed, so a Page edit since then is told apart from an outside edit;
// own is false for a file Atlas did not create (a note dropped into the folder), which Atlas
// never renames or moves. rail marks an import whose Pages row is still to be added.
export const SEEN_KEY = 'atlas.pageFilesSeen';
// Files of Pages deleted in Atlas that were not Atlas's to move: { lowercaseName: { hash, ... } }.
// They stay in the folder and are not read back in while unchanged.
export const IGNORED_KEY = 'atlas.pageFilesIgnored';
// Which folder the records above belong to (a token also kept with the folder handle).
export const FOLDER_KEY = 'atlas.pageFilesFolder';
export const SCAN_KEY = 'atlas.pageFilesScan';
export const SCAN_MS = 30 * 1000;
const FROM_FOLDER = ' (from folder)';
const DB = 'atlas-pages-folder';
const STORE = 'handles';
const KEY = 'folder';
const TOKEN = 'folderToken';
const MODE = { mode: 'readwrite' };

function request(make) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, 'readwrite');
      const req = make(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req?.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

const sameEntry = async (a, b) => {
  try { return Boolean(a && b) && await a.isSameEntry(b); } catch { return false; }
};
const folderToken = () => request(store => store.get(TOKEN));

// Remembers the folder. Another folder than the one remembered gets a new token, which retires
// every file record of the old one (see folderCurrent).
export async function rememberFolder(handle) {
  const old = await savedFolder().catch(() => null);
  const same = await sameEntry(old, handle);
  const token = Model.makeId('folder');
  await request(store => { if (!same) store.put(token, TOKEN); return store.put(handle, KEY); });
}
export const savedFolder = async () => (await request(store => store.get(KEY))) || null;

// Stops using the folder. Its files stay; Atlas forgets which Page was which file.
export function forgetFolder(storage = globalThis.chrome?.storage?.local) {
  return folderTurn(async () => {
    await request(store => { store.delete(TOKEN); return store.delete(KEY); });
    if (storage) await clearRecords(storage, '');
  });
}

async function clearRecords(storage, token) {
  await storage.remove([FILES_KEY, SEEN_KEY, GONE_KEY, IGNORED_KEY]);
  if (token) await storage.set({ [FOLDER_KEY]: token });
  else await storage.remove(FOLDER_KEY);
}

// True when dir is the folder Atlas keeps Pages in, with the records cleared first if they were
// made for another folder. A write or scan still holding a folder the user has since changed or
// stopped does nothing. Outside a browser (the Node tests) there is no remembered folder to check.
async function folderCurrent(dir, storage) {
  if (!globalThis.indexedDB) return true;
  const handle = await savedFolder().catch(() => null);
  if (!(await sameEntry(handle, dir))) return false;
  const token = (await folderToken().catch(() => '')) || '';
  const have = (await storage.get(FOLDER_KEY))[FOLDER_KEY] || '';
  if (have !== token) await clearRecords(storage, token);
  return true;
}

// 'granted', 'prompt' (ask again with a click) or 'denied'.
export async function permission(handle) {
  try { return await handle.queryPermission(MODE); } catch { return 'denied'; }
}

// Asks for write access again; must run inside a click.
export async function reconnect(handle) {
  try { return (await handle.requestPermission(MODE)) === 'granted'; } catch { return false; }
}

// Opens the folder picker; must run inside a click. Resolves with the folder, or null if the
// user closed the picker. A different folder starts with no file records (BLD-96), so nothing
// of the old folder's names can overwrite or replace a file in the new one.
export async function pickFolder(win = globalThis, storage = globalThis.chrome?.storage?.local) {
  try {
    const handle = await win.showDirectoryPicker({ ...MODE, id: 'atlas-pages', startIn: 'documents' });
    await folderTurn(async () => {
      await rememberFolder(handle);
      if (storage) await folderCurrent(handle, storage);
    });
    return handle;
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    throw error;
  }
}

async function writeFile(dir, name, data) {
  const file = await dir.getFileHandle(name, { create: true });
  const out = await file.createWritable();
  try { await out.write(data); await out.close(); } catch (error) { await out.abort().catch(() => {}); throw error; }
}

async function exists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch { return false; }
}

async function digest(text) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// A file's text as stored, byte order mark included (File.text() drops it), so the hash tells a
// file with one from the same file without, and a rewrite can keep it (BLD-108). Bytes that are
// not UTF-8 read as U+FFFD, which carriesWhole refuses.
const fileText = async file => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await file.arrayBuffer());

// A top-level file's text, hash and stat, or null when there is no such file. Any other error
// (access lost, the file busy) is thrown, so nothing is written on a guess.
async function readEntry(dir, name) {
  let file;
  try {
    file = await (await dir.getFileHandle(name)).getFile();
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return null;
    throw error;
  }
  const text = await fileText(file);
  return { text, hash: await digest(text), stat: { lastModified: file.lastModified || 0, size: file.size || 0 } };
}

// The picture's bytes from its data: URL. fetch() would be simpler, but the extension's own
// security policy (connect-src 'none') blocks it, data: URLs included.
export function dataUrlBlob(src) {
  const match = /^data:([^;,]*)((?:;[^;,]*)*?),(.*)$/s.exec(String(src));
  if (!match) return new Blob([]);
  const [, type, params, body] = match;
  if (!/;base64/i.test(params)) return new Blob([decodeURIComponent(body)], { type });
  const binary = atob(body.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type });
}

// Each picture of the page as { name, src }: its file name under images/ and its data: URL.
async function pictureFiles(storage, doc) {
  const pictures = new Map();
  for (const block of doc.blocks || []) {
    if (block.kind !== 'image' || !block.src || pictures.has(block.src)) continue;
    const src = await Images.readImage(storage, block.src);
    if (!src) continue;
    const stem = Images.isImageRef(block.src) ? block.src.slice(Images.REF_PREFIX.length) : (await Images.refFor(src)).slice(Images.REF_PREFIX.length);
    pictures.set(block.src, { name: `${stem}.${Md.extensionFor(src)}`, src });
  }
  return pictures;
}

// The Markdown for a page plus its pictures as { name, src } (data: URLs), read from storage.
export async function renderPage(storage, doc) {
  const pictures = await pictureFiles(storage, doc);
  const markdown = Md.toMarkdown(doc, { imageName: src => pictures.get(src)?.name || '' });
  return { markdown, pictures: [...pictures.values()] };
}

// One writer at a time across tabs, so two tabs never interleave the name map.
function folderTurn(task) {
  if (globalThis.navigator?.locks) return navigator.locks.request('atlas-pages-folder', task);
  return task();
}

const runtimeOf = runtime => runtime || globalThis.chrome?.runtime || { id: 'atlas-pages' };
const sameName = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

async function records(storage) {
  const got = await storage.get([FILES_KEY, SEEN_KEY]);
  return { files: { ...(got[FILES_KEY] || {}) }, seen: { ...(got[SEEN_KEY] || {}) } };
}
async function saveRecord(storage, pageId, name, record) {
  const { files, seen } = await records(storage);
  files[pageId] = name;
  seen[pageId] = record;
  await storage.set({ [FILES_KEY]: files, [SEEN_KEY]: seen });
}

// What a Page reads as in Markdown, pictures aside: a file and a Page with the same twin key say
// the same thing, whoever wrote the file.
const twinKey = doc => digest(Md.toMarkdown(doc, { imageName: () => 'image' }));
async function fileTwinKey(dir, name, text) {
  const resolved = await resolveFolderImages(dir, text);
  return twinKey(parseFile(resolved.text, name));
}
// A file of the notes folder read as a Page, its front matter kept apart (BLD-108).
const parseFile = (text, name) => Md.fromMarkdown(text, { title: fallbackTitle(name), frontMatter: true });

// A name for a new file of this page that no other page uses and no file in the folder has, or
// { twin } when a file under one of those names already says what the Page says.
async function freeName(dir, doc, taken, before, { twins = true } = {}) {
  const first = Md.fileNameFor(doc, { taken });
  const withId = Md.fileNameFor(doc, { taken: new Set([...taken, first.toLowerCase()]) });
  const stem = withId.replace(/\.md$/i, '');
  let key = null;
  for (let count = 0; ; count += 1) {
    const name = count === 0 ? first : count === 1 ? withId : `${stem} ${count}.md`;
    if (count === 1 && withId === first) continue;
    if (sameName(before, name)) return { name };
    if (taken.has(name.toLowerCase())) continue;
    const entry = await readEntry(dir, name);
    if (!entry) return { name };
    if (!before && twins) {
      key ||= await twinKey(doc);
      if ((await fileTwinKey(dir, name, entry.text)) === key) return { name, twin: entry };
    }
  }
}

// Files in the folder that say exactly what a Page without a file says become that Page's file,
// so a folder picked again does not get, or bring back, a second copy of every note.
async function unmappedTwins(storage, files) {
  const all = await storage.get(null);
  const pages = new Map();
  for (const key of Object.keys(all)) {
    if (!key.startsWith(Store.KEY_PREFIX)) continue;
    const doc = Model.normalizeDoc(all[key]);
    if (doc && !files[doc.id]) pages.set(await twinKey(doc), doc);
  }
  return pages;
}
async function adoptTwins(dir, storage) {
  const { files } = await records(storage);
  const pages = await unmappedTwins(storage, files);
  if (!pages.size) return pages;
  const mapped = new Set(Object.values(files).map(name => name.toLowerCase()));
  for await (const [name, handle] of topLevel(dir)) {
    if (!pages.size) break;
    if (handle.kind !== 'file' || !/\.md$/i.test(name) || name.startsWith('.') || mapped.has(name.toLowerCase())) continue;
    const entry = await readEntry(dir, name).catch(() => null);
    if (!entry || entry.stat.size > 2 * 1024 * 1024) continue;
    const key = await fileTwinKey(dir, name, entry.text);
    const doc = pages.get(key);
    if (!doc) continue;
    pages.delete(key);
    await saveRecord(storage, doc.id, name, { ...entry.stat, hash: entry.hash, ...inStep(doc), own: false });
  }
  return pages;
}

// Whether Atlas can write a user's own file back without losing anything: the text reads into a
// Page and writes out again as the same text, the final newline aside. Front matter is carried
// (BLD-108); HTML, wikilinks, nested lists, a code fence's language and the like fail this.
// Line ends and a byte order mark are written back as the file has them (styled, below), so they
// must be one kind throughout: mixed or old-Mac line ends fail, as does text that is not UTF-8.
const sameText = text => `${String(text).replace(/\r\n?/g, '\n').replace(/\n+$/, '')}\n`;
const MIXED_ENDS = text => /\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?:^|[^\r])\n/.test(text));
export function carriesWhole(text, name = '') {
  const body = String(text).replace(/^\uFEFF/, '');
  if (MIXED_ENDS(body) || body.includes('\uFFFD')) return false;
  return sameText(Md.toMarkdown(parseFile(body, name))) === sameText(body);
}

// The Markdown as the file it replaces stores text: its byte order mark and CRLF line ends kept.
// Taken from the file at the moment it is rewritten (it still holds what Atlas last saw), so
// nothing is remembered that could go stale; a new file is plain UTF-8 with "\n" (BLD-108).
function styled(markdown, fileText) {
  if (typeof fileText !== 'string') return markdown;
  const ends = fileText.includes('\r\n') ? markdown.replace(/\n/g, '\r\n') : markdown;
  return fileText.startsWith('\uFEFF') ? `\uFEFF${ends}` : ends;
}

// The Page lets go of a user's file it cannot write losslessly, in one storage write: the file is
// no longer its file, and scans leave it alone while it stays as it is.
async function detachFile(storage, pageId, name, entry) {
  const { files, seen } = await records(storage);
  delete files[pageId];
  delete seen[pageId];
  const ignored = (await storage.get(IGNORED_KEY))[IGNORED_KEY] || {};
  await storage.set({ [FILES_KEY]: files, [SEEN_KEY]: seen, [IGNORED_KEY]: { ...ignored, [name.toLowerCase()]: { hash: entry.hash, ...entry.stat, from: pageId } } });
}

// Where a Page stood when it and its file last agreed: its revision, which every saved change
// moves, and its edit time (what records made before revisions were kept compare).
const inStep = doc => ({ time: doc.updatedAt || Date.now(), ...(Number.isInteger(doc.rev) ? { rev: doc.rev } : {}) });
// Whether the Page changed since then. A page that carries no edit time is always written.
function changedSince(doc, record) {
  if (!record || !doc.updatedAt) return true;
  if (Number.isInteger(record.rev) && Number.isInteger(doc.rev)) return doc.rev !== record.rev;
  return doc.updatedAt > (record.time || 0);
}

// Writes one Page into the folder and resolves with its file name (null when dir is no longer
// the notes folder). The name follows the title; another Page already using that name keeps it
// and this one gets a short id suffix.
export function writePage(dir, storage, doc, { runtime } = {}) {
  return folderTurn(() => writePageNow(dir, storage, doc, runtimeOf(runtime)));
}

async function writePageNow(dir, storage, given, runtime) {
  if (!(await folderCurrent(dir, storage))) return null;
  const doc = (await Store.read(storage, given.id)) || given;
  let { files, seen } = await records(storage);
  let before = files[doc.id] || null;
  let record = before ? seen[doc.id] || null : null;
  // Opening, reading or re-saving a Page unchanged since its file was last in step writes nothing.
  if (before && record && !changedSince(doc, record)) return before;

  let current = before ? await readEntry(dir, before) : null;
  if (record && !record.hash) {
    // A record from 0.4.1 (no hash, no owner): its size and time say whether the file changed
    // since Atlas wrote it, and 0.4.1 could not tell Atlas's own files from imported ones, so
    // every such file is treated as the user's (kept by name, rewritten only when carried whole).
    if (current && !sameStat(record, current.stat)) record = { ...record, hash: '', outside: true };
    record = { ...record, own: false };
  }
  if (current && record && (record.outside || (record.hash && current.hash !== record.hash))) {
    // A write whose record was cut off (the tab closed in between) left the file saying exactly
    // what this Page says: it is in step, not changed outside.
    const mine = styled((await renderPage(storage, doc)).markdown, current.text);
    if (mine === current.text && (await digest(mine)) === current.hash) {
      const { outside, ...kept } = record;
      await saveRecord(storage, doc.id, before, { ...kept, ...current.stat, hash: current.hash, ...inStep(doc), own: record.own !== false });
      return before;
    }
    // BLD-97: the file changed outside Atlas since Atlas last saw it, and the Page changed too.
    // The file is not overwritten: it becomes its own "(from folder)" Page, and this Page gets
    // a new file of its own below.
    await importCopy(dir, storage, runtime, { name: before, entry: current, from: doc.id });
    ({ files, seen } = await records(storage));
    before = null;
    record = null;
    current = null;
  }
  let detached = null;
  if (current && record && record.own === false) {
    // The user's own file is rewritten only when Atlas can carry it whole. Decided once, from the
    // text Atlas last saw (the file still holds it here), and kept on the record.
    if (typeof record.lossless !== 'boolean') {
      record = { ...record, lossless: carriesWhole(current.text, before) };
      await saveRecord(storage, doc.id, before, record);
    }
    // The Page must also hold the file's front matter as its own: a Page 0.4.1 read from such a
    // file holds it as body text instead, and written back it would turn the properties into
    // Page text (BLD-108). Checked on every write, as merges can change either side.
    if (!record.lossless || (doc.frontMatter || '') !== Md.frontMatterOf(current.text)) {
      // A nested list or anything else Atlas would drop: the file is left as it is for good, and
      // this Page gets a file of its own from now on.
      await detachFile(storage, doc.id, before, current);
      ({ files, seen } = await records(storage));
      detached = before;
      before = null;
      record = null;
      current = null;
    }
  }
  // A file Atlas did not create keeps its name; one that is gone from the folder is written anew.
  const own = !current || !record || record.own !== false;
  const taken = new Set(Object.entries(files).filter(([id]) => id !== doc.id).map(([, name]) => name.toLowerCase()));
  if (detached) taken.add(detached.toLowerCase());
  const rendered = await renderPage(storage, doc);
  const { pictures } = rendered;
  // A file rewritten in place (or an Atlas file moved on a rename) keeps its line ends and byte
  // order mark; a new file is plain.
  const markdown = styled(rendered.markdown, current?.text);
  const hash = await digest(markdown);
  const stamp = inStep(doc);

  const free = before && !own ? { name: before } : await freeName(dir, doc, taken, before, { twins: !detached });
  const { name } = free;
  if (free.twin) {
    // A file already saying what this Page says (the folder picked again) is taken back as this
    // Page's file instead of writing a second copy beside it.
    await saveRecord(storage, doc.id, name, { ...free.twin.stat, hash: free.twin.hash, ...stamp, own: false });
    return name;
  }
  if (current && sameName(before, name) && current.hash === hash) {
    await saveRecord(storage, doc.id, name, { ...current.stat, hash, ...stamp, own });
    return name;
  }
  if (pictures.length) {
    const images = await dir.getDirectoryHandle('images', { create: true });
    for (const picture of pictures) {
      if (!(await exists(images, picture.name))) await writeFile(images, picture.name, dataUrlBlob(picture.src));
    }
  }
  await writeFile(dir, name, markdown);
  // A rename leaves Atlas's own old file only if it still holds what Atlas wrote there.
  if (before && !sameName(before, name) && own && current) {
    const old = await readEntry(dir, before).catch(() => null);
    if (old && (!record?.hash || old.hash === record.hash)) await dir.removeEntry(before).catch(() => {});
  }
  const written = await readEntry(dir, name).catch(() => null);
  await saveRecord(storage, doc.id, name, {
    ...(written?.stat || { lastModified: 0, size: 0 }), hash, ...stamp, own: sameName(before, name) ? own : true
  });
  return name;
}


// ---- Reading notes back -----------------------------------------------------------------

const sameStat = (a, b) => Boolean(a && b) && a.lastModified === b.lastModified && a.size === b.size;

async function* topLevel(dir) {
  if (typeof dir.entries === 'function') {
    for await (const entry of dir.entries()) yield entry;
  } else if (dir.entries instanceof Map) {
    for (const entry of dir.entries) yield entry;
  }
}

const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;
function mimeFor(name) {
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/png';
}
async function blobDataUrl(file, name) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.slice(at, at + 8192));
  const base64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(binary, 'binary').toString('base64');
  return `data:${file.type || mimeFor(name)};base64,${base64}`;
}
async function readRelativeFile(dir, value) {
  const clean = decodeURIComponent(String(value || '').split(/[?#]/)[0]);
  if (!clean || clean.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(clean) || !IMAGE_FILE.test(clean)) return null;
  const parts = [];
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  if (!parts.length) return null;
  try {
    let place = dir;
    for (const part of parts.slice(0, -1)) place = await place.getDirectoryHandle(part);
    const handle = await place.getFileHandle(parts.at(-1));
    const file = await handle.getFile();
    if ((file.size || 0) > Model.LIMITS.image) return null;
    return { data: await blobDataUrl(file, parts.at(-1)), path: parts.join('/') };
  } catch { return null; }
}
// The file's text with relative pictures read in as data: URLs, and where each came from.
async function resolveFolderImages(dir, text) {
  let out = String(text);
  const origins = new Map();
  for (const [whole, alt, src] of [...out.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]) {
    if (/^(data:|https?:)/i.test(src)) continue;
    const found = await readRelativeFile(dir, src);
    if (!found) continue;
    origins.set(found.data, found.path);
    out = out.replace(whole, () => `![${alt}](${found.data})`);
  }
  return { text: out, origins };
}

function fallbackTitle(name) { return name.replace(/\.md$/i, '').trim() || 'Untitled'; }

// A new Page from a file, written together with its file record in one storage write, so a scan
// cut short can never leave a Page without its record (which made the next scan import the file
// again). unmap moves the file from that Page to the new one in the same write.
async function importPage(storage, runtime, { name, parsed, hash, stat, lossless, unmap = null }) {
  const id = Model.makeId('page');
  const blocks = parsed.blocks.length ? parsed.blocks : [Model.newBlock('para', { block: Model.makeId('block') })];
  const draft = { ...Model.blankPage({ id, title: parsed.title, emoji: '' }), emoji: parsed.emoji, frontMatter: parsed.frontMatter, blocks };
  const doc = await Store.withPageLock(async () => {
    const { doc: clean, entries } = await Images.hoistImages(storage, Model.normalizeDoc(draft));
    const now = Date.now();
    clean.createdAt = now;
    clean.updatedAt = now;
    const { files, seen } = await records(storage);
    if (unmap) { delete files[unmap]; delete seen[unmap]; }
    files[id] = name;
    seen[id] = { ...stat, hash, ...inStep(clean), own: false, lossless, rail: true };
    await storage.set({ ...entries, [Store.keyOf(id)]: clean, [FILES_KEY]: files, [SEEN_KEY]: seen });
    return clean;
  });
  await finishImport(storage, runtime, doc);
  return doc;
}

// Adds an imported Page's row to the Pages list, once.
async function finishImport(storage, runtime, doc) {
  await Store.ensureRailItem(storage, doc, Store.pageUrl(runtime, doc.id));
  const { seen } = await records(storage);
  if (!seen[doc.id]?.rail) return;
  delete seen[doc.id].rail;
  await storage.set({ [SEEN_KEY]: seen });
}

// The file's version as a "(from folder)" Page that owns the file from now on.
async function importCopy(dir, storage, runtime, { name, entry, from }) {
  const resolved = await resolveFolderImages(dir, entry.text);
  const parsed = parseFile(resolved.text, name);
  const title = `${parsed.title.slice(0, Model.LIMITS.title - FROM_FOLDER.length).trim()}${FROM_FOLDER}`;
  return importPage(storage, runtime, { name, parsed: { ...parsed, title }, hash: entry.hash, stat: entry.stat, lossless: carriesWhole(entry.text, name), unmap: from });
}

// An outside edit merged into a Page that has not changed since Atlas last saw its file. Resolves
// true when merged; false when merging is not safe or the Page changed meanwhile.
async function mergeInto(storage, runtime, doc, resolved, parsed, { hash, stat, record }) {
  const pictures = await pictureFiles(storage, doc);
  const imageKey = block => (pictures.has(block.src) ? `images/${pictures.get(block.src).name}` : resolved.origins.get(block.src) || '');
  const blocks = Merge.mergeOutsideEdit(doc, parsed, { imageKey });
  if (!blocks) return false;
  let raced = false;
  const saved = await Store.mutate(storage, doc.id, current => {
    if (current.rev !== doc.rev) { raced = true; return current; }
    // Front matter is not a block: the file's, as it now stands, replaces the Page's (BLD-108).
    return { ...current, title: parsed.title, emoji: parsed.emoji, frontMatter: parsed.frontMatter, blocks };
  });
  if (raced || !saved) return false;
  const { files } = await records(storage);
  await saveRecord(storage, doc.id, files[doc.id], { ...stat, hash, ...inStep(saved), own: record.own !== false });
  // The Pages row shows the title too; left behind it would rename the Page back on open.
  if (saved.title !== doc.title || saved.emoji !== doc.emoji) {
    await Store.syncRailItem(storage, Store.pageUrl(runtime, doc.id), { title: saved.title, emoji: saved.emoji }).catch(() => {});
  }
  return true;
}

// Reads the top-level Markdown files in the notes folder. A new file becomes a Page; an outside
// edit to a file Atlas already knows is merged into an unchanged Page, or becomes a
// "(from folder)" Page when both sides changed. Nothing here ever deletes a Page or writes a file.
export function scanFolder(dir, storage, { runtime } = {}) {
  return folderTurn(() => scanNow(dir, storage, runtimeOf(runtime)));
}

async function scanNow(dir, storage, runtime) {
  const result = { added: 0, updated: 0, conflicts: 0, unchanged: 0 };
  if (!(await folderCurrent(dir, storage))) return result;
  let { files, seen } = await records(storage);
  const ignored = { ...((await storage.get(IGNORED_KEY))[IGNORED_KEY] || {}) };
  let twins = null;
  const byName = () => new Map(Object.entries(files).map(([pageId, name]) => [name.toLowerCase(), pageId]));
  let names = byName();
  for await (const [name, handle] of topLevel(dir)) {
    if (handle.kind !== 'file' || !/\.md$/i.test(name) || name.startsWith('.')) continue;
    const file = await (typeof handle.getFile === 'function' ? handle : await dir.getFileHandle(name)).getFile();
    if ((file.size || 0) > 2 * 1024 * 1024) continue;
    const stat = { lastModified: file.lastModified || 0, size: file.size || 0 };
    const lower = name.toLowerCase();
    const pageId = names.get(lower);
    if (!pageId) {
      const skip = ignored[lower];
      if (skip && sameStat(skip, stat)) continue;
      const text = await fileText(file);
      const hash = await digest(text);
      if (skip?.hash === hash) continue;
      if (skip?.from && await Store.read(storage, skip.from)) {
        // The user's own file that a Page let go of when it was edited in Atlas: that Page lives
        // on with its own file, so edits made here stay in this file and are not brought in as
        // yet another Page each time.
        ignored[lower] = { ...skip, hash, ...stat };
        await storage.set({ [IGNORED_KEY]: ignored });
        result.unchanged += 1;
        continue;
      }
      const resolved = await resolveFolderImages(dir, text);
      const parsed = parseFile(resolved.text, name);
      twins ||= await unmappedTwins(storage, files);
      const key = await twinKey(parsed);
      const twin = twins.get(key);
      if (twin) {
        // The folder was picked again: this is the file of a Page Atlas already has.
        await saveRecord(storage, twin.id, name, { ...stat, hash, ...inStep(twin), own: false });
        twins.delete(key);
        result.unchanged += 1;
      } else {
        await importPage(storage, runtime, { name, parsed, hash, stat, lossless: carriesWhole(text, name) });
        result.added += 1;
      }
      if (skip) { delete ignored[lower]; await storage.set({ [IGNORED_KEY]: ignored }); }
      ({ files, seen } = await records(storage));
      names = byName();
      continue;
    }

    let record = seen[pageId];
    if (record?.rail) {
      const doc = await Store.read(storage, pageId);
      if (doc) await finishImport(storage, runtime, doc);
    }
    if (!record?.hash) {
      // A file mapped before records had hashes: Page and file count as in step when they read
      // the same. Otherwise the newer side wins: a file changed after the Page is merged in below,
      // a Page changed after its file is written on its next save.
      const doc = await Store.read(storage, pageId);
      const text = await fileText(file);
      const hash = await digest(text);
      const own = record?.own === true;
      const rendered = doc ? await digest(styled((await renderPage(storage, doc)).markdown, text)) : '';
      // The file is as 0.4.1 last wrote or saw it: in step, even where 0.4.2 renders it a little
      // differently, so the upgrade itself never edits a Page.
      const untouched = sameStat(record, stat);
      if (!doc || rendered === hash || untouched || stat.lastModified <= (doc.updatedAt || 0)) {
        const caughtUp = doc && (rendered === hash || (untouched && (doc.updatedAt || 0) <= (record?.time || 0)));
        await saveRecord(storage, pageId, name, { ...stat, hash, ...(caughtUp ? inStep(doc) : { time: 0, rev: -1 }), own });
        ({ files, seen } = await records(storage));
        result.unchanged += 1;
        continue;
      }
      record = { lastModified: -1, size: -1, hash: rendered, ...inStep(doc), own };
    }
    if (sameStat(record, stat)) { result.unchanged += 1; continue; }
    const text = await fileText(file);
    const hash = await digest(text);
    const doc = await Store.read(storage, pageId);
    if (hash === record.hash || !doc) {
      // BLD-98: the same bytes with a new timestamp are no change. A Page deleted in Atlas is
      // left to tidyDeleted.
      if (doc && hash === record.hash) await saveRecord(storage, pageId, files[pageId], { ...record, ...stat });
      ({ files, seen } = await records(storage));
      result.unchanged += 1;
      continue;
    }
    const resolved = await resolveFolderImages(dir, text);
    const parsed = parseFile(resolved.text, name);
    // An edit Atlas could not write back as it stands (front matter, nested lists...) leaves the
    // file the user's from then on, so a later Atlas edit never overwrites it (see writePageNow).
    const own = record.own !== false && carriesWhole(text, name);
    if (!changedSince(doc, record) && await mergeInto(storage, runtime, doc, resolved, parsed, { hash, stat, record: { ...record, own } })) {
      result.updated += 1;
    } else {
      await importCopy(dir, storage, runtime, { name, entry: { text, hash, stat }, from: pageId });
      result.conflicts += 1;
    }
    ({ files, seen } = await records(storage));
    names = byName();
  }
  return result;
}

// Rate-limited folder scan for extension pages and sidebar frames. The timestamp makes all
// windows share one scan per 30 seconds; the lock keeps frames that wake together from scanning
// at the same time. It never prompts: a folder that needs Reconnect is left alone.
export async function scanSavedFolder(storage, { now = Date.now() } = {}) {
  const handle = await savedFolder().catch(() => null);
  if (!handle || await permission(handle) !== 'granted') return null;
  const run = async () => {
    const got = await storage.get(SCAN_KEY);
    if (now - (got[SCAN_KEY] || 0) < SCAN_MS) return null;
    await storage.set({ [SCAN_KEY]: now });
    return scanFolder(handle, storage);
  };
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('atlas-folder-scan', run);
  return run();
}

// ---- Deleted pages (BLD-70) ----
// A page deleted from Atlas (in its tab, the rail or by Ask) has its file moved into an
// "Atlas trash" folder inside the notes folder, and its name is free for a new page. Nothing is
// moved until the page has been gone a minute, so the rail's 15-second Undo finds it in place;
// a page brought back later is simply written again on its next save. A file Atlas did not
// create is never moved: it stays where it is and is not read back in while unchanged.
export const TRASH = 'Atlas trash';
// When each page with a file was first seen gone: { pageId: ms }.
export const GONE_KEY = 'atlas.pageFilesGone';
export const GONE_MS = 60 * 1000;

// A name in Atlas trash that no earlier file there uses: "Notes.md", then "Notes (2).md".
async function trashName(trash, name) {
  if (!(await exists(trash, name))) return name;
  const stem = name.replace(/\.md$/i, '');
  for (let index = 2; ; index += 1) {
    const next = `${stem} (${index}).md`;
    if (!(await exists(trash, next))) return next;
  }
}

// Resolves true once the file is in Atlas trash, false if it was already gone from the folder.
// Any other error (the file busy, access lost) is thrown, so the page is tried again later.
async function moveToTrash(dir, name) {
  let file;
  try {
    file = await (await dir.getFileHandle(name)).getFile();
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return false;
    throw error;
  }
  const trash = await dir.getDirectoryHandle(TRASH, { create: true });
  await writeFile(trash, await trashName(trash, name), file);
  await dir.removeEntry(name);
  return true;
}

// Moves the files of pages gone for graceMs into Atlas trash and forgets them. Resolves with
// how many files it moved.
export function tidyDeleted(dir, storage, options = {}) {
  return folderTurn(() => tidyNow(dir, storage, options));
}

async function tidyNow(dir, storage, { now = Date.now(), graceMs = GONE_MS } = {}) {
  if (!(await folderCurrent(dir, storage))) return { moved: 0 };
  const got = await storage.get([FILES_KEY, SEEN_KEY, GONE_KEY]);
  const files = got[FILES_KEY] || {};
  const seen = got[SEEN_KEY] || {};
  const before = got[GONE_KEY] || {};
  const ids = Object.keys(files);
  const pages = ids.length ? await storage.get(ids.map(id => `atlas.page.${id}`)) : {};
  const gone = {};
  const forget = [];
  const ignore = {};
  let moved = 0;
  for (const id of ids) {
    if (pages[`atlas.page.${id}`]) continue;
    const since = typeof before[id] === 'number' ? before[id] : now;
    if (now - since < graceMs) { gone[id] = since; continue; }
    const name = files[id];
    // A live page writing to the same name (letter case aside) keeps the file.
    const shared = ids.some(other => other !== id && pages[`atlas.page.${other}`] && files[other].toLowerCase() === name.toLowerCase());
    const own = seen[id]?.own !== false;
    // Under the page lock, so a page restored in another tab meanwhile is seen and kept.
    const outcome = await Store.withPageLock(async () => {
      const key = `atlas.page.${id}`;
      if ((await storage.get(key))[key]) return 'restored';
      if (shared) return 'done';
      if (own) { if (await moveToTrash(dir, name)) moved += 1; return 'done'; }
      const entry = await readEntry(dir, name);
      if (entry) ignore[name.toLowerCase()] = { hash: entry.hash, ...entry.stat };
      return 'done';
    }).catch(() => 'later');
    if (outcome === 'later') gone[id] = since;
    else if (outcome === 'done') forget.push(id);
  }
  if (forget.length) {
    const latest = await records(storage);
    for (const id of forget) { delete latest.files[id]; delete latest.seen[id]; }
    const change = { [FILES_KEY]: latest.files, [SEEN_KEY]: latest.seen };
    if (Object.keys(ignore).length) change[IGNORED_KEY] = { ...((await storage.get(IGNORED_KEY))[IGNORED_KEY] || {}), ...ignore };
    await storage.set(change);
  }
  if (JSON.stringify(gone) !== JSON.stringify(before)) await storage.set({ [GONE_KEY]: gone });
  return { moved };
}

// Writes every Page, for the moment a folder is first picked. A file already there under a
// Page's name is never overwritten: that Page's file gets its id in the name.
export async function writeAll(dir, storage, read) {
  await folderTurn(async () => { if (await folderCurrent(dir, storage)) await adoptTwins(dir, storage); });
  const all = await storage.get(null);
  let count = 0;
  for (const key of Object.keys(all)) {
    if (!key.startsWith('atlas.page.')) continue;
    const doc = await read(key.slice('atlas.page.'.length));
    if (!doc) continue;
    if (await writePage(dir, storage, doc)) count += 1;
  }
  return count;
}

// "Export as Markdown": one .md file of the page through a download. Pictures are written into
// the file as data: URLs, so the one file is complete on its own.
export async function exportMarkdown(storage, doc, { download }) {
  const inline = new Map();
  for (const block of doc.blocks || []) {
    if (block.kind === 'image' && block.src && !inline.has(block.src)) inline.set(block.src, await Images.readImage(storage, block.src));
  }
  const markdown = Md.toMarkdown(doc, { imageHref: src => inline.get(src) || '' });
  return download(Md.fileNameFor(doc), markdown);
}
