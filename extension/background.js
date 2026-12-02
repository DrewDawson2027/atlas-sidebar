// Service worker: projects, Pages and their reminders, and locally stored safety copies.
import { initPagesBackground } from './pages/pages-background.js';
import { setSnapshotImageRefs } from './pages/pages-images.js';
import { rearm, setTabOpener } from './pages/pages-reminders.js';
import { createProjectsService, initProjectsBackground } from './projects/projects-service.js';
import { settleWindows } from './projects/settle-windows.js';
import { initSafety } from './safety/safety-background.js';

const projects = createProjectsService({ api: chrome });
const safety = initSafety({ api: chrome, projects, onRestored: () => rearm(chrome) });
setSnapshotImageRefs(safety.snapshots.imageRefs);
// A saved copy that can't be made or finished is reported, and never keeps the sidebar or Welcome back from starting.
const settled = promise => promise.catch(() => {});
setTabOpener(({ url, projectId }) => projects.openTabQuietly(url, projectId));
initProjectsBackground({ projects, beforeStart: () => settled(safety.ready), beforeUpgrade: () => settled(safety.beforeUpgrade()),
  settle: () => settleWindows(chrome, { minMs: 600, stableMs: 400, maxMs: 4000 }) });
initPagesBackground();
// Alt+Shift+S (toggle-sidebar) is handled in projects-service.js, like the toolbar button.
