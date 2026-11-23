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
import * as Md from './pages-markdown.js';
import * as Store from './pages-store.js';

// Which file each Page was last written to, so a rename removes the old file: { pageId: name }.
export const FILES_KEY = 'atlas.pageFiles';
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
  return name;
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
