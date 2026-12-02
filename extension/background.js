// Service worker: projects, Pages and their reminders, and locally stored safety copies.
import { initPagesBackground } from './pages/pages-background.js';
import { setSnapshotImageRefs } from './pages/pages-images.js';
import { ALARM_PREFIX, REMINDERS_KEY } from './pages/pages-reminders.js';
import { createProjectsService, initProjectsBackground } from './projects/projects-service.js';
import { settleWindows } from './projects/settle-windows.js';
import { initSafety } from './safety/safety-background.js';
import { turn } from './safety/records.js';

function rearmRestoredReminders() {
  return turn('atlas-reminders', async () => {
    const records = (await chrome.storage.local.get(REMINDERS_KEY))[REMINDERS_KEY] || {};
    const now = Date.now();
    for (const alarm of await chrome.alarms.getAll()) {
      if (!alarm.name.startsWith(ALARM_PREFIX)) continue;
      const record = records[alarm.name.slice(ALARM_PREFIX.length)];
      if (!record || record.fired) await chrome.alarms.clear(alarm.name);
    }
    // create replaces any alarm under that name, including one with a changed time.
    for (const [id, record] of Object.entries(records)) {
      if (Number.isFinite(record?.at) && !record.fired) await chrome.alarms.create(ALARM_PREFIX + id, { when: Math.max(record.at, now + 1000) });
    }
  });
}

const projects = createProjectsService({ api: chrome });
const safety = initSafety({ api: chrome, projects, onRestored: rearmRestoredReminders });
setSnapshotImageRefs(safety.snapshots.imageRefs);
initProjectsBackground({ projects, beforeStart: () => safety.ready, beforeUpgrade: safety.beforeUpgrade,
  settle: () => settleWindows(chrome, { minMs: 600, stableMs: 400, maxMs: 4000 }) });
initPagesBackground();
// Alt+Shift+S (toggle-sidebar) is handled in projects-service.js, like the toolbar button.
