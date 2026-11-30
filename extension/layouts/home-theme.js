// Atlas Home follows the theme the person chose in Settings, Appearance.
//
// The rail, the Routines page and the settings pages already read `atlas.theme`
// and paint the --ui-* tokens; this does the same for Atlas's own pages so Home
// is not the one screen left in a different colour. It only applies the theme
// (themes/themes.js owns the names and the custom colours) and keeps it current
// when Settings changes it or the system flips between light and dark.
//
// While an Ask design draft is previewed, the theme that draft would save is
// drawn instead (the session-only preview record, see atlas-layouts-store.js);
// Discard, Keep or expiry returns Home to the saved theme. Nothing is written.
import * as Themes from '../themes/themes.js';

const api = globalThis.chrome;
const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
const Store = globalThis.AtlasLayoutsStore;
const PREVIEW_KEY = Store?.DESIGN_PREVIEW_KEY;
let latest = 0;
let expiry = null;

async function previewedTheme() {
  if (!PREVIEW_KEY || !api?.storage?.session) return undefined;
  try {
    const preview = Store.livePreview((await api.storage.session.get(PREVIEW_KEY))[PREVIEW_KEY]);
    if (!preview) return undefined;
    clearTimeout(expiry);
    expiry = setTimeout(() => void apply(), Math.min(preview.expiresAt - Date.now(), 2 ** 31 - 1));
    return preview.writes[Themes.THEME_KEY];
  } catch {
    return undefined;
  }
}

async function apply() {
  const run = ++latest;
  let stored;
  try {
    stored = (await api.storage.local.get(Themes.THEME_KEY))[Themes.THEME_KEY];
  } catch {
    stored = undefined;
  }
  const previewed = await previewedTheme();
  if (run !== latest) return;   // a newer change already painted
  if (previewed !== undefined) stored = previewed;
  const resolved = Themes.resolveTheme(stored === undefined ? 'system' : stored, Boolean(dark?.matches));
  Themes.applyTheme(document.documentElement, resolved);
}

api?.storage?.onChanged?.addListener((changes, area) => {
  if ((area === 'local' && changes[Themes.THEME_KEY])
      || (area === 'session' && PREVIEW_KEY && changes[PREVIEW_KEY])) void apply();
});
dark?.addEventListener?.('change', () => void apply());
void apply();
