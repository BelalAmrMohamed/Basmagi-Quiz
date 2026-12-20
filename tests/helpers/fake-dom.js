// Reusable minimal DOM for running the REAL chat code (rendering, thinking flow, cards, preview) in plain Node.
// Not a browser: enough for classList / dataset / attributes / children / simple selectors / innerHTML parsing /
// events. `installFakeDom()` puts `document`, `window`, `localStorage`, … on globalThis; `restore()` undoes it.
const VOID = new Set(["br", "img", "input", "hr", "meta", "link", "path", "circle", "rect", "line", "polyline"]);

export class FakeText {
  constructor(text) { this.nodeType = 3; this.data = String(text); this.parentNode = null; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  get parentElement() { return this.parentNode; }
  remove() { this.parentNode?.removeChild(this); }
}

const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export class FakeElement {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = {};
    this.listeners = {};
    this._classes = new Set();
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.dir = "";
    this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0;
    const el = this;
    this.dataset = new Proxy({}, {
      get: (t, k) => t[k],
      set: (t, k, v) => { t[k] = String(v); return true; },
      deleteProperty: (t, k) => { delete t[k]; return true; },
      ownKeys: (t) => Reflect.ownKeys(t),
      getOwnPropertyDescriptor: (t, k) => (k in t ? { value: t[k], enumerable: true, configurable: true, writable: true } : undefined),
    });
    this.style = { setProperty: (k, v) => { this.attrs[`style:${k}`] = v; } };
    this.classList = {
      add: (...c) => c.forEach((x) => el._classes.add(x)),
      remove: (...c) => c.forEach((x) => el._classes.delete(x)),
      toggle: (c, force) => { const on = force === undefined ? !el._classes.has(c) : !!force; on ? el._classes.add(c) : el._classes.delete(c); return on; },
      contains: (c) => el._classes.has(c),
    };
  }
  get className() { return [...this._classes].join(" "); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  get parentElement() { return this.parentNode; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.body || n === this.ownerDocument.documentElement; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(v) { this.childNodes.forEach((n) => { n.parentNode = null; }); this.childNodes = []; if (String(v) !== "") this.appendChild(new FakeText(v)); }
  get innerHTML() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.data : n.outerHTML)).join(""); }
  set innerHTML(html) { this.replaceChildren(); this.insertAdjacentHTML("beforeend", html); }
  get outerHTML() {
    const cls = this.className ? ` class="${this.className}"` : "";
    const attrs = Object.entries(this.attrs).filter(([k]) => !k.startsWith("style:")).map(([k, v]) => ` ${k}="${v}"`).join("");
    return `<${this.tagName.toLowerCase()}${cls}${attrs}>${this.innerHTML}</${this.tagName.toLowerCase()}>`;
  }
  insertAdjacentHTML(pos, html) {
    const nodes = parseHtml(html, this.ownerDocument);
    if (pos === "beforeend") nodes.forEach((n) => this.appendChild(n));
    else if (pos === "afterbegin") nodes.reverse().forEach((n) => this.insertBefore(n, this.childNodes[0] || null));
    else throw new Error(`insertAdjacentHTML(${pos}) is not supported by the fake DOM`);
  }
  _adopt(n) { n.parentNode?.removeChild?.(n); n.parentNode = this; return n; }
  appendChild(n) { this.childNodes.push(this._adopt(n)); return n; }
  append(...ns) { ns.forEach((n) => this.appendChild(typeof n === "string" ? new FakeText(n) : n)); }
  insertBefore(n, ref) {
    if (!ref) return this.appendChild(n);
    this._adopt(n);
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, n);
    return n;
  }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; } return n; }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(n) { const p = this.parentNode; if (p) { p.insertBefore(n, this); p.removeChild(this); } }
  replaceChildren(...ns) { this.childNodes.forEach((n) => { n.parentNode = null; }); this.childNodes = []; this.append(...ns); }
  setAttribute(k, v) { if (k === "class") this.className = v; else this.attrs[k] = String(v); }
  getAttribute(k) { return k === "class" ? this.className : k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
  async dispatch(type, extra = {}) {
    const ev = { type, target: this, stopPropagation() {}, preventDefault() {}, ...extra };
    for (const fn of this.listeners[type] || []) await fn(ev);
  }
  click() { return this.dispatch("click"); }
  focus() {} blur() {} select() {} scrollIntoView() {}
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  _matches(sel) {
    const m = sel.match(/^([a-z][a-z0-9-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/i);
    if (!m) return false;
    if (m[1] && this.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
    for (const part of m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || []) {
      if (part[0] === ".") { if (!this._classes.has(part.slice(1))) return false; }
      else if (part[0] === "#") { if (this.id !== part.slice(1)) return false; }
      else {
        const [, name, val] = part.match(/^\[([\w:-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
        const key = camel(name.replace(/^data-/, ""));
        const actual = name.startsWith("data-") ? this.dataset[key] : this.attrs[name];
        if (actual === undefined || actual === null) return false;
        if (val !== undefined && String(actual) !== val) return false;
      }
    }
    return true;
  }
  querySelectorAll(selector) {
    const out = [];
    for (const group of String(selector).split(",").map((s) => s.trim())) {
      const chain = group.split(/\s+/);
      const walk = (node, ancestors) => {
        for (const child of node.children) {
          const here = [...ancestors, child];
          if (child._matches(chain.at(-1))) {
            let idx = chain.length - 2; // each earlier part must match some ancestor, in order
            for (let a = here.length - 2; a >= 0 && idx >= 0; a--) if (here[a]._matches(chain[idx])) idx--;
            if (idx < 0 && !out.includes(child)) out.push(child);
          }
          walk(child, here);
        }
      };
      walk(this, []);
    }
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n._matches(selector)) return n; return null; }
  getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}

export function parseHtml(html, doc) {
  const root = new FakeElement("root", doc);
  let cur = root;
  const re = /<!--[\s\S]*?-->|<\/([a-z][\w:-]*)\s*>|<([a-z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)|</gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { for (let n = cur; n && n !== root; n = n.parentNode) if (n.tagName.toLowerCase() === m[1].toLowerCase()) { cur = n.parentNode; break; } }
    else if (m[2]) {
      const el = new FakeElement(m[2], doc);
      for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) el.setAttribute(a[1], a[2] ?? a[3] ?? a[4] ?? "");
      cur.appendChild(el);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) cur = el;
    } else if (m[5] !== undefined) cur.appendChild(new FakeText(m[5].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")));
  }
  const nodes = [...root.childNodes];
  nodes.forEach((n) => { n.parentNode = null; });
  return nodes;
}

/** Installs the globals; call restore() in a finally / after. */
export function installFakeDom({ motion } = {}) {
  const saved = {};
  const keys = ["document", "window", "localStorage", "HTMLElement", "requestAnimationFrame", "MutationObserver"];
  keys.forEach((k) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); });
  const store = new Map();
  const doc = {
    createElement: (t) => new FakeElement(t, doc),
    createTextNode: (t) => new FakeText(t),
    querySelector: (s) => doc.documentElement.querySelector(s),
    querySelectorAll: (s) => doc.documentElement.querySelectorAll(s),
    getElementById: (id) => doc.documentElement.querySelector(`#${id}`),
    getElementsByTagName: (t) => doc.documentElement.querySelectorAll(t),
    addEventListener() {}, removeEventListener() {}, activeElement: null,
  };
  doc.documentElement = new FakeElement("html", doc);
  doc.body = new FakeElement("body", doc);
  doc.documentElement.appendChild(doc.body);
  doc.head = new FakeElement("head", doc);
  doc.documentElement.appendChild(doc.head);
  if (motion) doc.documentElement.dataset.motion = motion;
  const def = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  def("document", doc);
  def("window", { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  def("localStorage", { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k), clear: () => store.clear() });
  def("HTMLElement", FakeElement);
  def("requestAnimationFrame", (fn) => setTimeout(fn, 0));
  def("MutationObserver", class { observe() {} disconnect() {} });
  return {
    document: doc,
    storage: store,
    restore() { keys.forEach((k) => { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; }); },
  };
}
