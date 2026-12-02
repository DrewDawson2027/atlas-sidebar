// Pages kept as Markdown files in a folder on the user's computer (BLD-65). The user picks the
// folder once (showDirectoryPicker); Atlas remembers it in IndexedDB and, after each saved
// change, rewrites that Page's .md file there, with its pictures in an images/ folder beside it.
//
// Chrome keeps the folder's write access only for the session unless the user chose "Allow on
// every visit". After a restart a remembered folder answers "prompt": nothing is written until
// the user clicks Reconnect once (requestPermission needs a click), and Chrome then offers to
// remember the choice for good. The pages themselves always stay in Atlas storage; the folder
// is a copy, so losing access never loses a note.

import * as Images from './pages-images.js';
import * as Model from './pages-model.js';
import * as Md from './pages-markdown.js';
import * as Store from './pages-store.js';

// Which file each Page was last written to, so a rename removes the old file: { pageId: name }.
export const FILES_KEY = 'atlas.pageFiles';
// What Atlas last saw for each mapped file: { pageId: { lastModified, size, time } }. time is the
// page's updatedAt at that write/import, so an outside edit can be told apart from a Page edit.
export const SEEN_KEY = 'atlas.pageFilesSeen';
export const SCAN_KEY = 'atlas.pageFilesScan';
export const SCAN_MS = 30 * 1000;
const DB = 'atlas-pages-folder';
const STORE = 'handles';
const KEY = 'folder';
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
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export const rememberFolder = handle => request(store => store.put(handle, KEY));
export const savedFolder = async () => (await request(store => store.get(KEY))) || null;
export const forgetFolder = () => request(store => store.delete(KEY));

// 'granted', 'prompt' (ask again with a click) or 'denied'.
export async function permission(handle) {
  try { return await handle.queryPermission(MODE); } catch { return 'denied'; }
}

// Asks for write access again; must run inside a click.
export async function reconnect(handle) {
  try { return (await handle.requestPermission(MODE)) === 'granted'; } catch { return false; }
}

// Opens the folder picker; must run inside a click. Resolves with the folder, or null if the
// user closed the picker.
export async function pickFolder(win = globalThis) {
  try {
    const handle = await win.showDirectoryPicker({ ...MODE, id: 'atlas-pages', startIn: 'documents' });
    await rememberFolder(handle);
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

// The Markdown for a page plus its pictures as { name, src } (data: URLs), read from storage.
export async function renderPage(storage, doc) {
  const pictures = new Map();
  for (const block of doc.blocks || []) {
    if (block.kind !== 'image' || !block.src || pictures.has(block.src)) continue;
    const src = await Images.readImage(storage, block.src);
    if (!src) continue;
    const stem = Images.isImageRef(block.src) ? block.src.slice(Images.REF_PREFIX.length) : (await Images.refFor(src)).slice(Images.REF_PREFIX.length);
    pictures.set(block.src, { name: `${stem}.${Md.extensionFor(src)}`, src });
  }
  const markdown = Md.toMarkdown(doc, { imageName: src => pictures.get(src)?.name || '' });
  return { markdown, pictures: [...pictures.values()] };
}

// One writer at a time across tabs, so two tabs never interleave the name map.
function folderTurn(task) {
  if (globalThis.navigator?.locks) return navigator.locks.request('atlas-pages-folder', task);
  return task();
}

// Writes one Page into the folder and resolves with its file name. The name follows the title;
// another Page already using that name keeps it and this one gets a short id suffix.
export function writePage(dir, storage, doc) {
  return folderTurn(() => writePageNow(dir, storage, doc));
}

async function writePageNow(dir, storage, doc) {
  const files = (await storage.get(FILES_KEY))[FILES_KEY] || {};
  const taken = new Set(Object.entries(files).filter(([id]) => id !== doc.id).map(([, name]) => name.toLowerCase()));
  const before = files[doc.id];
  // Folders on macOS and Windows ignore letter case, so "notes.md" is this page's "Notes.md".
  const mine = file => Boolean(before) && before.toLowerCase() === file.toLowerCase();
  let name = Md.fileNameFor(doc, { taken });
  // A file Atlas did not write here (the user's own note) is never overwritten.
  if (!mine(name) && (await exists(dir, name))) {
    taken.add(name.toLowerCase());
    name = Md.fileNameFor(doc, { taken });
  }
  const { markdown, pictures } = await renderPage(storage, doc);
  if (pictures.length) {
    const images = await dir.getDirectoryHandle('images', { create: true });
    for (const picture of pictures) {
      if (!(await exists(images, picture.name))) await writeFile(images, picture.name, dataUrlBlob(picture.src));
    }
  }
  await writeFile(dir, name, markdown);
  if (before && !mine(name)) await dir.removeEntry(before).catch(() => {});
  if (before !== name) {
    const latest = (await storage.get(FILES_KEY))[FILES_KEY] || {};
    await storage.set({ [FILES_KEY]: { ...latest, [doc.id]: name } });
  }
  await markSeen(storage, doc.id, await fileStat(dir, name), doc.updatedAt || Date.now());
  return name;
}


// ---- Reading notes back -----------------------------------------------------------------

async function fileStat(dir, name) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    return { lastModified: file.lastModified || 0, size: file.size || 0 };
  } catch { return { lastModified: 0, size: 0 }; }
}
const sameStat = (a, b) => Boolean(a && b) && a.lastModified === b.lastModified && a.size === b.size;
async function markSeen(storage, pageId, stat, time) {
  const latest = (await storage.get(SEEN_KEY))[SEEN_KEY] || {};
  const existing = latest[pageId];
  // A folder writeback can race a scan. The writeback's file is newer than the file the scan
  // read, so a stale scan record must never replace it whichever ordering the two finish in.
  if (existing && ((existing.time || 0) > (time || 0)
    || ((existing.time || 0) === (time || 0) && (existing.lastModified || 0) > (stat.lastModified || 0)))) return;
  await storage.set({ [SEEN_KEY]: { ...latest, [pageId]: { lastModified: stat.lastModified || 0, size: stat.size || 0, time: time || 0 } } });
}
async function mapFile(storage, pageId, name) {
  const latest = (await storage.get(FILES_KEY))[FILES_KEY] || {};
  await storage.set({ [FILES_KEY]: { ...latest, [pageId]: name } });
}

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
    return await blobDataUrl(file, parts.at(-1));
  } catch { return null; }
}
async function resolveFolderImages(dir, text) {
  let out = String(text);
  for (const [whole, alt, src] of [...out.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]) {
    if (/^(data:|https?:)/i.test(src)) continue;
    const data = await readRelativeFile(dir, src);
    if (data) out = out.replace(whole, () => `![${alt}](${data})`);
  }
  return out;
}

function fallbackTitle(name) { return name.replace(/\.md$/i, '').trim() || 'Untitled'; }
async function pageFromMarkdown(storage, runtime, text, fallback, titleOverride = '') {
  const parsed = Md.fromMarkdown(text, { title: fallback });
  if (titleOverride) parsed.title = titleOverride.slice(0, Model.LIMITS.title);
  const made = await Store.createPage(runtime, storage, 'blank', { title: parsed.title });
  if (parsed.blocks.length) {
    const changed = await Store.mutate(storage, made.doc.id, current => ({ ...current, emoji: parsed.emoji, blocks: parsed.blocks }));
    return { ...made, doc: changed || made.doc };
  }
  return made;
}

// Reads the top-level Markdown files in the notes folder. A new file becomes a Page; an outside
// edit to a file Atlas already knows updates an unchanged Page, or becomes a "(from folder)"
// copy when both sides changed. Nothing here ever deletes a Page.
export function scanFolder(dir, storage, { runtime = globalThis.chrome?.runtime || { id: 'atlas-pages' }, now = Date.now() } = {}) {
  return folderTurn(() => scanNow(dir, storage, runtime, now));
}

async function scanNow(dir, storage, runtime, now) {
  const got = await storage.get([FILES_KEY, SEEN_KEY]);
  const files = { ...(got[FILES_KEY] || {}) };
  const seen = { ...(got[SEEN_KEY] || {}) };
  const byName = new Map(Object.entries(files).map(([pageId, name]) => [name.toLowerCase(), pageId]));
  const result = { added: 0, updated: 0, conflicts: 0, unchanged: 0 };
  for await (const [name, handle] of topLevel(dir)) {
    if (handle.kind !== 'file' || !/\.md$/i.test(name) || name.startsWith('.')) continue;
    const file = await (typeof handle.getFile === 'function' ? handle : await dir.getFileHandle(name)).getFile();
    if ((file.size || 0) > 2 * 1024 * 1024) continue;
    const stat = { lastModified: file.lastModified || 0, size: file.size || 0 };
    const pageId = byName.get(name.toLowerCase());
    if (!pageId) {
      const text = await resolveFolderImages(dir, await file.text());
      const made = await pageFromMarkdown(storage, runtime, text, fallbackTitle(name));
      await mapFile(storage, made.doc.id, name);
      await markSeen(storage, made.doc.id, stat, made.doc.updatedAt || now);
      files[made.doc.id] = name;
      byName.set(name.toLowerCase(), made.doc.id);
      result.added += 1;
      continue;
    }

    const before = seen[pageId];
    if (!before) {
      // Files mapped before this reader existed are treated as Atlas's own baseline, so the first
      // scan after the feature ships does not reimport every note.
      await markSeen(storage, pageId, stat, now);
      result.unchanged += 1;
      continue;
    }
    if (sameStat(before, stat)) { result.unchanged += 1; continue; }
    const doc = await Store.read(storage, pageId);
    if (!doc) { result.unchanged += 1; continue; }
    const text = await resolveFolderImages(dir, await file.text());
    const parsed = Md.fromMarkdown(text, { title: fallbackTitle(name) });
    const pageChanged = (doc.updatedAt || 0) > (before.time || 0);
    if (!pageChanged) {
      const changed = await Store.mutate(storage, pageId, current => ({ ...current, title: parsed.title, emoji: parsed.emoji, blocks: parsed.blocks }));
      await markSeen(storage, pageId, stat, changed?.updatedAt || now);
      result.updated += 1;
    } else {
      await pageFromMarkdown(storage, runtime, text, `${fallbackTitle(name)} (from folder)`, `${parsed.title} (from folder)`);
      await markSeen(storage, pageId, stat, doc.updatedAt || now);
      result.conflicts += 1;
    }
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
    return scanFolder(handle, storage, { now });
  };
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('atlas-folder-scan', run);
  return run();
}

// ---- Deleted pages (BLD-70) ----
// A page deleted from Atlas (in its tab, the rail or by Ask) has its file moved into an
// "Atlas trash" folder inside the notes folder, and its name is free for a new page. Nothing is
// moved until the page has been gone a minute, so the rail's 15-second Undo finds it in place;
// a page brought back later is simply written again on its next save.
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
  const got = await storage.get([FILES_KEY, GONE_KEY]);
  const files = got[FILES_KEY] || {};
  const before = got[GONE_KEY] || {};
  const ids = Object.keys(files);
  const pages = ids.length ? await storage.get(ids.map(id => `atlas.page.${id}`)) : {};
  const gone = {};
  const forget = [];
  let moved = 0;
  for (const id of ids) {
    if (pages[`atlas.page.${id}`]) continue;
    const since = typeof before[id] === 'number' ? before[id] : now;
    if (now - since < graceMs) { gone[id] = since; continue; }
    const name = files[id];
    // A live page writing to the same name (letter case aside) keeps the file.
    const shared = ids.some(other => other !== id && pages[`atlas.page.${other}`] && files[other].toLowerCase() === name.toLowerCase());
    // Under the page lock, so a page restored in another tab meanwhile is seen and kept.
    const outcome = await Store.withPageLock(async () => {
      const key = `atlas.page.${id}`;
      if ((await storage.get(key))[key]) return 'restored';
      if (!shared && (await moveToTrash(dir, name))) moved += 1;
      return 'done';
    }).catch(() => 'later');
    if (outcome === 'later') gone[id] = since;
    else if (outcome === 'done') forget.push(id);
  }
  if (forget.length) {
    const latest = (await storage.get(FILES_KEY))[FILES_KEY] || {};
    for (const id of forget) delete latest[id];
    await storage.set({ [FILES_KEY]: latest });
  }
  if (JSON.stringify(gone) !== JSON.stringify(before)) await storage.set({ [GONE_KEY]: gone });
  return { moved };
}

// Writes every Page, for the moment a folder is first picked.
export async function writeAll(dir, storage, read) {
  const all = await storage.get(null);
  let count = 0;
  for (const key of Object.keys(all)) {
    if (!key.startsWith('atlas.page.')) continue;
    const doc = await read(key.slice('atlas.page.'.length));
    if (!doc) continue;
    await writePage(dir, storage, doc);
    count += 1;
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
