// Small storage helpers shared by trash, snapshots and the portable backup.
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const hostile = key => ['__proto__', 'constructor', 'prototype'].includes(key);
export const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(id) && !hostile(id);
export const projectId = id => typeof id === 'string' && /^p_[a-z0-9_]{1,40}$/i.test(id);
export const imageRef = ref => typeof ref === 'string' && /^atlas-img:[0-9a-f]{32}$/.test(ref);
export const imageKey = ref => `atlas.pageImg.${ref.slice('atlas-img:'.length)}`;

// getKeys arrived after Chrome 120. Older Chrome needs one full read, not two.
export async function select(storage, matches) {
  if (typeof storage.getKeys === 'function') {
    const keys = (await storage.getKeys()).filter(matches);
    return keys.length ? storage.get(keys) : {};
  }
  return Object.fromEntries(Object.entries(await storage.get(null)).filter(([key]) => matches(key)));
}

// Storage can return object fields in a different order. Arrays (tabs, blocks, rail) are ordered.
export function same(a, b) {
  const stack = [[a, b]];
  while (stack.length) {
    const [left, right] = stack.pop();
    if (left === right) continue;
    if (Array.isArray(left)) {
      if (!Array.isArray(right) || left.length !== right.length) return false;
      for (let i = 0; i < left.length; i++) stack.push([left[i], right[i]]);
      continue;
    }
    if (!object(left) || !object(right)) return false;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;
      stack.push([left[key], right[key]]);
    }
  }
  return true;
}

export function pageImageRefs(doc) {
  return (Array.isArray(doc?.blocks) ? doc.blocks : [])
    .filter(block => block?.kind === 'image' && imageRef(block.src)).map(block => imageKey(block.src));
}

const chains = new Map();
export function turn(name, task, locks = globalThis.navigator?.locks) {
  if (locks?.request) return locks.request(name, { mode: 'exclusive' }, task);
  const run = (chains.get(name) || Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  chains.set(name, tail);
  void tail.then(() => { if (chains.get(name) === tail) chains.delete(name); });
  return run;
}

// Shared by the worker and Page tabs. No cross-model writer may take this inside a Page lock.
export const PROJECT_LOCK = 'atlas.projects.write';
export const withProjectLock = (task, { locks } = {}) => turn(PROJECT_LOCK, task, locks);
