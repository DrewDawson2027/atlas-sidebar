// Service worker: projects (Chrome tab groups), Pages (notes beside any site, with reminders),
// and the on-page sidebar. Everything is stored in chrome.storage on this computer.
import { initPagesBackground } from './pages/pages-background.js';
import { initProjectsBackground, toggleSidebar } from './projects/projects-service.js';
import { settleWindows } from './projects/settle-windows.js';

initPagesBackground();
initProjectsBackground({ settle: () => settleWindows(chrome, { minMs: 600, stableMs: 400, maxMs: 4000 }) });

chrome.commands?.onCommand?.addListener(command => {
  if (command === 'toggle-sidebar') void toggleSidebar().catch(() => {});
});
