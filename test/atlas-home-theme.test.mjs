// Home follows the Settings theme (layouts/home-theme.js, BLD-382): on load it paints the stored
// atlas.theme, it repaints when Settings changes it or the system flips light and dark, a slower
// earlier read never paints over a newer one, and an Ask design preview is drawn while it lasts.
// Each test imports a fresh copy of the module after putting its globals in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './atlas-pages-fake-dom.mjs';
import { THEME_KEY } from '../extension/themes/themes.js';

const PREVIEW_KEY = 'atlas.design.preview';
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
// A preview leaves an expiry timer that repaints the document on globalThis; waiting it out keeps
// it from painting over the next test's page.
const outlive = preview => new Promise(resolve => setTimeout(resolve, Math.max(0, preview.expiresAt - Date.now()) + 20));
let copies = 0;

function area(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    reads: 0,
    get: async key => { area.last = key; return data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}; }
  };
}

// Puts chrome.storage, matchMedia and (optionally) the layouts store on globalThis, imports a
// fresh copy of home-theme.js and waits for its first paint.
async function load({ local = {}, session = {}, prefersDark = false, store = false, localGet = null } = {}) {
  const document = installDom();
  const listeners = [];
  const media = { matches: prefersDark, listeners: [], addEventListener(type, fn) { if (type === 'change') this.listeners.push(fn); } };
  const storage = { local: area(local), session: area(session) };
  const reads = { local: 0 };
  const plainGet = storage.local.get;
  storage.local.get = key => { reads.local += 1; return (localGet || plainGet)(key); };
  globalThis.chrome = { storage: { ...storage, onChanged: { addListener: fn => listeners.push(fn) } } };
  globalThis.matchMedia = query => { assert.equal(query, '(prefers-color-scheme: dark)'); return media; };
  if (store) {
    globalThis.AtlasLayoutsStore = {
      DESIGN_PREVIEW_KEY: PREVIEW_KEY,
      livePreview: value => (value && value.expiresAt > Date.now() ? value : null)
    };
  } else delete globalThis.AtlasLayoutsStore;
  copies += 1;
  await import(`../extension/layouts/home-theme.js?copy=${copies}`);
  await settle();
  const root = document.documentElement;
  return {
    root, storage, media, reads,
    theme: () => root.dataset.atlasTheme,
    tone: () => root.dataset.atlasTone,
    async change(changes, areaName) { for (const fn of listeners) fn(changes, areaName); await settle(); },
    async flip(dark) { media.matches = dark; for (const fn of media.listeners) fn(); await settle(); }
  };
}

test('with nothing stored Home matches the system: light, or dark', async () => {
  const light = await load();
  assert.equal(light.theme(), 'eclipse-light');
  assert.equal(light.tone(), 'light');
  const dark = await load({ prefersDark: true });
  assert.equal(dark.theme(), 'all-black');
  assert.equal(dark.tone(), 'dark');
});

test('a stored built-in theme is painted whatever the system prefers', async () => {
  const home = await load({ local: { [THEME_KEY]: 'slate' } });
  assert.equal(home.theme(), 'slate');
  assert.equal(home.tone(), 'dark');
});

test('a custom theme paints its --ui-* colours on the page', async () => {
  const home = await load({ local: { [THEME_KEY]: { name: 'custom', custom: { accent: '#B4262B', tint: '#eceef7', page: '#ffffff' } } } });
  assert.equal(home.theme(), 'custom');
  assert.equal(home.root.style.getPropertyValue('--ui-accent'), '#b4262b');
  assert.equal(home.root.style.getPropertyValue('--ui-bg'), '#ffffff');
});

test('a malformed stored theme falls back to Match system', async () => {
  for (const value of [42, { name: 'bogus' }, { name: 'custom', custom: { accent: 'red' } }, null]) {
    const home = await load({ local: { [THEME_KEY]: value }, prefersDark: true });
    assert.equal(home.theme(), 'all-black', JSON.stringify(value));
  }
});

test('storage that fails to read still paints the system theme', async () => {
  const home = await load({ localGet: async () => { throw new Error('storage gone'); } });
  assert.equal(home.theme(), 'eclipse-light');
});

test('a change to atlas.theme repaints Home; other keys and areas do not read again', async () => {
  const home = await load();
  assert.equal(home.reads.local, 1);
  home.storage.local.data.set(THEME_KEY, 'slate');
  await home.change({ 'atlas.other': { newValue: 1 } }, 'local');
  await home.change({ [THEME_KEY]: { newValue: 'slate' } }, 'sync');
  await home.change({ [PREVIEW_KEY]: { newValue: {} } }, 'session');
  assert.equal(home.reads.local, 1);
  assert.equal(home.theme(), 'eclipse-light');
  await home.change({ [THEME_KEY]: { newValue: 'slate' } }, 'local');
  assert.equal(home.reads.local, 2);
  assert.equal(home.theme(), 'slate');
});

test('the system flipping to dark repaints a Match system Home', async () => {
  const home = await load();
  await home.flip(true);
  assert.equal(home.theme(), 'all-black');
  await home.flip(false);
  assert.equal(home.theme(), 'eclipse-light');
});

test('a newer change wins over a slower earlier read', async () => {
  const pending = [];
  const home = await load({ localGet: key => new Promise(resolve => pending.push(value => resolve({ [key]: value }))) });
  assert.equal(home.theme(), undefined, 'nothing painted before the first read answers');
  await home.change({ [THEME_KEY]: { newValue: 'all-black' } }, 'local');
  assert.equal(pending.length, 2);
  pending[1]('all-black');
  await settle();
  assert.equal(home.theme(), 'all-black');
  pending[0]('slate');
  await settle();
  assert.equal(home.theme(), 'all-black', 'the first, older read is dropped');
});

test('an Ask design preview draws the theme it would save, and Home returns when it ends', async () => {
  const preview = { expiresAt: Date.now() + 100, writes: { [THEME_KEY]: 'slate' } };
  const home = await load({ store: true, local: { [THEME_KEY]: 'eclipse-light' }, session: { [PREVIEW_KEY]: preview } });
  assert.equal(home.theme(), 'slate');
  home.storage.session.data.delete(PREVIEW_KEY);
  await home.change({ [PREVIEW_KEY]: { oldValue: preview } }, 'session');
  assert.equal(home.theme(), 'eclipse-light');
  assert.deepEqual([...home.storage.local.data], [[THEME_KEY, 'eclipse-light']], 'nothing is written');
  await outlive(preview);
});

test('a preview that does not change the theme leaves the saved one', async () => {
  const preview = { expiresAt: Date.now() + 100, writes: { 'atlas.layout': {} } };
  const home = await load({ store: true, local: { [THEME_KEY]: 'slate' }, session: { [PREVIEW_KEY]: preview } });
  assert.equal(home.theme(), 'slate');
  await outlive(preview);
});

test('a preview repaints Home by itself when it expires', async () => {
  const preview = { expiresAt: Date.now() + 40, writes: { [THEME_KEY]: 'slate' } };
  const home = await load({ store: true, session: { [PREVIEW_KEY]: preview } });
  assert.equal(home.theme(), 'slate');
  await new Promise(resolve => setTimeout(resolve, 80));
  await settle();
  assert.equal(home.theme(), 'eclipse-light');
});

test('without the layouts store a session change is ignored', async () => {
  const home = await load({ session: { [PREVIEW_KEY]: { expiresAt: Date.now() + 100, writes: { [THEME_KEY]: 'slate' } } } });
  assert.equal(home.theme(), 'eclipse-light');
  await home.change({ [PREVIEW_KEY]: { newValue: {} } }, 'session');
  assert.equal(home.reads.local, 1);
});
