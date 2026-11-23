// Background chats: the shared constants and validators for the agent-tabs module.
// Contract: apps/browser/docs/BACKGROUND_CHATS_PROTOCOL.md. The relay side of the
// side channel lives in apps/browser/agent-service/devtools-relay.mjs; the names here
// must match AGENT_TABS_BINDING and AGENT_MARKER_PREFIX there.

// A tab the relay opens for a chat starts at this URL (plus a 24-hex nonce) before the
// relay navigates it, so the extension can pair the relay's targetId with a Chrome tab id.
export const AGENT_MARKER_PREFIX = 'about:blank#atlas-agent=';
// Every chat's group title ends with this invisible mark. It survives Atlas's own
// session snapshot (sessions/snapshot.js cleanTitle keeps it) and Chromium's restore,
// which is how a restart sweep tells an agent group from one the user made.
export const GROUP_MARK = '​';
// The relay adds this binding to this worker; calling it sends a JSON string to the relay.
export const RELAY_BINDING = 'atlasAgentTabsRelay';
// Only the Ask Atlas panel (its own component extension) may use the panel API.
export const PANEL_EXTENSION_ID = 'dkfpkppljncidmdpdbombpbmipaigljb';
export const PORT_NAME = 'atlas.agentTabs';
export const MESSAGE_PREFIX = 'atlas.agentTabs.';
// The ownership table lives in storage.session: it survives a worker restart and is
// cleared when the browser restarts, so stale tab ids can never point at new tabs.
export const SESSION_KEY = 'atlas.agentTabs.v1';
export const DEFAULT_CHAT_TITLE = 'Agent tabs';
export const GROUP_COLOR = 'grey';
const MAX_TITLE = 60;
const MAX_CHAT_KEY = 256;

export const REQUEST = Object.freeze({
  list: 'atlas.agentTabs.list',
  setChatTitle: 'atlas.agentTabs.setChatTitle',
  watch: 'atlas.agentTabs.watch',
  takeOver: 'atlas.agentTabs.takeOver',
  giveBack: 'atlas.agentTabs.giveBack',
  chatEnded: 'atlas.agentTabs.chatEnded',
  runStarted: 'atlas.agentTabs.runStarted',
  previewStart: 'atlas.agentTabs.previewStart',
  previewStop: 'atlas.agentTabs.previewStop'
});
export const EVENT = Object.freeze({
  changed: 'atlas.agentTabs.changed',
  frame: 'atlas.agentTabs.frame',
  previewEnded: 'atlas.agentTabs.previewEnded',
  reply: 'atlas.agentTabs.reply'
});
export const REQUEST_TYPES = new Set(Object.values(REQUEST));
// Previews stream frames, so they need a port; a one-shot message cannot carry them.
export const PORT_ONLY = new Set([REQUEST.previewStart, REQUEST.previewStop]);

export function chatKeyValid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CHAT_KEY
    && !/[\u0000-\u001f\u007f]/.test(value);
}

// A Hermes run id, as the panel saw it on run.started.
export function runIdValid(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

// When the panel saw a run start, in its clock's milliseconds: orders two runs of one chat seen by different panels.
export function startedAtValid(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function tabIdValid(value) {
  return Number.isInteger(value) && value >= 0;
}

export function cleanChatTitle(title) {
  const text = typeof title === 'string'
    ? title.replace(/[​-‍⁠﻿]/g, '').replace(/\s+/g, ' ').trim()
    : '';
  return text.slice(0, MAX_TITLE).trim() || DEFAULT_CHAT_TITLE;
}

export function groupTitle(title) {
  return `${cleanChatTitle(title)}${GROUP_MARK}`;
}

export function isAgentGroupTitle(title) {
  return typeof title === 'string' && title.endsWith(GROUP_MARK);
}

export function isMarkerUrl(url) {
  return typeof url === 'string' && url.startsWith(AGENT_MARKER_PREFIX);
}

export function markerNonce(url) {
  if (!isMarkerUrl(url)) return null;
  const nonce = url.slice(AGENT_MARKER_PREFIX.length);
  return /^[0-9a-f]{24}$/.test(nonce) ? nonce : null;
}

export function previewDimension(value) {
  return Number.isInteger(value) && value >= 64 && value <= 1920 ? value : undefined;
}
