// Atlas Page table block (reference screens 04 and 05): a header with the block name and New,
// a views row, a grid of cells, and "+ New row". Cells edit in place; a column header opens the
// column menu of screen 05; a status cell opens its options; the handle in front of a row opens
// the row menu and drags the row. Handlers hold ids only and read the live page through
// ctx.doc() when the event fires, so a save that swapped the page in between is never written over.
import * as Model from './pages-model.js';
import { el, openMenu, openListbox, openPopover, closeOverlay, announce } from './page-ui.js';
import { blockHeader, nameField } from './page-blocks.js';

const tableIn = (ctx, id) => {
  const block = ctx.doc().blocks.find(entry => entry.id === id);
  return block?.kind === 'table' ? block : null;
};
const visibleColumns = table => table.columns.filter(column => !column.hidden);
const activeView = table => table.views.find(view => view.id === table.view) || table.views[0];
const fkCell = (rowId, columnId) => `c:${rowId}:${columnId}`;
const fkHead = columnId => `h:${columnId}`;
const byFk = key => document.querySelector(`[data-fk="${CSS.escape(key)}"]`);

export function pill(option) {
  const node = el('span', 'st', option.name);
  node.dataset.color = option.color;
  node.dataset.option = option.id;
  return node;
}

function dateLabel(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// How a cell value reads in the grid.
function cellContent(column, value, muted) {
  if (column.type === 'status') {
    const option = column.options.find(entry => entry.id === value);
    return option ? pill(option) : el('span', 'cell-text empty');
  }
  const text = el('span', `cell-text${muted ? ' m' : ''}`);
  if (value === undefined || value === '') return text;
  if (column.type === 'link') { text.textContent = Model.linkLabel(value); text.classList.add('link'); }
  else if (column.type === 'date') { text.textContent = dateLabel(value); text.title = value; }
  else text.textContent = String(value);
  return text;
}

export function renderTable(block, ctx) {
  const section = el('section', 'block');
  section.dataset.blockId = block.id;
  section.dataset.kind = 'table';
  section.setAttribute('aria-label', block.title || 'Table');
  // One way to add a row: "+ New row" at the foot of the table, as in Sheets and Airtable. A blue
  // "New" beside it in the header read as a second, different action (hands-on test, 2026-11-27).
  section.append(blockHeader(block, ctx, []), viewsRow(block, ctx), tableFrame(block, ctx));
  return section;
}

// ---- Views row -------------------------------------------------------------------------

function viewKind(view) {
  return view.group ? 'group' : view.within ? 'within' : 'all';
}

function viewsRow(block, ctx) {
  const row = el('div', 'views');
  row.dataset.slot = 'views';
  const list = el('div', 'viewlist');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Views');
  for (const view of block.views) {
    const tab = el('button', `view${view.id === block.view ? ' on' : ''}`, view.name);
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', view.id === block.view ? 'true' : 'false');
    tab.tabIndex = view.id === block.view ? 0 : -1;
    tab.dataset.viewId = view.id;
    tab.dataset.kind = viewKind(view);
    tab.dataset.fk = `v:${view.id}`;
    tab.addEventListener('click', () => ctx.commit(doc => Model.setView(doc, block.id, view.id), { focus: `v:${view.id}` }));
    tab.addEventListener('dblclick', () => renameView(ctx, block.id, view.id));
    tab.addEventListener('contextmenu', event => { event.preventDefault(); viewMenu(ctx, block.id, view.id, { point: { x: event.clientX, y: event.clientY } }); });
    tab.addEventListener('keydown', event => {
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      const at = tabs.indexOf(tab);
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
        ctx.commit(doc => Model.setView(doc, block.id, next.dataset.viewId), { focus: `v:${next.dataset.viewId}` });
      } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        viewMenu(ctx, block.id, view.id, { anchor: tab });
      } else if (event.key === 'F2') { event.preventDefault(); renameView(ctx, block.id, view.id); }
    });
    list.append(tab);
  }
  const plus = el('button', 'view add', '+ View');
  plus.type = 'button';
  plus.dataset.fk = `av:${block.id}`;
  plus.addEventListener('click', () => {
    const live = tableIn(ctx, block.id);
    if (!live) return;
    const id = ctx.newId('view');
    ctx.commit(doc => Model.addView(doc, block.id, id, `View ${live.views.length + 1}`), { focus: `v:${id}` });
    renameView(ctx, block.id, id);
  });
  row.append(list, plus);
  const view = activeView(block);
  const notes = [];
  if (view.filter) notes.push(['Filtered', `${block.columns.find(column => column.id === view.filter.column)?.name}: ${view.filter.value}`, () => ctx.commit(doc => Model.setFilter(doc, block.id, null))]);
  if (view.sort) notes.push(['Sorted', `${block.columns.find(column => column.id === view.sort.column)?.name} ${view.sort.dir === 'desc' ? '↓' : '↑'}`, () => ctx.commit(doc => Model.setSort(doc, block.id, null))]);
  for (const [word, detail, clear] of notes) {
    const chip = el('button', 'view-note', `${word} by ${detail} ✕`);
    chip.type = 'button';
    chip.setAttribute('aria-label', `Clear: ${word.toLowerCase()} by ${detail}`);
    chip.addEventListener('click', clear);
    row.append(chip);
  }
  return row;
}

function viewMenu(ctx, blockId, viewId, where) {
  const table = tableIn(ctx, blockId);
  if (!table) return;
  openMenu({
    ...where, label: 'View options', restore: () => byFk(`v:${viewId}`),
    items: [
      { label: 'Rename view', run: () => renameView(ctx, blockId, viewId) },
      { label: 'Delete view', danger: true, disabled: table.views.length < 2, run: () => ctx.commit(doc => Model.removeView(doc, blockId, viewId)) }
    ]
  });
}

function renameView(ctx, blockId, viewId) {
  const tab = byFk(`v:${viewId}`);
  const view = tableIn(ctx, blockId)?.views.find(entry => entry.id === viewId);
  if (!tab || !view) return;
  const input = el('input', 'view-rename');
  input.value = view.name;
  input.setAttribute('aria-label', 'View name');
  input.maxLength = Model.LIMITS.name;
  tab.replaceChildren(input);
  ctx.setEditing(true);
  let done = false;
  const finish = save => {
    if (done) return;
    done = true;
    ctx.setEditing(false);
    const value = input.value;
    if (save && value.trim() && value.trim() !== view.name) ctx.commit(doc => Model.renameView(doc, blockId, viewId, value), { focus: `v:${viewId}` });
    else ctx.render({ focus: `v:${viewId}` });
  };
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', event => event.stopPropagation());
  input.focus();
  input.select();
}

// ---- The grid --------------------------------------------------------------------------

function tableFrame(block, ctx) {
  const frame = el('div', 'tframe');
  frame.dataset.slot = 'table';
  const table = el('table', 'tbl');
  table.setAttribute('role', 'grid');
  table.setAttribute('aria-label', block.title || 'Table');
  const columns = visibleColumns(block);
  const view = activeView(block);
  const head = el('tr', 'h');
  head.dataset.slot = 'columns';
  columns.forEach((column, at) => head.append(headerCell(block, column, at, view, ctx)));
  const plus = el('th', 'addcol');
  plus.dataset.slot = 'add-column';
  const plusButton = el('button', '', '+ Column');
  plusButton.type = 'button';
  plusButton.dataset.fk = `ac:${block.id}`;
  plusButton.setAttribute('aria-label', 'Add a column');
  plusButton.addEventListener('click', () => {
    const live = tableIn(ctx, block.id);
    if (!live) return;
    const id = ctx.newId('col');
    ctx.commit(doc => Model.addColumn(doc, block.id, id, Model.nextColumnName(doc, block.id)), { focus: fkHead(id) });
    renameColumn(ctx, block.id, id);
  });
  plus.append(plusButton);
  head.append(plus);
  const thead = el('thead');
  thead.append(head);

  const body = el('tbody');
  body.dataset.slot = 'rows';
  const groups = Model.visibleRows(block, ctx.now());
  const manual = !view.group && !view.sort && !view.filter && !view.within;
  let shown = 0;
  for (const group of groups) {
    if (group.group) {
      const title = el('tr', 'grp');
      const cell = el('td');
      cell.colSpan = columns.length + 1;
      cell.append(pill(group.group), el('span', 'count', String(group.rows.length)));
      title.append(cell);
      body.append(title);
    }
    for (const row of group.rows) { body.append(rowElement(block, row, columns, ctx, manual)); shown += 1; }
  }
  if (!shown) {
    const empty = el('tr', 'none');
    const cell = el('td', 'm', block.rows.length ? 'No rows match this view.' : 'No rows yet.');
    cell.colSpan = columns.length + 1;
    empty.append(cell);
    body.append(empty);
  }
  const foot = el('tr', 'addrow');
  foot.dataset.slot = 'add-row';
  const footCell = el('td');
  footCell.colSpan = columns.length + 1;
  const newRow = el('button', 'new-row', '+ New row');
  newRow.type = 'button';
  newRow.dataset.fk = `nr:${block.id}`;
  newRow.addEventListener('click', () => addRow(ctx, block.id));
  footCell.append(newRow);
  foot.append(footCell);
  body.append(foot);
  table.append(thead, body);
  frame.append(table);
  return frame;
}

function headerCell(block, column, at, view, ctx) {
  const th = el('th');
  th.dataset.colId = column.id;
  th.dataset.colName = column.name;
  th.dataset.type = column.type;
  th.dataset.fk = fkHead(column.id);
  th.setAttribute('role', 'columnheader');
  th.setAttribute('aria-haspopup', 'menu');
  th.setAttribute('aria-label', `${column.name}, ${Model.TYPE_LABEL[column.type]} column. Press Enter for options.`);
  th.tabIndex = at === 0 ? 0 : -1;
  if (at === 0) th.style.width = '36%';
  // Plain text is the default kind of column, so it carries no mark; the others keep theirs
  // (@ for a person, # for a number) because they tell you what the column holds.
  if (column.type !== 'text') th.append(el('span', 'tg', Model.TYPE_GLYPH[column.type]), ' ');
  th.append(el('span', 'tn', column.name));
  if (column.type === 'status') th.append(' ', el('span', 'caret', '▾'));
  if (view.sort?.column === column.id) th.append(' ', el('span', 'caret', view.sort.dir === 'desc' ? '↓' : '↑'));
  th.addEventListener('click', event => { if (event.target.closest('input')) return; columnMenu(ctx, block.id, column.id, { anchor: th }); });
  th.addEventListener('contextmenu', event => { event.preventDefault(); columnMenu(ctx, block.id, column.id, { point: { x: event.clientX, y: event.clientY } }); });
  th.addEventListener('keydown', event => headerKey(event, ctx, block.id, column.id, th));
  return th;
}

function headerKey(event, ctx, blockId, columnId, th) {
  if (event.target !== th) return;
  const heads = [...th.parentElement.querySelectorAll('th[data-col-id], th.addcol button')];
  const at = heads.indexOf(th);
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    columnMenu(ctx, blockId, columnId, { anchor: th });
  } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.altKey) {
    event.preventDefault();
    const table = tableIn(ctx, blockId);
    // Moves past the next visible column, so a hidden one between them never eats the key.
    const visible = table ? visibleColumns(table) : [];
    const from = visible.findIndex(column => column.id === columnId);
    const neighbour = visible[from + (event.key === 'ArrowRight' ? 1 : -1)];
    const index = neighbour ? table.columns.findIndex(column => column.id === neighbour.id) : -1;
    if (from >= 0 && index >= 0) ctx.commit(doc => Model.moveColumn(doc, blockId, columnId, index), { focus: fkHead(columnId) });
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    event.preventDefault();
    heads[Math.max(0, Math.min(heads.length - 1, at + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus();
  } else if (event.key === 'ArrowDown') {
    const first = th.closest('table').querySelector(`tbody tr[data-row-id] td[data-col-id="${CSS.escape(columnId)}"]`);
    if (first) { event.preventDefault(); first.focus(); }
  }
}

// ---- Column menu (screen 05) ------------------------------------------------------------

function columnMenu(ctx, blockId, columnId, where) {
  const table = tableIn(ctx, blockId);
  const column = table?.columns.find(entry => entry.id === columnId);
  if (!column) return;
  const view = activeView(table);
  const sorted = view.sort?.column === columnId ? view.sort.dir : null;
  const values = filterValues(table, column);
  const items = [
    { label: 'Rename column', restore: false, run: () => renameColumn(ctx, blockId, columnId) },
    {
      label: 'Change type',
      submenu: Model.COLUMN_TYPES.map(type => ({
        label: Model.TYPE_LABEL[type], radio: true, checked: column.type === type,
        run: () => ctx.commit(doc => Model.setColumnType(doc, blockId, columnId, type, [ctx.newId('opt'), ctx.newId('opt'), ctx.newId('opt'), ctx.newId('opt'), ctx.newId('opt'), ctx.newId('opt')]), { focus: fkHead(columnId) })
      }))
    }
  ];
  if (column.type === 'status') items.push({ label: 'Edit options', hint: '›', restore: false, run: () => editOptions(ctx, blockId, columnId, byFk(fkHead(columnId))) });
  items.push(
    {
      label: sorted === 'asc' ? 'Sort descending' : sorted === 'desc' ? 'Clear sort' : 'Sort ascending',
      run: () => ctx.commit(doc => (sorted === 'desc' ? Model.setSort(doc, blockId, null) : Model.setSort(doc, blockId, columnId, sorted === 'asc' ? 'desc' : 'asc')), { focus: fkHead(columnId) })
    },
    {
      label: `Filter by ${column.name}`,
      chevron: false,
      disabled: !values.length && view.filter?.column !== columnId,
      submenu: [
        ...values.map(value => ({ label: value, radio: true, checked: view.filter?.column === columnId && view.filter.value === value, run: () => ctx.commit(doc => Model.setFilter(doc, blockId, columnId, value), { focus: fkHead(columnId) }) })),
        ...(view.filter ? [{ label: 'Clear filter', run: () => ctx.commit(doc => Model.setFilter(doc, blockId, null), { focus: fkHead(columnId) }) }] : [])
      ]
    },
    'divider',
    { label: 'Hide column', disabled: visibleColumns(table).length < 2, run: () => ctx.commit(doc => Model.setColumnHidden(doc, blockId, columnId, true)) },
    { label: 'Delete column', disabled: table.columns.length < 2, run: () => deleteColumn(ctx, blockId, columnId) }
  );
  openMenu({ ...where, label: `${column.name} column`, items, restore: () => byFk(fkHead(columnId)) });
}

function filterValues(table, column) {
  if (column.type === 'status') return column.options.map(option => option.name);
  const seen = new Set();
  for (const row of table.rows) {
    const text = Model.cellText(table, row, column.id);
    if (text) seen.add(text);
    if (seen.size >= 12) break;
  }
  return [...seen];
}

function deleteColumn(ctx, blockId, columnId) {
  const table = tableIn(ctx, blockId);
  const index = table ? table.columns.findIndex(column => column.id === columnId) : -1;
  if (index < 0 || table.columns.length < 2) return;
  const column = structuredClone(table.columns[index]);
  const values = Object.fromEntries(table.rows.filter(row => row.cells[columnId] !== undefined).map(row => [row.id, row.cells[columnId]]));
  ctx.commit(doc => Model.removeColumn(doc, blockId, columnId));
  ctx.toast(`Deleted column ${column.name}`, { label: 'Undo', run: () => ctx.commit(doc => Model.insertColumn(doc, blockId, column, index, values), { focus: fkHead(columnId) }) });
}

function renameColumn(ctx, blockId, columnId) {
  const th = byFk(fkHead(columnId));
  const column = tableIn(ctx, blockId)?.columns.find(entry => entry.id === columnId);
  if (!th || !column) return;
  const input = el('input', 'col-rename');
  input.value = column.name;
  input.maxLength = Model.LIMITS.name;
  input.setAttribute('aria-label', 'Column name');
  th.replaceChildren(input);
  ctx.setEditing(true);
  let done = false;
  const finish = save => {
    if (done) return;
    done = true;
    ctx.setEditing(false);
    const value = input.value;
    if (save && value.trim() && value.trim() !== column.name) ctx.commit(doc => Model.renameColumn(doc, blockId, columnId, value), { focus: fkHead(columnId) });
    else ctx.render({ focus: fkHead(columnId) });
  };
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    else if (event.key === 'Tab') finish(true);
  });
  input.addEventListener('blur', () => finish(true));
  input.focus();
  input.select();
}

// ---- Status options editor ---------------------------------------------------------------

function editOptions(ctx, blockId, columnId, anchor) {
  const columnNow = () => tableIn(ctx, blockId)?.columns.find(entry => entry.id === columnId);
  if (columnNow()?.type !== 'status') return;
  const setList = (change, extra = {}) => ctx.commit(doc => {
    const table = doc.blocks.find(block => block.id === blockId);
    const column = table?.columns.find(entry => entry.id === columnId);
    return column?.type === 'status' ? Model.setOptions(doc, blockId, columnId, change(column.options)) : doc;
  }, extra);
  const restore = () => byFk(fkHead(columnId)) || anchor;
  openPopover({
    anchor, label: 'Edit options', className: 'options', restore,
    build(panel, close) {
      const draw = focusKey => {
        const column = columnNow();
        panel.replaceChildren();
        panel.append(el('div', 'pt', `${column?.name || 'Status'} options`));
        for (const option of column?.options || []) {
          const row = el('div', 'opt');
          row.dataset.optionId = option.id;
          const line = el('div', 'optline');
          const name = el('input');
          name.type = 'text';
          name.value = option.name;
          name.maxLength = Model.LIMITS.name;
          name.dataset.optionName = option.id;
          name.setAttribute('aria-label', `Name of option ${option.name}`);
          const commitName = () => {
            const value = name.value.trim();
            if (value && value !== (columnNow()?.options.find(entry => entry.id === option.id)?.name)) {
              setList(list => list.map(entry => (entry.id === option.id ? { ...entry, name: value } : entry)));
            }
          };
          name.addEventListener('change', commitName);
          name.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); commitName(); }
          });
          const remove = el('button', 'icon-btn small', '×');
          remove.type = 'button';
          remove.dataset.optionRemove = option.id;
          remove.setAttribute('aria-label', `Delete option ${option.name}`);
          remove.addEventListener('click', () => removeOption(option.id));
          line.append(name, remove);
          row.append(line);
          panel.append(row);
        }
        const addButton = el('button', 'la', '+ Add option');
        addButton.type = 'button';
        addButton.dataset.optionAdd = 'true';
        addButton.addEventListener('click', () => {
          const id = ctx.newId('opt');
          setList(list => (list.length >= Model.LIMITS.options ? list : [...list, { id, name: `Option ${list.length + 1}`, color: Model.COLORS[list.length % Model.COLORS.length] }]));
          draw(`name:${id}`);
        });
        const done = el('button', 'btn pri sm', 'Done');
        done.type = 'button';
        done.addEventListener('click', close);
        const foot = el('div', 'optfoot');
        foot.append(addButton, el('span', 'sp'), done);
        panel.append(foot);
        const target = focusKey && panel.querySelector(`[data-option-name="${CSS.escape(focusKey.replace(/^name:/, ''))}"]`);
        (target || panel.querySelector('input'))?.focus();
        if (target) target.select();
      };
      const removeOption = optionId => {
        const table = tableIn(ctx, blockId);
        const column = table?.columns.find(entry => entry.id === columnId);
        if (!column) return;
        const previous = structuredClone(column.options);
        const cleared = table.rows.filter(row => row.cells[columnId] === optionId).map(row => row.id);
        setList(list => list.filter(entry => entry.id !== optionId));
        ctx.toast('Deleted an option', {
          label: 'Undo',
          run: () => ctx.commit(doc => {
            let next = Model.setOptions(doc, blockId, columnId, previous);
            for (const rowId of cleared) next = Model.setCell(next, blockId, rowId, columnId, optionId);
            return next;
          })
        });
        draw(null);
      };
      draw(null);
    }
  });
}

// ---- Rows --------------------------------------------------------------------------------

function firstEditable(table) {
  return visibleColumns(table).find(column => column.type !== 'status') || visibleColumns(table)[0];
}

function addRow(ctx, blockId, { at, after } = {}) {
  const table = tableIn(ctx, blockId);
  if (!table || table.rows.length >= Model.LIMITS.rows) return;
  const id = ctx.newId('row');
  const column = firstEditable(table);
  const index = after !== undefined ? table.rows.findIndex(row => row.id === after) + 1 : at;
  ctx.commit(doc => Model.addRow(doc, blockId, id, {}, index), { focus: fkCell(id, column.id) });
  const cell = byFk(fkCell(id, column.id));
  if (cell && column.type !== 'status') startEdit(ctx, blockId, id, column.id, cell);
  else announce('Row added');
}

function rowElement(block, row, columns, ctx, manual) {
  const tr = el('tr');
  tr.dataset.rowId = row.id;
  columns.forEach((column, at) => {
    const td = el('td');
    td.dataset.slot = 'cell';
    td.dataset.colId = column.id;
    td.dataset.colName = column.name;
    td.dataset.type = column.type;
    td.dataset.fk = fkCell(row.id, column.id);
    td.setAttribute('role', 'gridcell');
    td.tabIndex = -1;
    td.setAttribute('aria-label', `${column.name}`);
    if (at === 0) td.append(handle(block, row, ctx, manual));
    td.append(cellContent(column, row.cells[column.id], at > 0));
    td.addEventListener('click', event => cellClick(event, ctx, block.id, row.id, column.id, td));
    td.addEventListener('dblclick', () => { if (column.type !== 'status') startEdit(ctx, block.id, row.id, column.id, td); });
    td.addEventListener('keydown', event => cellKey(event, ctx, block.id, row.id, column.id, td));
    td.addEventListener('contextmenu', event => { event.preventDefault(); rowMenu(ctx, block.id, row.id, { point: { x: event.clientX, y: event.clientY } }); });
    td.addEventListener('focus', () => ctx.setGridFocus(td.dataset.fk));
    tr.append(td);
  });
  tr.append(el('td', 'pad'));
  tr.addEventListener('dragover', event => dragOver(event, tr));
  tr.addEventListener('dragleave', () => tr.classList.remove('drop-before', 'drop-after'));
  tr.addEventListener('drop', event => drop(event, ctx, block.id, row.id, tr));
  return tr;
}

function handle(block, row, ctx, manual) {
  const button = el('button', 'row-handle', '⋮⋮');
  button.type = 'button';
  button.dataset.fk = `rh:${row.id}`;
  button.tabIndex = -1;
  button.setAttribute('aria-label', 'Row options');
  button.setAttribute('aria-haspopup', 'menu');
  button.draggable = manual;
  button.addEventListener('click', event => { event.stopPropagation(); rowMenu(ctx, block.id, row.id, { anchor: button }); });
  button.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); rowMenu(ctx, block.id, row.id, { point: { x: event.clientX, y: event.clientY } }); });
  button.addEventListener('dragstart', event => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-atlas-row', row.id);
    event.dataTransfer.setData('text/plain', row.id);
    const tr = button.closest('tr');
    event.dataTransfer.setDragImage(tr, 12, 12);
    tr.classList.add('dragging');
  });
  button.addEventListener('dragend', () => document.querySelectorAll('.dragging, .drop-before, .drop-after').forEach(node => node.classList.remove('dragging', 'drop-before', 'drop-after')));
  return button;
}

function dragOver(event, tr) {
  if (![...event.dataTransfer.types].includes('application/x-atlas-row')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const box = tr.getBoundingClientRect();
  const before = event.clientY < box.top + box.height / 2;
  tr.classList.toggle('drop-before', before);
  tr.classList.toggle('drop-after', !before);
}

function drop(event, ctx, blockId, targetId, tr) {
  const rowId = event.dataTransfer.getData('application/x-atlas-row');
  const before = tr.classList.contains('drop-before');
  tr.classList.remove('drop-before', 'drop-after');
  if (!rowId || rowId === targetId) return;
  event.preventDefault();
  const table = tableIn(ctx, blockId);
  const from = table?.rows.findIndex(row => row.id === rowId);
  const target = table?.rows.findIndex(row => row.id === targetId);
  if (from < 0 || target < 0 || from === undefined) return;
  let to = before ? target : target + 1;
  if (from < to) to -= 1;
  ctx.commit(doc => Model.moveRow(doc, blockId, rowId, to), { focus: `rh:${rowId}` });
}

function rowMenu(ctx, blockId, rowId, where) {
  const table = tableIn(ctx, blockId);
  const row = table?.rows.find(entry => entry.id === rowId);
  if (!row) return;
  const linkColumn = table.columns.find(column => column.type === 'link' && Model.linkHref(row.cells[column.id]));
  const items = [];
  if (linkColumn) items.push({ label: 'Open link', run: () => ctx.openLink(Model.linkHref(row.cells[linkColumn.id])) });
  const at = table.rows.indexOf(row);
  items.push(
    { label: 'Insert row above', run: () => addRow(ctx, blockId, { at }) },
    { label: 'Insert row below', run: () => addRow(ctx, blockId, { after: rowId }) },
    { label: 'Duplicate', run: () => { const copy = ctx.newId('row'); ctx.commit(doc => Model.duplicateRow(doc, blockId, rowId, copy)); } },
    'divider',
    { label: 'Delete row', danger: true, restore: false, run: () => deleteRow(ctx, blockId, rowId) }
  );
  openMenu({ ...where, label: 'Row options', items, restore: () => byFk(`rh:${rowId}`) || document.querySelector(`tr[data-row-id="${CSS.escape(rowId)}"] td`) });
}

function deleteRow(ctx, blockId, rowId) {
  const table = tableIn(ctx, blockId);
  const index = table ? table.rows.findIndex(row => row.id === rowId) : -1;
  if (index < 0) return;
  const snapshot = structuredClone(table.rows[index]);
  const next = table.rows[index + 1] || table.rows[index - 1];
  ctx.commit(doc => Model.removeRow(doc, blockId, rowId), { focus: next ? fkCell(next.id, visibleColumns(table)[0].id) : `nr:${blockId}` });
  ctx.toast('Row deleted', { label: 'Undo', run: () => ctx.commit(doc => Model.insertRow(doc, blockId, snapshot, index), { focus: fkCell(rowId, visibleColumns(table)[0].id) }) });
}

// ---- Cells -------------------------------------------------------------------------------

function cellClick(event, ctx, blockId, rowId, columnId, td) {
  if (event.target.closest('.row-handle, input')) return;
  const table = tableIn(ctx, blockId);
  const column = table?.columns.find(entry => entry.id === columnId);
  if (!column) return;
  td.focus();
  if (column.type === 'status') { openStatus(ctx, blockId, rowId, columnId, td); return; }
  if (column.type === 'link' && (event.metaKey || event.ctrlKey)) {
    const href = Model.linkHref(table.rows.find(row => row.id === rowId)?.cells[columnId]);
    if (href) ctx.openLink(href);
  }
}

function openStatus(ctx, blockId, rowId, columnId, td) {
  const table = tableIn(ctx, blockId);
  const column = table?.columns.find(entry => entry.id === columnId);
  const row = table?.rows.find(entry => entry.id === rowId);
  if (!column || !row) return;
  openListbox({
    anchor: td, label: `${column.name} options`, value: row.cells[columnId] || '',
    options: column.options.map(option => ({ value: option.id, label: option.name, color: option.color })),
    renderOption: option => { const node = pill({ id: option.value, name: option.label, color: option.color }); return node; },
    onPick: value => ctx.commit(doc => Model.setCell(doc, blockId, rowId, columnId, value), { focus: fkCell(rowId, columnId) }),
    actions: [
      ...(row.cells[columnId] ? [{ label: 'Clear', run: () => ctx.commit(doc => Model.setCell(doc, blockId, rowId, columnId, ''), { focus: fkCell(rowId, columnId) }) }] : []),
      { label: 'Edit options…', restore: false, run: () => editOptions(ctx, blockId, columnId, byFk(fkCell(rowId, columnId))) }
    ],
    restore: () => byFk(fkCell(rowId, columnId))
  });
}

function neighbour(td, dRow, dCol) {
  const rows = [...td.closest('tbody').querySelectorAll('tr[data-row-id]')];
  const tr = td.closest('tr');
  const cells = [...tr.querySelectorAll('td[data-col-id]')];
  const col = cells.indexOf(td);
  if (dCol) return cells[col + dCol] || null;
  const next = rows[rows.indexOf(tr) + dRow];
  if (next) return next.querySelectorAll('td[data-col-id]')[col] || null;
  if (dRow < 0) return td.closest('table').querySelectorAll('thead th[data-col-id]')[col] || null;
  return td.closest('tbody').querySelector('.new-row');
}

function cellKey(event, ctx, blockId, rowId, columnId, td) {
  if (event.target !== td) return;
  const table = tableIn(ctx, blockId);
  const column = table?.columns.find(entry => entry.id === columnId);
  if (!column) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && column.type === 'link') {
    event.preventDefault();
    const href = Model.linkHref(table.rows.find(row => row.id === rowId)?.cells[columnId]);
    if (href) ctx.openLink(href);
  } else if (event.key === 'Enter' || event.key === 'F2') {
    event.preventDefault();
    if (column.type === 'status') openStatus(ctx, blockId, rowId, columnId, td); else startEdit(ctx, blockId, rowId, columnId, td);
  } else if (event.key === ' ' && column.type === 'status') {
    event.preventDefault();
    openStatus(ctx, blockId, rowId, columnId, td);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    ctx.commit(doc => Model.setCell(doc, blockId, rowId, columnId, ''), { focus: fkCell(rowId, columnId) });
  } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    rowMenu(ctx, blockId, rowId, { anchor: td });
  } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    const index = table.rows.findIndex(row => row.id === rowId);
    if (index >= 0) ctx.commit(doc => Model.moveRow(doc, blockId, rowId, index + (event.key === 'ArrowDown' ? 1 : -1)), { focus: fkCell(rowId, columnId) });
  } else if (event.key.startsWith('Arrow')) {
    const target = neighbour(td, event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0, event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0);
    if (target) { event.preventDefault(); target.focus(); }
  } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && column.type !== 'status') {
    event.preventDefault();
    startEdit(ctx, blockId, rowId, columnId, td, { replace: event.key });
  }
}

// Replaces the cell's content with an input. Enter and blur save, Escape puts the old value
// back, Tab saves and moves on. The value is applied by id to the live page.
export function startEdit(ctx, blockId, rowId, columnId, td, { replace = null } = {}) {
  const table = tableIn(ctx, blockId);
  const column = table?.columns.find(entry => entry.id === columnId);
  const row = table?.rows.find(entry => entry.id === rowId);
  if (!column || !row || column.type === 'status' || td.querySelector('input')) return;
  const input = el('input', 'cell-input');
  input.type = column.type === 'date' ? 'date' : 'text';
  if (column.type === 'number') input.inputMode = 'decimal';
  input.value = replace ?? (row.cells[columnId] === undefined ? '' : String(row.cells[columnId]));
  input.maxLength = Model.LIMITS.cell;
  input.setAttribute('aria-label', `${column.name}, editing. Enter saves, Escape cancels.`);
  const keep = td.querySelector('.row-handle');
  td.replaceChildren(...(keep ? [keep] : []), input);
  ctx.setEditing(true);
  let done = false;
  const finish = (save, move = null) => {
    if (done) return;
    done = true;
    ctx.setEditing(false);
    const value = input.value;
    const focus = fkCell(rowId, columnId);
    if (save) ctx.commit(doc => Model.setCell(doc, blockId, rowId, columnId, value), { focus });
    else ctx.render({ focus });
    if (move) {
      const next = move === 'next' ? neighbour(byFk(focus), 0, 1) : neighbour(byFk(focus), 0, -1);
      next?.focus();
    }
  };
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    else if (event.key === 'Tab') { event.preventDefault(); finish(true, event.shiftKey ? 'prev' : 'next'); }
  });
  input.addEventListener('blur', () => finish(true));
  input.focus();
  if (replace === null) input.select(); else input.setSelectionRange(input.value.length, input.value.length);
}

export { nameField };
