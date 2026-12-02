// Local snapshots: staged manifests and content-addressed JSON live in IndexedDB. A
// snapshot becomes visible only after read-back. Restore journals the verified before-image
// before its first live write, so even a stopped worker can finish a rollback on restart.
import * as Projects from '../projects/projects-model.js';
import { BOOT_KEY, createProjectsService } from '../projects/projects-service.js';
import { covered, normalizeData, readLiveData, withLiveLocks } from './data.js';
import { transaction } from './idb.js';
import { object, pageImageRefs, same, turn, validId } from './records.js';

const DB = 'atlas-safety';
const MANIFESTS = 'manifests';
const BLOBS = 'blobs';
const META = 'meta';
const STORES = [MANIFESTS, BLOBS, META];
const JOURNAL = 'restore';
const RETAIN = { daily: 7, update: 3, 'before-restore': 3, manual: 3 };
const dayOf = at => new Date(at).toDateString();
const sha = /^[0-9a-f]{64}$/;
const damaged = message => Object.assign(new Error(message), { damaged: true });
const corrupt = () => damaged('This saved copy is damaged or incomplete.');
const encoder = new TextEncoder();

async function hash(text) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function counts(data) {
  const keys = Object.keys(data);
  return { projects: Projects.normalize(data[Projects.STORAGE_KEY]).order.length,
    pages: keys.filter(k => k.startsWith('atlas.page.')).length,
    pictures: keys.filter(k => k.startsWith('atlas.pageImg.')).length,
    trash: keys.filter(k => k.startsWith('atlas.trash.')).length };
}
const empty = counts => !counts.projects && !counts.pages;

export function createSnapshots({
  api = globalThis.chrome,
  projects = api?.tabGroups ? createProjectsService({ api }) : null,
  indexedDB = globalThis.indexedDB,
  now = () => Date.now(),
  onRestored,
  onJournal,
} = {}) {
  const storage = api?.storage?.local;
  const session = api?.storage?.session || storage;
  const db = (names, mode, op) => transaction(indexedDB, DB, STORES, names, mode, op);
  const get = (name, key) => db(name, 'readonly', store => { const req = store(name).get(key); return () => req.result; });
  const put = (name, key, value) => db(name, 'readwrite', store => { store(name).put(value, key); });
  const del = (name, key) => db(name, 'readwrite', store => { store(name).delete(key); });
  const all = name => db(name, 'readonly', store => { const req = store(name).getAll(); return () => req.result; });
  const exclusive = task => turn(DB, task);
  const locked = task => withLiveLocks(projects, task);
  const saved = async () => (await all(MANIFESTS)).filter(row => row.ready)
    .sort((a, b) => b.manifest.at - a.manifest.at || b.sequence - a.sequence);
  const list = async () => (await saved()).map(row => row.manifest);

  function blobValues(hashes) {
    if (!hashes.length) return Promise.resolve([]);
    return db(BLOBS, 'readonly', store => {
      const blobs = store(BLOBS);
      const requests = hashes.map(digest => blobs.get(digest));
      return () => requests.map(req => req.result);
    });
  }

  async function readManifest(manifest) {
    const items = manifest?.items;
    if (!object(items) || Object.entries(items).some(([key, digest]) => !covered(key) || typeof digest !== 'string' || !sha.test(digest))) throw corrupt();
    const hashes = [...new Set(Object.values(items))];
    const texts = await blobValues(hashes);
    const values = new Map();
    for (const [i, digest] of hashes.entries()) {
      const text = texts[i];
      if (typeof text !== 'string' || await hash(text) !== digest) throw corrupt();
      try { values.set(digest, JSON.parse(text)); } catch { throw corrupt(); }
    }
    const data = Object.fromEntries(Object.entries(items).map(([key, digest]) => [key, values.get(digest)]));
    if (!same(counts(data), manifest.counts)) throw corrupt();
    return data;
  }

  async function readSaved(id) {
    const row = validId(id) && await get(MANIFESTS, id);
    if (!row?.ready || row.manifest?.id !== id) throw damaged('That saved copy is gone.');
    return { manifest: row.manifest, data: await readManifest(row.manifest) };
  }

  async function gc() {
    const rows = await all(MANIFESTS);
    const used = new Set(rows.filter(row => row.ready).flatMap(row => Object.values(row.manifest.items)));
    const keys = await db(BLOBS, 'readonly', store => { const req = store(BLOBS).getAllKeys(); return () => req.result; });
    await db([MANIFESTS, BLOBS], 'readwrite', store => {
      const manifests = store(MANIFESTS);
      const blobs = store(BLOBS);
      for (const row of rows) if (!row.ready) manifests.delete(row.manifest.id);
      for (const key of keys) if (!used.has(key)) blobs.delete(key);
    });
  }

  async function save(data, reason, at, rows) {
    const id = globalThis.crypto.randomUUID();
    const items = {};
    const blobs = new Map();
    const refs = new Set();
    for (const [key, value] of Object.entries(data)) {
      const text = JSON.stringify(value);
      const digest = await hash(text);
      items[key] = digest;
      blobs.set(digest, text);
      const doc = key.startsWith('atlas.page.') ? value : key.startsWith('atlas.trash.') ? value?.doc : null;
      for (const ref of pageImageRefs(doc)) refs.add(ref);
    }
    const manifest = { id, at, reason, counts: counts(data), items };
    const row = { manifest, refs: [...refs], sequence: Math.max(0, ...rows.map(row => row.sequence)) + 1, ready: false };
    const hashes = [...blobs.keys()];
    const stored = await blobValues(hashes);
    try {
      await db([MANIFESTS, BLOBS], 'readwrite', store => {
        const values = store(BLOBS);
        hashes.forEach((digest, i) => { if (stored[i] !== blobs.get(digest)) values.put(blobs.get(digest), digest); });
        store(MANIFESTS).put(row, id);
      });
      const staged = await get(MANIFESTS, id);
      if (!same(row, staged) || !same(data, await readManifest(staged.manifest))) throw corrupt();
      const ready = { ...row, ready: true };
      await put(MANIFESTS, id, ready);
      if (!same(ready, await get(MANIFESTS, id))) throw corrupt();
    } catch (error) {
      await del(MANIFESTS, id).catch(() => {});
      await gc().catch(() => {});
      throw error;
    }
    return manifest;
  }

  async function prune({ protectNonempty = false } = {}) {
    const rows = (await saved()).map(row => row.manifest);
    const protect = protectNonempty && rows.find(row => !empty(row.counts));
    const days = new Set(protect?.reason === 'daily' ? [dayOf(protect.at)] : []);
    const kept = protect ? { [protect.reason]: 1 } : {};
    for (const row of rows) {
      if (row.id === protect?.id) continue;
      const duplicate = row.reason === 'daily' && days.has(dayOf(row.at));
      const full = (kept[row.reason] || 0) >= RETAIN[row.reason];
      if (duplicate || full) { await del(MANIFESTS, row.id); continue; }
      kept[row.reason] = (kept[row.reason] || 0) + 1;
      if (row.reason === 'daily') days.add(dayOf(row.at));
    }
    await gc();
  }

  // Only write changed keys. Rollback frees space first if quota was the failure.
  // Re-read the whole covered set, not just the keys we set.
  async function apply(data, { rollback = false } = {}) {
    const live = await readLiveData(storage);
    const remove = Object.keys(live).filter(key => !Object.hasOwn(data, key));
    const write = Object.fromEntries(Object.entries(data).filter(([key, value]) => !same(live[key], value)));
    if (rollback && remove.length) await storage.remove(remove);
    if (Object.keys(write).length) await storage.set(write);
    if (!rollback && remove.length) await storage.remove(remove);
    if (!same(data, await readLiveData(storage))) throw new Error('Could not verify the restored Atlas data.');
  }

  async function rollback(journal) {
    const { data } = await readSaved(journal.id);
    await apply(data, { rollback: true });
    if (projects && (journal.boot === null || journal.boot === (await session.get(BOOT_KEY))[BOOT_KEY])) {
      if (journal.live === null) await session.remove(Projects.LIVE_KEY);
      else await session.set({ [Projects.LIVE_KEY]: journal.live });
    }
    await del(META, JOURNAL);
  }

  async function recoverLocked() {
    const journal = await get(META, JOURNAL);
    if (!journal) return false;
    let data;
    try { ({ data } = await readSaved(journal.id)); } catch (error) {
      if (!error?.damaged) throw error;
      // The copy to go back to can't be read. Leave what is live as it is, and never let this block other copies.
      await put(META, `${JOURNAL}-unreadable`, journal);
      await del(META, JOURNAL);
      return false;
    }
    // Someone may have kept working since the restore stopped. Those edits get their own copy first.
    const current = await readLiveData(storage);
    const rows = await saved();
    const newest = rows[0] && await readManifest(rows[0].manifest).catch(() => null);
    if (!same(current, data) && !same(current, newest)) {
      try { await save(current, 'before-restore', now(), rows); } catch (cause) {
        throw new Error('A restore stopped half way, and there is not enough free space to finish safely. Free some space on this computer, then open this page again.', { cause });
      }
    }
    await rollback(journal);
    return true;
  }

  const recover = () => exclusive(async () => {
    if (!await get(META, JOURNAL)) return false;
    const recovered = await locked(recoverLocked);
    if (recovered) await onRestored?.();
    return recovered;
  });

  function take(reason) {
    if (!Object.hasOwn(RETAIN, reason)) return Promise.reject(new Error('Choose why this copy is saved.'));
    return exclusive(async () => {
      const { result, recovered } = await locked(async () => {
        const recovered = await recoverLocked();
        const data = await readLiveData(storage);
        const current = counts(data);
        const at = now();
        const rows = await saved();
        // An unexpectedly empty library is not allowed to roll away the good daily copies.
        if (reason === 'daily') {
          if (empty(current) && rows.some(row => !empty(row.manifest.counts))) return { result: { skipped: 'empty' }, recovered };
          if (rows.some(({ manifest: row }) => row.reason === 'daily' && dayOf(row.at) === dayOf(at))) {
            return { result: { skipped: 'daily' }, recovered };
          }
        }
        const result = await save(data, reason, at, rows);
        return { result, recovered };
      });
      if (recovered) await onRestored?.();
      if (!result.skipped) await prune({ protectNonempty: empty(result.counts) }).catch(() => {});
      return result;
    });
  }

  async function replace(load, onBadRecord) {
    return exclusive(async () => {
      // Validate imports and verify snapshot hashes before any live storage is touched.
      const data = normalizeData(await load(), { onBadRecord });
      const before = await locked(async () => {
        await recoverLocked();
        const current = await readLiveData(storage);
        const live = projects ? (await session.get(Projects.LIVE_KEY))[Projects.LIVE_KEY] ?? null : null;
        const backup = await save(current, 'before-restore', now(), await saved());
        const journal = { id: backup.id, live, boot: (await session.get(BOOT_KEY))[BOOT_KEY] ?? null };
        await put(META, JOURNAL, journal);
        if (!same(journal, await get(META, JOURNAL))) {
          await del(META, JOURNAL);
          throw new Error('Could not verify the restore safety copy.');
        }
        onJournal?.();
        try {
          await apply(data);
          if (projects) await projects.syncLocked({ beforeRestore: Projects.normalize(current[Projects.STORAGE_KEY]) });
          await del(META, JOURNAL);
        } catch (error) {
          try { await rollback(journal); } catch (cause) {
            throw new Error('Atlas could not finish restoring. The safety copy is saved for recovery.', { cause });
          }
          throw error;
        }
        return backup;
      });
      await prune({ protectNonempty: empty(before.counts) }).catch(() => {});
      await onRestored?.();
      return { beforeRestore: before.id };
    });
  }

  const restore = id => replace(async () => (await readSaved(id)).data, 'keep');
  const restoreData = data => replace(() => data, 'throw');
  const read = id => exclusive(() => readSaved(id));
  const remove = id => exclusive(async () => {
    if (!validId(id)) return;
    if ((await get(META, JOURNAL))?.id === id) throw new Error('This saved copy is needed to finish recovering your data.');
    await del(MANIFESTS, id);
    await gc();
  });

  // No safety lock here: the sweep calls under Page -> Images, and taking the safety
  // lock would invert the order. Publishing is serialized with that sweep by the Page lock.
  const imageRefs = async () => new Set((await saved()).flatMap(row => row.refs));
  return { take, list, read, restore, remove, imageRefs, recover, restoreData };
}

export const take = reason => createSnapshots().take(reason);
export const list = () => createSnapshots().list();
export const read = id => createSnapshots().read(id);
export const restore = id => createSnapshots().restore(id);
export const remove = id => createSnapshots().remove(id);
export const imageRefs = () => createSnapshots().imageRefs();
