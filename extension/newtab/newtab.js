// Atlas new tab. Drew, 2026-11-28 and 2026-11-29: a new tab should look like Chrome's own (not an
// Atlas page), and the sidebar must not vanish when one opens. Chrome lets no add-on draw on its
// own new tab, so this page copies its layout, a search box over the most visited sites, and
// onpage/content.js (loaded by newtab.html) adds the sidebar. Nothing Atlas-specific is drawn here.
const MAX_TILES = 10;
const box = document.getElementById('box');
const q = document.getElementById('q');
const tiles = document.getElementById('tiles');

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

async function showTiles() {
  let sites = [];
  try { sites = await chrome.topSites.get(); } catch { sites = []; }
  sites = sites.filter(s => /^https?:/.test(s.url)).slice(0, MAX_TILES);
  tiles.replaceChildren(...sites.map(s => {
    const a = document.createElement('a');
    a.className = 'tile';
    a.href = s.url;
    a.title = s.title || s.url;
    const bubble = document.createElement('span');
    bubble.className = 'bubble';
    const img = document.createElement('img');
    img.src = favicon(s.url);
    img.alt = '';
    img.width = 24;
    img.height = 24;
    bubble.append(img);
    const name = document.createElement('span');
    name.className = 'name';
    let host = s.url;
    try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch {}
    name.textContent = s.title || host;
    a.append(bubble, name);
    return a;
  }));
  tiles.hidden = sites.length === 0;
}

showTiles();
