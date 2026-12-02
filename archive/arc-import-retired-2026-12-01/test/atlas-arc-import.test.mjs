import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArcSidebar } from '../extension/sessions/arc-sidebar.js';
import { COLORS, MAX_TABS, MAX_TITLE, ProjectsError } from '../extension/projects/projects-model.js';

const space = (id, title, key = 'newContainerIDs') => ({
  id, title, [key]: [{ pinned: {} }, `${id}-p`, { unpinned: {} }, `${id}-u`],
});
const tab = (id, parentID, savedURL = `https://example.com/${id}`, title = id) => ({
  id, parentID, title, data: { tab: { savedURL, savedTitle: `Saved ${id}` } },
});
const folder = (id, parentID, title, childrenIds) => ({ id, parentID, title, childrenIds, data: {} });
const alternating = values => values.flatMap(value => [value.id, value]);
const fixture = (spaces, items) => ({ sidebar: { containers: [
  { global: {} }, { spaces: alternating(spaces), items: alternating(items) },
] } });
const urls = tabs => tabs.map(tab => tab.url);
const invalid = "That file isn't an Arc sidebar file.";

test('two spaces import pinned and Today tabs, skipping global and alternating string ids', () => {
  const input = fixture([space('a', 'Work'), space('b', 'Home')], [
    tab('a1', 'a-p'), tab('a2', 'a-u'), tab('b1', 'b-p'), tab('b2', 'b-u'),
  ]);
  const result = parseArcSidebar(input);
  assert.deepEqual(result, { spaces: [
    { id: 'a', title: 'Work', color: 'blue', pinned: [{ url: 'https://example.com/a1', title: 'a1' }], unpinned: [{ url: 'https://example.com/a2', title: 'a2' }], tabCount: 2 },
    { id: 'b', title: 'Home', color: 'green', pinned: [{ url: 'https://example.com/b1', title: 'b1' }], unpinned: [{ url: 'https://example.com/b2', title: 'b2' }], tabCount: 2 },
  ], skipped: 0 });
  assert.deepEqual(parseArcSidebar(JSON.stringify(input)), result);
});

test('nested folders flatten depth-first using childrenIds and retain top-level folder name', () => {
  const result = parseArcSidebar(fixture([space('a', 'Work')], [
    folder('a-p', null, '', ['loose', 'outer']),
    folder('outer', 'a-p', '  Top\nfolder ', ['second', 'inner', 'first']),
    tab('first', 'outer'), tab('deep', 'inner'), tab('second', 'outer'),
    folder('inner', 'outer', 'Inner', ['deep']), tab('loose', 'a-p'),
  ]));
  assert.deepEqual(result.spaces[0].pinned, [
    { url: 'https://example.com/loose', title: 'loose' },
    { url: 'https://example.com/second', title: 'second', folder: 'Top folder' },
    { url: 'https://example.com/deep', title: 'deep', folder: 'Top folder' },
    { url: 'https://example.com/first', title: 'first', folder: 'Top folder' },
  ]);
});

test('without childrenIds uses item order and parent chains, including folders declared later', () => {
  const result = parseArcSidebar(fixture([space('a', 'Work')], [
    tab('second', 'f'), tab('first', 'f'), folder('f', 'a-p', 'Folder'), tab('today', 'a-u'),
  ]));
  assert.deepEqual(urls(result.spaces[0].pinned), ['https://example.com/second', 'https://example.com/first']);
});

test('untitled spaces use a separate sequential counter and empty spaces are dropped', () => {
  const result = parseArcSidebar(fixture([
    space('a'), space('named', 'Named'), space('b', ' \n '), space('empty', 'Empty'),
  ], [tab('a1', 'a-p'), tab('n1', 'named-p'), tab('b1', 'b-u')]));
  assert.deepEqual(result.spaces.map(s => s.title), ['Space 1', 'Named', 'Space 2']);
  assert.deepEqual(parseArcSidebar(fixture([space('a')], [])).spaces, []);
});

test('unsafe and missing URLs are dropped and counted', () => {
  const result = parseArcSidebar(fixture([space('a', 'Work')], [
    ...['javascript:alert(1)', 'chrome://settings', 'file:///tmp/local', null].map((url, i) => tab(`bad${i}`, 'a-p', url)),
    tab('safe', 'a-u'),
  ]));
  assert.equal(result.skipped, 4);
  assert.equal(result.spaces[0].tabCount, 1);
  assert.equal(result.spaces[0].pinned.length, 0);
});

test('duplicate URLs keep first pinned tab within a space, but may appear in another space', () => {
  const result = parseArcSidebar(fixture([space('a', 'A'), space('b', 'B')], [
    tab('today', 'a-u', 'https://same.test/', 'Today'),
    tab('first', 'a-p', 'https://same.test/', 'First'),
    tab('second', 'a-p', 'https://same.test/', 'Second'),
    tab('other', 'b-p', 'https://same.test/', 'Other'),
  ]));
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.spaces[0].pinned, [{ url: 'https://same.test/', title: 'First' }]);
  assert.deepEqual(result.spaces[0].unpinned, []);
  assert.equal(result.spaces[1].tabCount, 1);
});

test('containerIDs alias is accepted', () => {
  const result = parseArcSidebar(fixture([space('a', 'Alias', 'containerIDs')], [tab('one', 'a-p'), tab('two', 'a-u')]));
  assert.equal(result.spaces[0].tabCount, 2);
});

test('cycles and repeated childrenIds do not repeat tabs or follow children with different parents', () => {
  const result = parseArcSidebar(fixture([space('a', 'Cycle')], [
    folder('a-p', null, '', ['f']), folder('f', 'a-p', 'F', ['f', 'a-p', 'one', 'one', 'orphan']),
    tab('one', 'f'), tab('orphan', 'missing'),
    folder('loop1', 'loop2', 'Loop 1', ['loop2']), folder('loop2', 'loop1', 'Loop 2', ['loop1']),
    tab('lost', 'loop1'),
  ]));
  assert.equal(result.spaces[0].tabCount, 1);
  assert.equal(result.skipped, 0);
});

test('depth beyond 32 is bounded, while a tab at depth 32 survives', () => {
  const items = [];
  for (let i = 1; i <= 33; i++) items.push(folder(`f${i}`, i === 1 ? 'a-p' : `f${i - 1}`, `Folder ${i}`));
  items.push(tab('at32', 'f31'), tab('tooDeep', 'f33'), tab('root', 'a-p'));
  const result = parseArcSidebar(fixture([space('a', 'Deep')], items));
  assert.deepEqual(urls(result.spaces[0].pinned), ['https://example.com/at32', 'https://example.com/root']);
});

test('MAX_TABS is shared by pinned and unpinned, with pinned first and overflow counted', () => {
  const result = parseArcSidebar(fixture([space('a', 'Cap')], [
    ...Array.from({ length: 5 }, (_, i) => tab(`u${i}`, 'a-u')),
    ...Array.from({ length: MAX_TABS - 2 }, (_, i) => tab(`p${i}`, 'a-p')),
  ]));
  assert.equal(result.spaces[0].pinned.length, MAX_TABS - 2);
  assert.deepEqual(urls(result.spaces[0].unpinned), ['https://example.com/u0', 'https://example.com/u1']);
  assert.equal(result.spaces[0].tabCount, MAX_TABS);
  assert.equal(result.skipped, 3);
});

test('titles are cleaned and bounded, with savedTitle and URL fallbacks', () => {
  const result = parseArcSidebar(fixture([space('a', ` \n${'S'.repeat(MAX_TITLE + 10)}`)], [
    tab('long', 'a-p', 'https://long.test/', ` \n${'T'.repeat(220)}`),
    tab('saved', 'a-p', 'https://saved.test/', null),
    { id: 'url', parentID: 'a-u', data: { tab: { savedURL: 'https://fallback.test/' } } },
  ]));
  assert.equal(result.spaces[0].title, 'S'.repeat(MAX_TITLE));
  assert.equal(result.spaces[0].pinned[0].title, 'T'.repeat(200));
  assert.equal(result.spaces[0].pinned[1].title, 'Saved saved');
  assert.equal(result.spaces[0].unpinned[0].title, 'https://fallback.test/');
});

test('colors round-robin in Arc import order using Atlas colors', () => {
  const spaces = Array.from({ length: 11 }, (_, i) => space(`s${i}`, `S${i}`));
  const result = parseArcSidebar(fixture(spaces, spaces.map(s => tab(`${s.id}-tab`, `${s.id}-p`))));
  assert.deepEqual(result.spaces.map(s => s.color), ['blue', 'green', 'orange', 'purple', 'red', 'cyan', 'pink', 'yellow', 'grey', 'blue', 'green']);
  assert.ok(result.spaces.every(s => COLORS.includes(s.color)));
});

test('finds first container with both arrays, ignoring malformed and later containers', () => {
  const input = fixture([space('a', 'First')], [tab('one', 'a-p')]);
  input.sidebar.containers.unshift(null, { spaces: [] }, { items: [] });
  input.sidebar.containers.push(...fixture([space('b', 'Later')], [tab('two', 'b-p')]).sidebar.containers);
  assert.deepEqual(parseArcSidebar(input).spaces.map(s => s.id), ['a']);
});

test('does not mutate parsed input and is deterministic', () => {
  const input = fixture([space('a', 'Pure')], [tab('one', 'a-p')]);
  const before = structuredClone(input);
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } };
  freeze(input);
  assert.deepEqual(parseArcSidebar(input), parseArcSidebar(input));
  assert.deepEqual(input, before);
});

test('invalid JSON throws ProjectsError with exact message', () => {
  assert.throws(() => parseArcSidebar('{no'), error => error instanceof ProjectsError && error.message === invalid);
});

test('non-Arc values throw ProjectsError with exact message', () => {
  for (const input of [null, [], {}, 'null', '{"sidebar":{"containers":[{"global":{}}]}}', { sidebar: { containers: [{ spaces: [], items: {} }] } }]) {
    assert.throws(() => parseArcSidebar(input), error => error instanceof ProjectsError && error.message === invalid);
  }
});

test('text over 25 MB throws ProjectsError before JSON parsing', () => {
  assert.throws(() => parseArcSidebar(' '.repeat(25 * 1024 * 1024 + 1)), error =>
    error instanceof ProjectsError && error.message === 'That file is too big to be an Arc sidebar file.');
});

test('25 MB limit measures UTF-8 bytes', () => {
  assert.throws(() => parseArcSidebar('é'.repeat(13 * 1024 * 1024)), error =>
    error instanceof ProjectsError && error.message === 'That file is too big to be an Arc sidebar file.');
});

test('blank tab titles still produce a cleaned URL fallback bounded to 200 characters', () => {
  const url = 'https://example.com/' + 'x'.repeat(250);
  const result = parseArcSidebar(fixture([space('a', 'Work')], [tab('one', 'a-p', url, ' \n ')]));
  assert.equal(result.spaces[0].pinned[0].title, url.slice(0, 200));
});
