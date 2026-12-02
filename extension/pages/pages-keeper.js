// The keeper's whole-page hand-over (BLD-109). A Page that closes before its debounced save
// lands hands the service worker two copies of itself: `base`, the page as it expects storage to
// hold it (what it loaded plus every write of its own that has landed), and `next`, the page as
// it is on screen. Plain typed text travels as small edits (pages-background.js); everything
// else (a table cell, a new, moved or deleted block, a to-do tick, an icon) travels in this pair.
//
// mergeSnapshot(stored, base, next) lays the Page's changes on what storage holds now, one block
// at a time, and never writes over a newer save from elsewhere: a block is taken from `next`
// only while storage still holds it as `base` had it. A block someone else changed since stays as
// they left it, a block they removed stays removed, and a change the Page already stored (storage
// equals `next`) changes nothing, so applying the same hand-over twice is harmless.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Fields that belong to storage, never to a hand-over.
const OWN = new Set(['id', 'blocks', 'rev', 'createdAt', 'updatedAt']);

export function mergeSnapshot(stored, base, next) {
  if (!stored || !base || !next || !Array.isArray(stored.blocks) || !Array.isArray(base.blocks) || !Array.isArray(next.blocks)) return stored;
  const out = { ...stored };
  // Page-level fields (icon, cover, banner): the Page's change, unless storage moved on.
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (OWN.has(key) || same(base[key], next[key]) || !same(stored[key], base[key])) continue;
    if (next[key] === undefined) delete out[key]; else out[key] = next[key];
  }

  const baseBy = new Map(base.blocks.map(block => [block.id, block]));
  const nextBy = new Map(next.blocks.map(block => [block.id, block]));
  const storedIds = new Set(stored.blocks.map(block => block.id));

  // 1. Changed and deleted blocks that storage still holds the way the Page last knew them.
  // Where a change of the Page's was passed over for theirs, its deletions are too: joining two
  // lines changes one block and deletes the other, and half of that would lose the words.
  const passedOver = stored.blocks.some(block => {
    const was = baseBy.get(block.id);
    const now = nextBy.get(block.id);
    return was && now && !same(block, was) && !same(now, was) && !same(block, now);
  });
  let blocks = [];
  for (const block of stored.blocks) {
    const was = baseBy.get(block.id);
    const now = nextBy.get(block.id);
    if (!was) { blocks.push(block); continue; } // added elsewhere: not ours to touch
    if (!same(block, was)) { blocks.push(block); continue; } // changed elsewhere: theirs wins
    if (!now && passedOver) { blocks.push(block); continue; }
    if (!now) continue; // the Page deleted it
    blocks.push(same(now, was) ? block : now);
  }

  // 2. Blocks the Page added, each after the block that came before it on screen.
  next.blocks.forEach((block, at) => {
    if (baseBy.has(block.id) || storedIds.has(block.id)) return;
    let index = 0;
    for (let i = at - 1; i >= 0; i -= 1) {
      const found = blocks.findIndex(entry => entry.id === next.blocks[i].id);
      if (found >= 0) { index = found + 1; break; }
    }
    blocks.splice(index, 0, block);
  });

  // 3. A move: only when storage still has the order the Page started from, so a block added
  // or moved elsewhere is never shuffled. Blocks the Page does not know keep their place after
  // the block that was before them.
  const order = ids => ids.join('\n');
  const known = blocks.map(block => block.id).filter(id => baseBy.has(id) || nextBy.has(id));
  const baseOrder = base.blocks.map(block => block.id).filter(id => storedIds.has(id));
  const storedOrder = stored.blocks.map(block => block.id).filter(id => baseBy.has(id));
  const wanted = next.blocks.map(block => block.id).filter(id => known.includes(id));
  if (order(baseOrder) === order(storedOrder) && order(known) !== order(wanted)) {
    const byId = new Map(blocks.map(block => [block.id, block]));
    const moved = wanted.map(id => byId.get(id));
    const foreign = blocks.map((block, i) => ({ block, i })).filter(({ block }) => !wanted.includes(block.id));
    for (const { block, i } of foreign) {
      const before = blocks.slice(0, i).reverse().find(entry => wanted.includes(entry.id));
      const at = before ? moved.findIndex(entry => entry.id === before.id) + 1 : 0;
      moved.splice(at, 0, block);
    }
    blocks = moved;
  }
  out.blocks = blocks;
  return out;
}
