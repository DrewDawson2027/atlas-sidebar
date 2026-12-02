// Recently removed. The caller holds the item writer's lock from put through delete,
// and from reading a row through restoring or dropping it.
import { object, validId, pageImageRefs, select, same } from './records.js';

export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const PREFIX = 'atlas.trash.';
const keyOf = id => `${PREFIX}${id}`;

export async function list(storage) {
  const records = await select(storage, key => key.startsWith(PREFIX));
  return Object.entries(records).filter(([key, row]) => object(row) && validId(row.id) && key === keyOf(row.id))
    .map(([, row]) => row).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
}

export async function get(storage, id) {
  if (!validId(id)) return null;
  const row = (await storage.get(keyOf(id)))[keyOf(id)];
  return row?.id === id ? row : null;
}

export async function put(storage, row) {
  if (!validId(row?.id) || !['page', 'project'].includes(row.kind) || !Number.isFinite(row.at)) {
    throw new Error('This item could not be saved to Recently removed.');
  }
  await storage.set({ [keyOf(row.id)]: row });
  if (!same(await get(storage, row.id), row)) throw new Error('Could not verify the Recently removed item.');
  return row;
}

export async function drop(storage, id) {
  if (validId(id)) await storage.remove(keyOf(id));
}

export async function expire(storage, { now = Date.now() } = {}) {
  const keys = (await list(storage)).filter(row => now - row.at >= KEEP_MS).map(row => keyOf(row.id));
  if (keys.length) await storage.remove(keys);
  return { removed: keys.length };
}

export async function imageRefs(storage) {
  return new Set((await list(storage)).flatMap(row => pageImageRefs(row.doc)));
}
