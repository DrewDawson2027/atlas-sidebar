// Atlas new tab. The sidebar comes from onpage/content.js, loaded by newtab.html, so opening a
// new tab no longer hides it. Typing goes to Chrome's address bar, which Chrome focuses first on
// every new tab, so this page has no search box of its own (Drew, 2026-11-26). It only lists the
// Pages written in last, when there are any.
const COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
const MAX_RECENT = 6;
const recent = document.getElementById('recent');
const list = document.getElementById('recent-list');
const first = document.getElementById('first');

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function showRecent() {
  let state;
  try { state = await chrome.runtime.sendMessage({ type: 'atlas.projects.state' }); } catch { return; }
  const projects = state?.model?.projects || {};
  const rows = [];
  for (const p of Object.values(projects)) {
    for (const pageId of p.pageIds || []) {
      const pg = state.pages?.[pageId];
      if (pg) rows.push({ pg, p });
    }
  }
  rows.sort((a, b) => (b.pg.updatedAt || 0) - (a.pg.updatedAt || 0));
  list.replaceChildren(...rows.slice(0, MAX_RECENT).map(({ pg, p }) => {
    const li = el('li');
    const button = el('button');
    button.type = 'button';
    button.innerHTML = '<svg class="i doc" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M9.5 12h5M9.5 15.5h5"/></svg>';
    const where = el('span', 'p');
    where.style.setProperty('--pc', `var(--c-${COLORS.includes(p.color) ? p.color : 'grey'})`);
    where.append(el('span', 'dot'), el('span', '', p.title || 'Untitled project'));
    button.append(el('span', 't', `${pg.emoji ? `${pg.emoji} ` : ''}${pg.title || 'Untitled'}`), where, el('span', 'w', pg.updatedAt ? ago(pg.updatedAt) : ''));
    // Opens the Page in the note panel beside the sidebar, the same place it opens on a website.
    button.addEventListener('click', () => { void chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: true, note: pg.id }).catch(() => {}); });
    li.append(button);
    return li;
  }));
  recent.hidden = rows.length === 0;
  // A first new tab is not a blank screen: one quiet line says what will show up here.
  first.hidden = rows.length > 0;
}

showRecent();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes['atlas.projects'] || Object.keys(changes).some(k => k.startsWith('atlas.page.')))) showRecent();
});
