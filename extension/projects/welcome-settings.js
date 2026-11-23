// Settings > Welcome back (BLD-19). The rule (ask / all with optional summary / none) is
// atlas.welcome.set; each project's override (follow / always / never) is
// atlas.projects.setRestore. Every change saves at once and says so.
import { displayTitle } from './projects-model.js';
import { send, esc, color, counts } from './pages-common.js';

const $ = sel => document.querySelector(sel);
const CHOICES = [['follow', 'Follow the rule above'], ['always', 'Always bring back'], ['never', 'Never bring back']];
let welcome = { mode: 'ask', summaryAfterAll: false };
let model = null;
let pages = {};
let timer = 0;

function saved(text, err = false) {
  const el = $('#saved');
  el.textContent = text;
  el.style.color = err ? 'var(--ui-danger, #9a3412)' : '';
  clearTimeout(timer);
  if (!err) timer = setTimeout(() => { el.textContent = ''; }, 2400);
}

function renderRule() {
  for (const input of document.querySelectorAll('input[name="mode"]')) input.checked = input.value === welcome.mode;
  const summary = $('#summary');
  summary.checked = welcome.summaryAfterAll;
  summary.disabled = welcome.mode !== 'all';
  $('#summary-row').classList.toggle('off', welcome.mode !== 'all');
}

function renderProjects() {
  const list = model ? model.order.map(id => model.projects[id]).filter(Boolean) : [];
  $('#plist').innerHTML = list.map(p => {
    const title = esc(displayTitle(p));
    return `<div class="prow" data-id="${esc(p.id)}" style="--pc:${color(p.color)}">
      <span class="bar" aria-hidden="true"></span>
      <div class="grow"><div class="pname">${title}</div><div class="meta">${esc(counts(p, pages))}</div></div>
      <select class="dd${p.restore !== 'follow' ? ' set' : ''}" aria-label="When Chrome opens again, ${title}">
        ${CHOICES.map(([v, label]) => `<option value="${v}"${p.restore === v ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </div>`;
  }).join('');
  $('#plist').hidden = !list.length;
  $('#pempty').hidden = Boolean(list.length);
}

async function saveRule(next) {
  const before = welcome;
  welcome = { ...welcome, ...next };
  renderRule();
  try {
    await send('atlas.welcome.set', welcome);
    saved('Saved');
  } catch (e) {
    welcome = before;
    renderRule();
    saved(e.message, true);
  }
}

document.addEventListener('change', async event => {
  const el = event.target;
  if (el.name === 'mode') return saveRule({ mode: el.value });
  if (el.id === 'summary') return saveRule({ summaryAfterAll: el.checked });
  const id = el.closest('.prow')?.dataset.id;
  if (!id || el.tagName !== 'SELECT') return;
  const before = model.projects[id].restore;
  try {
    await send('atlas.projects.setRestore', { id, restore: el.value });
    model.projects[id] = { ...model.projects[id], restore: el.value };
    el.classList.toggle('set', el.value !== 'follow');
    saved('Saved');
  } catch (e) {
    el.value = before;
    saved(e.message, true);
  }
});

$('#chrome-startup').addEventListener('click', event => {
  event.preventDefault();
  chrome.tabs.create({ url: 'chrome://settings/onStartup' }).catch(() => {});
});

async function load() {
  try {
    const state = await send('atlas.projects.state');
    model = state.model;
    pages = state.pages || {};
    welcome = state.welcome || welcome;
  } catch (e) {
    saved(e.message, true);
  }
  renderRule();
  renderProjects();
}

// Another window (the sidebar menu, the Welcome back page) can change a project's choice or the list.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes['atlas.projects'] || changes['atlas.welcome'])) return;
  if (document.activeElement?.closest('.prow, .choices')) return; // our own save; the page already shows it
  load();
});

load();
