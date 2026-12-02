// Settings > General (Drew, 2026-11-29). The sidebar's show/hide and widths are atlas.sidebar, changed
// through atlas.sidebar.set like everywhere else; the notes switches are atlas.prefs { recall, remind },
// read by the sidebar (recall) and by Pages (remind). The folder is the same one a Page's menu picks
// (pages-folder.js), and open Pages hear about a change on the atlas-pages-folder channel.
import { send } from './pages-common.js';
import * as Folder from '../pages/pages-folder.js';
import * as Store from '../pages/pages-store.js';

const $ = sel => document.querySelector(sel);
const SIDEBAR_KEY = 'atlas.sidebar';
const PREFS_KEY = 'atlas.prefs';
const storage = chrome.storage.local;
const folderNews = new BroadcastChannel('atlas-pages-folder');
let timer = 0;

function saved(text, err = false) {
  const el = $('#saved');
  el.textContent = text;
  el.style.color = err ? 'var(--ui-danger, #9a3412)' : '';
  clearTimeout(timer);
  if (!err) timer = setTimeout(() => { el.textContent = ''; }, 2400);
}
const sw = (el, on) => el.setAttribute('aria-checked', on ? 'true' : 'false');

async function readAll() {
  const got = await storage.get([SIDEBAR_KEY, PREFS_KEY]);
  const s = got[SIDEBAR_KEY] || {};
  const p = got[PREFS_KEY] || {};
  sw($('#shown'), s.shown !== false);
  const width = Number.isFinite(s.width) ? s.width : 240;
  const noteWidth = Number.isFinite(s.noteWidth) ? s.noteWidth : 300;
  if (document.activeElement !== $('#width')) { $('#width').value = width; $('#width-out').textContent = `${width}px`; }
  if (document.activeElement !== $('#note-width')) { $('#note-width').value = noteWidth; $('#note-out').textContent = `${noteWidth}px`; }
  sw($('#recall'), p.recall !== false);
  sw($('#remind'), p.remind !== false);
}

async function setPref(key, on) {
  const p = (await storage.get(PREFS_KEY))[PREFS_KEY] || {};
  await storage.set({ [PREFS_KEY]: { ...p, [key]: on } });
}

$('#shown').addEventListener('click', async () => {
  const on = $('#shown').getAttribute('aria-checked') !== 'true';
  sw($('#shown'), on);
  try { await send('atlas.sidebar.set', { shown: on }); saved(on ? 'Atlas shows on websites.' : 'Atlas is hidden. Show Atlas in the bottom-left corner of a site brings it back.'); }
  catch (error) { saved(error.message, true); void readAll(); }
});
for (const [id, out, key] of [['#width', '#width-out', 'width'], ['#note-width', '#note-out', 'noteWidth']]) {
  $(id).addEventListener('input', () => { $(out).textContent = `${$(id).value}px`; });
  $(id).addEventListener('change', async () => {
    try { await send('atlas.sidebar.set', { [key]: Number($(id).value) }); saved('Saved.'); }
    catch (error) { saved(error.message, true); }
  });
}
for (const key of ['recall', 'remind']) {
  $(`#${key}`).addEventListener('click', async () => {
    const on = $(`#${key}`).getAttribute('aria-checked') !== 'true';
    sw($(`#${key}`), on);
    try { await setPref(key, on); saved('Saved.'); } catch (error) { saved(error.message, true); }
  });
}

// The shortcut lives in Chrome's own list, where it can be changed.
async function showKey() {
  const cmd = (await chrome.commands.getAll().catch(() => [])).find(c => c.name === 'toggle-sidebar');
  $('#key-desc').textContent = cmd?.shortcut ? `${cmd.shortcut.replace(/⌥/g, 'Option+').replace(/⇧/g, 'Shift+')} shows or hides Atlas.`.replace(/\+\+/g, '+') : 'No shortcut set. Pick one to show or hide Atlas.';
}
$('#key-change').addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

async function showFolder() {
  const handle = await Folder.savedFolder().catch(() => null);
  $('#folder-desc').textContent = handle ? `On. Each Page is saved as a Markdown file in “${handle.name}” and kept up to date. Notes dropped into the folder show up in Atlas.` : 'Off. Your Pages are saved in Atlas.';
  $('#folder-pick').textContent = handle ? 'Change folder' : 'Choose folder';
  $('#folder-stop').hidden = !handle;
}
$('#folder-pick').addEventListener('click', async () => {
  let handle;
  try { handle = await Folder.pickFolder(window); } catch (error) { saved(`Atlas couldn't use that folder. ${error?.message || ''}`.trim(), true); return; }
  if (!handle) return;
  folderNews.postMessage('changed');
  await showFolder();
  try {
    const count = await Folder.writeAll(handle, storage, id => Store.read(storage, id));
    saved(`Saved ${count} ${count === 1 ? 'page' : 'pages'} to “${handle.name}”.`);
  } catch (error) { saved(`Atlas couldn't write to “${handle.name}”. ${error?.message || ''}`.trim(), true); }
});
$('#folder-stop').addEventListener('click', async () => {
  await Folder.forgetFolder().catch(() => {});
  folderNews.postMessage('changed');
  await showFolder();
  saved('Atlas stopped saving to the folder. The files already there stay.');
});
folderNews.onmessage = () => { void showFolder(); };

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[SIDEBAR_KEY] || changes[PREFS_KEY])) void readAll();
});
void readAll();
void showKey();
void showFolder();
