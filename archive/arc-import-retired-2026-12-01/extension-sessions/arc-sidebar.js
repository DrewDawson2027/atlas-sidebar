import {
  savableUrl, cleanTitle, MAX_TABS, MAX_TITLE, COLORS, ProjectsError,
} from '../projects/projects-model.js';

const MAX_BYTES = 25 * 1024 * 1024;
const INVALID_FILE = "That file isn't an Arc sidebar file.";
const SPACE_COLORS = ['blue', 'green', 'orange', 'purple', 'red', 'cyan', 'pink', 'yellow', 'grey']
  .filter(color => COLORS.includes(color));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Arc stores a marker object followed by its container id.
function containerIds(space) {
  const values = Array.isArray(space.newContainerIDs) ? space.newContainerIDs : space.containerIDs;
  const ids = {};
  if (!Array.isArray(values)) return ids;
  for (let i = 0; i + 1 < values.length; i++) {
    const marker = values[i];
    if (!isObject(marker) || typeof values[i + 1] !== 'string') continue;
    for (const kind of ['pinned', 'unpinned']) {
      if (Object.hasOwn(marker, kind) && ids[kind] === undefined) ids[kind] = values[i + 1];
    }
  }
  return ids;
}

/**
 * Read Arc's StorableSidebar JSON without changing it or accessing browser state.
 * Parent links determine membership; childrenIds only determines sibling order.
 */
export function parseArcSidebar(input) {
  let json = input;
  if (typeof input === 'string') {
    if (input.length > MAX_BYTES || new TextEncoder().encode(input).byteLength > MAX_BYTES) {
      throw new ProjectsError('That file is too big to be an Arc sidebar file.');
    }
    try {
      json = JSON.parse(input);
    } catch {
      throw new ProjectsError(INVALID_FILE);
    }
  }
  const containers = json?.sidebar?.containers;
  const container = Array.isArray(containers) && containers.find(value =>
    isObject(value) && Array.isArray(value.spaces) && Array.isArray(value.items));
  if (!container) throw new ProjectsError(INVALID_FILE);

  const items = new Map();
  const byParent = new Map();
  for (const item of container.items) {
    if (!isObject(item) || typeof item.id !== 'string' || items.has(item.id)) continue;
    items.set(item.id, item);
    if (typeof item.parentID !== 'string') continue;
    if (!byParent.has(item.parentID)) byParent.set(item.parentID, []);
    byParent.get(item.parentID).push(item);
  }

  // Cache ordered children once, including children omitted from an incomplete list.
  const ordered = new Map();
  function children(id) {
    if (ordered.has(id)) return ordered.get(id);
    const siblings = byParent.get(id) || [];
    const listed = items.get(id)?.childrenIds;
    const result = [];
    const seen = new Set();
    if (Array.isArray(listed)) {
      for (const childId of listed) {
        const child = items.get(childId);
        if (child?.parentID !== id || seen.has(childId)) continue;
        seen.add(childId);
        result.push(child);
      }
    }
    for (const child of siblings) {
      if (!seen.has(child.id)) result.push(child);
    }
    ordered.set(id, result);
    return result;
  }

  const spaces = [];
  let skipped = 0;
  let untitled = 0;
  let spaceIndex = 0;
  for (const raw of container.spaces) {
    if (!isObject(raw)) continue;
    const title = cleanTitle(raw.title, MAX_TITLE) || `Space ${++untitled}`;
    const color = SPACE_COLORS[spaceIndex++ % SPACE_COLORS.length];
    const space = { id: raw.id, title, color, pinned: [], unpinned: [], tabCount: 0 };
    const ids = containerIds(raw);
    const seenUrls = new Set();

    for (const kind of ['pinned', 'unpinned']) {
      const root = ids[kind];
      if (root === undefined) continue;
      const visited = new Set([root]);
      function visit(item, depth, topFolder) {
        if (depth > 32 || visited.has(item.id)) return;
        visited.add(item.id);
        if (isObject(item.data?.tab)) {
          const tab = item.data.tab;
          const url = tab.savedURL;
          if (!savableUrl(url) || seenUrls.has(url) || space.tabCount >= MAX_TABS) {
            skipped++;
            return;
          }
          seenUrls.add(url);
          const saved = { url, title: cleanTitle(item.title || tab.savedTitle || url, 200) || cleanTitle(url, 200) };
          if (kind === 'pinned' && topFolder !== undefined) saved.folder = topFolder;
          space[kind].push(saved);
          space.tabCount++;
          return;
        }
        const folder = topFolder === undefined ? cleanTitle(item.title) : topFolder;
        for (const child of children(item.id)) visit(child, depth + 1, folder);
      }
      for (const child of children(root)) visit(child, 1, undefined);
    }
    if (space.tabCount) spaces.push(space);
  }
  return { spaces, skipped };
}
