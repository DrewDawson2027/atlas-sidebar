// Lane B (engineering/LANES.md), B7. Atlas UI themes: the three built-ins (Eclipse Light,
// All Black, Slate, tokens in layouts/tokens.css), Match system, and one custom theme
// built from an accent, a sidebar tint and a page background (screens 21, 22).
// chrome.storage.local['atlas.theme'] holds either a theme id string ('eclipse-light',
// 'all-black', 'slate', 'system', 'custom') or { name, custom } so a saved custom theme
// survives while a built-in is chosen. This module is pure apart from applyTheme().

export const THEME_KEY = 'atlas.theme';
// The Web Lock every atlas.theme writer holds (lane C's import uses the same name).
export const THEME_LOCK = 'atlas.theme.write';
export const BUILTIN_THEMES = Object.freeze([
  Object.freeze({ id: 'eclipse-light', label: 'Eclipse Light', tone: 'light' }),
  Object.freeze({ id: 'all-black', label: 'All Black', tone: 'dark' }),
  Object.freeze({ id: 'slate', label: 'Slate', tone: 'dark' })
]);
export const THEME_NAMES = Object.freeze(['eclipse-light', 'all-black', 'slate', 'system', 'custom']);
export const DEFAULT_THEME = 'system';

// Reference 21: Font, Text size, Density and Corners. They are stored beside the theme choice as
// `prefs` (only when something differs from the default) so every surface that already restyles
// from atlas.theme applies them through applyTheme(), with no page-by-page wiring.
export const FONTS = Object.freeze([
  Object.freeze({ id: 'system', label: 'System (SF Pro)', stack: '' }),
  Object.freeze({ id: 'serif', label: 'Serif (New York)', stack: 'ui-serif, "New York", Georgia, serif' }),
  Object.freeze({ id: 'rounded', label: 'Rounded', stack: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif' }),
  Object.freeze({ id: 'mono', label: 'Monospace', stack: 'ui-monospace, SFMono-Regular, Menlo, monospace' })
]);
export const DENSITIES = Object.freeze(['comfortable', 'compact']);
export const CORNERS = Object.freeze(['rounded', 'square']);
export const TEXT_SIZE = Object.freeze({ min: 85, max: 125, step: 5, default: 100 });
export const DEFAULT_PREFS = Object.freeze({ font: 'system', textSize: TEXT_SIZE.default, density: 'comfortable', corners: 'rounded' });

export function normalizePrefs(value) {
  const raw = value && typeof value === 'object' ? value : {};
  const size = Number(raw.textSize);
  const stepped = Number.isFinite(size) ? Math.round(size / TEXT_SIZE.step) * TEXT_SIZE.step : TEXT_SIZE.default;
  return {
    font: FONTS.some(font => font.id === raw.font) ? raw.font : DEFAULT_PREFS.font,
    textSize: Math.min(TEXT_SIZE.max, Math.max(TEXT_SIZE.min, stepped)),
    density: DENSITIES.includes(raw.density) ? raw.density : DEFAULT_PREFS.density,
    corners: CORNERS.includes(raw.corners) ? raw.corners : DEFAULT_PREFS.corners
  };
}
const isDefaultPrefs = prefs => Object.keys(DEFAULT_PREFS).every(key => prefs[key] === DEFAULT_PREFS[key]);
// Prefs are part of a stored value only when they differ from the defaults.
function rawPrefs(value) { return value && typeof value === 'object' ? normalizePrefs(value.prefs) : { ...DEFAULT_PREFS }; }
export const themePrefs = rawPrefs;
const withPrefs = (next, prefs) => (isDefaultPrefs(prefs) ? next : { ...next, prefs });

// The swatch rows on screen 21, in reference order. The first of each row is the
// Eclipse Light value, which is also what a new custom theme starts from.
export const SWATCHES = Object.freeze({
  accent: Object.freeze(['#2457d6', '#2f7d4f', '#b4262b', '#6b4fbb', '#d9336b', '#c47a1a', '#1d1d1f']),
  tint: Object.freeze(['#f7f7f8', '#eceef7', '#eef5ee', '#f7efe6', '#f3e9f3']),
  page: Object.freeze(['#ffffff', '#f7f3ec', '#eef2f7', '#f0f0f0'])
});
export const BASE_INPUT = Object.freeze({ accent: SWATCHES.accent[0], tint: SWATCHES.tint[0], page: SWATCHES.page[0] });
export const SAND = Object.freeze({ label: 'Sand', accent: '#2f7d4f', tint: '#ece4d4', page: '#faf7f1' });

// Sand and Sand dark from theme.json / ref.css (custom, custom-dark). The derivation
// below is calibrated on these, with light muted text darkened for contrast.
const SAND_TOKENS = Object.freeze({
  light: {
    bg: '#faf7f1', bg2: '#f2ede3', bg3: '#ebe4d7', line: '#e2dbcd', line2: '#d4cbb8',
    text: '#2a2621', text2: '#4a443b', muted: '#6c6558', muted2: '#9a917f', faint: '#cfc6b3',
    menu: '#ffffff', pill: '#ebe4d7', 'pill-text': '#5a5346',
    accent: '#2f7d4f', 'accent-bg': '#e3efe6', 'accent-text': '#1e5a37', sel: '#e3efe6', hl: '#eef3ea',
    tint: '#ece4d4'
  },
  dark: {
    bg: '#17150f', bg2: '#1f1c14', bg3: '#2a261b', line: '#2e2a1f', line2: '#3b3628',
    text: '#efe9dc', text2: '#d6cfbe', muted: '#a69d88', muted2: '#847b67', faint: '#4a4536',
    menu: '#221f16', pill: '#2a261b', 'pill-text': '#c8bfaa',
    accent: '#6fbf8e', 'accent-bg': '#1f3327', 'accent-text': '#bfe6cc', sel: '#243a2c', hl: '#26301f',
    tint: '#201c12'
  }
});
const NEUTRAL = ['bg', 'bg2', 'bg3', 'line', 'line2', 'text', 'text2', 'muted', 'muted2', 'faint', 'menu', 'pill', 'pill-text'];
const ACCENTED = ['accent', 'accent-bg', 'accent-text', 'sel', 'hl'];
// Tokens a custom theme does not take from its inputs.
const FIXED = Object.freeze({
  light: { pro: '#f3dc86', 'pro-text': '#5a4500', shadow: '0 8px 24px rgba(0, 0, 0, .12)', 'fav-bg': 'transparent', danger: '#b4262b' },
  dark: { pro: '#6b5a1d', 'pro-text': '#f3dc86', shadow: '0 10px 30px rgba(0, 0, 0, .6)', 'fav-bg': 'transparent', danger: '#ff7a7a' }
});
export const CUSTOM_VARS = Object.freeze([...NEUTRAL, ...ACCENTED, 'accent-fill', 'rail', 'side', ...Object.keys(FIXED.light)].map(name => `--ui-${name}`));

const HEX = /^#([0-9a-f]{6})$/i;
export function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value.trim());
  const text = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : value.trim();
  return HEX.test(text) ? text.toLowerCase() : null;
}

function toHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function toHex({ h, s, l }) {
  const sat = Math.min(1, Math.max(0, s)), light = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat, hue = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hue % 2) - 1)), m = light - c / 2;
  const [r, g, b] = hue < 1 ? [c, x, 0] : hue < 2 ? [x, c, 0] : hue < 3 ? [0, c, x] : hue < 4 ? [0, x, c] : hue < 5 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

// Each derived token keeps Sand's hue offset and saturation ratio against its source
// colour. Light neutrals keep Sand's lightness offset from the page; everything else
// keeps Sand's absolute lightness, so a dark page or accent still yields a readable theme.
function profile(source, target) {
  const a = toHsl(source), b = toHsl(target);
  return { dh: b.h - a.h, ratio: a.s === 0 ? 0 : b.s / a.s, dl: b.l - a.l, l: b.l };
}
function apply(source, p, relativeLightness) {
  const a = toHsl(source);
  return toHex({ h: a.h + p.dh, s: a.s * p.ratio, l: relativeLightness ? a.l + p.dl : p.l });
}
const PROFILES = (() => {
  const result = { light: {}, dark: {} };
  for (const tone of ['light', 'dark']) {
    const tokens = SAND_TOKENS[tone];
    for (const name of NEUTRAL) result[tone][name] = profile(SAND.page, tokens[name]);
    for (const name of ACCENTED) result[tone][name] = profile(SAND.accent, tokens[name]);
    result[tone].tint = profile(SAND.tint, tokens.tint);
  }
  return result;
})();

export function deriveCustom(input, tone) {
  const custom = normalizeCustom(input) || { ...BASE_INPUT, label: 'Custom' };
  const p = PROFILES[tone === 'dark' ? 'dark' : 'light'];
  const light = tone !== 'dark';
  const vars = {};
  for (const name of NEUTRAL) vars[name] = name === 'bg' && light ? custom.page : apply(custom.page, p[name], light);
  for (const name of ACCENTED) vars[name] = name === 'accent' && light ? custom.accent : apply(custom.accent, p[name], false);
  // ref.css --accent-fill: the fill behind white text (buttons, toggles, the send disc) is the chosen accent in both tones; the lifted --ui-accent is for text and rings.
  vars['accent-fill'] = custom.accent;
  const tint = light ? custom.tint : apply(custom.tint, p.tint, false);
  vars.rail = `linear-gradient(180deg, ${tint}, ${vars.bg2})`;
  vars.side = vars.rail;
  Object.assign(vars, FIXED[light ? 'light' : 'dark']);
  return vars;
}

export function normalizeCustom(value) {
  if (!value || typeof value !== 'object') return null;
  const accent = normalizeHex(value.accent);
  if (!accent) return null;
  const label = typeof value.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 40) : 'Custom';
  return { label, accent, tint: normalizeHex(value.tint) || BASE_INPUT.tint, page: normalizeHex(value.page) || BASE_INPUT.page };
}

// Any stored value becomes { name, custom }. A custom choice without a usable custom
// theme falls back to Match system; unknown names do too.
export function normalizeTheme(value) {
  const raw = typeof value === 'string' ? { name: value } : value && typeof value === 'object' ? value : {};
  const custom = normalizeCustom(raw.custom);
  let name = THEME_NAMES.includes(raw.name) ? raw.name : DEFAULT_THEME;
  if (name === 'custom' && !custom) name = DEFAULT_THEME;
  return { name, custom };
}

// The same, for a value that is stored or travels in an export: the four appearance prefs stay with
// the choice (normalized, and left out while they are all defaults), nothing else does.
export function normalizeStoredTheme(value) {
  return withPrefs(normalizeTheme(value), rawPrefs(value));
}

// { id, tone, vars }: id is the data-atlas-theme value; vars (custom only) are --ui-*
// values without the prefix.
export function resolveTheme(value, prefersDark = false) {
  const { name, custom } = normalizeTheme(value);
  const prefs = rawPrefs(value);
  if (name === 'custom') {
    const tone = prefersDark ? 'dark' : 'light';
    return withPrefs({ id: 'custom', tone, vars: deriveCustom(custom, tone), label: custom.label }, prefs);
  }
  const id = name === 'system' ? (prefersDark ? 'all-black' : 'eclipse-light') : name;
  const builtin = BUILTIN_THEMES.find(theme => theme.id === id);
  return withPrefs({ id, tone: builtin.tone, vars: null, label: builtin.label }, prefs);
}

// The canvas (layout-playground) keeps its own fixed looks for pages that are not Atlas's. This
// names the look that matches a resolved theme, so the canvas and the page always agree.
export const CANVAS_PRESETS = Object.freeze({ 'eclipse-light': 'eclipse-light', 'all-black': 'eclipse-dark', slate: 'slate' });
export function canvasPreset(resolved) {
  return CANVAS_PRESETS[resolved.id] || (resolved.tone === 'dark' ? 'eclipse-dark' : 'eclipse-light');
}

// The colours the canvas reads on an ordinary website (a web page cannot load this module, so the
// service worker answers `atlas.playground.site-theme` with this). The values are the very ones
// applyTheme puts on Atlas's own pages, which is how Home and a website always agree.
export const CANVAS_VARS = Object.freeze(['bg', 'bg2', 'bg3', 'line', 'line2', 'text', 'muted', 'accent', 'danger', 'menu']);
export function canvasTheme(resolved) {
  const vars = resolved.vars ? Object.fromEntries(CANVAS_VARS.map(name => [name, resolved.vars[name]])) : null;
  return { preset: canvasPreset(resolved), tone: resolved.tone, vars };
}

export function applyTheme(root, resolved) {
  root.dataset.atlasTheme = resolved.id;
  root.dataset.atlasTone = resolved.tone;
  for (const name of CUSTOM_VARS) root.style.removeProperty(name);
  if (resolved.vars) for (const [name, value] of Object.entries(resolved.vars)) root.style.setProperty(`--ui-${name}`, value);
  applyPrefs(root, resolved.prefs);
}

// The rules the prefs switch on. Text size zooms whole pages; the rail document is a fixed native
// column (52, 236, 240 or 292 px), so it keeps its size. Corners and density name the shared control
// classes of the rail, its popovers and panes, the Settings pages and Saved.
const PREFS_STYLE_ID = 'atlas-appearance-prefs';
const PREFS_CSS = `
html[data-atlas-font] body, html[data-atlas-font] :is(button, input, select, textarea) { font-family: var(--atlas-font) !important; }
html:not(:has(#rail)) { zoom: var(--atlas-text-zoom, 1); }
html[data-atlas-corners="square"] :is(button, input, select, textarea, .popover, .pane, .row, .set, .btn, .fld, .srch, .theme .prev, .snav .r, .rail .ico, .rail .tool, .rail .ftile, .confirm, .seg, .seg button, .sel) { border-radius: 3px !important; }
html[data-atlas-density="compact"] .popover .row { padding-block: 4px; }
html[data-atlas-density="compact"] .popover.menu .row { padding-block: 5px; }
html[data-atlas-density="compact"] .pane .row { padding-block: 2px; }
html[data-atlas-density="compact"] :is(.set, .switch-row) { padding-block: 7px; }
html[data-atlas-density="compact"] .snav .r { padding-block: 4px; }
html[data-atlas-density="compact"] .lrow { padding-block: 6px; }
`;

function applyPrefs(root, prefs) {
  const set = prefs || DEFAULT_PREFS;
  const font = FONTS.find(entry => entry.id === set.font);
  const keys = { atlasFont: set.font !== 'system', atlasDensity: set.density !== 'comfortable', atlasCorners: set.corners !== 'rounded' };
  root.dataset.atlasFont = set.font;
  root.dataset.atlasDensity = set.density;
  root.dataset.atlasCorners = set.corners;
  for (const [key, on] of Object.entries(keys)) if (!on) delete root.dataset[key];
  if (keys.atlasFont) root.style.setProperty('--atlas-font', font.stack); else root.style.removeProperty('--atlas-font');
  if (set.textSize !== TEXT_SIZE.default) root.style.setProperty('--atlas-text-zoom', String(set.textSize / 100)); else root.style.removeProperty('--atlas-text-zoom');
  const doc = root.ownerDocument;
  if (!doc?.head) return;
  const existing = doc.getElementById(PREFS_STYLE_ID);
  if (!prefs) { existing?.remove(); return; }
  if (existing) return;
  const sheet = doc.createElement('style');
  sheet.id = PREFS_STYLE_ID;
  sheet.textContent = PREFS_CSS;
  doc.head.append(sheet);
}

// The inputs the swatch rows show as selected: the custom theme's own, or the Eclipse
// Light values for a built-in (a new custom theme starts from those).
export function activeInputs(value) {
  const { name, custom } = normalizeTheme(value);
  return name === 'custom' ? { accent: custom.accent, tint: custom.tint, page: custom.page } : { ...BASE_INPUT };
}

// The colour a swatch is drawn in. The three inputs are the light-mode colours; a dark custom theme derives its
// own dark colours from them (deriveCustom), so in a dark tone the swatch shows that derived colour, which is
// what choosing it will look like. The stored and selected value stays the input.
export function swatchPreview(field, color, tone) {
  if (tone !== 'dark' || !['accent', 'tint', 'page'].includes(field)) return color;
  const vars = deriveCustom({ ...BASE_INPUT, [field]: color }, 'dark');
  if (field === 'accent') return vars.accent;
  if (field === 'page') return vars.bg;
  return /#[0-9a-f]{6}/i.exec(vars.rail)?.[0] || color;
}

// Changing a swatch edits the one custom theme and switches to it. With no custom
// theme yet, it starts one named Custom from the current inputs.
export function withInput(value, field, color) {
  if (!['accent', 'tint', 'page'].includes(field)) throw new Error(`Unknown theme field: ${field}`);
  const hex = normalizeHex(color);
  if (!hex) throw new Error('Choose a color like #2457d6.');
  const { custom } = normalizeTheme(value);
  const base = custom || { label: 'Custom', ...activeInputs(value) };
  return withPrefs({ name: 'custom', custom: { ...base, [field]: hex } }, rawPrefs(value));
}

export function withChoice(value, name) {
  if (!THEME_NAMES.includes(name)) throw new Error(`Unknown theme: ${name}`);
  const { custom } = normalizeTheme(value);
  if (name === 'custom' && !custom) throw new Error('There is no custom theme yet.');
  return withPrefs({ name, custom }, rawPrefs(value));
}

// New theme replaces the single custom slot with one built from the current inputs.
export function withNewTheme(value, label = 'Custom') {
  return withPrefs({ name: 'custom', custom: normalizeCustom({ label, ...activeInputs(value) }) }, rawPrefs(value));
}

// One appearance preference (font, textSize, density, corners). The choice and custom theme stay.
export function withPref(value, key, setting) {
  if (!Object.keys(DEFAULT_PREFS).includes(key)) throw new Error(`Unknown appearance setting: ${key}`);
  if (key === 'font' && !FONTS.some(font => font.id === setting)) throw new Error(`Unknown font: ${setting}`);
  const { name, custom } = normalizeTheme(value);
  return withPrefs({ name, custom }, normalizePrefs({ ...rawPrefs(value), [key]: setting }));
}

// Reset to default picks Match system, clears the appearance prefs, and keeps the custom theme as a choice.
export function withReset(value) {
  return { name: DEFAULT_THEME, custom: normalizeTheme(value).custom };
}
