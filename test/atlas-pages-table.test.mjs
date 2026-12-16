// The Page table block (page-table.js, BLD-382): how the grid is drawn from a table, how views
// sort, filter and group it, and how cells, rows and columns are edited through it. Runs against
// a small DOM double (atlas-pages-fake-dom.mjs); the real-browser behaviour is covered by
// atlas-note-table-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, fire } from './atlas-pages-fake-dom.mjs';
import * as Model from '../extension/pages/pages-model.js';
import { pill, renderTable, startEdit } from '../extension/pages/page-table.js';

const OPTIONS = [
  { id: 'o-todo', name: 'To do', color: 'grey' },
  { id: 'o-doing', name: 'Doing', color: 'blue' },
  { id: 'o-done', name: 'Done', color: 'green' }
];
const tableBlock = (extra = {}) => ({
  id: 't', kind: 'table', title: 'Tasks', collapsed: false,
  columns: [
    { id: 'name', name: 'Name', type: 'text' },
    { id: 'who', name: 'Who', type: 'person' },
    { id: 'est', name: 'Est', type: 'number' },
    { id: 'state', name: 'State', type: 'status', options: OPTIONS },
    { id: 'url', name: 'URL', type: 'link' },
    { id: 'due', name: 'Due', type: 'date' },
    { id: 'secret', name: 'Secret', type: 'text', hidden: true }
  ],
  rows: [
    { id: 'r1', cells: { name: 'Essay', who: 'Ana', est: 3, state: 'o-todo', url: 'example.com/essay', due: '2026-12-20', secret: 'x' } },
    { id: 'r2', cells: { name: 'Slides', who: 'Ben', est: 10, state: 'o-done', due: '2027-01-30' } },
    { id: 'r3', cells: { name: 'Poster', est: 2 } }
  ],
  views: [
    { id: 'v1', name: 'All' },
    { id: 'v2', name: 'By state', group: 'state' },
    { id: 'v3', name: 'Soon', within: { column: 'due', days: 7 } }
  ],
  view: 'v1',
  ...extra
});
const page = block => Model.normalizeDoc({ schema: 2, id: 'pg', rev: 0, title: 'Notes', emoji: '', blocks: [block] });

// Draws the table into a fresh document with a ctx shaped like page.js's: commit applies the
// change, redraws and puts focus on the named key.
function mount(doc = page(tableBlock())) {
  const document = installDom();
  let current = doc;
  let ids = 0;
  const log = { commits: 0, toasts: [], links: [], editing: false };
  const byFk = key => document.querySelector(`[data-fk="${CSS.escape(key)}"]`);
  const draw = focus => {
    document.querySelector('section[data-block-id]')?.remove();
    const block = current.blocks.find(entry => entry.id === 't');
    if (block) document.body.append(renderTable(block, ctx));
    if (focus) byFk(focus)?.focus();
  };
  const ctx = {
    doc: () => current,
    now: () => new Date(2026, 11, 16),
    newId: prefix => `${prefix}-${++ids}`,
    commit(op, { focus = null } = {}) {
      const next = op(current);
      if (!next || next === current) return false;
      current = next;
      log.commits += 1;
      draw(focus);
      return true;
    },
    render: ({ focus = null } = {}) => draw(focus),
    setEditing(value) { log.editing = Boolean(value); },
    setGridFocus() {},
    toast(message, action) { log.toasts.push({ message, action }); },
    openLink(href) { log.links.push(href); },
    renameBlock() {},
    deleteBlock() {}
  };
  draw();
  return {
    ctx, log, document, byFk,
    get doc() { return current; },
    set doc(next) { current = next; },
    table: () => current.blocks.find(entry => entry.id === 't'),
    cell: (rowId, columnId) => byFk(`c:${rowId}:${columnId}`),
    head: columnId => byFk(`h:${columnId}`),
    shownRows: () => document.querySelectorAll('tbody tr[data-row-id]').map(tr => tr.dataset.rowId),
    menuItems: () => document.querySelectorAll('[role="menu"]').at(-1)?.querySelectorAll('[role^="menuitem"]') ?? [],
    menuItem(label) { return this.menuItems().find(node => node.querySelector('.ml').textContent === label); }
  };
}

test('pill shows the option name and carries its colour and id', () => {
  installDom();
  const node = pill({ id: 'o-done', name: 'Done', color: 'green' });
  assert.equal(node.tagName, 'SPAN');
  assert.equal(node.className, 'st');
  assert.equal(node.textContent, 'Done');
  assert.equal(node.dataset.color, 'green');
  assert.equal(node.dataset.option, 'o-done');
});

test('renderTable draws a header per visible column, a row per row, and "+ New row"', () => {
  const t = mount();
  const section = t.document.querySelector('section[data-block-id="t"]');
  assert.equal(section.dataset.kind, 'table');
  assert.equal(section.getAttribute('aria-label'), 'Tasks');
  const heads = t.document.querySelectorAll('thead th[data-col-id]');
  assert.deepEqual(heads.map(th => th.dataset.colId), ['name', 'who', 'est', 'state', 'url', 'due'], 'the hidden column is left out');
  assert.equal(heads[0].querySelector('.tg'), null, 'a text column carries no type mark');
  assert.equal(t.head('est').querySelector('.tg').textContent, '#');
  assert.equal(t.head('state').querySelector('.caret').textContent, '▾');
  assert.equal(heads[0].tabIndex, 0);
  assert.equal(heads[1].tabIndex, -1);
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
  assert.equal(t.document.querySelectorAll('td[data-col-id="secret"]').length, 0);
  assert.ok(t.cell('r1', 'name').querySelector('.row-handle'), 'the first cell holds the row handle');
  assert.equal(t.cell('r1', 'who').querySelector('.row-handle'), null);
  assert.equal(t.cell('r1', 'name').querySelector('.row-handle').draggable, true, 'rows drag in the plain view');
  assert.equal(t.document.querySelector('.new-row').textContent, '+ New row');
  assert.equal(t.document.querySelector('[data-fk="ac:t"]').textContent, '+ Column');
});

test('a table without a name is labelled "Table"', () => {
  const t = mount(page(tableBlock({ title: '' })));
  assert.equal(t.document.querySelector('section[data-block-id="t"]').getAttribute('aria-label'), 'Table');
  assert.equal(t.document.querySelector('table').getAttribute('aria-label'), 'Table');
});

test('cells read as their type: a status pill, a link host, a short date, numbers as text', () => {
  const t = mount();
  const state = t.cell('r1', 'state').querySelector('.st');
  assert.equal(state.textContent, 'To do');
  assert.equal(state.dataset.color, 'grey');
  const link = t.cell('r1', 'url').querySelector('.cell-text');
  assert.equal(link.textContent, 'example.com/essay');
  assert.ok(link.classList.contains('link'));
  const due = t.cell('r1', 'due').querySelector('.cell-text');
  assert.equal(due.title, '2026-12-20');
  assert.equal(due.textContent, new Date(2026, 11, 20).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  assert.equal(t.cell('r2', 'est').textContent, '10');
  assert.ok(t.cell('r1', 'name').querySelector('.cell-text').className === 'cell-text', 'the first column is not muted');
  assert.ok(t.cell('r1', 'who').querySelector('.cell-text').classList.contains('m'), 'the other columns are muted');
  assert.equal(t.cell('r3', 'state').querySelector('.cell-text.empty').textContent, '', 'an empty status draws an empty slot');
  assert.equal(t.cell('r3', 'who').textContent, '');
});

test('the views row marks the active view and names each kind of view', () => {
  const t = mount();
  const tabs = t.document.querySelectorAll('[role="tab"]');
  assert.deepEqual(tabs.map(tab => [tab.textContent, tab.dataset.kind, tab.getAttribute('aria-selected')]), [
    ['All', 'all', 'true'], ['By state', 'group', 'false'], ['Soon', 'within', 'false']
  ]);
  assert.ok(tabs[0].classList.contains('on'));
  assert.equal(t.document.querySelectorAll('.view-note').length, 0);
});

test('clicking a grouped view draws a title row per option with its count, then "No status"', () => {
  const t = mount();
  t.byFk('v:v2').click();
  assert.equal(t.table().view, 'v2');
  assert.equal(t.byFk('v:v2').getAttribute('aria-selected'), 'true');
  const groups = t.document.querySelectorAll('tbody tr.grp').map(tr => [tr.querySelector('.st').textContent, tr.querySelector('.count').textContent]);
  assert.deepEqual(groups, [['To do', '1'], ['Doing', '0'], ['Done', '1'], ['No status', '1']]);
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
  assert.equal(t.cell('r1', 'name').querySelector('.row-handle').draggable, false, 'rows do not drag in a grouped view');
});

test('ArrowRight on a view tab moves to the next view, wrapping round', () => {
  const t = mount(page(tableBlock({ view: 'v3' })));
  fire(t.byFk('v:v3'), 'keydown', { key: 'ArrowRight' });
  assert.equal(t.table().view, 'v1');
  assert.equal(t.document.activeElement, t.byFk('v:v1'));
});

test('a "within" view keeps only rows dated from today to the given number of days ahead', () => {
  const t = mount(page(tableBlock({ view: 'v3' })));
  assert.deepEqual(t.shownRows(), ['r1']);
  assert.equal(t.cell('r1', 'name').querySelector('.row-handle').draggable, false);
});

test('the column menu sorts ascending, then descending, then clears the sort', () => {
  const t = mount();
  t.head('est').click();
  assert.ok(t.menuItem('Sort ascending'));
  t.menuItem('Sort ascending').click();
  assert.deepEqual(t.table().views[0].sort, { column: 'est', dir: 'asc' });
  assert.deepEqual(t.shownRows(), ['r3', 'r1', 'r2'], 'numbers sort as numbers, 2 < 3 < 10');
  assert.equal(t.head('est').querySelectorAll('.caret').at(-1).textContent, '↑');
  assert.equal(t.document.querySelector('.view-note').textContent, 'Sorted by Est ↑ ✕');
  t.head('est').click();
  t.menuItem('Sort descending').click();
  assert.deepEqual(t.shownRows(), ['r2', 'r1', 'r3']);
  assert.equal(t.head('est').querySelectorAll('.caret').at(-1).textContent, '↓');
  t.head('est').click();
  t.menuItem('Clear sort').click();
  assert.equal(t.table().views[0].sort, undefined);
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
  assert.equal(t.document.querySelectorAll('.view-note').length, 0);
});

test('a status column sorts by option order, with empty cells last either way', () => {
  const t = mount();
  t.head('state').click();
  t.menuItem('Sort ascending').click();
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
  t.head('state').click();
  t.menuItem('Sort descending').click();
  assert.deepEqual(t.shownRows(), ['r2', 'r1', 'r3']);
});

test('the "Sorted" chip clears the sort', () => {
  const t = mount(page(tableBlock({ views: [{ id: 'v1', name: 'All', sort: { column: 'name', dir: 'desc' } }] })));
  assert.deepEqual(t.shownRows(), ['r2', 'r3', 'r1']);
  const chip = t.document.querySelector('.view-note');
  assert.equal(chip.getAttribute('aria-label'), 'Clear: sorted by Name ↓');
  chip.click();
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
});

test('Filter by lists the column values; choosing one hides other rows and the chip clears it', () => {
  const t = mount();
  t.head('state').click();
  const filter = t.menuItem('Filter by State');
  assert.equal(filter.getAttribute('aria-disabled'), null);
  filter.click();
  assert.deepEqual(t.menuItems().map(node => node.textContent), ['To do', 'Doing', 'Done'], 'a status column offers its options');
  t.menuItem('Done').click();
  assert.deepEqual(t.table().views[0].filter, { column: 'state', value: 'Done' });
  assert.deepEqual(t.shownRows(), ['r2']);
  assert.equal(t.cell('r2', 'name').querySelector('.row-handle').draggable, false, 'rows do not drag in a filtered view');
  const chip = t.document.querySelector('.view-note');
  assert.equal(chip.textContent, 'Filtered by State: Done ✕');
  chip.click();
  assert.equal(t.table().views[0].filter, undefined);
  assert.deepEqual(t.shownRows(), ['r1', 'r2', 'r3']);
});

test('Filter by a text column offers the distinct values found in it', () => {
  const t = mount();
  t.head('who').click();
  t.menuItem('Filter by Who').click();
  assert.deepEqual(t.menuItems().map(node => node.textContent), ['Ana', 'Ben']);
  t.menuItem('Ben').click();
  assert.deepEqual(t.shownRows(), ['r2']);
  t.head('who').click();
  t.menuItem('Filter by Who').click();
  assert.deepEqual(t.menuItems().map(node => node.textContent), ['Ana', 'Ben', 'Clear filter']);
  assert.equal(t.menuItem('Ben').getAttribute('aria-checked'), 'true');
});

test('Filter by is disabled for a column with nothing in it', () => {
  const block = tableBlock();
  for (const row of block.rows) delete row.cells.who;
  const t = mount(page(block));
  t.head('who').click();
  assert.equal(t.menuItem('Filter by Who').getAttribute('aria-disabled'), 'true');
});

test('a view nothing matches says so, and a table without rows says "No rows yet."', () => {
  const filtered = mount(page(tableBlock({ views: [{ id: 'v1', name: 'All', filter: { column: 'who', value: 'Zoe' } }] })));
  assert.deepEqual(filtered.shownRows(), []);
  assert.equal(filtered.document.querySelector('tr.none td').textContent, 'No rows match this view.');
  assert.equal(filtered.document.querySelector('tr.none td').colSpan, 7, 'the message spans the six columns and the add column');
  const empty = mount(page(tableBlock({ rows: [] })));
  assert.equal(empty.document.querySelector('tr.none td').textContent, 'No rows yet.');
  assert.ok(empty.document.querySelector('.new-row'), '"+ New row" is still offered');
});

test('Enter on a cell edits it in place; Enter in the input saves the new text', () => {
  const t = mount();
  const td = t.cell('r1', 'name');
  td.focus();
  fire(td, 'keydown', { key: 'Enter' });
  const input = td.querySelector('input');
  assert.ok(input, 'the cell turned into an input');
  assert.equal(input.value, 'Essay');
  assert.equal(input.type, 'text');
  assert.equal(input.maxLength, Model.LIMITS.cell);
  assert.ok(td.querySelector('.row-handle'), 'the row handle stays');
  assert.equal(t.log.editing, true);
  input.value = 'Essay v2';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().rows[0].cells.name, 'Essay v2');
  assert.equal(t.log.editing, false);
  assert.equal(t.cell('r1', 'name').textContent.includes('Essay v2'), true);
  assert.equal(t.document.activeElement, t.cell('r1', 'name'), 'focus is back on the cell');
});

test('Escape while editing puts the old value back and saves nothing', () => {
  const t = mount();
  const td = t.cell('r1', 'name');
  startEdit(t.ctx, 't', 'r1', 'name', td);
  const input = td.querySelector('input');
  input.value = 'thrown away';
  fire(input, 'keydown', { key: 'Escape' });
  assert.equal(t.log.commits, 0);
  assert.equal(t.table().rows[0].cells.name, 'Essay');
  assert.equal(t.cell('r1', 'name').querySelector('input'), null, 'the cell is drawn again');
  assert.equal(t.log.editing, false);
});

test('leaving the input saves it', () => {
  const t = mount();
  const td = t.cell('r2', 'who');
  startEdit(t.ctx, 't', 'r2', 'who', td);
  const input = td.querySelector('input');
  input.value = 'Bea';
  input.blur();
  assert.equal(t.table().rows[1].cells.who, 'Bea');
  assert.equal(t.log.commits, 1);
});

test('typing a letter on a cell replaces its value; Tab saves and moves to the next cell', () => {
  const t = mount();
  const td = t.cell('r1', 'name');
  td.focus();
  fire(td, 'keydown', { key: 'X' });
  const input = td.querySelector('input');
  assert.equal(input.value, 'X');
  input.value = 'Xylo';
  fire(input, 'keydown', { key: 'Tab' });
  assert.equal(t.table().rows[0].cells.name, 'Xylo');
  assert.equal(t.document.activeElement, t.cell('r1', 'who'));
  const back = t.cell('r1', 'who');
  startEdit(t.ctx, 't', 'r1', 'who', back);
  fire(back.querySelector('input'), 'keydown', { key: 'Tab', shiftKey: true });
  assert.equal(t.document.activeElement, t.cell('r1', 'name'), 'Shift+Tab moves back');
});

test('a number cell edits with a decimal keyboard and stores a number', () => {
  const t = mount();
  const td = t.cell('r1', 'est');
  startEdit(t.ctx, 't', 'r1', 'est', td);
  const input = td.querySelector('input');
  assert.equal(input.inputMode, 'decimal');
  assert.equal(input.value, '3');
  input.value = '1,234.5';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().rows[0].cells.est, 1234.5);
  const again = t.cell('r1', 'est');
  startEdit(t.ctx, 't', 'r1', 'est', again);
  again.querySelector('input').value = 'lots';
  fire(again.querySelector('input'), 'keydown', { key: 'Enter' });
  assert.equal('est' in t.table().rows[0].cells, false, 'text that is not a number empties the cell');
});

test('a date cell edits with a date input', () => {
  const t = mount();
  const td = t.cell('r1', 'due');
  startEdit(t.ctx, 't', 'r1', 'due', td);
  const input = td.querySelector('input');
  assert.equal(input.type, 'date');
  assert.equal(input.value, '2026-12-20');
  input.value = '2026-12-24';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().rows[0].cells.due, '2026-12-24');
});

test('startEdit does nothing for a status cell, an unknown row or a cell already being edited', () => {
  const t = mount();
  startEdit(t.ctx, 't', 'r1', 'state', t.cell('r1', 'state'));
  assert.equal(t.cell('r1', 'state').querySelector('input'), null);
  const td = t.cell('r1', 'who');
  startEdit(t.ctx, 't', 'gone', 'who', td);
  startEdit(t.ctx, 't', 'r1', 'gone', td);
  startEdit(t.ctx, 'no-such-table', 'r1', 'who', td);
  assert.equal(td.querySelector('input'), null);
  startEdit(t.ctx, 't', 'r1', 'who', td);
  startEdit(t.ctx, 't', 'r1', 'who', td);
  assert.equal(td.querySelectorAll('input').length, 1);
  assert.equal(t.log.editing, true);
});

test('Delete and Backspace empty a cell', () => {
  const t = mount();
  fire(t.cell('r1', 'who'), 'keydown', { key: 'Delete' });
  assert.equal('who' in t.table().rows[0].cells, false);
  fire(t.cell('r1', 'state'), 'keydown', { key: 'Backspace' });
  assert.equal('state' in t.table().rows[0].cells, false);
  assert.equal(t.cell('r1', 'state').querySelector('.st'), null);
});

test('clicking a status cell lists its options; picking one sets it and Clear empties it', () => {
  const t = mount();
  t.cell('r3', 'state').click();
  const box = t.document.querySelector('[role="listbox"]');
  assert.equal(box.getAttribute('aria-label'), 'State options');
  const options = box.querySelectorAll('[role="option"]');
  assert.deepEqual(options.map(node => node.textContent), ['To do', 'Doing', 'Done']);
  assert.equal(t.document.querySelector('.lbpop').querySelectorAll('button').map(node => node.textContent).join(), 'Edit options…', 'no Clear while empty');
  options[1].click();
  assert.equal(t.table().rows[2].cells.state, 'o-doing');
  t.cell('r3', 'state').click();
  const selected = t.document.querySelector('[role="option"][aria-selected="true"]');
  assert.equal(selected.textContent, 'Doing');
  t.document.querySelector('.lbpop').querySelectorAll('button').find(node => node.textContent === 'Clear').click();
  assert.equal('state' in t.table().rows[2].cells, false);
});

test('Edit options adds an option to a status column and renames one', () => {
  const t = mount();
  t.head('state').click();
  t.menuItem('Edit options').click();
  const panel = t.document.querySelector('[role="dialog"]');
  assert.equal(panel.querySelector('.pt').textContent, 'State options');
  panel.querySelector('[data-option-add]').click();
  assert.deepEqual(t.table().columns[3].options.at(-1), { id: 'opt-1', name: 'Option 4', color: 'orange' });
  const name = panel.querySelector('[data-option-name="o-todo"]');
  name.value = 'Backlog';
  fire(name, 'change');
  assert.equal(t.table().columns[3].options[0].name, 'Backlog');
});

test('"+ New row" adds an empty row at the end and starts editing its first text cell', () => {
  const t = mount();
  t.document.querySelector('.new-row').click();
  assert.deepEqual(t.table().rows.map(row => row.id), ['r1', 'r2', 'r3', 'row-1']);
  assert.deepEqual(t.table().rows[3].cells, {});
  const input = t.cell('row-1', 'name').querySelector('input');
  assert.ok(input);
  input.value = 'Reading';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().rows[3].cells.name, 'Reading');
});

test('a full table takes no more rows', () => {
  const rows = Array.from({ length: Model.LIMITS.rows }, (_, at) => ({ id: `r${at}`, cells: {} }));
  const t = mount(page(tableBlock({ rows })));
  t.document.querySelector('.new-row').click();
  assert.equal(t.table().rows.length, Model.LIMITS.rows);
  assert.equal(t.log.commits, 0);
});

test('the row menu opens a row link, inserts above and below, and duplicates', () => {
  const t = mount();
  t.byFk('rh:r1').click();
  assert.deepEqual(t.menuItems().map(node => node.textContent), ['Open link', 'Insert row above', 'Insert row below', 'Duplicate', 'Delete row']);
  t.menuItem('Open link').click();
  assert.deepEqual(t.log.links, ['https://example.com/essay']);
  t.byFk('rh:r2').click();
  assert.equal(t.menuItem('Open link'), undefined, 'no link, no Open link');
  t.menuItem('Insert row above').click();
  fire(t.document.activeElement, 'keydown', { key: 'Escape' });
  t.byFk('rh:r2').click();
  t.menuItem('Insert row below').click();
  fire(t.document.activeElement, 'keydown', { key: 'Escape' });
  t.byFk('rh:r3').click();
  t.menuItem('Duplicate').click();
  assert.deepEqual(t.table().rows.map(row => row.id), ['r1', 'row-1', 'r2', 'row-2', 'r3', 'row-3']);
  assert.deepEqual(t.table().rows[5].cells, t.table().rows[4].cells);
});

test('Delete row removes it, and Undo puts it back in the same place with its cells', () => {
  const t = mount();
  const before = structuredClone(t.table().rows[1]);
  t.byFk('rh:r2').click();
  t.menuItem('Delete row').click();
  assert.deepEqual(t.table().rows.map(row => row.id), ['r1', 'r3']);
  assert.equal(t.document.activeElement, t.cell('r3', 'name'), 'focus goes to the next row');
  const [{ message, action }] = t.log.toasts;
  assert.equal(message, 'Row deleted');
  assert.equal(action.label, 'Undo');
  action.run();
  assert.deepEqual(t.table().rows.map(row => row.id), ['r1', 'r2', 'r3']);
  assert.deepEqual(t.table().rows[1], before);
});

test('Delete column removes it, and Undo puts it back with its values', () => {
  const t = mount();
  t.head('who').click();
  t.menuItem('Delete column').click();
  assert.deepEqual(t.table().columns.map(column => column.id), ['name', 'est', 'state', 'url', 'due', 'secret']);
  const { message, action } = t.log.toasts[0];
  assert.equal(message, 'Deleted column Who');
  action.run();
  assert.deepEqual(t.table().columns.map(column => column.id), ['name', 'who', 'est', 'state', 'url', 'due', 'secret']);
  assert.deepEqual(t.table().rows.map(row => row.cells.who), ['Ana', 'Ben', undefined]);
});

test('Hide column takes it out of the grid; the last visible column cannot be hidden or deleted', () => {
  const t = mount();
  t.head('url').click();
  t.menuItem('Hide column').click();
  assert.equal(t.head('url'), null);
  assert.equal(t.table().columns[4].hidden, true);
  const single = mount(page(tableBlock({ columns: [{ id: 'name', name: 'Name', type: 'text' }] })));
  single.head('name').click();
  assert.equal(single.menuItem('Hide column').getAttribute('aria-disabled'), 'true');
  assert.equal(single.menuItem('Delete column').getAttribute('aria-disabled'), 'true');
});

test('Rename column turns the header into an input and saves the new name', () => {
  const t = mount();
  t.head('who').click();
  t.menuItem('Rename column').click();
  const input = t.head('who').querySelector('input');
  assert.equal(input.value, 'Who');
  input.value = 'Owner';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().columns[1].name, 'Owner');
  assert.equal(t.head('who').querySelector('.tn').textContent, 'Owner');
});

test('Change type turns a column into another type', () => {
  const t = mount();
  t.head('who').click();
  t.menuItem('Change type').click();
  assert.equal(t.menuItem('Person').getAttribute('aria-checked'), 'true');
  t.menuItem('Text').click();
  assert.equal(t.table().columns[1].type, 'text');
});

test('"+ Column" adds a column with the next free name and opens its name', () => {
  const t = mount(page(tableBlock({ columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'c', name: 'Column', type: 'text' }] })));
  t.byFk('ac:t').click();
  assert.deepEqual(t.table().columns.at(-1), { id: 'col-1', name: 'Column 2', type: 'text' });
  assert.ok(t.head('col-1').querySelector('input'), 'the new name is being edited');
});

test('"+ View" adds a view, switches to it and opens its name', () => {
  const t = mount();
  t.byFk('av:t').click();
  assert.equal(t.table().view, 'view-1');
  assert.equal(t.table().views.at(-1).name, 'View 4');
  const input = t.byFk('v:view-1').querySelector('input');
  input.value = 'Mine';
  fire(input, 'keydown', { key: 'Enter' });
  assert.equal(t.table().views.at(-1).name, 'Mine');
});

test('Arrow keys move between cells; Alt+ArrowDown moves the row down', () => {
  const t = mount();
  const td = t.cell('r1', 'name');
  td.focus();
  fire(td, 'keydown', { key: 'ArrowRight' });
  assert.equal(t.document.activeElement, t.cell('r1', 'who'));
  fire(t.cell('r1', 'who'), 'keydown', { key: 'ArrowDown' });
  assert.equal(t.document.activeElement, t.cell('r2', 'who'));
  fire(t.cell('r1', 'who'), 'keydown', { key: 'ArrowUp' });
  assert.equal(t.document.activeElement, t.head('who'), 'up from the first row reaches the header');
  fire(t.cell('r3', 'who'), 'keydown', { key: 'ArrowDown' });
  assert.equal(t.document.activeElement, t.document.querySelector('.new-row'), 'down from the last row reaches "+ New row"');
  fire(t.cell('r1', 'name'), 'keydown', { key: 'ArrowDown', altKey: true });
  assert.deepEqual(t.table().rows.map(row => row.id), ['r2', 'r1', 'r3']);
  assert.equal(t.document.activeElement, t.cell('r1', 'name'));
});

test('a table built from malformed stored data still draws', () => {
  const doc = page({
    id: 't', kind: 'table', title: 42,
    columns: [null, { id: 'a', name: '', type: 'text' }, { id: 'b', name: 'B', type: 'nonsense' }, { id: 's', name: 'S', type: 'status', options: 'none' }],
    rows: ['junk', { cells: {} }, { id: 'x', cells: { b: { not: 'text' }, s: 'o-missing' } }, { id: 'x', cells: { b: 'duplicate' } }],
    views: 'nope', view: 'missing'
  });
  const t = mount(doc);
  assert.deepEqual(t.document.querySelectorAll('thead th[data-col-id]').map(th => th.dataset.colId), ['b', 's']);
  assert.equal(t.head('b').dataset.type, 'text', 'an unknown column type reads as text');
  assert.deepEqual(t.shownRows(), ['x']);
  assert.equal(t.cell('x', 's').querySelector('.st'), null, 'a status that is not an option draws empty');
  assert.equal(t.document.querySelectorAll('[role="tab"]').length, 1, 'a view is supplied');
});

test('a table whose chosen view is gone draws the first view', () => {
  installDom();
  const block = page(tableBlock()).blocks[0];
  const section = renderTable({ ...block, view: 'gone', views: [{ id: 'v1', name: 'All', sort: { column: 'est', dir: 'asc' } }] }, { doc: () => ({ blocks: [] }), now: () => new Date(2026, 11, 16) });
  assert.deepEqual(section.querySelectorAll('tbody tr[data-row-id]').map(tr => tr.dataset.rowId), ['r3', 'r1', 'r2']);
});

test('controls do nothing once the table has left the page', () => {
  const t = mount();
  const newRow = t.document.querySelector('.new-row');
  const head = t.head('who');
  const td = t.cell('r1', 'who');
  t.doc = Model.removeBlock(t.doc, 't');
  newRow.click();
  head.click();
  td.click();
  fire(td, 'keydown', { key: 'Delete' });
  t.byFk('av:t').click();
  t.byFk('ac:t').click();
  startEdit(t.ctx, 't', 'r1', 'who', td);
  assert.equal(t.log.commits, 0);
  assert.equal(t.document.querySelectorAll('[role="menu"]').length, 0);
  assert.equal(td.querySelector('input'), null);
});
