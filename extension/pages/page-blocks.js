// Atlas Page blocks other than the table's grid: the block header every block shares (name,
// primary action, options menu), the notes block and the checklist block. Handlers keep only
// ids and look the block up in the live page when the event fires (ctx.doc()).
import * as Model from './pages-model.js';
import { el, openMenu } from './page-ui.js';

const blockIn = (ctx, id) => ctx.doc().blocks.find(block => block.id === id) || null;

// Keeps a name editable in place: Enter commits, Escape puts the old name back, blur commits.
export function nameField(node, { read, write, label, setEditing = () => {} }) {
  node.contentEditable = 'plaintext-only';
  node.spellcheck = false;
  node.setAttribute('role', 'textbox');
  node.setAttribute('aria-label', label);
  node.dataset.nameField = 'true';
  let cancelled = false;
  node.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); node.blur(); }
    else if (event.key === 'Escape') { event.preventDefault(); cancelled = true; node.blur(); }
  });
  node.addEventListener('focus', () => { cancelled = false; setEditing(true); });
  // Enter commits and blurs, then the redraw puts focus back here without ending the edit that
  // follows, so typing counts as editing again at the first key, as the notes field does.
  node.addEventListener('input', () => setEditing(true));
  node.addEventListener('blur', () => {
    const text = node.textContent.replace(/\s+/g, ' ').trim();
    const before = read();
    // The selection goes first: a redraw inside write() puts the caret back in this name.
    getSelection()?.removeAllRanges();
    if (cancelled || !text || text === before) node.textContent = before;
    else write(text);
    setEditing(false);
  });
}

// Puts the caret at the end of an editable name, the place a redraw hands focus back to.
export function caretToEnd(node) {
  const selection = getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function blockMenuItems(block, ctx) {
  const index = ctx.doc().blocks.findIndex(entry => entry.id === block.id);
  const kind = Model.BLOCK_LABEL[block.kind].toLowerCase();
  const items = [
    { label: `Rename ${kind}`, run: () => ctx.renameBlock(block.id) },
    { label: 'Collapse to a chip', run: () => ctx.commit(doc => Model.setCollapsed(doc, block.id, true)) },
    { label: 'Move up', disabled: index <= 0, run: () => ctx.commit(doc => Model.moveBlock(doc, block.id, doc.blocks.findIndex(entry => entry.id === block.id) - 1)) },
    { label: 'Move down', disabled: index >= ctx.doc().blocks.length - 1, run: () => ctx.commit(doc => Model.moveBlock(doc, block.id, doc.blocks.findIndex(entry => entry.id === block.id) + 1)) }
  ];
  if (block.kind === 'table') {
    for (const column of block.columns.filter(entry => entry.hidden)) {
      items.push({ label: `Show ${column.name}`, run: () => ctx.commit(doc => Model.setColumnHidden(doc, block.id, column.id, false)) });
    }
  }
  items.push('divider', { label: `Delete ${kind}`, danger: true, run: () => ctx.deleteBlock(block.id) });
  return items;
}

export function blockHeader(block, ctx, extras = []) {
  const head = el('div', 'bh');
  const title = el('h2', 'bt', block.title);
  title.dataset.fk = `bt:${block.id}`;
  nameField(title, {
    label: `${Model.BLOCK_LABEL[block.kind]} name`,
    read: () => blockIn(ctx, block.id)?.title ?? '',
    setEditing: ctx.setEditing,
    write: text => ctx.commit(doc => Model.renameBlock(doc, block.id, text), { focus: `bt:${block.id}` })
  });
  // The options menu is not drawn as a button (reference 04 has none): it opens from the name
  // with a right-click, the Menu key or Shift+F10, and holds the same actions.
  const menu = where => {
    const live = blockIn(ctx, block.id);
    if (live) openMenu({ ...where, label: `${live.title || Model.BLOCK_LABEL[live.kind]} options`, items: blockMenuItems(live, ctx), restore: () => document.querySelector(`[data-fk="bt:${block.id}"]`) });
  };
  title.addEventListener('contextmenu', event => { event.preventDefault(); menu({ point: { x: event.clientX, y: event.clientY } }); });
  title.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); menu({ anchor: title }); }
  });
  head.append(title, el('span', 'sp'), ...extras);
  return head;
}

function shell(block) {
  const section = el('section', 'block');
  section.dataset.blockId = block.id;
  section.dataset.kind = block.kind;
  section.setAttribute('aria-label', block.title || Model.BLOCK_LABEL[block.kind]);
  return section;
}

// Notes: one plain text area, saved as you type without redrawing the block.
export function renderText(block, ctx) {
  const section = shell(block);
  section.append(blockHeader(block, ctx));
  const area = el('textarea', 'note');
  area.dataset.slot = 'note';
  area.dataset.fk = `note:${block.id}`;
  area.value = block.text;
  area.rows = 6;
  area.placeholder = 'Write notes here';
  area.setAttribute('aria-label', `${block.title || 'Notes'} text`);
  let timer = 0;
  const save = () => {
    clearTimeout(timer);
    if (!blockIn(ctx, block.id)) return;
    ctx.commit(doc => Model.setText(doc, block.id, area.value), { render: false, wire: { op: 'text', block: block.id, text: area.value } });
  };
  area.addEventListener('input', () => { ctx.setEditing(true); clearTimeout(timer); timer = setTimeout(save, 400); });
  area.addEventListener('blur', () => { save(); ctx.setEditing(false); });
  section.append(area);
  return section;
}

// Checklist: a checkbox and a line per item. Enter adds the next line, an empty line is
// removed with Backspace, and each change is saved without redrawing the block.
export function renderList(block, ctx) {
  const section = shell(block);
  section.append(blockHeader(block, ctx));
  const list = el('ul', 'checks');
  list.dataset.slot = 'items';
  for (const item of block.items) {
    const li = el('li', 'check');
    li.dataset.itemId = item.id;
    const box = el('input');
    box.type = 'checkbox';
    box.checked = item.done;
    box.setAttribute('aria-label', 'Done');
    box.addEventListener('change', () => ctx.commit(doc => Model.setItem(doc, block.id, item.id, { done: box.checked }), { render: false }));
    const text = el('input', 'check-text');
    text.type = 'text';
    text.value = item.text;
    text.placeholder = 'To do';
    text.dataset.fk = `li:${item.id}`;
    text.setAttribute('aria-label', 'Checklist item');
    text.addEventListener('focus', () => ctx.setEditing(true));
    text.addEventListener('blur', () => {
      ctx.setEditing(false);
      ctx.commit(doc => Model.setItem(doc, block.id, item.id, { text: text.value }), { render: false });
    });
    text.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const id = ctx.newId('item');
        ctx.commit(doc => Model.addItem(doc, block.id, id), { focus: `li:${id}` });
      } else if (event.key === 'Backspace' && text.value === '') {
        event.preventDefault();
        const live = blockIn(ctx, block.id);
        const at = live ? live.items.findIndex(entry => entry.id === item.id) : -1;
        const previous = at > 0 ? live.items[at - 1].id : null;
        ctx.commit(doc => Model.removeItem(doc, block.id, item.id), { focus: previous ? `li:${previous}` : `add:${block.id}` });
      }
    });
    const remove = el('button', 'icon-btn small', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove item');
    remove.addEventListener('click', () => ctx.commit(doc => Model.removeItem(doc, block.id, item.id), { focus: `add:${block.id}` }));
    li.append(box, text, remove);
    list.append(li);
  }
  const add = el('button', 'new-row', '+ Add item');
  add.type = 'button';
  add.dataset.fk = `add:${block.id}`;
  add.addEventListener('click', () => {
    const id = ctx.newId('item');
    ctx.commit(doc => Model.addItem(doc, block.id, id), { focus: `li:${id}` });
  });
  section.append(list, add);
  return section;
}
