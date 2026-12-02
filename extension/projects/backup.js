// Settings > Backup. Three places a copy can be: the copies Atlas keeps inside Chrome (safety/snapshots.js), a
// folder the person picks, and a file they download. Going back to any of them first saves what is there now.
// The file is read and restored here, not in the worker: a big backup is larger than Chrome lets one message be.
import { esc, plural, send, when } from './pages-common.js';
import { createProjectsService } from './projects-service.js';
import * as Backup from '../safety/backup-file.js';
import { createSnapshots } from '../safety/snapshots.js';
import { rearm } from '../pages/pages-reminders.js';

const $ = sel => document.querySelector(sel);
const WHY = { daily: 'Saved by itself', update: 'Before an Atlas update', 'before-restore': 'Before you restored', manual: 'Saved by you' };
let timer = 0;
let copies = [];
let asking = null; // the saved copy waiting for a yes
let picked = null; // the read file waiting for a yes

function saved(text, err = false) {
  const el = $('#saved');
  el.textContent = text;
  el.style.color = err ? 'var(--ui-danger, #9a3412)' : '';
  clearTimeout(timer);
  if (!err) timer = setTimeout(() => { el.textContent = ''; }, 5000);
}
const inside = c => [plural(c?.projects || 0, 'project'), plural(c?.pages || 0, 'Page'), ...(c?.pictures ? [plural(c.pictures, 'picture')] : [])].join(', ');

const confirmRow = what => `<div class="l"><b>Go back to ${esc(what)}?</b><span>It replaces everything in Atlas now. What you have now is saved first, so you can undo this.</span></div>
  <div class="btns"><button class="btn" type="button" data-a="cancel">Cancel</button><button class="btn pri" type="button" data-a="yes">Restore</button></div>`;

function drawCopies() {
  const list = $('#copies');
  list.innerHTML = copies.map(c => `<div class="set" data-id="${esc(c.id)}">${asking?.id === c.id ? confirmRow(`the copy from ${when(c.at)}`)
    : `<div class="l"><b>${esc(when(c.at))}</b><span>${esc(WHY[c.reason] || 'Saved')} · ${esc(inside(c.counts))}</span></div>
      <button class="btn" type="button" data-a="ask" aria-label="Restore the copy from ${esc(when(c.at))}">Restore</button>`}</div>`).join('');
}

async function load() {
  const got = await send('atlas.safety.list');
  copies = got.snapshots;
  $('#last').textContent = copies[0] ? `${when(copies[0].at)} · ${inside(copies[0].counts)}` : 'Nothing saved yet. The first copy is made within the hour.';
  drawCopies();
  const { state, lastSavedAt, lastError } = got.backup;
  const handle = state === 'off' ? null : await Backup.savedFolder().catch(() => null);
  const name = handle ? `“${handle.name}”` : '';
  $('#folder-desc').textContent = state === 'off' ? 'Off. Pick a folder and Atlas keeps backup files in it, so your notes outlive Chrome.'
    : state === 'paused' ? `Paused. Chrome needs your OK to use ${name} again.`
      : `On. ${lastError ? `The last save to ${name} did not work: ${lastError}` : lastSavedAt ? `Saved to ${name} ${when(lastSavedAt)}.` : `The first file goes to ${name} within the hour.`}`;
  $('#folder-pick').textContent = state === 'off' ? 'Choose folder' : state === 'paused' ? 'Reconnect' : 'Change folder';
  $('#folder-stop').hidden = state === 'off';
  $('#folder-save').hidden = state !== 'on';
  $('#folder-pick').dataset.state = state;
}

async function busy(button, task) {
  button.disabled = true;
  try { await task(); } catch (error) { saved(error?.message || 'Atlas could not do that.', true); } finally { button.disabled = false; }
}

async function saveToFolder() {
  await send('atlas.safety.backupNow');
  await load();
  saved('Saved to your backup folder.');
}

$('#copy-now').addEventListener('click', event => void busy(event.currentTarget, async () => {
  await send('atlas.safety.snapshot');
  await load();
  saved('Saved a copy.');
}));

$('#copies').addEventListener('click', event => {
  const b = event.target.closest('button[data-a]');
  if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  if (b.dataset.a === 'ask') { asking = { id }; drawCopies(); $(`#copies [data-id="${id}"] [data-a="yes"]`).focus(); return; }
  if (b.dataset.a === 'cancel') { asking = null; drawCopies(); $(`#copies [data-id="${id}"] [data-a="ask"]`).focus(); return; }
  void busy(b, async () => {
    const at = copies.find(c => c.id === id)?.at;
    await send('atlas.safety.restore', { id });
    asking = null;
    await load();
    saved(`Atlas is back to the copy from ${when(at)}.`);
  });
});

$('#folder-pick').addEventListener('click', event => void busy(event.currentTarget, async () => {
  if (event.currentTarget?.dataset.state === 'paused' || $('#folder-pick').dataset.state === 'paused') {
    if (!await Backup.reconnect(await Backup.savedFolder())) throw new Error('Chrome did not allow that folder. Try again, or choose another.');
  } else if (!await Backup.pickFolder(window)) return;
  await saveToFolder();
}));
$('#folder-save').addEventListener('click', event => void busy(event.currentTarget, saveToFolder));
$('#folder-stop').addEventListener('click', event => void busy(event.currentTarget, async () => {
  await Backup.forgetFolder();
  await load();
  saved('Atlas stopped saving to the folder. The files already there stay.');
}));

$('#download').addEventListener('click', event => void busy(event.currentTarget, async () => {
  const backup = await Backup.buildBackup({ api: chrome });
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  const day = new Date(backup.at);
  const link = document.createElement('a');
  link.href = url;
  link.download = `atlas-backup-${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  saved('Downloaded.');
}));

const fileRow = $('#file-row');
const fileRowHome = [...fileRow.childNodes];
$('#file-pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', async () => {
  const file = $('#file').files[0];
  $('#file').value = '';
  if (!file) return;
  try {
    if (file.size > 500_000_000) throw new Error('This backup is larger than 500 MB.');
    const parsed = Backup.parseBackup(await file.text());
    picked = parsed;
    fileRow.innerHTML = confirmRow(`the backup from ${when(parsed.at)}`);
    fileRow.querySelector('[data-a="yes"]').focus();
    if (parsed.skipped) saved(`${plural(parsed.skipped, 'item')} in this file could not be read and will be left out.`, true);
  } catch (error) { saved(error.message, true); }
});
fileRow.addEventListener('click', event => {
  const b = event.target.closest('button[data-a]');
  if (!b) return;
  const home = () => { picked = null; fileRow.replaceChildren(...fileRowHome); };
  if (b.dataset.a === 'cancel') { home(); $('#file-pick').focus(); saved(''); return; }
  const parsed = picked;
  void busy(b, async () => {
    const snapshots = createSnapshots({ api: chrome, projects: createProjectsService({ api: chrome }), onRestored: () => rearm(chrome),
      onJournal: () => void send('atlas.safety.watch').catch(() => {}) });
    await Backup.restoreBackup(parsed, { mode: 'replace', snapshots });
    home();
    await load();
    saved(`Atlas is back to the backup from ${when(parsed.at)}.${parsed.skipped ? ` ${plural(parsed.skipped, 'item')} could not be read and ${parsed.skipped === 1 ? 'was' : 'were'} left out.` : ''}`);
  });
});

void load().catch(error => saved(error.message, true));
