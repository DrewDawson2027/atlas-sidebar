// Atlas new tab. Drew, 2026-11-29: people want Chrome's own new tab and the sidebar, both. Chrome
// lets no add-on draw on its own new tab, so this page rebuilds it, without Google's logo: the search
// box, and shortcuts that work like Chrome's (your most visited sites, Add shortcut, and an x to
// remove one). onpage/content.js, loaded by newtab.html, adds the sidebar.
const MAX_TILES = 10;
const box = document.getElementById('box');
const q = document.getElementById('q');
const tiles = document.getElementById('tiles');
const SHORTCUTS = 'atlas.ntp.shortcuts'; // [{ url, title }] added with Add shortcut
const HIDDEN = 'atlas.ntp.hidden'; // most visited sites removed with their x

// Something typed that is a web address opens it; anything else is a search with the browser's
// own search engine, the same split Chrome's box makes.
export function asAddress(text) {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  if (/^localhost(:\d+)?(\/|$)/i.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(t)) return `https://${t}`;
  return null;
}

box.addEventListener('submit', event => {
  event.preventDefault();
  const text = q.value.trim();
  if (!text) return;
  const address = asAddress(text);
  if (address) location.href = address;
  else chrome.search.query({ text, disposition: 'CURRENT_TAB' });
});

function favicon(url) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', url);
  u.searchParams.set('size', '32');
  return u.href;
}
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

async function read() {
  const got = await chrome.storage.local.get([SHORTCUTS, HIDDEN]).catch(() => ({}));
  return { mine: Array.isArray(got[SHORTCUTS]) ? got[SHORTCUTS] : [], hidden: Array.isArray(got[HIDDEN]) ? got[HIDDEN] : [] };
}

function tile(site, onRemove) {
  const a = document.createElement('a');
  a.className = 'tile';
  a.href = site.url;
  a.title = site.title || site.url;
  const bubble = document.createElement('span');
  bubble.className = 'bubble';
  const img = document.createElement('img');
  img.src = favicon(site.url);
  img.alt = '';
  img.width = 24;
  img.height = 24;
  bubble.append(img);
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = site.title || hostOf(site.url);
  const x = document.createElement('button');
  x.className = 'remove';
  x.type = 'button';
  x.textContent = '×';
  x.setAttribute('aria-label', `Remove ${name.textContent}`);
  x.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); void onRemove(); });
  a.append(bubble, name, x);
  return a;
}

export async function showTiles() {
  const { mine, hidden } = await read();
  let top = [];
  try { top = await chrome.topSites.get(); } catch { top = []; }
  const seen = new Set(mine.map(s => s.url));
  const visited = top.filter(s => /^https?:/.test(s.url) && !hidden.includes(s.url) && !seen.has(s.url));
  const sites = [...mine.map(s => ({ ...s, mine: true })), ...visited].slice(0, MAX_TILES);
  const out = sites.map(site => tile(site, async () => {
    const now = await read();
    if (site.mine) await chrome.storage.local.set({ [SHORTCUTS]: now.mine.filter(s => s.url !== site.url) });
    else await chrome.storage.local.set({ [HIDDEN]: [...now.hidden, site.url] });
    await showTiles();
  }));
  if (sites.length < MAX_TILES) {
    const add = document.createElement('button');
    add.className = 'tile';
    add.type = 'button';
    add.id = 'add-tile';
    add.innerHTML = '<span class="bubble" aria-hidden="true">+</span><span class="name">Add shortcut</span>';
    add.addEventListener('click', openAdd);
    out.push(add);
  }
  tiles.replaceChildren(...out);
}

const dialog = document.getElementById('add');
const nameIn = document.getElementById('add-name');
const urlIn = document.getElementById('add-url');
function openAdd() {
  nameIn.value = '';
  urlIn.value = '';
  dialog.showModal();
  urlIn.focus();
}
document.getElementById('add-cancel').addEventListener('click', () => dialog.close());
document.getElementById('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  const url = asAddress(urlIn.value);
  if (!url) { urlIn.setCustomValidity('Type a web address, like example.com'); urlIn.reportValidity(); return; }
  urlIn.setCustomValidity('');
  const now = await read();
  const entry = { url, title: nameIn.value.trim() || hostOf(url) };
  await chrome.storage.local.set({ [SHORTCUTS]: [...now.mine.filter(s => s.url !== url), entry], [HIDDEN]: now.hidden.filter(u => u !== url) });
  dialog.close();
  await showTiles();
});
urlIn.addEventListener('input', () => urlIn.setCustomValidity(''));

void showTiles();
