// Service worker: projects (Chrome tab groups), Pages (notes beside any site, with reminders),
// and the on-page sidebar. Everything is stored in chrome.storage on this computer.
import { initPagesBackground } from './pages/pages-background.js';
import { initProjectsBackground } from './projects/projects-service.js';
import { settleWindows } from './projects/settle-windows.js';

initPagesBackground();
initProjectsBackground({ settle: () => settleWindows(chrome, { minMs: 600, stableMs: 400, maxMs: 4000 }) });
// Alt+Shift+S (toggle-sidebar) is handled in projects-service.js, the same way as the toolbar button.
