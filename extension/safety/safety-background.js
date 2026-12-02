// Hourly maintenance and the extension-page-only safety message API. Register this before
// Projects' install listener so beforeUpgrade() is already holding the update snapshot promise.
import { createProjectsService } from '../projects/projects-service.js';
import * as Projects from '../projects/projects-model.js';
import * as Pages from '../pages/pages-store.js';
import { createSnapshots } from './snapshots.js';
import * as Backup from './backup-file.js';
import * as Trash from './trash.js';
import { projectId, same, turn } from './records.js';

const ALARM = 'atlas.safety';
const DAILY_MS = 20 * 60 * 60 * 1000;
const report = error => console.warn('[Atlas safety]', error?.message || error);
const initialized = new WeakMap();

export function initSafety({ api = globalThis.chrome, projects = createProjectsService({ api }), onRestored,
  indexedDB = globalThis.indexedDB, now = Date.now } = {}) {
  if (initialized.has(api)) return initialized.get(api);
  const storage = api.storage.local;
  const options = { api, projects, indexedDB, now };
  const snapshots = createSnapshots({ ...options, onRestored });
  const trashTurn = task => projects.withLock(() => Pages.withPageLock(task));
  let upgrade = null;
  const beforeUpgrade = () => upgrade || Promise.resolve();
  // A recovery that fails is reported and tried again before the next copy; it never blocks lists, trash or the folder.
  const ready = snapshots.recover().catch(report);

  async function ensureAlarm() {
    if (api.alarms && !await api.alarms.get(ALARM)) await api.alarms.create(ALARM, { periodInMinutes: 60 });
  }
  void ensureAlarm().catch(report);
  api.runtime.onStartup?.addListener(() => ensureAlarm().catch(report));
  api.runtime.onInstalled?.addListener(details => {
    if (details?.reason === 'update') {
      upgrade = ready.then(() => snapshots.take('update'));
      void upgrade.catch(report);
    }
    return ensureAlarm().catch(report);
  });

  async function saveFolder(required = false) {
    const handle = await Backup.savedFolder(options);
    if (!handle || await Backup.permission(handle) !== 'granted') {
      if (!required) return { skipped: handle ? 'paused' : 'off' };
      throw new Error(handle ? 'Reconnect the backup folder to save a backup.' : 'Choose a backup folder first.');
    }
    return Backup.writeToFolder(handle, { ...options, remembered: true });
  }

  api.alarms?.onAlarm?.addListener(alarm => {
    if (alarm?.name !== ALARM) return;
    return turn(ALARM, async () => {
      await ready;
      await beforeUpgrade().catch(() => {});
      const daily = (await snapshots.list()).find(row => row.reason === 'daily');
      // These are independent copies: even if IDB is full, the folder can still be saved.
      if (!daily || now() - daily.at > DAILY_MS) await snapshots.take('daily').catch(report);
      await saveFolder().catch(report);
      await trashTurn(() => Trash.expire(storage, { now: now() }));
    }).catch(report);
  });

  function restoreTrash(id) {
    return trashTurn(async () => {
      const row = await Trash.get(storage, id);
      if (!row) throw new Error('That Recently removed item is gone.');
      if (row.kind === 'page') {
        const doc = await Pages.restoreTrashedPage(api.runtime, storage, row);
        return { kind: 'page', id: doc.id };
      }
      if (row.kind !== 'project' || !projectId(row.project?.id)) throw new Error('This removed project could not be read.');
      const model = await projects.readModel();
      const retry = projectId(row.restoredId);
      let restored = retry ? row.restoredId : row.project.id;
      if (!retry) while (Projects.get(model, restored)) restored = Projects.makeId();
      if (!retry || !Projects.get(model, restored)) {
        const next = Projects.restoreProject(model, row.project, { id: restored, index: row.index });
        await storage.set({ [Projects.STORAGE_KEY]: next, [Trash.PREFIX + id]: { ...row, restoredId: restored } });
        if (!same(next, await projects.readModel())) throw new Error('Could not verify the restored project. It is still in Recently removed.');
      }
      await Trash.drop(storage, id);
      return { kind: 'project', id: restored };
    });
  }

  const handlers = new Map(Object.entries({
    'atlas.safety.list': async () => ({ snapshots: await snapshots.list(), backup: await Backup.status(options) }),
    'atlas.safety.snapshot': async () => ({ snapshot: await snapshots.take('manual') }),
    'atlas.safety.restore': async ({ id }) => snapshots.restore(id),
    // A Settings page is restoring a file. This waits its turn behind that restore, and finishes the job if the page closed.
    'atlas.safety.watch': async () => { await snapshots.recover(); return {}; },
    'atlas.safety.backupNow': async () => {
      const result = await saveFolder(true);
      if (result.skipped) throw new Error('Choose a backup folder first.');
      return result;
    },
    'atlas.trash.list': async () => ({ items: await Trash.list(storage) }),
    'atlas.trash.restore': async ({ id }) => ({ restored: await restoreTrash(id) }),
    'atlas.trash.drop': async ({ id }) => { await trashTurn(() => Trash.drop(storage, id)); return {}; },
    'atlas.safety.export': async () => ({ backup: await Backup.buildBackup(options) }),
    'atlas.safety.import': async ({ text }) => {
      const parsed = Backup.parseBackup(text);
      return { ...await Backup.restoreBackup(parsed, { mode: 'replace', snapshots }), skipped: parsed.skipped };
    }
  }));
  const failure = message => ({ ok: false, error: { message } });
  api.runtime.onMessage.addListener((message, sender, respond) => {
    const handler = handlers.get(message?.type);
    if (!handler) return false;
    if (sender?.id !== api.runtime.id || typeof sender.url !== 'string' || !sender.url.startsWith(api.runtime.getURL(''))) {
      respond(failure('Atlas only answers its own pages.'));
      return false;
    }
    ready.then(() => beforeUpgrade().catch(() => {})).then(() => handler(message)).then(result => respond({ ok: true, ...result }),
      error => respond(failure(error?.message || 'Something went wrong.')));
    return true;
  });
  const safety = { beforeUpgrade, ready, snapshots };
  initialized.set(api, safety);
  return safety;
}
