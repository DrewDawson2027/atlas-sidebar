// "From your notes" (BLD-67): the sidebar on a site asks the background for the lines that
// link to or name it. Runs in Node against an in-memory chrome.storage; no browser window.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Background from '../extension/pages/pages-background.js';

const OWN_ID = 'oecbidblpdbkelkkdkkfmpddmgfjeejo';
const SIDEBAR = `chrome-extension://${OWN_ID}/onpage/sidebar.html`;

function fakeChrome() {
  const data = {};
  const storage = {
    async get(keys) {
      const list = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
      return Object.fromEntries(list.filter(key => key in data).map(key => [key, structuredClone(data[key])]));
    },
    async set(values) { for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value); },
    async remove(keys) { for (const key of [].concat(keys)) delete data[key]; }
  };
  const listeners = [];
  const api = {
    storage: { local: storage },
    runtime: {
      id: OWN_ID,
      getURL: path => `chrome-extension://${OWN_ID}/${path}`,
      onMessage: { addListener: fn => listeners.push(fn) },
      onMessageExternal: { addListener() {} }
    }
  };
  return { api, data, listeners };
}

// Every listener sees the message, as in Chrome; the first that answers wins.
const send = (listeners, message, sender) => new Promise(resolve => {
  let waiting = false;
  for (const listener of listeners) if (listener(message, sender, resolve) === true) waiting = true;
  if (!waiting) resolve({ unhandled: true });
});

const { api, data, listeners } = fakeChrome();
data['atlas.page.th'] = { id: 'th', schema: 2, rev: 1, title: 'Thesis Hub', emoji: '📚', updatedAt: 2,
  blocks: [{ id: 'a', kind: 'para', runs: [{ text: 'Levine on zoning, ' }, { text: 'paper', href: 'https://www.jstor.org/stable/1' }] }] };
Background.initPagesBackground(api);

test('the sidebar on a site gets the lines about that site', async () => {
  const answer = await send(listeners, { type: 'atlas.pages.recall' }, { id: OWN_ID, url: SIDEBAR, tab: { id: 4, url: 'https://www.jstor.org/stable/1?x=1' } });
  assert.equal(answer.ok, true);
  assert.equal(answer.host, 'www.jstor.org');
  assert.deepEqual(answer.notes.map(note => [note.pageId, note.blockId, note.text]), [['th', 'a', 'Levine on zoning, paper']]);
});

// Hands-on test, 2026-11-27: a quick note written on Wikipedia's Lisbon article came back as "You wrote
// about this site" on the Porto article. A link to one page of a site is about that page only.
test('a link to one page comes back on that page, not on every page of the site', async () => {
  const other = await send(listeners, { type: 'atlas.pages.recall' }, { id: OWN_ID, url: SIDEBAR, tab: { id: 4, url: 'https://www.jstor.org/stable/99' } });
  assert.deepEqual(other.notes, []);
});

test('a site no note mentions, or a non-web tab, gets nothing', async () => {
  const other = await send(listeners, { type: 'atlas.pages.recall' }, { id: OWN_ID, url: SIDEBAR, tab: { url: 'https://example.com/' } });
  assert.deepEqual(other.notes, []);
  const local = await send(listeners, { type: 'atlas.pages.recall' }, { id: OWN_ID, url: SIDEBAR, tab: { url: 'file:///Users/x/jstor.org.html' } });
  assert.deepEqual(local.notes, []);
});

test('a web page or another extension cannot read the notes', async () => {
  for (const sender of [{ id: OWN_ID, url: 'https://www.jstor.org/', tab: { url: 'https://www.jstor.org/' } }, { id: 'someoneelse', url: 'chrome-extension://someoneelse/x.html', tab: { url: 'https://www.jstor.org/' } }]) {
    const answer = await send(listeners, { type: 'atlas.pages.recall' }, sender);
    assert.equal(answer.ok, false, JSON.stringify(sender));
    assert.equal(answer.notes, undefined);
  }
});
