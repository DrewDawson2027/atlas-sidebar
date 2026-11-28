// Atlas Page, shared interface pieces: menus with submenus, listbox and popover panels, the
// undo toast and the confirm dialog. Everything is built with DOM calls (no inline script, no
// innerHTML) and is keyboard reachable: menus and listboxes take Arrow keys, Home, End, Enter
// and Escape, and give focus back to the element that opened them.

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const layer = () => document.body;
let open = null; // { panels: [element], restore, onClose }

function place(panel, { anchor, point, side = 'below' }) {
  panel.style.left = '0px';
  panel.style.top = '0px';
  const box = panel.getBoundingClientRect();
  const view = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  let left; let top;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    if (side === 'right') { left = rect.right - 4; top = rect.top - 6; if (left + box.width > view.width - 8) left = rect.left - box.width + 4; }
    else { left = rect.left; top = rect.bottom + 4; }
  } else {
    left = point.x; top = point.y;
  }
  left = Math.max(8, Math.min(left, view.width - box.width - 8));
  top = Math.max(8, Math.min(top, view.height - box.height - 8));
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

// One set of line icons for the kinds of block, shared by the "/" menu and "Add a block", drawn
// with SVG calls (never innerHTML) in the same 1.75 stroke as the rest of Atlas.
const BLOCK_ICON_PATHS = Object.freeze({
  para: [['path', { d: 'M5 6h14M12 6v13' }]],
  heading: [['path', { d: 'M6 5v14M18 5v14M6 12h12' }]],
  todo: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 3 }], ['path', { d: 'M8.5 12.5l2.5 2.5 4.5-5' }]],
  bullet: [['circle', { cx: 5.5, cy: 7, r: 1.2 }], ['circle', { cx: 5.5, cy: 12, r: 1.2 }], ['circle', { cx: 5.5, cy: 17, r: 1.2 }], ['path', { d: 'M10 7h10M10 12h10M10 17h10' }]],
  table: [['rect', { x: 3.5, y: 5, width: 17, height: 14, rx: 2 }], ['path', { d: 'M3.5 10h17M9.5 10v9' }]],
  image: [['rect', { x: 3.5, y: 5, width: 17, height: 14, rx: 2 }], ['circle', { cx: 9, cy: 10, r: 1.6 }], ['path', { d: 'M20.5 16l-5-5-8 8' }]],
  callout: [['path', { d: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z' }]],
  divider: [['path', { d: 'M4 12h16' }]]
});
export function blockIcon(kind) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'bi');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of BLOCK_ICON_PATHS[kind] || []) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.append(node);
  }
  return svg;
}

export function closeOverlay({ restore = true } = {}) {
  if (!open) return;
  const current = open;
  open = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('focusin', onFocusMoved, true);
  for (const panel of current.panels) panel.remove();
  current.onClose?.();
  if (restore) {
    const target = typeof current.restore === 'function' ? current.restore() : current.restore;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }
}

function onOutside(event) {
  if (!open) return;
  if (open.panels.some(panel => panel.contains(event.target))) return;
  closeOverlay({ restore: false });
}
function onFocusMoved(event) {
  if (open && !open.panels.some(panel => panel.contains(event.target))) closeOverlay({ restore: false });
}

function begin({ restore, onClose }) {
  closeOverlay({ restore: false });
  open = { panels: [], restore, onClose };
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('focusin', onFocusMoved, true);
  return open;
}

export const overlayOpen = () => Boolean(open);

// ---- Menus ---------------------------------------------------------------------------
// items: { label, run, hint, checked, disabled, danger, submenu: items, chevron: false hides the
// submenu arrow, radio } or 'divider'.

function itemsOf(panel) {
  return [...panel.querySelectorAll(':scope > [role^="menuitem"]:not([aria-disabled="true"])')];
}

function buildMenu(items, state, depth) {
  const panel = el('div', 'menu');
  panel.setAttribute('role', 'menu');
  panel.dataset.depth = String(depth);
  for (const item of items) {
    if (item === 'divider') { const line = el('div', 'div'); line.setAttribute('role', 'separator'); panel.append(line); continue; }
    const row = el('div', `mi${item.danger ? ' danger' : ''}`);
    row.setAttribute('role', item.radio ? 'menuitemradio' : 'menuitem');
    row.tabIndex = -1;
    if (item.radio) row.setAttribute('aria-checked', item.checked ? 'true' : 'false');
    if (item.disabled) row.setAttribute('aria-disabled', 'true');
    if (item.icon) row.append(item.icon);
    row.append(el('span', 'ml', item.label));
    if (item.checked && !item.radio) row.append(el('span', 'k', '✓'));
    if (item.hint) row.append(el('span', 'k', item.hint));
    if (item.submenu) {
      row.setAttribute('aria-haspopup', 'menu');
      row.setAttribute('aria-expanded', 'false');
      if (item.chevron !== false) row.append(el('span', 'k', '›'));
    }
    row.addEventListener('click', event => {
      event.stopPropagation();
      if (item.disabled) return;
      if (item.submenu) { openSub(row, item, state, depth); return; }
      closeOverlay({ restore: item.restore !== false });
      item.run?.();
    });
    row.addEventListener('pointerenter', () => { if (!item.disabled) row.focus({ preventScroll: true }); });
    panel.append(row);
  }
  panel.addEventListener('keydown', event => menuKey(event, panel, state, depth));
  return panel;
}

function closeSubs(depth) {
  while (open && open.panels.length > depth + 1) open.panels.pop().remove();
  for (const row of open?.panels[depth]?.querySelectorAll('[aria-expanded="true"]') || []) row.setAttribute('aria-expanded', 'false');
}

function openSub(row, item, state, depth) {
  closeSubs(depth);
  const panel = buildMenu(item.submenu, state, depth + 1);
  layer().append(panel);
  open.panels.push(panel);
  place(panel, { anchor: row, side: 'right' });
  row.setAttribute('aria-expanded', 'true');
  (itemsOf(panel).find(entry => entry.getAttribute('aria-checked') === 'true') || itemsOf(panel)[0])?.focus();
}

function menuKey(event, panel, state, depth) {
  const rows = itemsOf(panel);
  const at = rows.indexOf(document.activeElement);
  const step = delta => { event.preventDefault(); rows[(Math.max(at, 0) + delta + rows.length) % rows.length]?.focus(); };
  if (event.key === 'ArrowDown') { if (at < 0) { event.preventDefault(); rows[0]?.focus(); } else step(1); }
  else if (event.key === 'ArrowUp') { if (at < 0) { event.preventDefault(); rows.at(-1)?.focus(); } else step(-1); }
  else if (event.key === 'Home') { event.preventDefault(); rows[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); rows.at(-1)?.focus(); }
  else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.activeElement?.click(); }
  else if (event.key === 'ArrowRight') {
    if (document.activeElement?.getAttribute('aria-haspopup') === 'menu') { event.preventDefault(); document.activeElement.click(); }
  } else if (event.key === 'ArrowLeft' && depth > 0) {
    event.preventDefault();
    const parent = open.panels[depth - 1].querySelector('[aria-expanded="true"]');
    closeSubs(depth - 1);
    parent?.focus();
  } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeOverlay(); }
  else if (event.key === 'Tab') { closeOverlay(); }
}

// anchor (element) or point ({x, y}) places the menu. `restore` is the element, or a function
// finding it, that takes focus when the menu closes without a choice.
export function openMenu({ anchor = null, point = null, label, items, restore = anchor, onClose = null }) {
  begin({ restore, onClose });
  const panel = buildMenu(items, {}, 0);
  panel.setAttribute('aria-label', label);
  layer().append(panel);
  open.panels.push(panel);
  place(panel, { anchor, point: point || { x: 0, y: 0 } });
  itemsOf(panel)[0]?.focus();
  return panel;
}

// ---- Listbox -------------------------------------------------------------------------
// options: [{ value, label, color }]; actions: [{ label, run }] shown under a rule.

export function openListbox({ anchor, label, options, value, onPick, actions = [], restore = anchor, renderOption }) {
  begin({ restore });
  const panel = el('div', 'lbpop');
  const box = el('div', 'lb');
  box.setAttribute('role', 'listbox');
  box.setAttribute('aria-label', label);
  const rows = [];
  for (const option of options) {
    const row = el('div', 'lo');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', option.value === value ? 'true' : 'false');
    row.tabIndex = -1;
    row.append(renderOption ? renderOption(option) : el('span', '', option.label));
    row.addEventListener('click', () => { closeOverlay({ restore: true }); onPick(option.value); });
    box.append(row);
    rows.push(row);
  }
  panel.append(box);
  if (actions.length) {
    panel.append(el('div', 'div'));
    for (const action of actions) {
      const row = el('button', 'la', action.label);
      row.type = 'button';
      row.addEventListener('click', () => { closeOverlay({ restore: action.restore !== false }); action.run(); });
      panel.append(row);
      rows.push(row);
    }
  }
  panel.addEventListener('keydown', event => {
    const at = rows.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); rows[(at + 1) % rows.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); rows[(at - 1 + rows.length) % rows.length]?.focus(); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.activeElement?.click(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeOverlay(); }
    else if (event.key === 'Tab') closeOverlay();
  });
  layer().append(panel);
  open.panels.push(panel);
  place(panel, { anchor });
  (rows.find(row => row.getAttribute('aria-selected') === 'true') || rows[0])?.focus();
  return panel;
}

// ---- Popover -------------------------------------------------------------------------
// A small labelled dialog. `build(body, close)` fills it; Escape closes and restores focus.

export function openPopover({ anchor, label, className = '', build, restore = anchor, onClose = null }) {
  begin({ restore, onClose });
  const panel = el('div', `pop ${className}`.trim());
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', label);
  build(panel, () => closeOverlay());
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeOverlay(); }
  });
  layer().append(panel);
  open.panels.push(panel);
  place(panel, { anchor });
  return panel;
}

// ---- Toast ---------------------------------------------------------------------------

let toastTimer = 0;
export function toast(message, action = null, { ms = 9000 } = {}) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.replaceChildren(el('span', '', message));
  if (action) {
    const button = el('button', '', action.label);
    button.type = 'button';
    button.addEventListener('click', () => { hideToast(); action.run(); });
    box.append(button);
  }
  box.hidden = false;
  toastTimer = setTimeout(hideToast, ms);
}
export function hideToast() {
  clearTimeout(toastTimer);
  const box = document.getElementById('toast');
  box.hidden = true;
  box.replaceChildren();
}

// ---- Confirm -------------------------------------------------------------------------

export function confirmDialog({ title, body, confirm = 'Delete', cancel = 'Cancel', danger = true, restore = null }) {
  closeOverlay({ restore: false });
  return new Promise(resolve => {
    const dialog = el('dialog', 'confirm');
    dialog.setAttribute('aria-labelledby', 'confirm-title');
    dialog.append(el('h2', '', title), el('p', '', body));
    dialog.firstChild.id = 'confirm-title';
    const buttons = el('div', 'actions');
    const no = el('button', 'btn', cancel);
    no.type = 'button';
    const yes = el('button', `btn ${danger ? 'danger' : 'pri'}`, confirm);
    yes.type = 'button';
    buttons.append(no, yes);
    dialog.append(buttons);
    let answer = false;
    no.addEventListener('click', () => dialog.close());
    yes.addEventListener('click', () => { answer = true; dialog.close(); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      const target = typeof restore === 'function' ? restore() : restore;
      if (target?.isConnected) target.focus({ preventScroll: true });
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
    no.focus();
  });
}

export function announce(message) {
  const live = document.getElementById('live');
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = message; });
}
