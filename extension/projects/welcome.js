// Welcome back page (BLD-19). Reads what the service worker set aside at startup
// (atlas.welcome.pending: projects to offer, projects already restored) and the saved
// projects (atlas.projects.state) for their tabs and Pages. Restore opens each ticked
// project as its own tab group; unticked projects stay saved in the sidebar.
import { displayTitle } from './projects-model.js';
import { send, esc, color, plural, favicon, when, counts, webTabs, closedSentence, pointNote } from './pages-common.js';

const $ = sel => document.querySelector(sel);
const MAX_ITEMS = 14; // tabs listed in the open row; the rest is a count
const ICON = {
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/></svg>',
  tabs: '<svg viewBox="0 0 24 24"><rect x="3.5" y="6" width="17" height="13" rx="2"/><path d="M3.5 10h17M8 6V4h8v2"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="12" cy="5.5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="18.5" r="1.6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M9.5 12h5M9.5 15.5h5"/></svg>',
};

let offer = [];
let restored = [];
let model = null;
let pages = {};
let mode = 'ask';
const ticked = new Set();
const opened = new Set();
const expanded = new Set();
let busy = false;
let closedAt = null; // when the last run of Chrome was last seen, from the service worker; null = unknown
let focus = null; // the project whose earlier points the timeline shows
const from = new Map(); // project id -> the earlier point (its `at`) to bring it back from

const project = id => model?.projects?.[id] || null;

const choices = () => [['follow', mode === 'ask' ? 'Ask each time' : 'Follow my setting'], ['always', 'Always bring this back'], ['never', 'Never bring this back']];

const tabItem = x => `<div class="witem"><img src="${esc(favicon(x.url))}" alt=""><span class="t">${esc(x.title || x.url)}</span></div>`;
const pageItem = x => `<div class="witem page">${ICON.doc}<span class="t">${esc(x.title)}</span></div>`;
const section = (icon, label, html) => `<div class="wlabel">${icon}${label}</div>${html}`;

// Two columns, filled in reading order: Pinned, Tabs, then "Tabs, continued" and Pages on the right,
// split so both columns end at about the same line.
function body(p) {
  const web = webTabs(p, pages);
  const pinned = web.filter(t => t.pinned);
  const all = web.filter(t => !t.pinned);
  const tabs = all.slice(0, Math.max(0, MAX_ITEMS - pinned.length));
  const extra = all.length - tabs.length;
  const docs = p.pageIds.map(id => pages[id]).filter(Boolean);
  const lines = (pinned.length ? pinned.length + 1 : 0) + (tabs.length ? tabs.length + 1 : 0) + (docs.length ? docs.length + 1 : 0) + (extra ? 1 : 0);
  const half = Math.ceil(lines / 2);
  const left = [];
  const right = [];
  let used = 0;
  if (pinned.length) { left.push(section(ICON.pin, 'Pinned', pinned.map(tabItem).join(''))); used += pinned.length + 1; }
  if (tabs.length) {
    const room = docs.length || tabs.length > 3 ? Math.max(used ? 1 : 2, half - used - 1) : tabs.length;
    const first = tabs.slice(0, room);
    const rest = tabs.slice(room);
    left.push(section(ICON.tabs, 'Tabs', first.map(tabItem).join('')));
    if (rest.length) right.push(section(ICON.tabs, 'Tabs, continued', rest.map(tabItem).join('')));
  }
  if (extra) right.push(`<div class="wmore">${plural(extra, 'more tab')}</div>`);
  if (docs.length) right.push(section(ICON.doc, 'Pages, always kept', docs.map(pageItem).join('')));
  if (!left.length) left.push(...right.splice(0));
  return `<div class="wcol">${left.join('')}</div><div class="wcol">${right.join('')}</div>`;
}

function row(p, { pick }) {
  const id = p.id;
  const title = esc(displayTitle(p));
  const at = pick ? from.get(id) : undefined;
  const point = at ? p.history.find(h => h.at === at) : null;
  const meta = point ? `From ${when(point.at)} · ${counts({ ...p, ...point }, pages)}`
    : [when(p.updatedAt), counts(p, pages)].filter(Boolean).join(' · ');
  const label = p.restore === 'always' ? `${ICON.pin}Always comes back` : p.restore === 'never' ? 'Stays saved' : '';
  const open = expanded.has(id);
  return `<div class="wrow${open ? ' open' : ''}" role="listitem" data-id="${esc(id)}" style="--pc:${color(p.color)}">
    <div class="whead">
      <button type="button" class="chev" data-act="toggle" aria-expanded="${open}" aria-label="Show what is in ${title}">${ICON.chev}</button>
      ${pick ? `<input type="checkbox" class="tick" data-act="tick" aria-label="Bring back ${title}"${ticked.has(id) ? ' checked' : ''}>` : ''}
      <span class="bar" aria-hidden="true"></span>
      <div class="grow"><div class="pname">${title}</div><div class="meta">${esc(meta)}</div></div>
      ${pick ? `${label ? `<span class="state">${label}</span>` : ''}
      <button type="button" class="more" data-act="menu" aria-haspopup="menu" aria-expanded="false" aria-label="How ${title} comes back next time">${ICON.more}</button>` : ''}
    </div>
    <div class="wbody">${body(p)}</div>
  </div>`;
}

function render() {
  const offered = offer.map(project).filter(p => p && !opened.has(p.id));
  const back = [...restored, ...opened].map(project).filter(Boolean);
  const saved = model ? model.order.length : 0;
  const lede = $('#lede');
  if (offered.length) {
    const closed = closedSentence(closedAt);
    lede.textContent = `${closed ? `${closed} ` : ''}Your ${plural(saved, 'project')} ${saved === 1 ? 'was' : 'were'} saved on this computer. Choose what comes back, and each one opens as its own tab group.`;
  } else if (back.length) {
    lede.textContent = `${plural(back.length, 'project')} came back as ${back.length === 1 ? 'its own tab group' : 'their own tab groups'}. Everything else is saved in the Atlas sidebar.`;
  } else {
    lede.textContent = '';
  }
  $('#offer').innerHTML = offered.map(p => row(p, { pick: true })).join('');
  $('#offer').hidden = !offered.length;
  $('#actions').hidden = !offered.length;
  const n = offered.filter(p => ticked.has(p.id)).length;
  const restore = $('#restore');
  restore.textContent = n ? `Restore ${plural(n, 'project')}` : 'Restore';
  restore.disabled = busy || !n;
  $('#pages-only').hidden = !offered.some(p => ticked.has(p.id) && p.pageIds.some(id => pages[id]));
  $('#back').hidden = !back.length;
  $('#back-title').textContent = offered.length ? 'Already back' : 'Back now';
  $('#restored').innerHTML = back.map(p => row(p, { pick: false })).join('');
  $('#empty').hidden = Boolean(offered.length || back.length);
  renderTime(offered);
}

// "at 10:58 AM today", "at 9:10 PM yesterday", "on Mon at 4:15 PM", "on Nov 9 at 7:30 PM".
function atTime(ms) {
  const w = when(ms);
  const cut = w.lastIndexOf(', ');
  const day = w.slice(0, cut);
  const time = w.slice(cut + 2);
  return day === 'Today' ? `at ${time} today` : day === 'Yesterday' ? `at ${time} yesterday` : `on ${day} at ${time}`;
}

// The timeline shows the focused project (the row last opened or clicked), else the first
// offered project with earlier points. Only projects with at least one earlier point get one.
function renderTime(offered) {
  const withPast = offered.filter(p => p.history?.length);
  const p = withPast.find(x => x.id === focus) || withPast[0] || null;
  $('main.welcome').classList.toggle('timed', Boolean(p));
  $('#time').hidden = !p;
  if (!p) { $('#points').innerHTML = ''; return; }
  const aside = $('#time');
  aside.style.setProperty('--pc', color(p.color));
  aside.dataset.id = p.id;
  $('#time-title').innerHTML = `<span class="dot" aria-hidden="true"></span>${esc(displayTitle(p))}, restore from`;
  const chosen = from.get(p.id) ?? 0;
  const now = { at: 0, tabs: p.tabs, pageIds: p.pageIds };
  const items = [now, ...p.history].map(pt => {
    const time = pt.at ? when(pt.at) : (closedAt ? when(closedAt) : when(p.updatedAt));
    const note = pt.at ? pointNote(pt, p, pages) : 'When Chrome closed. Last session.';
    return `<label class="point"><input type="radio" name="from" data-act="from" value="${pt.at}"${pt.at === chosen ? ' checked' : ''}>`
      + `<span class="ring" aria-hidden="true"></span><span><span class="phead"><b>${esc(time)}</b>`
      + `<span class="pmeta">${esc(counts({ ...p, ...pt }, pages))}</span></span><span class="pnote">${esc(note)}</span></span></label>`;
  });
  $('#points').innerHTML = items.join('');
}

function status(text, err = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('err', err);
}

async function load() {
  try {
    const [pending, state] = await Promise.all([send('atlas.welcome.pending'), send('atlas.projects.state')]);
    model = state.model;
    pages = state.pages || {};
    mode = pending.welcome?.mode || 'ask';
    closedAt = Number.isFinite(pending.closedAt) ? pending.closedAt : null;
    offer = (pending.offer || []).filter(p => !p.open).map(p => p.id);
    restored = (pending.restored || []).map(p => p.id);
    ticked.clear();
    for (const id of offer) if (project(id)?.restore !== 'never') ticked.add(id);
    render();
  } catch (e) {
    status(e.message, true);
  }
}

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-act]');
  if (!el) return;
  const rowEl = el.closest('.wrow');
  if (rowEl && rowEl.closest('#offer') && rowEl.dataset.id !== focus) { focus = rowEl.dataset.id; renderTime(offer.map(project).filter(p => p && !opened.has(p.id))); }
  if (el.dataset.act === 'toggle') {
    const open = rowEl.classList.toggle('open');
    el.setAttribute('aria-expanded', String(open));
    if (open) expanded.add(rowEl.dataset.id); else expanded.delete(rowEl.dataset.id);
  }
  if (el.dataset.act === 'menu') {
    if (menuFor === rowEl.dataset.id) closeMenu(); else openMenu(el, rowEl.dataset.id);
  }
  if (el.dataset.act === 'pick') {
    const id = menuFor;
    closeMenu(true);
    await setRestore(id, el.dataset.value);
  }
});

// The row menu: one shared popup under the row's ⋮ button (round 4 frame), with the three
// choices as radio items and a link to Welcome back settings.
const menu = document.createElement('div');
menu.className = 'menu';
menu.setAttribute('role', 'menu');
menu.hidden = true;
document.body.append(menu);
let menuFor = null;
let menuButton = null;

function openMenu(button, id) {
  const p = project(id);
  if (!p) return;
  closeMenu();
  menuFor = id;
  menuButton = button;
  menu.innerHTML = choices().map(([v, label]) => `<button type="button" role="menuitemradio" aria-checked="${p.restore === v}" data-act="pick" data-value="${v}">${p.restore === v ? ICON.check : '<i></i>'}${label}</button>`).join('')
    + '<hr><a role="menuitem" href="welcome-settings.html"><i></i>Welcome back settings</a>';
  menu.setAttribute('aria-label', `${displayTitle(p)}: how it comes back`);
  menu.hidden = false;
  const r = button.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.top = `${r.bottom + window.scrollY + 6}px`;
  menu.style.left = `${Math.max(8, r.right + window.scrollX - w)}px`;
  button.setAttribute('aria-expanded', 'true');
  menu.querySelector('[aria-checked="true"]')?.focus() || menu.querySelector('button')?.focus();
}

function closeMenu(refocus = false) {
  if (!menuFor) return;
  menu.hidden = true;
  menuButton?.setAttribute('aria-expanded', 'false');
  if (refocus) menuButton?.focus();
  menuFor = null;
  menuButton = null;
}

document.addEventListener('pointerdown', event => {
  if (menuFor && !menu.contains(event.target) && event.target !== menuButton && !menuButton?.contains(event.target)) closeMenu();
});
document.addEventListener('keydown', event => {
  if (!menuFor) return;
  const items = [...menu.querySelectorAll('button, a')];
  const at = items.indexOf(document.activeElement);
  if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
  if (event.key === 'ArrowDown') { event.preventDefault(); items[(at + 1) % items.length].focus(); }
  if (event.key === 'ArrowUp') { event.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
  if (event.key === 'Tab') closeMenu();
});
window.addEventListener('resize', () => closeMenu());

document.addEventListener('change', async event => {
  const el = event.target.closest('[data-act]');
  if (!el) return;
  const id = el.closest('.wrow')?.dataset.id;
  if (!id) return;
  if (el.dataset.act === 'tick') {
    if (el.checked) ticked.add(id); else ticked.delete(id);
    render();
    return;
  }
});

// Picking a point on the timeline: 0 is the last session; anything else is an earlier point.
// It also ticks the project, since picking where it comes back from means it should come back.
document.addEventListener('change', event => {
  const el = event.target;
  if (el.dataset?.act !== 'from') return;
  const id = el.closest('#time')?.dataset.id;
  if (!id) return;
  const at = Number(el.value);
  if (at) { from.set(id, at); ticked.add(id); } else from.delete(id);
  render();
  document.querySelector(`#points input[value="${at}"]`)?.focus();
  const p = project(id);
  const pt = at ? p.history.find(h => h.at === at) : null;
  status(pt ? `${displayTitle(p)} will come back as it was ${atTime(pt.at)}.` : `${displayTitle(p)} will come back as it was when Chrome closed.`);
});

async function setRestore(id, value) {
  if (!id || !project(id)) return;
  try {
    await send('atlas.projects.setRestore', { id, restore: value });
    model.projects[id] = { ...model.projects[id], restore: value };
    if (value === 'never') ticked.delete(id);
    if (value === 'always') ticked.add(id);
    const name = displayTitle(model.projects[id]);
    status(value === 'always' ? `${name} will always come back.`
      : value === 'never' ? `${name} will stay saved until you open it.`
      : mode === 'ask' ? `You will be asked about ${name} each time.` : `${name} follows your Welcome back setting.`);
    render();
    document.querySelector(`.wrow[data-id="${CSS.escape(id)}"] .more`)?.focus();
  } catch (e) { status(e.message, true); }
}

$('#restore').addEventListener('click', async () => {
  const ids = offer.filter(id => ticked.has(id) && !opened.has(id));
  if (!ids.length || busy) return;
  busy = true;
  render();
  status(`Bringing back ${plural(ids.length, 'project')}…`);
  try {
    const picked = Object.fromEntries(ids.filter(id => from.has(id)).map(id => [id, from.get(id)]));
    const answer = await send('atlas.projects.restoreMany', { ids, from: picked });
    for (const id of answer.opened || []) from.delete(id);
    // A project brought back from an earlier point has new tabs; read them again for the "Back now" rows.
    if (Object.keys(picked).length) { try { const fresh = await send('atlas.projects.state'); model = fresh.model; pages = fresh.pages || pages; } catch { /* keep the old copy */ } }
    for (const id of answer.opened || []) opened.add(id);
    const missed = ids.length - (answer.opened || []).length;
    const names = (answer.opened || []).map(id => displayTitle(project(id)));
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
    status(missed ? `${plural(missed, 'project')} could not open. ${missed === 1 ? 'It is' : 'They are'} still saved in the sidebar.`
      : names.length === 1 ? `${list} is back in its own tab group.` : `${list} are back, each in its own tab group.`, Boolean(missed));
  } catch (e) {
    status(e.message, true);
  }
  busy = false;
  render();
});

$('#pages-only').addEventListener('click', async () => {
  const picks = offer.filter(id => ticked.has(id)).map(project).filter(Boolean);
  let n = 0;
  try {
    for (const p of picks) {
      for (const pageId of p.pageIds) {
        // Opens the Page on its own, without bringing back the project's tabs.
        if (!pages[pageId]?.url) continue;
        await chrome.tabs.create({ url: pages[pageId].url, active: false });
        n += 1;
      }
    }
    await send('atlas.welcome.dismiss');
    status(`Opened ${plural(n, 'Page')}. Your projects stay saved in the sidebar.`);
  } catch (e) { status(e.message, true); }
});

load();
