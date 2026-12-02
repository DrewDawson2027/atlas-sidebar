// Settings > Recently removed. One row per removed project or Page, for 30 days (safety/trash.js).
import { esc, plural, send, when } from './pages-common.js';
import { KEEP_MS, PREFIX } from '../safety/trash.js';

const $ = sel => document.querySelector(sel);
let items = [];
let asking = null;
let timer = 0;

function saved(text, err = false) {
  const el = $('#saved');
  el.textContent = text;
  el.style.color = err ? 'var(--ui-danger, #9a3412)' : '';
  clearTimeout(timer);
  if (!err) timer = setTimeout(() => { el.textContent = ''; }, 5000);
}
function left(at) {
  const days = Math.ceil((at + KEEP_MS - Date.now()) / 86400000);
  return days <= 1 ? 'less than a day left' : `${days} days left`;
}
const nameOf = item => item.title || (item.kind === 'page' ? 'Untitled' : 'Unnamed project');
function what(item) {
  if (item.kind === 'page') return 'Page';
  const tabs = item.project?.tabs?.length || 0;
  return tabs ? `Project, ${plural(tabs, 'tab')}` : 'Project';
}

function draw() {
  $('#items').innerHTML = items.length ? items.map(item => `<div class="set" data-id="${esc(item.id)}">${asking === item.id
    ? `<div class="l"><b>Delete ${esc(nameOf(item))} for good?</b><span>It can't be brought back from here after this.</span></div>
      <div class="btns"><button class="btn" type="button" data-a="cancel">Cancel</button><button class="btn pri" type="button" data-a="yes">Delete</button></div>`
    : `<div class="l"><b>${esc(nameOf(item))}</b><span>${esc(what(item))} · Removed ${esc(when(item.at))} · ${esc(left(item.at))}</span></div>
      <div class="btns"><button class="btn" type="button" data-a="restore" aria-label="Restore ${esc(nameOf(item))}">Restore</button><button class="btn" type="button" data-a="ask" aria-label="Delete ${esc(nameOf(item))} for good">Delete</button></div>`}</div>`).join('')
    : '<p class="hint">Nothing removed in the last 30 days.</p>';
}

async function load() {
  items = (await send('atlas.trash.list')).items.filter(item => Date.now() - item.at < KEEP_MS);
  draw();
}

$('#items').addEventListener('click', async event => {
  const b = event.target.closest('button[data-a]');
  if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  const item = items.find(x => x.id === id);
  const row = () => $(`#items [data-id="${id}"]`);
  if (b.dataset.a === 'ask') { asking = id; draw(); row().querySelector('[data-a="yes"]').focus(); return; }
  if (b.dataset.a === 'cancel') { asking = null; draw(); row().querySelector('[data-a="ask"]').focus(); return; }
  b.disabled = true;
  try {
    if (b.dataset.a === 'restore') await send('atlas.trash.restore', { id });
    else await send('atlas.trash.drop', { id });
    asking = null;
    await load();
    saved(b.dataset.a === 'restore' ? `${nameOf(item)} is back.` : `${nameOf(item)} is deleted.`);
  } catch (error) { b.disabled = false; saved(error.message, true); }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && !asking && Object.keys(changes).some(key => key.startsWith(PREFIX))) void load().catch(() => {});
});
void load().catch(error => saved(error.message, true));
