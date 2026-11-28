// BLD-19: the pure project model shared by the service worker, the on-page sidebar,
// the Welcome back page and the settings page.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../extension/projects/projects-model.js';

const NTP = 'chrome-extension://abc/newtab.html';
let n = 0;
const ids = () => `p_t${++n}`;

function model(...specs) {
  let m = M.emptyModel();
  for (const s of specs) m = M.create(m, s, { id: ids(), now: 1 }).model;
  return m;
}

test('savableUrl keeps real pages and drops Chrome pages, scripts and the new tab page', () => {
  assert.equal(M.savableUrl('https://a.com/x'), true);
  assert.equal(M.savableUrl('http://a.com'), true);
  assert.equal(M.savableUrl('chrome-extension://abc/pages/page.html?id=1'), true);
  for (const bad of ['chrome://settings', 'about:blank', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/hosts', 'view-source:https://a.com', '', null, 'x'.repeat(5000)]) {
    assert.equal(M.savableUrl(bad), false, String(bad).slice(0, 30));
  }
  assert.equal(M.savableUrl(`${NTP}?x=1`, { newTabPage: NTP }), false);
});

test('cleanTab falls back to pendingUrl and the url for a title, keeps pinned', () => {
  assert.deepEqual(M.cleanTab({ pendingUrl: 'https://a.com', title: '' }), { url: 'https://a.com', title: 'https://a.com' });
  assert.deepEqual(M.cleanTab({ url: 'https://a.com', title: ' A\n b ', pinned: true }), { url: 'https://a.com', title: 'A b', pinned: true });
  assert.equal(M.cleanTab({ url: 'chrome://newtab' }), null);
});

test('normalize repairs a damaged store: bad ids, bad colors, duplicate order, missing order', () => {
  const m = M.normalize({
    order: ['p_a', 'p_a', 'p_missing', 'nope'],
    projects: {
      p_a: { title: 'A', color: 'magenta', tabs: [{ url: 'https://a.com', title: 'a' }, { url: 'chrome://x' }], restore: 'sometimes' },
      p_b: { title: 'B', color: 'blue', tabs: 'junk', pageIds: ['ok-1', '../bad', 'ok-1'] },
      'bad id': { title: 'C' },
    },
  });
  assert.deepEqual(m.order, ['p_a', 'p_b']);
  assert.equal(m.projects.p_a.color, 'grey');
  assert.equal(m.projects.p_a.restore, 'follow');
  assert.equal(m.projects.p_a.tabs.length, 1);
  assert.deepEqual(m.projects.p_b.tabs, []);
  assert.deepEqual(m.projects.p_b.pageIds, ['ok-1']);
  assert.deepEqual(M.normalize(null), M.emptyModel());
  assert.deepEqual(M.normalize({ projects: [] }), M.emptyModel());
});

test('create, update, move and remove keep order and never mutate the input', () => {
  const m0 = model({ title: 'One' }, { title: 'Two' }, { title: 'Three' });
  const frozen = JSON.stringify(m0);
  const [a, b, c] = m0.order;
  const moved = M.move(m0, c, 0);
  assert.deepEqual(moved.order, [c, a, b]);
  assert.deepEqual(M.move(m0, a, 99).order, [b, c, a]);
  assert.deepEqual(M.move(m0, b, -5).order, [b, a, c]);
  const renamed = M.update(m0, a, { title: '  New   name ', createdAt: 999 }, { now: 5 });
  assert.equal(renamed.projects[a].title, 'New name');
  assert.equal(renamed.projects[a].createdAt, 1);
  assert.equal(renamed.projects[a].updatedAt, 5);
  assert.deepEqual(M.remove(m0, b).order, [a, c]);
  assert.equal(M.remove(m0, 'p_zz'), m0);
  assert.equal(JSON.stringify(m0), frozen);
  assert.throws(() => M.update(m0, 'p_zz', {}), M.ProjectsError);
  assert.throws(() => M.move(m0, 'p_zz', 0), M.ProjectsError);
});

test('create refuses past MAX_PROJECTS', () => {
  let m = M.emptyModel();
  for (let i = 0; i < M.MAX_PROJECTS; i++) m = M.create(m, { title: `P${i}` }, { id: `p_x${i}` }).model;
  assert.throws(() => M.create(m, { title: 'one more' }, { id: 'p_over' }), M.ProjectsError);
});

test('setRestore only takes follow, always or never', () => {
  const m = model({ title: 'A' });
  const id = m.order[0];
  assert.equal(M.setRestore(m, id, 'always').projects[id].restore, 'always');
  assert.throws(() => M.setRestore(m, id, 'maybe'), M.ProjectsError);
});

test('pages attach once and detach from every project', () => {
  let m = model({ title: 'A' }, { title: 'B' });
  const [a, b] = m.order;
  m = M.addPage(m, a, 'pg1');
  assert.equal(M.addPage(m, a, 'pg1'), m);
  m = M.addPage(m, b, 'pg1');
  m = M.removePage(m, 'pg1');
  assert.deepEqual([m.projects[a].pageIds, m.projects[b].pageIds], [[], []]);
});

test('matchGroup prefers the bound project, then an unheld project with the same name and color', () => {
  const m = model({ title: 'Trip', color: 'blue' }, { title: 'trip ', color: 'green' }, { title: 'Work' });
  const [blue, green, work] = m.order;
  assert.equal(M.matchGroup(m, { id: 7, title: 'x' }, { 7: work }), work);
  assert.equal(M.matchGroup(m, { id: 8, title: 'TRIP', color: 'green' }, {}), green);
  assert.equal(M.matchGroup(m, { id: 8, title: 'Trip', color: 'red' }, {}), blue);
  assert.equal(M.matchGroup(m, { id: 9, title: 'Trip', color: 'blue' }, { 3: blue }), green);
  assert.equal(M.matchGroup(m, { id: 9, title: '' }, {}), null);
});

test('syncLive creates projects for new groups, follows renames and keeps saved tabs when a group holds only new tabs', () => {
  let made = 0;
  const opts = { now: 10, makeId: () => `p_new${++made}`, newTabPage: NTP };
  const tabs = [
    { id: 1, windowId: 1, index: 1, groupId: 100, url: 'https://b.com', title: 'B' },
    { id: 2, windowId: 1, index: 0, groupId: 100, url: 'https://a.com', title: 'A' },
    { id: 3, windowId: 1, index: 2, groupId: -1, url: 'https://loose.com', title: 'L' },
    { id: 4, windowId: 1, index: 3, groupId: 200, url: NTP, title: 'New Tab' },
  ];
  const groups = [{ id: 100, title: 'Research', color: 'blue' }, { id: 200, title: '', color: 'red' }];
  const first = M.syncLive(M.emptyModel(), { groups, tabs, live: {} }, opts);
  assert.deepEqual(first.live, { 100: 'p_new1', 200: 'p_new2' });
  assert.deepEqual(first.model.projects.p_new1.tabs.map(t => t.url), ['https://a.com', 'https://b.com']);
  assert.equal(first.model.projects.p_new2.title, '');
  assert.equal(M.displayTitle(first.model.projects.p_new2), M.UNTITLED);

  // Rename and recolor in Chrome, and the group's tabs become one new tab page.
  const second = M.syncLive(first.model, {
    groups: [{ id: 100, title: 'Thesis', color: 'green' }],
    tabs: [{ id: 9, windowId: 1, index: 0, groupId: 100, url: NTP }],
    live: first.live,
  }, opts);
  assert.equal(second.model.projects.p_new1.title, 'Thesis');
  assert.equal(second.model.projects.p_new1.color, 'green');
  assert.equal(second.model.projects.p_new1.tabs.length, 2, 'saved tabs kept');
  assert.deepEqual(second.live, { 100: 'p_new1' }, 'closed group 200 leaves the live map');
  assert.ok(second.model.projects.p_new2, 'closing a group keeps its project');
});

test('syncLive rebinds a group Chrome restored under a new id to its saved project', () => {
  const m = model({ title: 'Trip to Lisbon', color: 'purple', tabs: [{ url: 'https://tap.pt' }] });
  const id = m.order[0];
  const out = M.syncLive(m, {
    groups: [{ id: 555, title: 'Trip to Lisbon', color: 'purple' }],
    tabs: [{ id: 1, windowId: 2, index: 0, groupId: 555, url: 'https://tap.pt', title: 'TAP' }],
    live: {},
  }, { makeId: () => 'p_should_not_be_used' });
  assert.deepEqual(out.live, { 555: id });
  assert.equal(out.model.order.length, 1);
});

test('matchGroup takes an unnamed group back by its tabs, and a tab-match breaks a name tie', () => {
  const m = model(
    { title: '', color: 'grey', tabs: [{ url: 'https://a.com' }, { url: 'https://b.com' }] },
    { title: '', color: 'grey', tabs: [{ url: 'https://z.com' }] },
    { title: 'Read', color: 'blue', tabs: [{ url: 'https://one.com' }] },
    { title: 'Read', color: 'blue', tabs: [{ url: 'https://two.com' }] },
  );
  const [ab, z, read1, read2] = m.order;
  assert.equal(M.matchGroup(m, { id: 9, title: '' }, {}, [{ url: 'https://a.com' }, { url: 'https://b.com' }]), ab);
  assert.equal(M.matchGroup(m, { id: 9, title: '' }, {}, [{ url: 'https://z.com' }]), z);
  assert.equal(M.matchGroup(m, { id: 9, title: '' }, { 4: ab }, [{ url: 'https://a.com' }, { url: 'https://b.com' }]), null, 'a held project is never taken');
  assert.equal(M.matchGroup(m, { id: 9, title: '' }, {}, [{ url: 'https://new.com' }]), null, 'too little in common makes a new project');
  assert.equal(M.matchGroup(m, { id: 9, title: 'read', color: 'blue' }, {}, [{ url: 'https://two.com' }]), read2);
  assert.equal(M.matchGroup(m, { id: 9, title: 'read', color: 'blue' }, {}, []), read1);
});

test('syncLive keeps an unnamed group as one project across a restart (live map cleared, new group id)', () => {
  let n = 0;
  const makeId = () => `p_x${++n}`;
  const tabs = gid => [
    { id: 1, windowId: 1, index: 0, groupId: gid, url: 'https://a.com', title: 'A' },
    { id: 2, windowId: 1, index: 1, groupId: gid, url: 'https://b.com', title: 'B' },
  ];
  let out = M.syncLive(M.emptyModel(), { groups: [{ id: 10, title: '', color: 'grey' }], tabs: tabs(10), live: {} }, { makeId });
  out = M.syncLive(out.model, { groups: [{ id: 77, title: '', color: 'grey' }], tabs: tabs(77), live: {} }, { makeId });
  assert.equal(out.model.order.length, 1);
  assert.deepEqual(out.live, { 77: 'p_x1' });
  assert.deepEqual(M.restorePlan(out.model, { mode: 'ask' }, Object.values(out.live)).offer, []);
});

test('syncLive gives two same-named groups two projects', () => {
  const out = M.syncLive(M.emptyModel(), {
    groups: [{ id: 1, title: 'Read', color: 'blue' }, { id: 2, title: 'Read', color: 'blue' }],
    tabs: [],
    live: {},
  }, { makeId: (() => { let i = 0; return () => `p_r${++i}`; })() });
  assert.deepEqual(out.live, { 1: 'p_r1', 2: 'p_r2' });
});

test('restorePlan: ask offers, all brings back, none brings nothing; per-project choice beats the rule', () => {
  let m = model(
    { title: 'Follow', tabs: [{ url: 'https://1.com' }] },
    { title: 'Always', tabs: [{ url: 'https://2.com' }], restore: 'always' },
    { title: 'Never', tabs: [{ url: 'https://3.com' }], restore: 'never' },
    { title: 'Empty' },
    { title: 'Open', tabs: [{ url: 'https://5.com' }] },
  );
  const [follow, always, , , open] = m.order;
  assert.deepEqual(M.restorePlan(m, { mode: 'ask' }, [open]), { auto: [always], offer: [follow], showPage: true });
  assert.deepEqual(M.restorePlan(m, { mode: 'all' }, [open]), { auto: [follow, always], offer: [], showPage: false });
  assert.deepEqual(M.restorePlan(m, { mode: 'all', summaryAfterAll: true }, [open]), { auto: [follow, always], offer: [], showPage: true });
  assert.deepEqual(M.restorePlan(m, { mode: 'none' }, [open]), { auto: [always], offer: [], showPage: false });
  assert.deepEqual(M.restorePlan(m, { mode: 'bogus' }, [open]).offer, [follow], 'unknown mode falls back to ask');
  m = M.setRestore(m, always, 'follow');
  assert.deepEqual(M.restorePlan(m, { mode: 'ask' }, [follow, open]), { auto: [], offer: [always], showPage: true });
  assert.deepEqual(M.restorePlan(m, { mode: 'ask' }, m.order), { auto: [], offer: [], showPage: false });
});

test('sidebar settings clamp width and compute the space taken from the page', () => {
  assert.deepEqual(M.normalizeSidebar(undefined), { shown: true, folded: true, width: M.SIDEBAR_DEFAULT, note: null, noteWidth: M.NOTE_DEFAULT, bare: false });
  assert.equal(M.normalizeSidebar({ width: 10 }).width, M.SIDEBAR_MIN);
  assert.equal(M.normalizeSidebar({ width: 9999 }).width, M.SIDEBAR_MAX);
  assert.equal(M.normalizeSidebar({ width: 333.6 }).width, 334);
  assert.equal(M.sidebarSpace({ shown: false, width: 300 }), 0);
  assert.equal(M.sidebarSpace({ folded: true, width: 300 }), M.STRIP_WIDTH);
  assert.equal(M.sidebarSpace({ width: 320 }), M.STRIP_WIDTH, 'the strip by default');
  assert.equal(M.sidebarSpace({ folded: false, width: 320 }), 320, 'pinned open');
});

// The open note sits beside the rail (left of the site), so the site gives up both widths and
// Chrome's own side panel on the right stays free.
test('an open note keeps a page id and a clamped width, and the site gives up its width too', () => {
  assert.equal(M.normalizeSidebar({ note: 'page-ab12' }).note, 'page-ab12');
  assert.equal(M.normalizeSidebar({ note: '../x' }).note, null, 'only a page id');
  assert.equal(M.normalizeSidebar({ note: 'page-ab12', noteWidth: 10 }).noteWidth, M.NOTE_MIN);
  assert.equal(M.normalizeSidebar({ note: 'page-ab12', noteWidth: 9999 }).noteWidth, M.NOTE_MAX);
  assert.equal(M.sidebarSpace({ folded: false, width: 300, note: 'page-ab12', noteWidth: 400 }), 700);
  assert.equal(M.sidebarSpace({ folded: true, note: 'page-ab12', noteWidth: 400 }), M.STRIP_WIDTH + 400);
  assert.equal(M.sidebarSpace({ folded: true, note: 'page-ab12', noteWidth: 400, bare: true }), 400, 'Just the note: no strip');
  assert.equal(M.sidebarSpace({ folded: true, note: null, bare: true }), M.STRIP_WIDTH, 'no note: the strip is back');
  assert.equal(M.sidebarSpace({ shown: false, note: 'page-ab12', noteWidth: 400 }), 0);
});

test('makeId has the shape normalize accepts', () => {
  for (let i = 0; i < 20; i++) {
    const id = M.makeId();
    assert.match(id, /^p_[0-9a-f]{16}$/);
    assert.ok(M.normalize({ projects: { [id]: { title: 'x' } } }).projects[id]);
  }
});

test('tab changes keep earlier points: one per 20 minutes, newest first, at most 3, Pages untouched', () => {
  let m = model({ title: 'Flat', tabs: [{ url: 'https://a.com' }] });
  const id = m.order[0];
  const GAP = M.HISTORY_GAP_MS;
  m = M.update(m, id, { tabs: [{ url: 'https://a.com' }, { url: 'https://b.com' }] }, { now: 10 * GAP });
  assert.deepEqual(m.projects[id].history.map(h => [h.at, h.tabs.map(t => t.url)]), [[10 * GAP, ['https://a.com']]]);
  // A second change inside the gap keeps the older point instead of adding one.
  m = M.update(m, id, { tabs: [{ url: 'https://c.com' }] }, { now: 10 * GAP + 1000 });
  assert.equal(m.projects[id].history.length, 1);
  // A rename never adds a point, and a patch cannot write history directly.
  m = M.update(m, id, { title: 'Flat hunt', history: [{ at: 5, tabs: [{ url: 'https://x.com' }] }] }, { now: 12 * GAP });
  assert.equal(m.projects[id].history.length, 1);
  for (const [k, url] of [[12, 'd'], [14, 'e'], [16, 'f']]) m = M.update(m, id, { tabs: [{ url: `https://${url}.com` }] }, { now: k * GAP });
  const h = m.projects[id].history;
  assert.equal(h.length, M.MAX_HISTORY);
  assert.deepEqual(h.map(x => x.at), [16 * GAP, 14 * GAP, 12 * GAP], 'newest first, oldest dropped');
  assert.deepEqual(h[0].tabs.map(t => t.url), ['https://e.com']);
  // Saved and loaded again, history survives cleaning, and junk entries are dropped.
  const raw = { ...m, projects: { ...m.projects, [id]: { ...m.projects[id], history: [...h, { at: -1, tabs: [{ url: 'https://z.com' }] }, { at: 99, tabs: [] }, { at: 16 * GAP, tabs: [{ url: 'https://dup.com' }] }] } } };
  assert.deepEqual(M.normalize(raw).projects[id].history.map(x => x.at), [16 * GAP, 14 * GAP, 12 * GAP]);
});

test('rewind brings back an earlier point, keeps Pages, and can be undone the same way', () => {
  let m = model({ title: 'Trip', tabs: [{ url: 'https://a.com', title: 'A' }] });
  const id = m.order[0];
  m = M.update(m, id, { tabs: [{ url: 'https://b.com', title: 'B' }], pageIds: ['pg1'] }, { now: 5000000 });
  const at = m.projects[id].history[0].at;
  m = M.rewind(m, id, at, { now: 6000000 });
  const p = m.projects[id];
  assert.deepEqual(p.tabs.map(t => t.url), ['https://a.com']);
  assert.deepEqual(p.pageIds, ['pg1'], 'a Page made after that point stays');
  assert.deepEqual(p.history.map(h => [h.at, h.tabs.map(t => t.url)]), [[6000000, ['https://b.com']]], 'the tabs it had become a point');
  m = M.rewind(m, id, 6000000, { now: 7000000 });
  assert.deepEqual(m.projects[id].tabs.map(t => t.url), ['https://b.com'], 'undo');
  assert.throws(() => M.rewind(m, id, 123, { now: 8000000 }), /earlier point is gone/);
  assert.throws(() => M.rewind(m, 'p_none', 123), /project is gone/);
});
