// Settings > Import > Arc spaces (BLD-19). Reads Arc's StorableSidebar.json in the page (nothing leaves the
// computer) and, in that same step, turns every space into a project through atlas.projects.importArc. A space
// whose name already matches a project is left out and listed unticked, so importing the same file twice does
// not double the sidebar; ticking one of those and pressing Import brings it in anyway.
import { parseArcSidebar } from './arc-sidebar.js';
import { titleKey as key } from '../projects/projects-model.js';

const $ = id => document.getElementById(id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let spaces = [];
let existing = new Set();
let busy = false;
let lastSkipped = 0;

function status(text, error = false) {
  const el = $('arc-status');
  el.textContent = text;
  el.classList.toggle('err', error);
}

async function send(type, payload = {}) {
  const answer = await chrome.runtime.sendMessage({ type, ...payload });
  if (!answer?.ok) throw new Error(answer?.error?.message || answer?.error || 'Atlas could not do that.');
  return answer;
}

function ticked() { return [...document.querySelectorAll('#arc-spaces input:checked')].map(i => spaces[Number(i.value)]); }

function renderButton() {
  const n = ticked().length;
  const button = $('arc-import');
  button.textContent = n ? `Import ${plural(n, 'space')}` : 'Import';
  button.disabled = busy || !n;
}

function render(skipped) {
  lastSkipped = skipped;
  $('arc-spaces').innerHTML = spaces.map((s, i) => {
    const dupe = existing.has(key(s.title));
    const parts = [];
    if (s.pinned.length) parts.push(`${s.pinned.length} pinned`);
    if (s.unpinned.length) parts.push(plural(s.unpinned.length, 'tab'));
    if (dupe) parts.push('already in your sidebar');
    return `<label class="set arc-row" style="--pc:var(--c-${esc(s.color)})">
      <input type="checkbox" value="${i}"${dupe ? '' : ' checked'}>
      <span class="bar" aria-hidden="true"></span>
      <span class="l"><b>${esc(s.title)}</b><span>${esc(parts.join(' · '))}</span></span>
    </label>`;
  }).join('');
  $('arc-note').textContent = skipped ? `${plural(skipped, 'tab')} left out (duplicates, or pages Chrome can't reopen)` : '';
  $('arc-preview').hidden = !spaces.length;
  renderButton();
}

$('arc-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('arc-path').textContent);
    $('arc-copy').textContent = 'Copied';
    setTimeout(() => { $('arc-copy').textContent = 'Copy path'; }, 1800);
  } catch { status('Select the path and copy it with ⌘C.', true); }
});

$('arc-file').addEventListener('change', async () => {
  const file = $('arc-file').files?.[0];
  if (!file) return;
  status('');
  spaces = [];
  try {
    const parsed = parseArcSidebar(await file.text());
    spaces = parsed.spaces;
    try {
      const state = await send('atlas.projects.state');
      existing = new Set(state.model.order.map(id => key(state.model.projects[id]?.title)));
    } catch { existing = new Set(); }
    render(parsed.skipped);
    if (!spaces.length) status('That Arc file has no spaces with tabs Atlas can open.', true);
  } catch (e) {
    render(0);
    status(e.message || "That file isn't an Arc sidebar file.", true);
  }
  $('arc-file').value = '';
  if (ticked().length) await importTicked();
});

$('arc-spaces').addEventListener('change', renderButton);

$('arc-import').addEventListener('click', () => importTicked());

async function importTicked() {
  const pick = ticked();
  if (!pick.length || busy) return;
  busy = true;
  renderButton();
  try {
    const answer = await send('atlas.projects.importArc', {
      spaces: pick.map(s => ({ title: s.title, color: s.color, tabs: [...s.pinned.map(t => ({ ...t, pinned: true })), ...s.unpinned] })),
    });
    const made = answer.ids?.length || 0;
    for (const s of pick) existing.add(key(s.title));
    spaces = spaces.filter(s => !pick.includes(s));
    render(lastSkipped);
    status(made === pick.length
      ? `${plural(made, 'space')} ${made === 1 ? 'is' : 'are'} now ${made === 1 ? 'a project' : 'projects'} in your sidebar. Click one to open its tabs.`
      : `${made} of ${plural(pick.length, 'space')} came in. Atlas holds 100 projects at most.`, made !== pick.length);
  } catch (e) {
    status(e.message, true);
  } finally {
    busy = false;
    renderButton();
  }
}
