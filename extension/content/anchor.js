// Where the selected text is now, so that the button and the bubble can stay with it.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  const viewport = () => ({ width: document.documentElement.clientWidth || innerWidth, height: innerHeight });
  const parentOf = (element) => element.assignedSlot ?? element.parentElement ?? element.getRootNode().host ?? null;
  const shift = ({ left, top, right, bottom }, x, y) => ({ left: left + x, top: top + y, right: right + x, bottom: bottom + y });
  const touches = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  /**
   * Positions are kept relative to where the text was at first: `sample` says how far it has
   * moved since. `measure` returns `{ icon, all }`, the rectangles to put things next to, and
   * `origin` the current place of one fixed point of the text, or null if it has no box now.
   */
  class Anchor {
    constructor(element, measure, origin, isGone) {
      this.element = element;
      this.measure = measure;
      this.origin = origin;
      this.isGone = isGone;
      this.setBase();
      this.findContainers();
    }

    setBase() {
      this.base = { ...this.measure(), origin: this.origin(), viewport: viewport() };
      this.last = { x: 0, y: 0, visible: true, scrollX, scrollY };
    }

    findContainers() {
      const { scrollingElement } = document;
      /** The body scrolls by itself only if the root element has its own overflow; otherwise the page scrolls. */
      const isPage = (element) => element === document.documentElement || element === scrollingElement
        || (element === document.body && getComputedStyle(document.documentElement).overflowY === 'visible');
      this.clips = [];
      this.inner = false; // whether the text can move without the page being scrolled, or stay while it is
      for (let element = this.element; element; element = parentOf(element)) {
        const { overflowX, overflowY, position, display } = getComputedStyle(element);
        if (!isPage(element) && display !== 'inline' && (overflowX !== 'visible' || overflowY !== 'visible')) {
          if (touches(this.base.all, element.getBoundingClientRect())) this.clips.push(element);
          if (element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1) this.inner = true;
        }
        if (position === 'sticky') this.inner = true;
        if (position === 'fixed') {
          this.inner = true;
          break;
        }
      }
    }

    /** `{ x, y, visible, fixed, scrollX, scrollY }`. When the page removed the text, its last place in the document. */
    sample() {
      if (this.gone || this.isGone()) {
        this.gone = true;
        return { ...this.last, fixed: false };
      }
      const now = this.origin();
      const { origin, all } = this.base;
      if (!now || !origin) return { ...this.last, visible: now !== null, fixed: this.inner };
      const [x, y] = [now.left - origin.left, now.top - origin.top];
      const place = shift(all, x, y);
      this.last = { x, y, visible: this.clips.every((element) => touches(place, element.getBoundingClientRect())), scrollX, scrollY };
      return { ...this.last, fixed: this.inner };
    }

    /** The window has another size: things are placed anew, if the text is in view. */
    rebase() {
      if (this.gone || this.isGone() || !this.origin()) return false;
      const { all } = this.measure();
      if (all.right === all.left || !touches(all, { left: 0, top: 0, right: innerWidth, bottom: innerHeight })) return false;
      this.setBase();
      return true;
    }
  }

  const boxOf = (range) => {
    const { left, top, right, bottom, width, height } = range.getBoundingClientRect();
    return width === 0 && height === 0 ? null : { left, top, right, bottom };
  };

  /** The first character of the range that has a box: following it is cheap, however long the selection is. */
  function firstCharacter(range) {
    const root = range.commonAncestorContainer;
    const probe = document.createRange();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
    for (let tries = 0; node && tries < 5000; node = walker.nextNode(), tries++) {
      if (!range.intersectsNode(node)) continue;
      const start = node === range.startContainer ? range.startOffset : 0;
      const at = node.data.slice(start).search(/\S/);
      if (at < 0) continue;
      probe.setStart(node, start + at);
      probe.setEnd(node, start + at + 1);
      if (boxOf(probe)) return { node, offset: start + at };
    }
    return null;
  }

  CTE.anchorOfRange = (selected) => {
    const range = selected.cloneRange();
    const point = firstCharacter(range);
    const probe = document.createRange();
    const start = range.startContainer;
    const measure = () => {
      const all = range.getBoundingClientRect();
      const icon = [...range.getClientRects()].findLast(({ width, height }) => width > 0 && height > 0) ?? all;
      return { icon: shift(icon, 0, 0), all: shift(all, 0, 0) };
    };
    const origin = () => {
      if (!point) return boxOf(range);
      const { length } = point.node.data;
      if (length === 0) return null;
      const offset = Math.min(point.offset, length - 1); // page translation may have made it shorter
      probe.setStart(point.node, offset);
      probe.setEnd(point.node, offset + 1);
      return boxOf(probe);
    };
    const element = start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement ?? start.getRootNode().host;
    return new Anchor(element, measure, origin, () => !(point?.node ?? start).isConnected);
  };

  /** The text of a field has no rectangle, so the place of the press in it is used, or its box. */
  CTE.anchorOfField = (field, pointer) => {
    const box = () => shift(field.getBoundingClientRect(), 0, 0);
    const { left, top, right, bottom } = box();
    const isNear = pointer && pointer.x >= left && pointer.x <= right && pointer.y >= top && pointer.y <= bottom;
    const inside = isNear && { x: pointer.x - left, y: pointer.y - top };
    const measure = () => {
      const now = box();
      const all = inside ? { left: now.left + inside.x, right: now.left + inside.x + 1, top: now.top + inside.y - 10, bottom: now.top + inside.y + 10 } : now;
      return { icon: all, all };
    };
    return new Anchor(field, measure, () => boxOf(field), () => !field.isConnected);
  };

  // ---- Elements that keep their place relative to an anchor ----

  const floats = new Set();
  let frame;

  function apply(float, now) {
    const { element, x, y, from, shown } = float;
    const [left, top] = [x + now.x - from.x, y + now.y - from.y];
    // In document coordinates the browser itself scrolls them with the page, without any delay.
    const next = now.fixed ? ['fixed', left, top] : ['absolute', left + now.scrollX, top + now.scrollY];
    const { style } = element;
    if (shown?.[0] !== next[0] || Math.abs(shown[1] - next[1]) > 0.4 || Math.abs(shown[2] - next[2]) > 0.4) {
      Object.assign(style, { position: next[0], left: `${next[1]}px`, top: `${next[2]}px` });
      float.shown = next;
    }
    const visibility = now.visible ? '' : 'hidden';
    if (style.visibility !== visibility) style.visibility = visibility;
  }

  /** Once per frame while there are any: this also notices inner scrolling, animations and layout shifts. */
  function tick() {
    const samples = new Map();
    for (const float of floats) {
      if (!samples.has(float.anchor)) samples.set(float.anchor, float.anchor.sample());
      apply(float, samples.get(float.anchor));
    }
    frame = floats.size > 0 ? requestAnimationFrame(tick) : undefined;
  }

  /** Returns a handle: `put(x, y, from)` sets the place as it is when the text has moved by `from`. */
  CTE.float = (element, anchor) => {
    const float = { element, anchor, x: 0, y: 0, from: { x: 0, y: 0 }, shown: null };
    return {
      put(x, y, from = { x: 0, y: 0 }) {
        Object.assign(float, { x, y, from });
        floats.add(float);
        apply(float, anchor.sample());
        frame ??= requestAnimationFrame(tick);
      },
      remove: () => floats.delete(float),
    };
  };
  CTE.viewport = viewport;
})();
