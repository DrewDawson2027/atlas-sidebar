// Reminders in the sidebar (0.5.0). The list is the real reminder: a Mac popup can be closed, missed or
// never drawn, so a due reminder stays here until Done or Snooze. Shown only when there is something to
// show. The clock on a tab's row, and Remind me at the bottom, open one menu: why (optional), a time, or
// the next visit to this site. The engine is pages/pages-reminders.js; this file only draws and asks.

export const REMINDERS_KEY = 'atlas.reminders';
const NEXT_SHOWN = 3;
const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// "3:00 PM", "Tomorrow, 9:00 AM", "Fri, 9:00 AM", "Dec 9, 9:00 AM".
export function whenText(at, now = Date.now()) {
  const then = new Date(at);
  const time = then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((dayStart(then) - dayStart(new Date(now))) / 86400000);
  if (days === 0) return time;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days === -1) return `Yesterday, ${time}`;
  if (days > 1 && days < 7) return `${then.toLocaleDateString(undefined, { weekday: 'short' })}, ${time}`;
  const year = then.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' };
  return `${then.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...year })}, ${time}`;
}

export function repeatText(repeat) {
  if (!repeat?.every) return '';
  const n = repeat.n || 1;
  if (repeat.every === 'weekday') return 'every weekday';
  return n === 1 ? `every ${repeat.every}` : `every ${n} ${repeat.every}s`;
}

// What a datetime-local box wants: this moment in local time, without seconds.
export function localInput(at) {
  const d = new Date(at);
  const two = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

const titleOf = r => r.why || r.text || r.title || r.host || 'Reminder';

export function createReminders({ send, svg, esc, favicon, host, closeMenu, changed, fail, openTab, openPage }) {
  let data = { overdue: [], today: [], later: [], waitingOnSite: [], here: [] };
  let all = false; // the person asked to see every later reminder
  let hereUrl = '';

  async function load(url) {
    hereUrl = url || '';
    try {
      const got = await chrome.runtime.sendMessage({ type: 'atlas.reminders.list' });
      if (!got?.ok) return;
      const site = hereUrl ? await chrome.runtime.sendMessage({ type: 'atlas.reminders.forSite', url: hereUrl }).catch(() => null) : null;
      data = { ...got, here: site?.ok ? site.reminders : [] };
    } catch { /* the last list stays; the next refresh tries again */ }
  }

  const dueNow = () => [...data.here, ...data.overdue];
  const find = id => [...data.here, ...data.overdue, ...data.today, ...data.later, ...data.waitingOnSite].find(r => r.id === id);

  function row(r, due) {
    const kind = r.kind || 'line';
    const icon = kind === 'line' ? svg('doc') : `<img class="fav" src="${esc(favicon(r.url))}" alt="">`;
    const site = r.host || host(r.url);
    const when = kind === 'site' ? (due ? `You're on ${site}` : `Next time you're on ${site}`)
      : `${due ? `Due ${whenText(r.at)}` : whenText(r.at)}${r.repeat ? `, ${repeatText(r.repeat)}` : ''}${kind === 'tab' && r.why ? ` · ${site}` : ''}`;
    const name = titleOf(r);
    return `<div class="rrow rem${due ? ' due' : ''}" data-act="remopen" data-rem="${esc(r.id)}" tabindex="0" role="button" title="${esc(name)}">${icon}
      <div class="rw"><div class="rt">${esc(name)}</div><div class="rs">${esc(when)}</div></div>
      ${kind === 'site' ? '' : `<button class="x" type="button" data-act="remsnooze" data-rem="${esc(r.id)}" title="Snooze" aria-label="Snooze ${esc(name)}" aria-haspopup="menu">${svg('clock')}</button>`}
      <button class="x" type="button" data-act="remdone" data-rem="${esc(r.id)}" title="Done" aria-label="Done: ${esc(name)}">${svg('check')}</button>
    </div>`;
  }

  function section() {
    const due = dueNow();
    const shown = new Set(data.here.map(r => r.id));
    const next = [...data.today, ...data.later, ...data.waitingOnSite.filter(r => !shown.has(r.id))];
    if (!due.length && !next.length) return '';
    const rows = all ? next : next.slice(0, due.length ? 0 : NEXT_SHOWN);
    const hidden = next.length - rows.length;
    const more = hidden || (all && next.length > (due.length ? 0 : NEXT_SHOWN))
      ? `<button class="addrow" type="button" data-act="remmore" aria-expanded="${all}">${all ? 'Show fewer' : due.length || rows.length ? `Show ${hidden} more` : `Show ${hidden}`}</button>` : '';
    return `<section class="sec remsec" aria-label="Reminders"><div class="label">Reminders</div>
      ${due.map(r => row(r, true)).join('')}${rows.map(r => row(r, false)).join('')}${more}</section>`;
  }

  // The folded strip: one clock with a dot, only while something is due.
  function stripIcon() {
    const n = dueNow().length;
    if (!n) return '';
    const tip = n === 1 ? `Reminder: ${titleOf(dueNow()[0])}` : `${n} reminders are due`;
    return `<button class="iconbtn rdue" type="button" data-act="unfold" title="${esc(tip)}" aria-label="${esc(tip)}">${svg('clock')}<span class="rdot"></span></button>`;
  }

  async function openRow(id) {
    const r = find(id);
    if (!r) return;
    const kind = r.kind || 'line';
    if (kind === 'line') await openPage(r.pageId, r.blockId);
    else if (!(kind === 'site' && data.here.some(h => h.id === id))) await openTab(r.url, r.projectId);
  }

  // ---- the menu --------------------------------------------------------------------------

  function place(menu, anchor) {
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    const h = menu.offsetHeight;
    const top = r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4;
    menu.style.top = `${top}px`;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  }

  // target: { url, title, tabId?, projectId?, canClose } for a tab, or { id } to snooze a reminder.
  async function openMenu(target, anchor) {
    closeMenu();
    let presets = [];
    try { presets = (await send('atlas.reminders.presets')).presets; } catch { return; }
    const snoozing = Boolean(target.id);
    const site = snoozing ? '' : host(target.url);
    const menu = document.createElement('div');
    menu.className = 'menu remmenu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', snoozing ? 'Snooze' : 'Remind me');
    menu.innerHTML = `${snoozing ? '<div class="mh">Snooze until</div>' : `<div class="mh">Remind me about this tab</div>
      <input class="mfield" type="text" maxlength="200" placeholder="Why? (optional)" aria-label="Why? (optional)">`}
      ${presets.map(p => `<button class="mi" role="menuitem" data-r="at" data-at="${p.at}"><span>${esc(p.label)}</span><span class="mt">${esc(whenText(p.at).replace(/^Tomorrow, /, ''))}</span></button>`).join('')}
      <button class="mi" role="menuitem" data-r="pick">Pick a date and time…</button>
      ${snoozing ? '<hr><button class="mi danger" role="menuitem" data-r="remove">Delete reminder</button>' : `
      ${target.canClose ? '<hr><button class="mi" role="menuitemcheckbox" aria-checked="true" data-r="close">Close this tab until then</button>' : ''}
      <hr><button class="mi" role="menuitem" data-r="site" title="${esc(`Next time I'm on ${site}`)}"><span>Next time I'm on ${esc(site)}</span></button>`}`;
    place(menu, anchor);
    const why = menu.querySelector('.mfield');
    (why || menu.querySelector('button')).focus();

    const finish = async task => {
      closeMenu();
      try { await task(); } catch (error) { fail(error); }
      changed();
    };
    const setAt = at => finish(async () => {
      if (snoozing) { await send('atlas.reminders.snooze', { id: target.id, until: at }); return; }
      const close = menu.querySelector('[data-r="close"]')?.getAttribute('aria-checked') === 'true';
      await send('atlas.reminders.addTab', { url: target.url, title: target.title, why: (why?.value || '').trim(), at,
        ...(target.projectId && { projectId: target.projectId }) });
      // The reminder is saved before its tab closes, and the last tab in a window never closes the window.
      if (close && Number.isInteger(target.tabId)) {
        const tab = await chrome.tabs.get(target.tabId).catch(() => null);
        const count = tab ? (await chrome.tabs.query({ windowId: tab.windowId })).length : 0;
        if (tab && count > 1) await chrome.tabs.remove(tab.id);
      }
    });

    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll('button, input')];
      const at = items.indexOf(document.activeElement);
      const inDate = document.activeElement?.type === 'datetime-local';
      if (event.key === 'Escape') { event.preventDefault(); closeMenu(); anchor.focus?.(); }
      else if (inDate) { if (event.key === 'Enter') { event.preventDefault(); menu.querySelector('[data-r="set"]')?.click(); } }
      else if (event.key === 'ArrowDown') { items[(at + 1) % items.length].focus(); event.preventDefault(); }
      else if (event.key === 'ArrowUp') { items[(at - 1 + items.length) % items.length].focus(); event.preventDefault(); }
      else if (event.key === 'Enter' && document.activeElement === why && !event.isComposing) { event.preventDefault(); menu.querySelector('[data-r="at"]')?.focus(); }
    });
    menu.addEventListener('click', event => {
      const b = event.target.closest('button[data-r]');
      if (!b) return;
      const r = b.dataset.r;
      if (r === 'close') { b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true')); return; }
      if (r === 'at') { void setAt(Number(b.dataset.at)); return; }
      if (r === 'pick') {
        const now = Date.now();
        const box = document.createElement('div');
        box.className = 'mpick';
        box.innerHTML = `<input class="mfield" type="datetime-local" min="${localInput(now)}" value="${localInput(now + 3600000)}" aria-label="Date and time">
          <div class="cbtns"><button type="button" class="cbtn" data-r="set">Set</button></div><p class="merr" role="alert" hidden></p>`;
        b.replaceWith(box);
        place(menu, anchor);
        box.querySelector('input').focus();
        return;
      }
      if (r === 'set') {
        const at = new Date(menu.querySelector('input[type="datetime-local"]').value).getTime();
        if (!(at > Date.now())) {
          const err = menu.querySelector('.merr');
          err.textContent = 'Pick a time that is still ahead.';
          err.hidden = false;
          return;
        }
        void setAt(at);
        return;
      }
      if (r === 'remove') { void finish(() => send('atlas.reminders.remove', { id: target.id })); return; }
      if (r === 'site') {
        const text = (why?.value || '').trim();
        // What to say on that visit is the whole point here, so it is asked for when it is missing.
        if (!text) {
          why.placeholder = 'What should Atlas remind you?';
          why.setAttribute('aria-label', why.placeholder);
          why.focus();
          b.dataset.r = 'sitego';
          b.querySelector('span').textContent = `Save for ${site}`;
          return;
        }
        void finish(() => send('atlas.reminders.addSite', { url: target.url, scope: 'site', text }));
        return;
      }
      if (r === 'sitego') {
        const text = (why?.value || '').trim();
        if (!text) { why.focus(); return; }
        void finish(() => send('atlas.reminders.addSite', { url: target.url, scope: 'site', text }));
      }
    });
  }

  async function act(name, el, event) {
    const id = el.dataset.rem;
    switch (name) {
      case 'remopen': await openRow(id); return true;
      case 'remdone': event.stopPropagation(); await send('atlas.reminders.done', { id }); changed(); return true;
      case 'remsnooze': event.stopPropagation(); await openMenu({ id }, el); return true;
      case 'remmore': all = !all; changed(); return true;
      default: return false;
    }
  }

  return { load, section, stripIcon, openMenu, act };
}
