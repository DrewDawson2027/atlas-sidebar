// Portable backup and an optional File System Access folder, separate from the Pages folder.
// Chrome 120 cannot rename these files. createWritable stages writes until close, so copy the
// old file to .prev, verify it, then replace the primary without ever deleting it first.
import { checkKeys, normalizeData, readLiveData, withLiveLocks } from './data.js';
import { transaction } from './idb.js';
import { createSnapshots } from './snapshots.js';
import { object, turn } from './records.js';

const DB = 'atlas-backup-folder';
const STORE = 'handles';
const FOLDER = 'folder';
const STATUS = 'atlas.backup';
const NAME = 'atlas-backup.json';
const PREV = 'atlas-backup.prev.json';
const TEMP = 'atlas-backup.json.tmp';
const MODE = { mode: 'readwrite' };
const LIMIT = 500_000_000;

export async function buildBackup({ api = globalThis.chrome, projects, now = Date.now } = {}) {
  const data = await withLiveLocks(projects, () => readLiveData(api.storage.local));
  return { app: 'atlas', format: 1, version: api.runtime.getManifest().version, at: now(), data };
}

class NewerBackup extends Error {}
const hasContent = data => Object.keys(data).some(key => key.startsWith('atlas.page.'))
  || Object.keys(data['atlas.projects']?.projects || {}).length > 0;
// One slot per weekday, so a week of older files is there without ever listing or deleting anything in the folder.
const slotName = at => `atlas-backup.${['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(at).getDay()]}.json`;

function parseRecord(value) {
  if (!object(value) || value.app !== 'atlas') throw new Error('This is not an Atlas backup.');
  if (Number.isInteger(value.format) && value.format > 1) throw new NewerBackup('This backup needs a newer version of Atlas.');
  if (value.format !== 1 || typeof value.version !== 'string' || !value.version || !Number.isFinite(value.at) || value.at < 0 || !object(value.data)) {
    throw new Error('This Atlas backup is not valid.');
  }
  checkKeys(value);
  const skipped = [];
  const data = normalizeData(value.data, { ignoreUnknown: true, checked: true, onBadRecord: 'skip', skipped });
  return { app: 'atlas', format: 1, version: value.version, at: value.at, data, skipped: skipped.length };
}

export function parseBackup(text) {
  if (typeof text !== 'string') throw new Error('Choose an Atlas backup file.');
  if (text.length > LIMIT || new Blob([text]).size > LIMIT) throw new Error('This backup is larger than 500 MB.');
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('This backup file could not be read.'); }
  return parseRecord(value);
}

export function restoreBackup(parsed, { mode, snapshots, ...options } = {}) {
  if (mode !== 'replace') throw new Error('Choose to replace Atlas data with this backup.');
  const { data } = parseRecord(parsed);
  // Replacing everything with nothing is never what someone picking a backup wants.
  if (!hasContent(data)) {
    throw new Error('This backup has no projects or Pages in it, so nothing was changed.');
  }
  return (snapshots || createSnapshots(options)).restoreData(data);
}

const folderRequest = (indexedDB, mode, run) => transaction(indexedDB, DB, [STORE], STORE, mode, store => {
  const req = run(store(STORE));
  return () => req.result;
});

export async function savedFolder({ indexedDB = globalThis.indexedDB } = {}) {
  return (await folderRequest(indexedDB, 'readonly', store => store.get(FOLDER))) || null;
}

export async function pickFolder(win = globalThis, { indexedDB = globalThis.indexedDB, api = globalThis.chrome } = {}) {
  try {
    const handle = await win.showDirectoryPicker({ ...MODE, id: 'atlas-backup', startIn: 'documents' });
    await turn(DB, async () => {
      await folderRequest(indexedDB, 'readwrite', store => store.put(handle, FOLDER));
      await api.storage.local.remove(STATUS);
    });
    return handle;
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    throw error;
  }
}

export function forgetFolder({ indexedDB = globalThis.indexedDB, api = globalThis.chrome } = {}) {
  return turn(DB, async () => {
    await folderRequest(indexedDB, 'readwrite', store => store.delete(FOLDER));
    await api.storage.local.remove(STATUS);
  });
}

export async function permission(handle) {
  try { return await handle.queryPermission(MODE); } catch { return 'denied'; }
}

export async function reconnect(handle) {
  try { return (await handle.requestPermission(MODE)) === 'granted'; } catch { return false; }
}

export async function status({ api = globalThis.chrome, indexedDB = globalThis.indexedDB } = {}) {
  const handle = await savedFolder({ indexedDB });
  const record = (await api.storage.local.get(STATUS))[STATUS];
  const state = !handle ? 'off' : await permission(handle) === 'granted' ? 'on' : 'paused';
  return { state, lastSavedAt: record?.lastSavedAt ?? null, lastError: record?.lastError || '' };
}

async function readFile(dir, name) {
  let file;
  try { file = await dir.getFileHandle(name); } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
  const blob = await file.getFile();
  if (blob.size > LIMIT) throw new Error('This backup is larger than 500 MB.');
  return blob.text();
}

async function writeFile(dir, name, value) {
  const file = await dir.getFileHandle(name, { create: true });
  const stream = await file.createWritable();
  try {
    await stream.write(value);
    await stream.close();
  } catch (error) {
    try { await stream.abort(); } catch { /* closing may already have failed */ }
    throw error;
  }
}

async function verifyFile(dir, name, expected) {
  if (await readFile(dir, name) !== expected) throw new Error('The backup file could not be verified.');
}

export function writeToFolder(handle, { api = globalThis.chrome, projects, now = Date.now,
  indexedDB = globalThis.indexedDB, remembered = false } = {}) {
  return turn(DB, async () => {
    const storage = api.storage.local;
    if (remembered) {
      const current = await savedFolder({ indexedDB });
      if (!current || !(current === handle || await current.isSameEntry(handle))) return { skipped: 'off' };
    }
    const prior = (await storage.get(STATUS))[STATUS];
    let old = null;
    let replacing = false;
    try {
      if (await permission(handle) !== 'granted') throw new Error('Reconnect the backup folder to save a backup.');
      const backup = await buildBackup({ api, projects, now });
      const text = JSON.stringify(backup);
      parseBackup(text);
      await writeFile(handle, TEMP, text);
      await verifyFile(handle, TEMP, text);
      old = await readFile(handle, NAME);
      if (old !== null) {
        // A broken primary (including an empty file left by first save) must not rotate
        // over the last good .prev. Atlas only writes these reserved backup filenames.
        let good = null;
        try { good = parseBackup(old); } catch (error) {
          if (error instanceof NewerBackup) throw error;
        }
        if (good && hasContent(good.data)) {
          // A new computer, or lost storage: the file here is the only copy left, so an empty Atlas never replaces it.
          if (!hasContent(backup.data)) throw new Error('Atlas is empty right now, so the backup already in this folder was kept. Use Restore from a file to bring it back.');
          // The first save into this folder keeps what was there under its own name, for good.
          const keep = prior?.lastSavedAt ? slotName(good.at) : `atlas-backup.kept-${good.at}.json`;
          if (!prior?.lastSavedAt || slotName(good.at) !== slotName(now()) || now() - good.at > 6 * 86400000) {
            await writeFile(handle, keep, old);
            await verifyFile(handle, keep, old);
          }
        }
        if (good) {
          await writeFile(handle, PREV, old);
          await verifyFile(handle, PREV, old);
        }
      }
      replacing = true;
      await writeFile(handle, NAME, text);
      await verifyFile(handle, NAME, text);
      const lastSavedAt = now();
      await storage.set({ [STATUS]: { lastSavedAt, lastError: '' } });
      // Cleanup is best effort. Chrome closing here leaves a harmless, non-Markdown .tmp.
      try { await handle.removeEntry(TEMP); } catch { /* the primary is already durable */ }
      return { lastSavedAt };
    } catch (error) {
      if (replacing && old !== null) {
        try { if (await readFile(handle, NAME) !== old) await writeFile(handle, NAME, old); }
        catch { /* the verified .prev still has the old good file */ }
      }
      await storage.set({ [STATUS]: { lastSavedAt: prior?.lastSavedAt ?? null, lastError: error?.message || 'Could not save the backup file.' } }).catch(() => {});
      throw error;
    }
  });
}
