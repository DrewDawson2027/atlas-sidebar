// A small DOM double for unit tests of the Atlas Page modules that build their interface with DOM
// calls (page-table.js, page-ui.js, page-blocks.js). It models elements, text, attributes,
// dataset, classList, style, events with capture and bubble, focus, and the selectors those
// modules use (tag, #id, .class, [attr], [attr="v"], [attr^="v"], :scope, :not(), descendant
// and child combinators, and comma lists). Nothing is laid out: every box is at 0,0.

const unescape = text => text.replace(/\\(.)/g, '$1');

function splitTop(text, separator) {
  const parts = [];
  let depth = 0; let quote = null; let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') { i += 1; continue; }
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth -= 1;
    else if (depth === 0 && separator(ch)) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

// "a b > c" → [{ compound: 'a' }, { combinator: ' ', compound: 'b' }, { combinator: '>', compound: 'c' }]
function parseComplex(text) {
  const spaced = text.replace(/\s*>\s*/g, ' > ').trim();
  const tokens = splitTop(spaced, ch => ch === ' ').filter(Boolean);
  const steps = [];
  let combinator = null;
  for (const token of tokens) {
    if (token === '>') { combinator = '>'; continue; }
    steps.push({ combinator: steps.length ? (combinator || ' ') : null, test: parseCompound(token) });
    combinator = null;
  }
  return steps;
}

function parseCompound(text) {
  const tests = [];
  let rest = text;
  while (rest) {
    let m;
    if ((m = /^(\*|[a-zA-Z][\w-]*)/.exec(rest))) { const tag = m[1].toUpperCase(); if (tag !== '*') tests.push(node => node.tagName === tag); }
    else if ((m = /^#((?:[\w-]|\\.)+)/.exec(rest))) { const id = unescape(m[1]); tests.push(node => node.getAttribute('id') === id); }
    else if ((m = /^\.((?:[\w-]|\\.)+)/.exec(rest))) { const name = unescape(m[1]); tests.push(node => node.classList.contains(name)); }
    else if ((m = /^\[([\w-]+)(?:(\^?=)(?:"((?:[^"\\]|\\.)*)"|([\w-]+)))?\]/.exec(rest))) {
      const [, attr, op, quoted, bare] = m;
      const value = quoted !== undefined ? unescape(quoted) : bare;
      if (!op) tests.push(node => node.hasAttribute(attr));
      else if (op === '=') tests.push(node => node.getAttribute(attr) === value);
      else tests.push(node => (node.getAttribute(attr) ?? '').startsWith(value));
    } else if ((m = /^:scope/.exec(rest))) tests.push((node, scope) => node === scope);
    else if ((m = /^:not\(((?:[^()"]|"(?:[^"\\]|\\.)*")*)\)/.exec(rest))) { const inner = parseCompound(m[1]); tests.push((node, scope) => !inner(node, scope)); }
    else throw new Error(`fake DOM: unsupported selector "${text}"`);
    rest = rest.slice(m[0].length);
  }
  return (node, scope) => tests.every(test => test(node, scope));
}

function matchSteps(node, steps, at, scope) {
  if (!steps[at].test(node, scope)) return false;
  if (at === 0) return true;
  const { combinator } = steps[at];
  let up = node.parentNode;
  if (combinator === '>') return Boolean(up?.tagName) && matchSteps(up, steps, at - 1, scope);
  while (up?.tagName) { if (matchSteps(up, steps, at - 1, scope)) return true; up = up.parentNode; }
  return false;
}

const compiled = new Map();
function selector(text) {
  if (!compiled.has(text)) compiled.set(text, splitTop(text, ch => ch === ',').map(part => parseComplex(part)));
  return compiled.get(text);
}
const matches = (node, text, scope) => selector(text).some(steps => matchSteps(node, steps, steps.length - 1, scope));

export class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, { bubbles: false, key: '', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, clientX: 0, clientY: 0 }, init);
    this.type = type;
    this.defaultPrevented = false;
    this.propagationStopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
}

class FakeNode {
  constructor(document) { this.ownerDocument = document; this.parentNode = null; this.childNodes = []; this.listeners = []; }
  get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node === this.ownerDocument; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get parentElement() { return this.parentNode?.tagName ? this.parentNode : null; }
  get children() { return this.childNodes.filter(node => node.tagName); }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(...(value === '' || value == null ? [] : [String(value)])); }
  #adopt(item) {
    const node = typeof item === 'string' ? new FakeText(this.ownerDocument, item) : item;
    node.parentNode?.removeChild(node);
    node.parentNode = this;
    return node;
  }
  append(...items) { for (const item of items) this.childNodes.push(this.#adopt(item)); }
  prepend(...items) { this.childNodes.unshift(...items.map(item => this.#adopt(item))); }
  replaceChildren(...items) { for (const node of this.childNodes) node.parentNode = null; this.childNodes = []; this.append(...items); }
  removeChild(node) { const at = this.childNodes.indexOf(node); if (at >= 0) this.childNodes.splice(at, 1); node.parentNode = null; return node; }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) { for (let up = node; up; up = up.parentNode) if (up === this) return true; return false; }
  *descendants() { for (const node of this.childNodes) if (node.tagName) { yield node; yield* node.descendants(); } }
  querySelectorAll(text) { return [...this.descendants()].filter(node => matches(node, text, this)); }
  querySelector(text) { for (const node of this.descendants()) if (matches(node, text, this)) return node; return null; }
  addEventListener(type, fn, options) { this.listeners.push({ type, fn, capture: options === true || Boolean(options?.capture) }); }
  removeEventListener(type, fn, options) {
    const capture = options === true || Boolean(options?.capture);
    this.listeners = this.listeners.filter(entry => !(entry.type === type && entry.fn === fn && entry.capture === capture));
  }
  dispatchEvent(event) {
    event.target ??= this;
    const path = [];
    for (let node = this; node; node = node.parentNode) path.push(node);
    const fire = (node, capture) => {
      event.currentTarget = node;
      for (const entry of [...node.listeners]) if (entry.type === event.type && entry.capture === capture) entry.fn.call(node, event);
    };
    for (const node of [...path].reverse()) { if (event.propagationStopped) break; fire(node, true); }
    for (const node of event.bubbles ? path : [this]) { if (event.propagationStopped) break; fire(node, false); }
    return !event.defaultPrevented;
  }
}

class FakeText extends FakeNode {
  constructor(document, text) { super(document); this.data = text; this.nodeType = 3; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

const dataAttr = key => `data-${key.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)}`;
const dataKey = attr => attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

class FakeElement extends FakeNode {
  constructor(document, tag) {
    super(document);
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    const props = new Map();
    this.style = new Proxy({
      setProperty: (name, value) => props.set(name, String(value)),
      removeProperty: name => props.delete(name),
      getPropertyValue: name => props.get(name) ?? ''
    }, {});
    this.dataset = new Proxy({}, {
      get: (_, key) => (typeof key === 'string' ? this.getAttribute(dataAttr(key)) ?? undefined : undefined),
      set: (_, key, value) => { this.setAttribute(dataAttr(key), value); return true; },
      deleteProperty: (_, key) => { this.removeAttribute(dataAttr(key)); return true; },
      has: (_, key) => this.hasAttribute(dataAttr(key)),
      ownKeys: () => [...this.attributes.keys()].filter(name => name.startsWith('data-')).map(dataKey),
      getOwnPropertyDescriptor: (_, key) => (this.hasAttribute(dataAttr(key)) ? { enumerable: true, configurable: true, value: this.getAttribute(dataAttr(key)) } : undefined)
    });
    const element = this;
    this.classList = {
      contains: name => element.className.split(/\s+/).includes(name),
      add: (...names) => { for (const name of names) if (!element.classList.contains(name)) element.className = `${element.className} ${name}`.trim(); },
      remove: (...names) => { element.className = element.className.split(/\s+/).filter(name => name && !names.includes(name)).join(' '); },
      toggle: (name, force) => { const on = force ?? !element.classList.contains(name); if (on) element.classList.add(name); else element.classList.remove(name); return on; }
    };
    this.tabIndex = -1;
    this.hidden = false;
    this.value = '';
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  matches(text) { return matches(this, text, this); }
  closest(text) { for (let node = this; node?.tagName; node = node.parentNode) if (matches(node, text, node)) return node; return null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  focus() {
    const doc = this.ownerDocument;
    if (doc.activeElement === this) return;
    doc.activeElement?.blur();
    doc.activeElement = this;
    this.dispatchEvent(new FakeEvent('focus'));
    this.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
  }
  blur() {
    const doc = this.ownerDocument;
    if (doc.activeElement !== this) return;
    doc.activeElement = doc.body;
    this.dispatchEvent(new FakeEvent('blur'));
  }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  select() {}
  setSelectionRange() {}
}

class FakeDocument extends FakeNode {
  constructor() {
    super(null);
    this.ownerDocument = this;
    this.documentElement = this.createElement('html');
    this.documentElement.clientWidth = 1024;
    this.documentElement.clientHeight = 768;
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.append(this.head, this.body);
    this.append(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag) { return new FakeElement(this, tag); }
  createElementNS(_, tag) { return new FakeElement(this, tag); }
  createTextNode(text) { return new FakeText(this, text); }
  getElementById(id) { return this.querySelector(`#${id}`); }
}

// Puts a fresh document on globalThis, with the few window functions the page modules call.
export function installDom() {
  const document = new FakeDocument();
  for (const id of ['toast', 'live']) { const node = document.createElement('div'); node.id = id; document.body.append(node); }
  Object.assign(globalThis, {
    document,
    CSS: { escape: value => String(value).replace(/["\\]/g, '\\$&') },
    requestAnimationFrame: fn => { fn(); return 0; },
    getSelection: () => ({ removeAllRanges() {}, addRange() {} })
  });
  return document;
}

// Fires an event on a node the way a person would cause it: bubbling, with key and modifiers.
export function fire(node, type, init = {}) {
  const event = new FakeEvent(type, { bubbles: true, ...init });
  node.dispatchEvent(event);
  return event;
}
