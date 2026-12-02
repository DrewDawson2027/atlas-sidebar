// Atlas on-page sidebar host (BLD-19). Runs in the top frame of every http/https page.
//
// What it changes on the site, and nothing more (Extension Presentation Boundary):
//   1. One <atlas-sidebar> element on <html>, with a closed shadow root that holds the
//      sidebar iframe (onpage/sidebar.html, an extension page) and a resize handle, and, while
//      a note is open, the note iframe (pages/page.html?id=...&embed=1) right of the rail with
//      its own resize handle. The note is written there, beside the site, in the same tab.
//   2. A left margin on <html> the width of the sidebar plus any open note, so the page sits
//      beside them instead of under them. The margin goes away in fullscreen and when Atlas is hidden.
//      The note never covers the site: in a small window it narrows (down to NOTE_MIN) so the site
//      keeps SITE_ROOM, and below that the site reflows into its own narrow layout (Drew, 2026-11-28).
//   3. Bars pinned to the window (position:fixed, or absolute against the window, like
//      YouTube's top bar) ignore that margin, so each one that starts left of the sidebar's
//      edge gets a data-atlas-shift marker, and one stylesheet inside <atlas-sidebar> moves
//      them right by the sidebar width. Full-width bars keep their right edge.
//   3b. Parts a site places by the window's width, not the page's (a 100vw header pulled out of its
//      column, Google's logo hanging left of a column a media query placed) land left of where the
//      page now starts. Each is found from what it draws and moved right of the sidebar with
//      data-atlas-shift="bleed" (BLD-84).
//   4. Content sized to the window (width:100vw, or a width a script read from the window) can't
//      shrink with the margin, so it runs past the right edge by the sidebar width. Such boxes are
//      narrowed to end at the window's edge (data-atlas-fit, data-atlas-wide; BLD-105), and only when
//      they are still the whole reason the page scrolls sideways, the same stylesheet clips sideways
//      overflow on <body> (BLD-61). A page with its own wide content still scrolls sideways, and the
//      rule loses to any body rule of the site's.
//   5. Where a site runs past the right edge beside Atlas and did not at the full window, its readable
//      stylesheets' width media queries are raised by the sidebar width so it picks the layout for the
//      room it has (BLD-105, fitMedia()). The raise is kept only if less then runs past the edge and the
//      site's heading is not pushed down by panels its scripts would have tucked away (BLD-107); it is
//      put back when Atlas hides.
//   6. A box that still runs past the right edge (a table, an ad frame, or a column with a minimum
//      width, laid out for the whole window) is scaled down to end at the window's edge, never below
//      ZOOM_MIN (data-atlas-zoom). A dialog centred on the window is centred beside Atlas (BLD-107).
// It never reads or edits the site's content, and restyles only as above. Everything the sidebar
// shows lives inside the iframe, which the site cannot see into.
//
// Width, fold and show/hide come from chrome.storage.local['atlas.sidebar'], written by
// the service worker. The resize handle is the only thing here that writes: it sends
// atlas.sidebar.set { width } when a drag ends.
(() => {
  if (window.top !== window) return;
  // An update orphans the old script: its element and margin stay, but its chrome.runtime is dead.
  // A live copy injected again still has the guard and is left alone; a dead copy is replaced, and a
  // fresh isolated world (where the guard is invisible) removes what the dead copy left behind.
  if (globalThis.__atlasOnPageSidebar && chrome.runtime?.id) return;
  // A copy orphaned by an update puts the site's media queries back when asked (see fitMedia()).
  const RETIRE = 'atlas-sidebar-retire';
  document.dispatchEvent(new CustomEvent(RETIRE));
  const stale = [...document.querySelectorAll('atlas-sidebar, atlas-peek')];
  if (stale.length) {
    // Removing one outright does not work for a copy orphaned by an update: its mutation observer is
    // still alive and puts its host back. Keeping it connected inside a hidden shadow tree leaves the
    // page with one visible sidebar while the dead copy harmlessly keeps hold of its own element.
    let retiredRoot = null;
    for (const el of stale) {
      if (!retiredRoot) {
        const retired = document.createElement('atlas-retired');
        retired.style.cssText = 'display:none !important';
        document.documentElement.append(retired);
        retiredRoot = retired.attachShadow({ mode: 'closed' });
      }
      retiredRoot.append(el);
    }
    document.documentElement.style.removeProperty('margin-left');
    for (const el of document.querySelectorAll('[data-atlas-shift]')) {
      el.removeAttribute('data-atlas-shift');
      el.removeAttribute('data-atlas-left');
      el.removeAttribute('data-atlas-ml');
      el.removeAttribute('data-atlas-w');
      el.removeAttribute('data-atlas-zin');
    }
    // Its narrowed boxes too: this copy's rules would otherwise apply to them at the old copy's widths.
    for (const el of document.querySelectorAll('[data-atlas-wide], [data-atlas-fit], [data-atlas-zoom]')) {
      el.removeAttribute('data-atlas-wide');
      el.removeAttribute('data-atlas-fit');
      el.removeAttribute('data-atlas-zoom');
    }
  }
  const type = document.contentType || 'text/html';
  if (!/html/i.test(type)) return; // JSON, images, PDFs and plain text get no sidebar
  // Set only where the sidebar can be drawn: the toolbar button reads it to tell a page it can show or
  // hide Atlas on from one where nothing would show (BLD-103).
  globalThis.__atlasOnPageSidebar = true;

  const KEY = 'atlas.sidebar';
  const MIN = 200;
  const MAX = 480;
  // 240 and 340 (Drew, 2026-11-27: "far too much of the main page"): the narrow end of what Arc,
  // Edge and Chrome's own side panel use, so the site keeps most of the window.
  const DEFAULT = 240;
  const STRIP = 52;
  // The note panel: a Page written beside the site, between the rail and the site (Drew, 2026-11-20).
  const NOTE_MIN = 260;
  const NOTE_MAX = 720;
  // 300 by default (Drew, 2026-11-28: 340 still looked too thick beside the site).
  const NOTE_DEFAULT = 300;
  // Below SITE_MIN pixels left for the site, an open note tucks the project list to its strip, so a
  // 1440-wide window keeps 1440 - 52 - 300 = 1088 for the site.
  const SITE_MIN = 960;
  // In a window too small for the strip, the note and SITE_ROOM, the note narrows toward NOTE_MIN
  // instead of floating over the site (Drew, 2026-11-28: a note lying over YouTube at 1100 "looks so
  // weird"). Sites have their own layout for narrow windows; a panel on top of one looks broken.
  const SITE_ROOM = 800;
  // A Page in its own tab (the one Atlas page that loads this script) is built for any width, so the note
  // always sits beside them and never covers them.
  const OWN = location.protocol === 'chrome-extension:';
  // A Page open in its own tab never opens again in the note panel beside itself.
  const SELF = OWN && /\/pages\/page\.html$/.test(location.pathname) ? new URLSearchParams(location.search).get('id') : null;

  let host = null;
  let frame = null;
  let handle = null;
  let noteFrame = null;
  let noteGrip = null;
  let shownNote = null; // the page id the note frame holds now
  let current = null;
  let applied = -1;
  let dragging = false;
  let saved = null; // the page's own inline margin-left, put back when Atlas steps aside
  let shiftCss = null; // <style> in <atlas-sidebar>'s light DOM: applies to the page, adds no other node
  let clipped = false; // body's sideways overflow is clipped because 100vw content runs under the sidebar
  let lastWide = -1; // the scroll width last found to be the page's own, so it is not measured again
  let retired = false; // orphaned by an update and replaced: this copy no longer touches the page
  const SHIFT = 'data-atlas-shift';
  const SHIFT_LEFT = 'data-atlas-left';
  const SHIFT_ML = 'data-atlas-ml';
  const SHIFT_W = 'data-atlas-w';
  const FIT = 'data-atlas-fit';
  const ZOOM = 'data-atlas-zoom';
  const ZIN = 'data-atlas-zin'; // on a moved bar inside a scaled box: the scale its move is divided by
  const unmark = el => { el.removeAttribute(SHIFT); el.removeAttribute(SHIFT_LEFT); el.removeAttribute(SHIFT_ML); el.removeAttribute(SHIFT_W); el.removeAttribute(ZIN); };
  const unfit = el => { el.removeAttribute(FIT); fitted.delete(el); };
  const EDGE = 24; // px: how far from the left edge a panel can sit and still count as pinned to it

  function normalize(value) {
    const width = Number.isFinite(value?.width) ? Math.round(Math.max(MIN, Math.min(MAX, value.width))) : DEFAULT;
    const noteWidth = Number.isFinite(value?.noteWidth) ? Math.round(Math.max(NOTE_MIN, Math.min(NOTE_MAX, value.noteWidth))) : NOTE_DEFAULT;
    const note = typeof value?.note === 'string' && value.note && value.note !== SELF ? value.note : null;
    // The list starts as its strip and opens on a click, never on hover (Drew, 2026-11-28); someone
    // who opens it has folded: false saved.
    return { shown: value?.shown !== false, folded: value?.folded !== false, width, note, noteWidth, bare: value?.bare === true };
  }
  // With a note open on a site, the project list tucks to its 52px strip whenever the full rail would
  // leave the site too little room, so the note sits beside the site instead of over it. The strip's
  // unfold button keeps the list wide for this note (keepWide), and both then push the site.
  let keepWide = false;
  // Until the sidebar page has loaded, the frame still holds a blank page of the site's own origin,
  // and a message for the extension's origin would only log a warning; the load handler sends it.
  let frameReady = false;
  let sentTuck = null;
  const tucks = s => !OWN && Boolean(s.note) && !s.bare && !s.folded && !keepWide && window.innerWidth - s.width - s.noteWidth < SITE_MIN;
  // "Just the note" (bare): with a note open, the project strip steps aside and only the note shows.
  // Closing the note brings the strip back.
  const bareNote = s => Boolean(s.note) && s.bare;
  const rail = s => (bareNote(s) ? 0 : s.folded || tucks(s) ? STRIP : s.width);
  // The width the note is drawn at: the saved width, narrowed in a small window so the site keeps
  // SITE_ROOM, never under NOTE_MIN. The saved width is untouched, so a wider window gets it back.
  const noteW = s => (OWN ? s.noteWidth : Math.max(NOTE_MIN, Math.min(s.noteWidth, window.innerWidth - rail(s) - SITE_ROOM)));
  const space = s => (!s.shown || document.fullscreenElement ? 0 : rail(s) + (s.note ? noteW(s) : 0));

  function build() {
    host = document.createElement('atlas-sidebar');
    host.style.cssText = 'all:initial !important;position:fixed !important;top:0 !important;left:0 !important;bottom:0 !important;'
      + 'height:100vh !important;z-index:2147483647 !important;display:block !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      [hidden] { display: none !important; } /* the iframe rule below sets display, which would beat the hidden attribute */
      iframe { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0; display: block; color-scheme: light dark; background: transparent; }
      iframe.note { background: Canvas; border-right: 1px solid rgba(127, 127, 127, .28); box-sizing: border-box; }
      .grip { position: absolute; top: 0; left: 0; width: 6px; height: 100%; cursor: col-resize; z-index: 1; touch-action: none; }
      .grip:hover, .grip.on { background: rgba(29, 79, 145, .35); }
      .shield { position: absolute; inset: 0; display: none; cursor: col-resize; }
      .grip.on ~ .shield { display: block; }`;
    frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('onpage/sidebar.html');
    // A reloaded sidebar page starts wide: tell it again.
    frame.addEventListener('load', () => { frameReady = true; sentTuck = null; if (current) tellTuck(tucks(current)); });
    frame.title = 'Atlas sidebar';
    frame.setAttribute('allowtransparency', 'true');
    handle = document.createElement('div');
    handle.className = 'grip';
    handle.title = 'Drag to resize';
    noteFrame = document.createElement('iframe');
    noteFrame.className = 'note';
    noteFrame.title = 'Atlas note';
    noteFrame.hidden = true;
    noteGrip = document.createElement('div');
    noteGrip.className = 'grip';
    noteGrip.title = 'Drag to resize the note';
    noteGrip.hidden = true;
    const shield = document.createElement('div');
    shield.className = 'shield';
    root.append(style, frame, noteFrame, handle, noteGrip, shield);
    shiftCss = document.createElement('style');
    host.append(shiftCss);
    wireResize(handle, 'width', MIN, MAX, DEFAULT);
    wireResize(noteGrip, 'noteWidth', NOTE_MIN, NOTE_MAX, NOTE_DEFAULT);
  }

  // Places the rail, the note and their grips inside <atlas-sidebar>, and loads the note's page
  // only when the page id changes, so a resize never reloads what is being typed.
  // The sidebar page draws itself as the strip while tucked; it is told, since it cannot see the window.
  function tellTuck(on) {
    if (on === sentTuck || !frameReady || !frame?.contentWindow) return;
    sentTuck = on;
    frame.contentWindow.postMessage({ atlasTucked: on }, new URL(chrome.runtime.getURL('')).origin);
  }

  function layout(s) {
    const r = rail(s);
    frame.style.width = `${r}px`;
    frame.hidden = r === 0;
    handle.style.left = `${r - 3}px`;
    handle.hidden = r === 0 || s.folded || tucks(s);
    tellTuck(tucks(s));
    const open = Boolean(s.note);
    const nw = noteW(s);
    host.style.setProperty('width', `${r + (open ? nw : 0)}px`, 'important');
    noteFrame.hidden = !open;
    noteGrip.hidden = !open;
    if (open) {
      noteFrame.style.left = `${r}px`;
      noteFrame.style.width = `${nw}px`;
      noteGrip.style.left = `${r + nw - 3}px`;
    }
    if (s.note === shownNote) return;
    shownNote = s.note;
    if (open) noteFrame.src = chrome.runtime.getURL(`pages/page.html?id=${encodeURIComponent(s.note)}&embed=1`);
    else noteFrame.removeAttribute('src');
  }

  // --- Pinned bars --------------------------------------------------------------------
  // A fixed element is placed against the window, and an absolute one with no positioned
  // ancestor against the initial containing block, which is window-sized too; html's margin
  // moves neither. "span" bars reach both window edges: they get left = sidebar width and
  // keep right:0. "move" elements start left of the sidebar's edge without spanning: their
  // own left (kept in data-atlas-left) plus the sidebar width. Moving by left, not
  // transform, keeps fixed children of a moved element pinned to the window.
  function pinned(el, s) {
    if (s.position === 'fixed') return fixedToWindow(el);
    if (s.position !== 'absolute' || el.offsetParent !== document.body) return false;
    return getComputedStyle(document.body).position === 'static' && getComputedStyle(document.documentElement).position === 'static';
  }

  // A transform, filter, perspective or containment on an ancestor makes that ancestor the box a fixed
  // child is placed in, so the child moves with it and needs no shift of its own.
  function fixedToWindow(el) {
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.transform !== 'none' || s.translate !== 'none' || s.rotate !== 'none' || s.scale !== 'none'
        || s.perspective !== 'none' || s.filter !== 'none' || s.backdropFilter !== 'none'
        || /transform|translate|rotate|scale|perspective|filter/.test(s.willChange)
        || /paint|layout|strict|content/.test(s.contain) || (s.containerType && s.containerType !== 'normal')) return false;
    }
    return true;
  }

  // A pinned bar can be hidden when the page first loads and shown later by an attribute Atlas does not
  // watch (YouTube's mini guide appears when the app element gains an attribute of its own). Chrome
  // reports the first size change of an observed element, so each one found undrawn is checked again
  // the moment it gets a size, then let go.
  // Watched elements are kept in a set so removed ones and a hidden sidebar can let them go: a hidden
  // element taken off the page gets no further size change, so the callback alone would never release it.
  const watching = new Set();
  const release = el => { watching.delete(el); undrawn.unobserve(el); };
  const undrawn = new ResizeObserver(entries => {
    let any = false;
    for (const { target, contentRect } of entries) {
      const empty = !contentRect.width && !contentRect.height;
      if (empty && !target.getClientRects().length) { if (!target.isConnected) release(target); continue; } // still hidden: keep watching
      release(target);
      if (empty) continue; // shown but has no size of its own: nothing to move
      if (applied > 0 && target.isConnected) { mark(target); any = true; }
    }
    if (any) fit();
  });

  // Gmail and other script-sized apps write width: <window width>px onto a root container. html's
  // margin cannot shrink a pixel width, so without this their right edge runs out of the window
  // (Drew on Gmail, 2026-12-01). Only inline pixel widths are candidates; computed style is read
  // for those few elements only, to leave fixed bars to mark().
  const fitted = new Set();
  const FIT_SCAN_LIMIT = 800;
  const nearWindow = value => Number.isFinite(value) && Math.abs(value - window.innerWidth) <= 1;
  function windowSized(el) {
    if (!el.isConnected || el === host || el === peekEl) return false;
    const width = parseFloat(el.style.width);
    const minWidth = parseFloat(el.style.minWidth);
    if (!nearWindow(width) && !nearWindow(minWidth)) return false;
    return getComputedStyle(el).position !== 'fixed';
  }
  function scanWindowFit(root) {
    if (applied <= 0) {
      for (const el of [...fitted]) unfit(el);
      return;
    }
    const candidates = new Set([...fitted]);
    if (root?.nodeType === 1) {
      if (root.matches?.('[style*="width"]')) candidates.add(root);
      let count = candidates.size;
      for (const el of root.querySelectorAll?.('[style*="width"]') || []) {
        if (count++ >= FIT_SCAN_LIMIT) break;
        candidates.add(el);
      }
    }
    for (const el of candidates) {
      if (windowSized(el)) {
        el.setAttribute(FIT, '');
        fitted.add(el);
      } else unfit(el);
    }
  }

  function mark(el) {
    if (el === host || el.hasAttribute(SHIFT)) return;
    const s = getComputedStyle(el);
    if (s.position !== 'fixed' && s.position !== 'absolute') return;
    if (!pinned(el, s)) return;
    const left = parseFloat(s.left);
    if (!Number.isFinite(left)) return; // placed from the right edge, so it never starts under the sidebar
    const r = el.getBoundingClientRect(); // where it is drawn, transforms included
    if (!r.width && !r.height) { watching.add(el); undrawn.observe(el); return; } // not drawn yet; marked once it shows
    const wide = document.documentElement.clientWidth;
    // A bar as wide as the window spans it wherever it starts. One placed where it would sit in the page
    // (left: auto) inside a box already moved over (YouTube's top bar in its app shell, checked again
    // after a class change) starts at the sidebar's edge, yet still runs past the window by its width.
    if (r.left <= applied + 1 && r.width >= wide - 2) { el.setAttribute(SHIFT, 'span'); return; }
    // A dialog or banner centred on the window (CNN's consent box, whose script sets left from the
    // window's width) is centred in the room beside Atlas instead, and narrowed to it if it is wider.
    // Its left, margin and width are all written, so where it lands does not depend on how the site
    // centred it (left: 50% and a transform, inset: 0 and auto margins, or a script's left).
    if (s.position === 'fixed' && r.width < wide - 2 && Math.abs(r.left + r.right - wide) <= 2 && el.offsetWidth) {
      const room = wide - applied;
      const width = Math.min(el.offsetWidth, room);
      const target = applied + (room - width) / 2;
      el.setAttribute(SHIFT_LEFT, `${Math.round((left + target - r.left) * 100) / 100}px`);
      el.setAttribute(SHIFT_ML, s.marginLeft);
      el.setAttribute(SHIFT_W, `${width}px`);
      el.setAttribute(SHIFT, 'center');
      return;
    }
    if (r.left >= applied) return;
    if (r.left <= 1 && r.right >= wide - 2) { el.setAttribute(SHIFT, 'span'); return; }
    // A menu, tooltip or popover that a script placed next to its button (inline left or transform
    // worked out from the button's position on screen) already sits where the page wants it, so
    // it is left alone. A panel pinned near the page's left edge is moved over.
    const tx = s.transform === 'none' ? 0 : new DOMMatrixReadOnly(s.transform).m41;
    const scripted = el.style.left || el.style.transform || el.style.translate || el.style.inset || el.style.insetInlineStart;
    if (scripted && left + tx > EDGE) return;
    el.setAttribute(SHIFT_LEFT, `${left}px`);
    el.setAttribute(SHIFT, 'move');
  }

  // A width change re-marks from scratch: with the markers off every element is measured where the
  // page drew it, so one moved under a wider sidebar is let go once the sidebar no longer covers it (BLD-62).
  // The rules go off too while it measures, exactly as on a fresh load. Left on, the old width's rule
  // would move a box the moment it is marked again (YouTube's app shell), and a bar placed inside it
  // (YouTube's top bar, left: auto) would be measured there and moved a second time (BLD-104).
  // Boxes that still run past the right edge are scaled (zoomFit()) once the rules are on and before
  // bleed(); refit() skips that while it decides whether raising the site's media queries helps, so the
  // raise is judged on the unscaled page.
  function remark(withBleed = true, withZoom = true) {
    if (shiftCss) shiftCss.textContent = '';
    for (const el of document.querySelectorAll(`[${SHIFT}]`)) unmark(el);
    for (const el of document.querySelectorAll(`[${WIDE}]`)) unwide(el);
    for (const el of document.querySelectorAll(`[${ZOOM}]`)) el.removeAttribute(ZOOM);
    if (document.body) scan(document.body, false);
    shiftRules(applied);
    if (withZoom) zoomFit();
    if (withBleed && document.body) bleed(document.body);
  }

  // bleed() measures where the pinned bars are drawn once moved, so it runs only while the rules for the
  // current width are on: apply() marks the bars, writes the rules, and then calls it itself. It runs
  // after window-wide boxes are narrowed, so what it moves is measured at the width it keeps.
  function scan(root, withBleed = true) {
    if (applied <= 0 || !root || root.nodeType !== 1) return;
    mark(root);
    for (const el of root.querySelectorAll('*')) mark(el);
    scanWindowFit(root);
    scanWide(root);
    if (withBleed) bleed(root);
  }

  // --- Parts placed by the window's width (BLD-84) ----------------------------------------
  // html's margin narrows the page, but the window keeps its width, so whatever a site places with
  // it can land left of where the page now starts, under the sidebar: a 100vw header pulled out of
  // its column with calc(50% - 50vw) (Reddit), or a column a media query placed for the whole
  // window with its logo hanging left of it (Google's results). Each visible thing drawn there leads
  // to the outermost box holding it that starts left of the edge, and if that box reaches past the
  // edge, it moves right by the difference and is narrowed when it would then run past the window.
  // A positioned box moves by its own left, any other by margin-left, never by transform, which would
  // make it the box its fixed children are placed in. A box that only sits under the sidebar (an
  // off-canvas menu), one cut off by a clipping box right of the edge (a carousel's slides) and a
  // screen-reader-only link are left alone. Measured on the unmoved page (remark() takes every marker
  // off first) with the pinned bars already moved, since a bar's children move with it (Reddit's header).
  const DRAWN = new Set(['IMG', 'svg', 'VIDEO', 'CANVAS', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'IFRAME']);
  function draws(el) {
    if (DRAWN.has(el.tagName)) return true;
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return false; // the svg element itself counts, not its parts
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.data.trim()) return true;
    return false;
  }
  function bleedBox(el, edge) {
    let top = null;
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      if (a === host) return null;
      const s = getComputedStyle(a);
      // A pinned bar is mark()'s to move, but what its own children place by the window width (Reddit's
      // 100vw header inside its fixed top bar) still lands under the sidebar: the bar is where to stop.
      if (s.position === 'fixed') break;
      if (a.hasAttribute(SHIFT)) return null; // moved already
      if (s.clipPath !== 'none' || (s.clip && s.clip !== 'auto')) return null; // screen-reader-only
      const b = a.getBoundingClientRect();
      if (!b.width && !b.height) continue; // display: contents and the like
      if (b.left < edge - 1) {
        // A box a script slides about (a carousel's track) is where the site wants it.
        if (s.transform !== 'none' || s.translate !== 'none') return null;
        top = a;
      } else if (s.overflowX !== 'visible' && b.left > edge + 1) return null; // cut off by design, by a box right of the edge
      // A clipping box that starts where the page starts (Google's search bar) clips only because the
      // window width pushed its child out, so it does not count.
    }
    return top && top.getBoundingClientRect().right > edge + 1 ? top : null;
  }
  function bleed(root) {
    const edge = applied;
    if (edge <= 0 || !root || root.nodeType !== 1 || root === host) return;
    const boxes = new Set();
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!draws(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.right <= 0 || r.left >= edge - 1) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      const box = bleedBox(el, edge);
      if (box) boxes.add(box);
    }
    const wide = document.documentElement.clientWidth;
    // A part that hangs left of the column it is placed against (Google's logo, absolute against its
    // search bar) keeps its spacing when the column moves with it, so the column is what moves.
    const by = new Map();
    for (const box of [...boxes]) {
      if (getComputedStyle(box).position !== 'absolute') continue;
      const col = box.offsetParent;
      if (!col || col === document.body || col === document.documentElement || col.hasAttribute(SHIFT)) continue;
      if (getComputedStyle(col).position === 'fixed' || col.getBoundingClientRect().left < edge - 1) continue;
      boxes.delete(box);
      boxes.add(col);
      by.set(col, Math.ceil(edge - box.getBoundingClientRect().left));
    }
    const outer = [...boxes].filter(b => ![...boxes].some(o => o !== b && o.contains(b)));
    const moves = outer.map(el => {
      const s = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      const dx = by.get(el) ?? Math.ceil(edge - b.left);
      if (dx <= 0 || dx > edge) return null;
      const how = (s.position === 'absolute' || s.position === 'relative') && Number.isFinite(parseFloat(s.left))
        ? [SHIFT_LEFT, parseFloat(s.left) + dx] : [SHIFT_ML, parseFloat(s.marginLeft) + dx];
      // An absolute box keeps its width when its left changes (right is let go), as does one sized by
      // the window; either is narrowed to end at the window's right edge.
      const keep = s.position === 'absolute' || b.right + dx > wide + 1;
      return { el, how, width: keep ? Math.min(b.width, wide - (b.left + dx)) : null };
    }).filter(Boolean);
    for (const { el, how, width } of moves) { // measured first, moved after, so one move never skews another's numbers
      el.setAttribute(how[0], `${how[1]}px`);
      if (width !== null) el.setAttribute(SHIFT_W, `${Math.max(0, Math.floor(width))}px`);
      el.setAttribute(SHIFT, 'bleed');
    }
  }

  // --- Sites laid out for the whole window (BLD-105) ---------------------------------------
  // An extension cannot make the window narrower for a site: its media queries, 100vw boxes and scripts
  // still see the whole window, so the layout it picks can be too wide for what Atlas leaves. Two
  // things can still be done:
  //  1. Boxes as wide as the window (100vw, or a width a script read from the window, an ad frame
  //     included) run past the right edge by Atlas's width. Each is narrowed to the room right of the
  //     sidebar (data-atlas-wide). A box clipped by a narrower one (a carousel's track), moved by a
  //     transform, or pinned to the window (or inside a bar that is) is left alone.
  //  2. Media queries, where beside Atlas more runs past the right edge than did at the full window
  //     (CNN, with html and body overflow: hidden, lost Sign in and its right column; MDN's header ran
  //     off the edge). Every width a stylesheet's media query tests is raised by Atlas's width, so
  //     (min-width: 1120px) becomes (min-width: calc(1120px + 352px)), true exactly when the site has
  //     1120px beside Atlas, and the site picks the layout for the room it really has. A site's scripts
  //     (innerWidth, matchMedia) still see the whole window, though: Wikipedia's keep its contents and
  //     Appearance panels pinned, and its narrow layout then stacks them above the article. So on a page
  //     that can still scroll sideways the raise is kept only if its heading stays where it was, and on
  //     every page only if less then runs past the edge (BLD-107); otherwise it is put back, and not tried
  //     again until Atlas's width or the page's stylesheets change. Only stylesheets Chrome lets a script
  //     read (the site's own and inline ones, not another origin's) can change; each query's own text is
  //     kept and put back when Atlas hides. Atlas's own pages are left alone.
  //  3. What still runs past the right edge after that is scaled down (zoomFit()).
  const WIDE = 'data-atlas-wide';
  const unwide = el => el.removeAttribute(WIDE);
  const own = new WeakMap(); // MediaList -> the site's own text, to shift from and put back
  const walked = new WeakMap(); // CSSStyleSheet -> how many rules it had when last walked
  let mediaPx = 0;
  let raised = false; // the site's media queries are raised by Atlas's width
  let natural = 0; // how far the page ran past the right edge at the full window, before Atlas pushed it
  // How far the page runs past the right edge: the window's sideways overflow, or body's own when body
  // is the box that clips it (html and body both overflow: hidden).
  const overflowRight = () => {
    const html = document.documentElement;
    const body = document.body;
    return Math.max(0, html.scrollWidth - html.clientWidth, body ? body.scrollWidth - body.clientWidth : 0);
  };
  const cuts = el => { const x = el ? getComputedStyle(el).overflowX : 'visible'; return x === 'hidden' || x === 'clip'; };
  // Measured with Atlas's own sideways clip off (apply() and flush() call it before fit() decides it).
  const overflowsBeside = () => !OWN && !clipped && overflowRight() > natural + 1;
  function raiseMedia(px) {
    if (OWN) return false;
    raised = true;
    return fitMedia(px);
  }
  function lowerMedia() {
    if (!raised) return;
    raised = false;
    fitMedia(0);
  }
  // Where the page's first visible heading starts, in page coordinates (null when it has none).
  function headTop() {
    for (const h of document.querySelectorAll('h1')) {
      const r = h.getBoundingClientRect();
      if (r.height) return r.top + window.scrollY;
    }
    return null;
  }
  // Raises the media queries and keeps the raise only if it helps (see above). Returns whether it did.
  let raiseAt = -Infinity; // when a raise was last tried: late content tries at most once a second
  let raiseLater = 0;
  let raiseTried = ''; // Atlas's width and the stylesheet count at the last raise that did not help
  function tryRaise(px) {
    const tried = `${px}:${window.innerWidth}:${document.styleSheets.length}`;
    if (OWN || raised || raiseTried === tried) return false;
    raiseAt = performance.now();
    if (document.querySelector(`[${ZOOM}]`)) remark(true, false); // both measured on the unscaled page
    const before = overflowRight();
    const hides = cuts(document.documentElement) || cuts(document.body);
    const head = hides ? null : headTop();
    if (raiseMedia(px)) {
      remark(true, false);
      const now = head === null ? null : headTop();
      const pushed = now !== null && now - head > Math.max(200, window.innerHeight / 4);
      if (overflowRight() < before - 1 && !pushed) return true;
      raiseTried = tried;
      lowerMedia();
      remark(true, false);
      return false;
    }
    // Nothing readable to raise (another origin's stylesheets): nothing changed, so nothing to measure.
    raiseTried = tried;
    raised = false;
    return false;
  }

  // --- Boxes laid out for the whole window that still do not fit (BLD-107) -----------------
  // A box with a minimum width (Amazon's 1000px header and page, LinkedIn's 1128px column), a fixed-size
  // ad frame (ESPN's 1280px banner) or a table a column too narrow for it holds (Wikipedia beside its
  // pinned Contents and Appearance panels) fits the whole window but runs past the right edge beside
  // Atlas, and the site has no layout for the narrower room its scripts cannot see. Each such box is
  // scaled down (CSS zoom), the way Chrome's own page zoom would fit it, so the page stops scrolling
  // sideways and nothing is cut off: one that starts where its column does is scaled to end at the
  // window's edge, and one centred in a slot narrower than it (ESPN's frame) to fit that slot.
  // Only on a page that did not run past the edge at the full window, only the outermost box that runs
  // past it (its parent ends inside the window), one at least half as wide as the room, never below
  // ZOOM_MIN (smaller would be hard to read: such a page keeps scrolling sideways), and never a box that
  // is pinned, inside a box Atlas pins or narrows, transformed, or clipped by an ancestor. remark() runs
  // it with the shift rules on and before bleed(), which would otherwise move a column for a box hanging
  // out of it.
  const ZOOM_MIN = 0.75;
  let zoomChecked = -Infinity;
  let zoomLater = 0;
  function zoomFit(now = true) {
    if (applied <= 0 || OWN || dragging || !document.body || natural > 1) return;
    if (!now) {
      const t = performance.now();
      if (t - zoomChecked < 500) {
        if (!zoomLater) zoomLater = setTimeout(() => { zoomLater = 0; if (applied > 0 && !retired) { zoomFit(false); fit(); } }, 500 - (t - zoomChecked));
        return;
      }
      zoomChecked = t;
    }
    // A box scaled to fit can still hold one that does not (a column, then a frame in it): a second
    // pass, and a third, look again.
    for (let pass = 0; pass < 3 && overflowRight() > 1; pass += 1) if (!zoomPass()) break;
  }
  // How much the boxes around el are already scaled.
  const zoomOf = el => {
    let zoom = 1;
    for (let a = el.parentElement?.closest(`[${ZOOM}]`); a; a = a.parentElement?.closest(`[${ZOOM}]`)) zoom *= Number(a.getAttribute(ZOOM)) || 1;
    return zoom;
  };
  function zoomPass() {
    const wide = document.documentElement.clientWidth;
    const room = wide - applied;
    const found = [];
    // The room a box can be scaled into, or null: from its own left edge to the window's, or, for one
    // centred in a narrower parent, that parent's width about its centre, inside the room beside Atlas.
    const bounds = (r, pr) => {
      const mid = (pr.left + pr.right) / 2;
      if (r.width > pr.width + 1 && Math.abs((r.left + r.right) / 2 - mid) <= 1) {
        const half = Math.min(mid - Math.max(pr.left, applied), Math.min(pr.right, wide) - mid);
        return half > 0 ? [mid - half, mid + half] : null;
      }
      return r.left >= applied - 1 ? [r.left, wide] : null;
    };
    for (const el of document.body.querySelectorAll('*')) {
      if (el === host || el === peekEl || el.hasAttribute(ZOOM)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= wide + 1 || r.width < room / 2 || r.width > window.innerWidth + 1) continue;
      const parent = el.parentElement;
      const pr = parent.getBoundingClientRect();
      if (parent !== document.body && pr.right > wide + 1) continue;
      if (found.some(([f]) => f.contains(el))) continue;
      const s = getComputedStyle(el);
      if (s.position === 'fixed' || (s.display === 'inline' && el.localName !== 'iframe')
        || s.transform !== 'none' || s.translate !== 'none') continue;
      // A column bleed() moved is in flow like any other; a pinned bar or a narrowed box is not.
      if (el.closest(`[${SHIFT}]:not([${SHIFT}="bleed"]), [${WIDE}], [${FIT}]`)) continue;
      // A bar Atlas moves inside it (Amazon's search suggestions, pinned under its header) is moved by a
      // length the scale would shrink too, so it is told the scale and divides by it (ZIN). Only plain
      // moves can; a box holding any other kind is left at its size.
      const marked = [...el.querySelectorAll(`[${SHIFT}]`)];
      if (marked.some(m => !/^(span|move)$/.test(m.getAttribute(SHIFT)))) continue;
      let cut = false;
      for (let a = parent; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible' && a.getBoundingClientRect().right <= wide + 1) { cut = true; break; }
      }
      if (cut) continue;
      const fits = bounds(r, pr);
      if (!fits) continue;
      const zoom = Math.floor(((fits[1] - fits[0]) / r.width) * 1000) / 1000;
      const outer = zoomOf(el);
      if (zoom * outer >= ZOOM_MIN) found.push([el, zoom, marked, fits, outer]);
    }
    // A moved bar inside divides by every scale around it.
    const scale = (el, zoom, marked, outer) => {
      if (zoom === null) el.removeAttribute(ZOOM); else el.setAttribute(ZOOM, String(zoom));
      for (const m of marked) m.setAttribute(ZIN, String((zoom ?? 1) * outer));
    };
    for (const [el, zoom, marked, , outer] of found) scale(el, zoom, marked, outer); // measured first, scaled after
    // Borders and rounding do not scale exactly (a 1px border stays 1px), so each is measured again and
    // scaled once more by what it still runs past; one that would then be too small goes back to its size.
    for (const [el, zoom, marked, [lo, hi], outer] of found) {
      const r = el.getBoundingClientRect();
      if (r.right <= hi + 0.5 && r.left >= lo - 0.5) continue;
      const again = Math.floor(zoom * ((hi - lo) / r.width) * 1000) / 1000 - 0.001;
      scale(el, again * outer >= ZOOM_MIN ? again : null, marked, outer);
    }
    return found.length > 0;
  }
  const WIDTH_FEATURE = /(^|[^\w-])(min-|max-)?width\b/i;
  // Raises each width in each (feature) that tests the width. A feature already written with calc()
  // is left as it is.
  const shiftQuery = (text, px) => text.replace(/\(([^()]*)\)/g, (group, inner) => (WIDTH_FEATURE.test(inner)
    ? `(${inner.replace(/(\d*\.?\d+)(px|em|rem)\b/gi, `calc($1$2 + ${px}px)`)})`
    : group));
  function shiftList(list, px) {
    let text = own.get(list);
    if (text === undefined) {
      text = list.mediaText;
      if (!WIDTH_FEATURE.test(text)) return false;
      own.set(list, text);
    }
    const next = px > 0 ? shiftQuery(text, px) : text;
    if (list.mediaText === next || (px > 0 && next === text)) return false;
    list.mediaText = next;
    // A query Chrome cannot read back becomes "not all" and would turn its rules off: keep the site's own.
    if (px > 0 && list.mediaText === 'not all' && text !== 'not all') list.mediaText = text;
    return true;
  }
  function walkRules(rules, px) {
    let changed = false;
    for (const rule of rules) {
      if (rule.type === 1 && !rule.cssRules?.length) continue; // a plain style rule: the usual case, kept cheap
      if (rule.media && shiftList(rule.media, px)) changed = true;
      if (rule.styleSheet && walkSheet(rule.styleSheet, px)) changed = true; // @import
      if (rule.cssRules && walkRules(rule.cssRules, px)) changed = true; // @media, @supports, @layer, nesting
    }
    return changed;
  }
  function walkSheet(sheet, px) {
    let rules;
    try { rules = sheet.cssRules; } catch { return false; } // another origin's: Chrome keeps it from scripts
    if (!rules || sheet.ownerNode === shiftCss) return false;
    walked.set(sheet, rules.length);
    let changed = sheet.media?.length ? shiftList(sheet.media, px) : false;
    if (walkRules(rules, px)) changed = true;
    return changed;
  }
  // full: every stylesheet, for a new width; otherwise only stylesheets added or grown since the last walk.
  function fitMedia(px, full = true) {
    if (OWN) return false;
    if (full) mediaPx = px;
    let changed = false;
    for (const sheet of document.styleSheets) {
      if (!full) {
        let count;
        try { count = sheet.cssRules.length; } catch { continue; }
        if (walked.get(sheet) === count) continue;
      }
      if (walkSheet(sheet, mediaPx)) changed = true;
    }
    return changed;
  }

  // Called by remark() with the shift rules off, so each box is measured as the site drew it, and by
  // scan() for an added subtree with them on, where only boxes not yet narrowed are added.
  function scanWide(root) {
    if (applied <= 0 || OWN || !root || root.nodeType !== 1) return;
    const wide = document.documentElement.clientWidth;
    const lo = wide - 1;
    const hi = window.innerWidth + 1;
    const found = [];
    const inside = new Map(); // element -> already cut off by an ancestor that ends inside the window
    const clippedInside = el => {
      const chain = [];
      let hit = false;
      for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        if (inside.has(a)) { hit = inside.get(a); break; }
        chain.push(a);
        if (getComputedStyle(a).overflowX !== 'visible' && a.getBoundingClientRect().right <= wide + 1) { hit = true; break; }
      }
      for (const a of chain) inside.set(a, hit);
      return hit;
    };
    // <html> itself sized to the window (CNN's width: 100vw) starts at the margin and so runs past the
    // right edge by all of it, which also hid from tryRaise() what raising its media queries saved.
    const html = document.documentElement;
    if (root === document.body && !html.hasAttribute(WIDE)) {
      const r = html.getBoundingClientRect();
      if (r.width >= lo && r.width <= hi && r.right > wide + 1) found.push([html, Math.max(0, wide - applied)]);
    }
    const all = root === document.body ? root.querySelectorAll('*') : [root, ...root.querySelectorAll('*')];
    for (const el of all) {
      if (el === host || el === peekEl || el.hasAttribute(WIDE) || el.hasAttribute(FIT) || el.hasAttribute(SHIFT) || el.hasAttribute(ZOOM)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < lo || r.width > hi || r.right <= wide + 1) continue;
      const s = getComputedStyle(el);
      // Plain inline text takes no width; a frame (ESPN's 1280px ad) does.
      if (s.position === 'fixed' || (s.display === 'inline' && el.localName !== 'iframe') || s.transform !== 'none' || s.translate !== 'none') continue;
      // Inside a pinned bar Atlas moves, it moves and narrows with the bar.
      if (el.parentElement?.closest(`[${SHIFT}]`) || clippedInside(el)) continue;
      // One that starts left of the edge (centred in a column too narrow for it, or pulled out of its
      // column) gets the room right of the edge; the site's centring or bleed() puts it there.
      found.push([el, Math.max(0, Math.floor(wide - Math.max(r.left, applied)))]);
    }
    for (const [el, width] of found) { // measured first, narrowed after
      el.setAttribute(WIDE, `${width}px`);
    }
  }

  // A marked element whose class or style changed (a header that docks back into the page, a popup
  // moved to another button) loses its marker, and scan() marks it again if it still needs one.
  function recheck(el) {
    if (el.hasAttribute(SHIFT)) unmark(el);
    if (el.hasAttribute(WIDE)) unwide(el);
  }

  // The moves sit in a cascade layer: an !important rule in a layer beats every !important rule a site
  // writes outside one, whatever its specificity, so a banner a site pins with an id and !important
  // (OneTrust's #onetrust-banner-sdk{left:16px !important}) still moves out from under the sidebar
  // (BLD-106). Only inline styles, which Atlas leaves to scripts, and a site's own layers rank above it.
  const LAYER = 'atlas-sidebar-shift';
  function shiftRules(px) {
    if (!shiftCss) return;
    shiftCss.textContent = px > 0
      ? `@layer ${LAYER}{`
        // min-width too: CNN's consent backdrop is min-width: 100%, which kept it as wide as the window.
        + `[${SHIFT}="span"]{left:calc(${px}px / attr(${ZIN} type(<number>), 1)) !important;right:0 !important;width:auto !important;min-width:0 !important;max-width:none !important}`
        + `[${SHIFT}="center"]{left:attr(${SHIFT_LEFT} type(<length>), 0px) !important;right:auto !important;margin-left:attr(${SHIFT_ML} type(<length>), 0px) !important;`
        + `width:attr(${SHIFT_W} type(<length>), auto) !important;min-width:0 !important;max-width:none !important;box-sizing:border-box !important}`
        + `[${ZOOM}]{zoom:attr(${ZOOM} type(<number>), 1) !important}`
        + `[${FIT}]{width:calc(100vw - ${px}px) !important;min-width:0 !important}`
        + `[${SHIFT}="move"]{left:calc(attr(${SHIFT_LEFT} type(<length>), 0px) + ${px}px / attr(${ZIN} type(<number>), 1)) !important}`
        + `[${SHIFT}="bleed"][${SHIFT_LEFT}]{left:attr(${SHIFT_LEFT} type(<length>), 0px) !important;right:auto !important}`
        + `[${SHIFT}="bleed"][${SHIFT_ML}]{margin-left:attr(${SHIFT_ML} type(<length>), 0px) !important}`
        + `[${SHIFT}="bleed"][${SHIFT_W}]{width:attr(${SHIFT_W} type(<length>), auto) !important;min-width:0 !important;max-width:none !important;box-sizing:border-box !important}`
        + `[${WIDE}]{width:attr(${WIDE} type(<length>), auto) !important;min-width:0 !important;max-width:none !important;box-sizing:border-box !important}`
        + '}'
        // Outside the layer and at zero specificity (:where), so a site's own body overflow (a modal's
        // scroll lock) wins.
        + (clipped ? ':where(body){overflow-x:clip}' : '')
      : '';
  }

  // Does the page scroll sideways only because something as wide as the window sits beside the
  // sidebar? Then body's overflow-x:clip (which Chrome hands to the window, as it does any body
  // overflow) takes the sideways scroll away and cuts only the part of that element past the edge.
  // Anything else running past the edge (a page with a minimum width, a wide table) is the page's
  // own, so the page keeps scrolling as it does today. While clipped, a page change re-checks the
  // elements at most twice a second; the full check lifts the clip to measure the overflow again and
  // runs when the sidebar or the window changes size.
  let checked = 0;
  function onlyWideRunners() {
    const edge = document.documentElement.clientWidth + 1 - window.scrollX; // page coordinates
    // Sized to the window: as wide as the view, scrollbar or not. Wider ones (a 2400px table) are the page's own.
    const lo = document.documentElement.clientWidth - 1;
    const hi = window.innerWidth + 1;
    const runs = [];
    const inside = new Map(); // element → already clipped by an ancestor that ends inside the edge
    const clippedInside = el => {
      const chain = [];
      let hit = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (inside.has(a)) { hit = inside.get(a); break; }
        chain.push(a);
        if (getComputedStyle(a).overflowX !== 'visible' && a.getBoundingClientRect().right <= edge) { hit = true; break; }
      }
      for (const a of chain) inside.set(a, hit);
      return hit;
    };
    for (const el of document.body.querySelectorAll('*')) { // document order: ancestors first
      if (el.hasAttribute(SHIFT) || el.hasAttribute(FIT) || el.hasAttribute(WIDE) || el.hasAttribute(ZOOM)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= edge || r.width === 0) continue;
      // Window-sized: the part past the edge is the margin's doing. Anything narrower past the edge,
      // a runner's own button included, is real content the clip would cut off, so the page keeps scrolling.
      if (r.width >= lo && r.width <= hi) { runs.push(el); continue; }
      if (getComputedStyle(el).position === 'fixed' || clippedInside(el)) continue;
      return false;
    }
    return runs.length > 0;
  }
  function fit(full = false) {
    const html = document.documentElement;
    let need = false;
    if (applied > 0 && document.body) {
      if (clipped && !full) {
        const now = performance.now();
        if (now - checked < 500) return;
        checked = now;
        need = onlyWideRunners();
      } else {
        if (clipped) { clipped = false; shiftRules(applied); }
        const over = html.scrollWidth - html.clientWidth;
        if (over > 0 && over <= applied + 24 && (full || html.scrollWidth !== lastWide)) {
          need = onlyWideRunners();
          if (!need) lastWide = html.scrollWidth;
        }
      }
    }
    if (need === clipped) return;
    clipped = need;
    checked = performance.now();
    shiftRules(applied);
  }

  // Added elements are checked on the next frame. A class or style change re-checks the element's whole
  // subtree (a class on a wrapper can turn a header fixed), so those run at most every 200ms: a page
  // animating a wrapper's style every frame costs five passes a second, not sixty. A root inside
  // another pending root is covered by that root's pass.
  const pending = new Set();
  const changed = new Set();
  let queued = false;
  let lastChanged = 0;
  let later = 0;
  const outermost = set => [...set].filter(el => {
    if (!el.isConnected) return false;
    for (let a = el.parentElement; a; a = a.parentElement) if (set.has(a)) return false;
    return true;
  });
  // A stylesheet added or grown since the last pass gets its media queries raised too, and if that
  // changed any, the page is measured again from scratch. A CSS-in-JS library inserts rules as it
  // renders, often every frame, so stylesheets are looked at no more than every MEDIA_EVERY ms, and a
  // change in between is caught by one pass when that time is up (BLD-107).
  const MEDIA_EVERY = 300;
  let mediaChecked = -Infinity;
  let mediaLater = 0;
  function mediaChanged() {
    if (!raised || dragging) return false;
    const now = performance.now();
    if (now - mediaChecked < MEDIA_EVERY) {
      if (!mediaLater) {
        mediaLater = setTimeout(() => { mediaLater = 0; if (!queued) { queued = true; requestAnimationFrame(flush); } }, MEDIA_EVERY - (now - mediaChecked));
      }
      return false;
    }
    mediaChecked = now;
    return fitMedia(applied, false);
  }
  function flush() {
    queued = false;
    if (applied <= 0 || retired) { pending.clear(); changed.clear(); return; }
    if (mediaChanged()) {
      pending.clear();
      changed.clear();
      remark();
      fit(true);
      return;
    }
    const now = performance.now();
    const roots = new Set(pending);
    pending.clear();
    if (changed.size) {
      if (now - lastChanged >= 200) {
        lastChanged = now;
        for (const el of changed) { roots.add(el); if (el.isConnected) recheck(el); }
        changed.clear();
      } else if (!later) {
        later = setTimeout(() => { later = 0; if (!queued) { queued = true; requestAnimationFrame(flush); } }, 200 - (now - lastChanged));
      }
    }
    if (!roots.size) return;
    for (const el of outermost(roots)) scan(el);
    // Content that arrived since (a header a script builds, an ad frame) may be what no longer fits.
    if (fitLate()) return;
    fit();
  }
  function fitLate() {
    if (applied <= 0 || retired || dragging || !overflowsBeside()) return false;
    const wait = raiseAt + 1000 - performance.now();
    if (!raised && wait > 0) {
      if (!raiseLater) raiseLater = setTimeout(() => { raiseLater = 0; fitLate(); }, wait);
    } else if (!raised) {
      const tried = raiseTried;
      if (tryRaise(applied) || raiseTried !== tried) {
        // Raised, or tried and put back: either way the page was measured without scaling, so if it still
        // runs past the edge it is marked again with scaling on.
        if (overflowsBeside()) remark();
        fit(true);
        return true;
      }
    }
    zoomFit(false);
    return false;
  }
  const watcher = new MutationObserver(records => {
    let removed = false;
    for (const r of records) {
      if (r.type === 'childList') {
        if (r.target === document.documentElement && host && !host.isConnected && applied > 0) { applied = -1; apply(current); }
        if (r.target === document.documentElement && peekEl && !peekEl.isConnected && applied === 0 && current && !current.shown && !document.fullscreenElement) peek(true);
        for (const n of r.addedNodes) if (n.nodeType === 1 && n !== host) pending.add(n);
        if (r.removedNodes.length) removed = true;
      } else if (r.target !== document.documentElement && r.target !== host) changed.add(r.target);
    }
    if (removed && watching.size) for (const el of watching) if (!el.isConnected) release(el);
    if ((pending.size || changed.size) && !queued) { queued = true; requestAnimationFrame(flush); }
  });

  function attach() {
    if (!host) build();
    if (!host.isConnected) document.documentElement.append(host);
  }

  function setMargin(px) {
    const html = document.documentElement;
    if (px > 0) {
      if (saved === null) saved = { value: html.style.getPropertyValue('margin-left'), priority: html.style.getPropertyPriority('margin-left') };
      html.style.setProperty('margin-left', `${px}px`, 'important');
    } else if (saved !== null) {
      if (saved.value) html.style.setProperty('margin-left', saved.value, saved.priority);
      else html.style.removeProperty('margin-left');
      saved = null;
    }
  }

  function apply(s) {
    if (!s || retired) return;
    if (!s.note || s.note !== current?.note) keepWide = false;
    current = s;
    const px = space(s);
    if (px > 0 && host?.isConnected) layout(s);
    if (px === applied && (px === 0 || host?.isConnected)) return;
    applied = px;
    if (px === 0) {
      peek(!s.shown && !document.fullscreenElement);
      if (host) host.style.setProperty('display', 'none', 'important');
      clipped = false;
      lastWide = -1;
      setMargin(0);
      shiftRules(0);
      undrawn.disconnect(); // reopening rescans and watches again
      watching.clear();
      // Hidden: take the markers off too and put the site's media queries back, so the page is left
      // exactly as it was.
      for (const el of document.querySelectorAll(`[${SHIFT}]`)) unmark(el);
      for (const el of [...fitted]) unfit(el);
      for (const el of document.querySelectorAll(`[${WIDE}]`)) unwide(el);
      for (const el of document.querySelectorAll(`[${ZOOM}]`)) el.removeAttribute(ZOOM);
      lowerMedia();
      return;
    }
    peek(false);
    attach();
    host.style.setProperty('display', 'block', 'important');
    layout(s);
    // How far the site runs past the right edge on its own, read while Atlas is not pushing it.
    if (saved === null) natural = overflowRight();
    setMargin(px);
    lastWide = -1;
    // A resize drag only moves the rules along, and scans once, when it ends.
    if (dragging) { shiftRules(px); return; }
    refit(px);
  }

  // remark() marks against the unshifted layout, turns the rules on, then moves what bleeds. Then, if
  // the site runs past the right edge where it did not at the full window, its media queries are raised
  // and it is measured again (tryRaise() keeps the raise only if it helps). If it still runs past, it is
  // marked once more with scaling on, and fit(true) decides the sideways clip afresh.
  function refit(px) {
    clipped = false;
    if (raised) fitMedia(px);
    remark(true, false);
    if (!raised && overflowsBeside()) tryRaise(px);
    if (overflowsBeside()) remark();
    fit(true);
  }

  // One drag handler for both grips: the rail's right edge sets width, the note's sets noteWidth.
  function wireResize(grip, key, min, max, fallback) {
    let startX = 0;
    let startW = 0;
    let size = 0;
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !current || (key === 'width' && current.folded) || (key === 'noteWidth' && !current.note)) return;
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      // A note narrowed to fit a small window is dragged from the width it is drawn at.
      startW = key === 'noteWidth' ? noteW(current) : current[key];
      size = startW;
      grip.setPointerCapture(event.pointerId);
      grip.classList.add('on');
    });
    grip.addEventListener('pointermove', event => {
      if (!dragging) return;
      size = Math.round(Math.max(min, Math.min(max, startW + event.clientX - startX)));
      apply({ ...current, [key]: size });
    });
    const end = event => {
      if (!dragging) return;
      dragging = false;
      grip.classList.remove('on');
      try { grip.releasePointerCapture(event.pointerId); } catch { /* already released */ }
      refit(applied);
      let saved = Promise.resolve();
      if (size !== startW) saved = chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', [key]: size }).catch(() => {});
      // A change made elsewhere during the drag (the shortcut, another tab) was skipped above: catch up now.
      saved.then(() => chrome.storage.local.get(KEY))
        .then(r => { if (!dragging) apply(normalize(r?.[KEY])); }).catch(() => {});
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('dblclick', () => {
      apply({ ...current, [key]: fallback });
      chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', [key]: fallback }).catch(() => {});
    });
  }

  // While Atlas is hidden, one small round button stays in the bottom-left corner of every site, so
  // nobody has to remember the toolbar button or the shortcut to get it back (Drew, 2026-11-29:
  // "people are not going to remember the command"). It sits where the strip's own Hide and Settings
  // buttons were, in the column the strip's icons use, and shows the same panel icon the strip uses to
  // unfold, the way ChatGPT, Notion and Gumloop bring a hidden sidebar back. A corner keeps it off a
  // site's own menu and logo at the top left; Loom and Grammarly park their page buttons in a bottom
  // corner the same way (Mobbin references, 2026-11-29). Pointing at it widens it to say Show Atlas,
  // and a click brings the sidebar back on every site. No note pops up when Atlas hides.
  let peekEl = null;
  function peek(on) {
    if (!on) { peekEl?.remove(); return; }
    if (!peekEl) {
      peekEl = document.createElement('atlas-peek');
      peekEl.style.cssText = 'all:initial !important;position:fixed !important;left:10px !important;bottom:12px !important;'
        + 'z-index:2147483647 !important;display:block !important;';
      const root = peekEl.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>
        button { all: initial; box-sizing: border-box; display: flex; align-items: center; gap: 7px; height: 32px; width: 32px; padding: 0 0 0 7px;
          overflow: hidden; white-space: nowrap; cursor: pointer; border-radius: 16px; color: #5f6368; background: #fff;
          border: 1px solid #dadce0; box-shadow: 0 1px 3px rgba(60, 64, 67, .2);
          font: 500 12.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; transition: width .14s ease, color .14s ease; }
        button:hover, button:focus-visible { width: 112px; color: #202124; }
        button:focus-visible { outline: 2px solid #1a73e8; outline-offset: 2px; }
        svg { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
        @media (prefers-color-scheme: dark) { button { color: #bdc1c6; background: #35363a; border-color: #5f6368; box-shadow: 0 1px 3px rgba(0, 0, 0, .5); }
          button:hover, button:focus-visible { color: #e8eaed; } }
      </style><button type="button" title="Show Atlas" aria-label="Show Atlas"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M10 5v14"/></svg>Show Atlas</button>`;
      root.querySelector('button').addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'atlas.sidebar.set', shown: true }).catch(() => {});
      });
    }
    if (!peekEl.isConnected) document.documentElement.append(peekEl);
  }

  // Only the sidebar's own frame can keep the list wide; a message from the page is ignored.
  window.addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || !current) return;
    if (typeof event.data?.atlasKeepWide !== 'boolean' || event.data.atlasKeepWide === keepWide) return;
    keepWide = event.data.atlasKeepWide;
    applied = -1;
    apply(current);
  });

  chrome.storage.local.get(KEY).then(r => apply(normalize(r?.[KEY]))).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY] && !dragging) apply(normalize(changes[KEY].newValue));
  });
  document.addEventListener('fullscreenchange', () => { applied = -1; apply(current); });
  // A stylesheet <link> adds no node when it finishes loading; its media queries are raised on the next pass.
  document.addEventListener('load', event => {
    if (applied > 0 && event.target?.localName === 'link' && !queued) { queued = true; requestAnimationFrame(flush); }
  }, true);
  // An update orphans this copy, and the new one (in a fresh isolated world) asks it to put the site's
  // media queries back before raising them itself; a live copy ignores the request.
  document.addEventListener(RETIRE, () => {
    if (chrome.runtime?.id) return;
    retired = true;
    watcher.disconnect();
    lowerMedia();
  });
  // A clipped window can still be moved sideways by a script or a focused field; put it back.
  window.addEventListener('scroll', () => { if (clipped && window.scrollX !== 0) window.scrollTo(0, window.scrollY); }, { passive: true });
  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued || applied <= 0 || retired) return;
    resizeQueued = true;
    // The window may now be too narrow for the note beside the site, or wide enough again.
    // Parts placed by the window's width move with it, so they are measured again (bleed()).
    requestAnimationFrame(() => {
      resizeQueued = false;
      if (current) apply(current);
      if (applied > 0 && !dragging) refit(applied);
      else fit(true);
    });
  });
  // Watches for new or restyled elements that end up pinned under the sidebar, and puts the
  // sidebar back if a single-page site rebuilds <html>'s children.
  watcher.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
})();
