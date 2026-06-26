// =============================================================================
// dom-stub.mjs — 최소 DOM 스텁(이벤트 흐름 시뮬레이션 전용).
// addEventListener/dispatchEvent/focus/blur/activeElement/getElementById 만 구현.
// 실제 브라우저처럼 'change'/'mousedown'/'keydown' 이벤트가 등록 리스너로 전달되고,
// preventDefault() 가 호출돼도 우리가 명시 dispatch 한 change 는 그대로 핸들러를 탄다.
// =============================================================================

class Evt {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.defaultPrevented = false;
    this.target = null;
    this._stop = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

class Node {
  constructor(tag = 'DIV') {
    this.tagName = tag.toUpperCase();
    this.id = '';
    this.value = '';
    this.placeholder = '';
    this.max = '';
    this.checked = false;
    this.isContentEditable = false;
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.classList = { add() {}, remove() {}, contains() { return false; } };
    this._listeners = new Map();
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const a = this._listeners.get(type);
    if (a) this._listeners.set(type, a.filter((f) => f !== fn));
  }
  dispatchEvent(evt) {
    evt.target = this;
    const a = this._listeners.get(evt.type) || [];
    for (const fn of a) { fn(evt); if (evt._stop) break; }
    return !evt.defaultPrevented;
  }
  focus() { doc.activeElement = this; }
  blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
  setAttribute(k, v) { if (k === 'tabindex') this.tabIndex = v; }
  closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  querySelectorAll() { return []; }
  set innerHTML(_) { /* no-op */ }
  get innerHTML() { return ''; }
}

const registry = new Map();
function el(id, tag = 'INPUT') {
  const n = new Node(tag);
  n.id = id;
  registry.set(id, n);
  return n;
}

const body = new Node('BODY');
const doc = {
  activeElement: body,
  body,
  getElementById: (id) => registry.get(id) || null,
  querySelectorAll: () => [],
  createElement: (t) => new Node(t)
};

// 전역 노출(브라우저 글로벌 흉내).
globalThis.document = doc;
globalThis.Event = Evt;
globalThis.window = globalThis;
globalThis.HTMLElement = Node;
if (!globalThis.console) globalThis.console = console;

export { doc, el, Evt, Node, registry, body };
