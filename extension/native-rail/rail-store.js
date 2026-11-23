// Lane B (engineering/LANES.md), B8. The one write path for chrome.storage.local['atlas.rail'].
// Every rail view (one per window) and the service worker change the model through
// transact(), which holds a Web Lock named RAIL_LOCK for the read-change-write. Web Locks
// are shared by every page and worker of the extension origin, so two windows writing at
// once both land instead of the later write dropping the earlier one.
import * as Model from './rail-model.js';

export const RAIL_LOCK = 'atlas.rail.write';

// Used only where navigator.locks is missing: it orders writes within this context.
let fallback = Promise.resolve();

export function withRailLock(task, { locks = globalThis.navigator?.locks } = {}) {
  if (locks && typeof locks.request === 'function') return locks.request(RAIL_LOCK, { mode: 'exclusive' }, () => task());
  const run = fallback.then(() => task());
  fallback = run.catch(() => {});
  return run;
}

async function readRecords(storage) {
  return storage.get([Model.STORAGE_KEY, Model.LEGACY_STORAGE_KEY]);
}

// Stores the model on first run (migrating today's rail) and returns { model, readOnly }.
export function ensureModel(storage, options = {}) {
  return withRailLock(async () => {
    const { model, write, readOnly = false } = Model.loadModel(await readRecords(storage));
    if (write && !readOnly) await storage.set({ [Model.STORAGE_KEY]: model });
    return { model, readOnly };
  }, options);
}

// Reads the stored model, applies `change(model)` (which returns a model, or { model, item }),
// and writes the result only when it differs. Returns { model, item, changed }.
export function transact(storage, change, options = {}) {
  return withRailLock(async () => {
    const { model, write, readOnly } = Model.loadModel(await readRecords(storage));
    if (readOnly) throw new Model.RailModelError('This rail was saved by a newer version of Atlas, so it cannot be changed here.');
    const result = await change(model);
    const updated = Model.normalizeModel(result?.model || result || model);
    const changed = write || JSON.stringify(updated) !== JSON.stringify(model);
    if (changed) await storage.set({ [Model.STORAGE_KEY]: updated });
    return { model: updated, item: result?.item || null, changed };
  }, options);
}

// The rail's real shortcut, read from Chrome so a label can never drift from the binding
// (Settings can remap it). On the Mac it is written Control, Option, Command, Shift, key.
export const RAIL_COMMAND = 'toggle-sidebar';
export const RAIL_SHORTCUT_DEFAULT = '⌥⇧S';

export function shortcutLabel(keys, mac = /Mac/.test(globalThis.navigator?.platform || '')) {
  if (!keys || !mac) return keys || '';
  const has = (word, symbol) => new RegExp(`${word}\\+|${symbol}`).test(keys);
  const key = keys.replace(/[⌃⌥⌘⇧]/g, '').split('+').filter(Boolean).pop() || '';
  return `${has('MacCtrl', '⌃') ? '⌃' : ''}${has('Alt', '⌥') ? '⌥' : ''}${has('(?:Command|Ctrl)', '⌘') ? '⌘' : ''}${has('Shift', '⇧') ? '⇧' : ''}${key.toUpperCase()}`;
}

// '' when the command has no key assigned or the API is missing.
export async function railShortcut(commands = globalThis.chrome?.commands) {
  try {
    const command = (await commands.getAll()).find(entry => entry.name === RAIL_COMMAND);
    return shortcutLabel(command?.shortcut || '');
  } catch { return ''; }
}
