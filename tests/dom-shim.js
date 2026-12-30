import { createMemoryLocalStorage } from '../js/storage.js';

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function toKebab(camel) {
  return String(camel).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function normalizeEvent(eventOrType, target) {
  const event = typeof eventOrType === 'string' ? { type: eventOrType } : eventOrType;
  if (!event || typeof event.type !== 'string') {
    throw new TypeError('event with string type is required');
  }
  if (event.target === undefined || event.target === null) event.target = target;
  if (event.currentTarget === undefined) event.currentTarget = target;
  if (typeof event.preventDefault !== 'function') {
    event.defaultPrevented = Boolean(event.defaultPrevented);
    event.preventDefault = function preventDefault() {
      this.defaultPrevented = true;
    };
  }
  if (typeof event.stopPropagation !== 'function') {
    event.stopPropagation = function stopPropagation() {
      this._stopped = true;
    };
  }
  return event;
}

function invokeListeners(target, event) {
  const listeners = target._listeners.get(event.type);
  if (!listeners || listeners.length === 0) return;
  for (const entry of [...listeners]) {
    if (entry.once) target.removeEventListener(event.type, entry.fn);
    entry.fn.call(target, event);
  }
}

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }

  addEventListener(type, listener, options = {}) {
    if (typeof listener !== 'function') return;
    const once = Boolean(options && typeof options === 'object' && options.once);
    const list = this._listeners.get(type) || [];
    if (!list.some((entry) => entry.fn === listener)) list.push({ fn: listener, once });
    this._listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    const next = list.filter((entry) => entry.fn !== listener);
    if (next.length > 0) this._listeners.set(type, next);
    else this._listeners.delete(type);
  }

  dispatchEvent(eventOrType) {
    const event = normalizeEvent(eventOrType, this);
    invokeListeners(this, event);
    return !event.defaultPrevented;
  }
}

class FakeTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.parentNode = null;
    this.textContent = String(text ?? '');
  }
}

class FakeDocumentFragment {
  constructor() {
    this.nodeType = 11;
    this.parentNode = null;
    this.childNodes = [];
  }

  appendChild(node) {
    if (!node) throw new TypeError('appendChild requires a node');
    if (node.nodeType === 11) {
      for (const child of [...node.childNodes]) this.appendChild(child);
      node.childNodes = [];
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index === -1) throw new Error('node is not a child');
    this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === 'string') this.appendChild(new FakeTextNode(node));
      else this.appendChild(node);
    }
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    const text = value === undefined || value === null ? '' : String(value);
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (text) this.appendChild(new FakeTextNode(text));
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tag, ownerDocument, namespaceURI = null) {
    super();
    this.nodeType = 1;
    this.ownerDocument = ownerDocument;
    this.namespaceURI = namespaceURI;
    this.localName = String(tag).toLowerCase();
    this.tagName = namespaceURI ? String(tag) : String(tag).toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
    this._value = '';
    this._defaultValue = '';
    this._dirtyValue = false;
    this._hidden = false;
    this._disabled = false;
    this._open = false;
    this.classList = {
      element: this,
      _tokens() {
        return (this.element.getAttribute('class') || '').split(/\s+/).filter(Boolean);
      },
      _save(tokens) {
        if (tokens.length > 0) this.element.setAttribute('class', tokens.join(' '));
        else this.element.removeAttribute('class');
      },
      add(...names) {
        const tokens = this._tokens();
        for (const name of names) {
          if (name && !tokens.includes(name)) tokens.push(name);
        }
        this._save(tokens);
      },
      remove(...names) {
        this._save(this._tokens().filter((token) => !names.includes(token)));
      },
      toggle(name, force) {
        const tokens = this._tokens();
        const has = tokens.includes(name);
        const shouldHave = force === undefined ? !has : Boolean(force);
        if (shouldHave && !has) tokens.push(name);
        if (!shouldHave && has) tokens.splice(tokens.indexOf(name), 1);
        this._save(tokens);
        return shouldHave;
      },
      contains(name) {
        return this._tokens().includes(name);
      },
    };
    this.dataset = new Proxy({}, {
      get: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        const value = this.getAttribute(`data-${toKebab(prop)}`);
        return value === null ? undefined : value;
      },
      set: (_, prop, value) => {
        if (typeof prop === 'string') {
          this.setAttribute(`data-${toKebab(prop)}`, String(value));
        }
        return true;
      },
      deleteProperty: (_, prop) => {
        if (typeof prop === 'string') this.removeAttribute(`data-${toKebab(prop)}`);
        return true;
      },
      has: (_, prop) => typeof prop === 'string' && this.hasAttribute(`data-${toKebab(prop)}`),
      ownKeys: () => [...this.attributes.keys()]
        .filter((name) => name.startsWith('data-'))
        .map((name) => name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())),
    });
  }

  get id() {
    return this.getAttribute('id') || '';
  }

  set id(value) {
    this.setAttribute('id', String(value));
  }

  get className() {
    return this.getAttribute('class') || '';
  }

  set className(value) {
    if (value === undefined || value === null || value === '') this.removeAttribute('class');
    else this.setAttribute('class', String(value));
  }

  get hidden() {
    return this._hidden;
  }

  set hidden(value) {
    this._hidden = Boolean(value);
    if (this._hidden) this.attributes.set('hidden', '');
    else this.attributes.delete('hidden');
  }

  get disabled() {
    return this._disabled;
  }

  set disabled(value) {
    this._disabled = Boolean(value);
    if (this._disabled) this.attributes.set('disabled', '');
    else this.attributes.delete('disabled');
  }

  get open() {
    return this._open;
  }

  set open(value) {
    this._open = Boolean(value);
    if (this._open) this.attributes.set('open', '');
    else this.attributes.delete('open');
  }

  get value() {
    return this._value;
  }

  set value(value) {
    this._value = value === undefined || value === null ? '' : String(value);
    this._dirtyValue = true;
  }

  get options() {
    return this.childNodes.filter((node) => node.nodeType === 1 && node.localName === 'option');
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    const text = value === undefined || value === null ? '' : String(value);
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (text) this.appendChild(new FakeTextNode(text));
  }

  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    const stringValue = value === undefined || value === null ? '' : String(value);
    this.attributes.set(key, stringValue);
    if (key === 'id' && this.ownerDocument && this.ownerDocument._byId) {
      this.ownerDocument._byId.set(stringValue, this);
    }
    if (key === 'hidden') this._hidden = true;
    if (key === 'disabled') this._disabled = true;
    if (key === 'open') this._open = true;
    if (key === 'value' && (this.localName === 'input' || this.localName === 'option')) {
      this._defaultValue = stringValue;
      if (!this._dirtyValue) this._value = stringValue;
    }
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(String(name).toLowerCase());
  }

  removeAttribute(name) {
    const key = String(name).toLowerCase();
    this.attributes.delete(key);
    if (key === 'hidden') this._hidden = false;
    if (key === 'disabled') this._disabled = false;
    if (key === 'open') this._open = false;
  }

  appendChild(node) {
    if (!node) throw new TypeError('appendChild requires a node');
    if (node.nodeType === 11) {
      for (const child of [...node.childNodes]) this.appendChild(child);
      node.childNodes = [];
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index === -1) throw new Error('node is not a child');
    this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === 'string') this.appendChild(new FakeTextNode(node));
      else this.appendChild(node);
    }
  }

  dispatchEvent(eventOrType) {
    const event = normalizeEvent(eventOrType, this);
    let node = this;
    while (node) {
      event.currentTarget = node;
      invokeListeners(node, event);
      if (event._stopped || event.bubbles === false) break;
      node = node.parentNode || null;
    }
    return !event.defaultPrevented;
  }

  matches(selector) {
    const raw = String(selector ?? '').trim();
    if (!raw) return false;
    if (raw.includes(',')) {
      return raw.split(',').some((part) => this.matches(part.trim()));
    }
    if (raw.startsWith('#')) return this.id === raw.slice(1);
    if (raw.startsWith('.')) return this.classList.contains(raw.slice(1));
    if (raw.startsWith('[')) {
      const attrMatch = /^\[([^\]=~^$*|]+)(?:([~^$*|]?=)["']?([^"'\]]*)["']?)?\]$/.exec(raw);
      if (!attrMatch) return false;
      const attr = attrMatch[1];
      const op = attrMatch[2];
      const expected = attrMatch[3];
      if (!op) return this.hasAttribute(attr);
      const actual = this.getAttribute(attr);
      if (actual === null) return false;
      if (op === '=') return actual === expected;
      if (op === '^=') return actual.startsWith(expected);
      if (op === '$=') return actual.endsWith(expected);
      if (op === '*=') return actual.includes(expected);
      if (op === '~=') return actual.split(/\s+/).includes(expected);
      return false;
    }
    const parts = /^([A-Za-z][A-Za-z0-9-]*)?(\.[A-Za-z0-9_-]+)?(\[[^\]]+\])?$/.exec(raw);
    if (!parts) return false;
    if (parts[1] && this.localName !== parts[1].toLowerCase()) return false;
    if (parts[2] && !this.classList.contains(parts[2].slice(1))) return false;
    if (parts[3] && !this.matches(parts[3])) return false;
    return Boolean(parts[1] || parts[2] || parts[3]);
  }

  closest(selector) {
    let node = this;
    while (node && node.nodeType === 1) {
      if (node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const result = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  blur() {}

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
  }

  reset() {
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.localName === 'input' || child.localName === 'textarea') {
          child._value = child._defaultValue;
          child._dirtyValue = false;
        } else if (child.localName === 'select') {
          child._value = child._defaultValue;
          child._dirtyValue = false;
        }
        visit(child);
      }
    };
    visit(this);
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.nodeType = 9;
    this.readyState = 'loading';
    this.childNodes = [];
    this.documentElement = null;
    this.head = null;
    this.body = null;
    this.activeElement = null;
    this._byId = new Map();
  }

  createElement(tag) {
    return new FakeElement(tag, this, null);
  }

  createElementNS(namespaceURI, tag) {
    return new FakeElement(tag, this, namespaceURI);
  }

  createTextNode(text) {
    return new FakeTextNode(text);
  }

  createDocumentFragment() {
    return new FakeDocumentFragment();
  }

  getElementById(id) {
    return this._byId.get(String(id)) || null;
  }

  querySelectorAll(selector) {
    const result = [];
    const visit = (node) => {
      if (node.nodeType !== 1) return;
      if (node.matches(selector)) result.push(node);
      for (const child of node.childNodes) visit(child);
    };
    if (this.documentElement) visit(this.documentElement);
    return result;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeWindow extends FakeEventTarget {
  constructor(document, localStorage, navigator) {
    super();
    this.document = document;
    this.localStorage = localStorage;
    this.navigator = navigator;
    this.location = { origin: 'http://localhost', href: 'http://localhost/' };
    this.confirm = () => true;
  }
}

function findTagEnd(html, start) {
  let quote = null;
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '>') return index;
  }
  return -1;
}

function parseAttributes(attrText) {
  const attrs = [];
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match = pattern.exec(attrText);
  while (match) {
    attrs.push([
      match[1],
      match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : '')),
    ]);
    match = pattern.exec(attrText);
  }
  return attrs;
}

function finalizeElement(element) {
  if (element.localName === 'select') {
    const explicit = element.getAttribute('value');
    const firstOption = element.options[0] || null;
    const defaultValue = explicit !== null ? explicit : (firstOption ? firstOption.value : '');
    element._defaultValue = defaultValue;
    element._value = defaultValue;
    element._dirtyValue = false;
  } else if (element.localName === 'textarea') {
    const text = element.textContent;
    element._defaultValue = text;
    element._value = text;
    element._dirtyValue = false;
  }
}

function parseHtml(html, document) {
  const stack = [];
  let index = 0;

  const appendText = (text) => {
    if (!text) return;
    if (stack.length === 0) return;
    stack[stack.length - 1].appendChild(new FakeTextNode(text));
  };

  while (index < html.length) {
    const lt = html.indexOf('<', index);
    if (lt === -1) {
      appendText(html.slice(index));
      break;
    }
    if (lt > index) appendText(html.slice(index, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      index = end === -1 ? html.length : end + 1;
      continue;
    }
    const end = findTagEnd(html, lt);
    if (end === -1) {
      appendText(html.slice(lt));
      break;
    }
    const tagText = html.slice(lt + 1, end).trim();
    index = end + 1;
    if (!tagText) continue;
    if (tagText.startsWith('/')) {
      const name = tagText.slice(1).trim().toLowerCase();
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].localName === name) {
          while (stack.length > i) finalizeElement(stack.pop());
          break;
        }
      }
      continue;
    }
    const selfClosing = tagText.endsWith('/');
    const content = selfClosing ? tagText.slice(0, -1).trim() : tagText;
    const nameMatch = /^([A-Za-z][A-Za-z0-9:-]*)/.exec(content);
    if (!nameMatch) continue;
    const tagName = nameMatch[1].toLowerCase();
    const attrText = content.slice(nameMatch[0].length);
    const element = document.createElement(tagName);
    for (const [attrName, attrValue] of parseAttributes(attrText)) {
      element.setAttribute(attrName, attrValue);
    }
    if (tagName === 'html' && !document.documentElement) {
      document.documentElement = element;
    } else if (stack.length > 0) {
      stack[stack.length - 1].appendChild(element);
    } else if (document.documentElement) {
      document.documentElement.appendChild(element);
    }
    if (tagName === 'head') document.head = element;
    if (tagName === 'body') document.body = element;
    if (VOID_TAGS.has(tagName) || selfClosing) {
      finalizeElement(element);
    } else {
      stack.push(element);
    }
  }
  while (stack.length > 0) finalizeElement(stack.pop());
}

export function createDomEnvironment(html) {
  const document = new FakeDocument();
  parseHtml(html, document);
  if (!document.documentElement) document.documentElement = document.createElement('html');
  document.childNodes = [document.documentElement];
  document.documentElement.parentNode = document;
  const localStorage = createMemoryLocalStorage();
  const navigator = {
    onLine: true,
    clipboard: {
      written: [],
      async writeText(text) {
        this.written.push(String(text));
      },
    },
  };
  const window = new FakeWindow(document, localStorage, navigator);
  return { document, window, navigator, localStorage };
}

export function fireEvent(target, type, props = {}) {
  return target.dispatchEvent({
    type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    ...props,
  });
}

export function fireWindowEvent(window, type, props = {}) {
  return window.dispatchEvent({ type, ...props });
}
