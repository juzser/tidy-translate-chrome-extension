// Translates a page in place. It only changes the text of existing text nodes and a few
// attributes; it never adds, removes or moves a node, so frameworks keep working.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  // Google limits the number of calls, so it gets batches that just fit in one call; an AI is slow, so it gets small ones.
  const BATCH = { google: { chars: 4500, segments: 100, parallel: 2 }, ai: { chars: 1000, segments: 60, parallel: 2 } };
  const SCAN_SLICE_MS = 10;
  const SETTLE_MS = 80;
  const TICKER_MS = 5000;
  const HOST_CHECK_MS = 1500;
  const MEMO_ENTRIES = 5000;
  const KEEP_CHARS = 80;
  const LONG_RUN = 200;
  const LONGEST_PASSAGE = 100_000;
  const MAX_REJECTED = 5;
  const CARRY_NODES = 200;

  const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt', 'value'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'CANVAS', 'VIDEO', 'AUDIO',
    'MATH', 'PRE', 'INPUT', 'IMG', 'RT', 'RP', 'HEAD', 'META', 'LINK', 'DATALIST']);
  /** Their attributes are not text for the reader; a title on a style sheet even switches it. */
  const NO_ATTRIBUTES = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD']);
  const KEEP = new Set(['CODE', 'KBD', 'SAMP', 'VAR', 'TT']);
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD', 'LABEL', 'MARK', 'Q', 'S',
    'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR']);
  const SHADOW_HOSTS = new Set(['ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DIV', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'MAIN',
    'NAV', 'P', 'SECTION', 'SPAN']);
  const SVG = 'http://www.w3.org/2000/svg';

  /** SVG elements report lower-case tag names. */
  const tagOf = (element) => element.localName.toUpperCase();
  const isCustom = (element) => element.localName.includes('-');
  const shadowOf = (element) => (SHADOW_HOSTS.has(tagOf(element)) || isCustom(element)
    ? element.shadowRoot ?? chrome.dom.openOrClosedShadowRoot(element) : null);
  const isExcluded = (element) => element.getAttribute('translate') === 'no' || element.classList.contains('notranslate');
  /** Words of a link or button must stay in it; words of bold text may move to the text around it. */
  const isLink = (element) => ['A', 'BUTTON'].includes(tagOf(element)) || ['link', 'button'].includes(element.getAttribute('role')) || element.hasAttribute('onclick');
  /** The text of an option without a value is what the form sends. */
  const isBareOption = (element) => tagOf(element) === 'OPTION' && !element.hasAttribute('value');
  const isEditable = (element) => element.isContentEditable || element.getAttribute('role') === 'textbox';

  // ---- Slots: a text node or an attribute, with its original and our translation ----

  class Slot {
    constructor(owner, attribute) {
      this.owner = owner;
      this.attribute = attribute;
      this.original = null; // set while our translation is shown
      this.translated = null; // what the node shows then: our text, or our text as the page edited it
      this.written = null; // our last write, to recognise its mutation record
      this.writtenFor = null; // the original at that time
      this.segment = null;
      this.history = {};
      this.frozen = false;
      this.ref = new WeakRef(this);
    }

    read() {
      return this.attribute ? this.owner.getAttribute(this.attribute) ?? '' : this.owner.data;
    }

    write(text) {
      this.written = text;
      if (this.attribute) this.owner.setAttribute(this.attribute, text);
      else this.owner.data = text;
    }

    get isOurs() {
      return this.translated !== null && this.read() === this.translated;
    }

    /** Notices that the page has edited our text or replaced it. */
    sync() {
      if (this.translated === null || this.isOurs) return;
      const recovered = CTE.recoverSource(this.read(), this.original, this.translated);
      if (recovered === null) this.forget();
      else this.adopt(recovered);
    }

    /** What the node shows now stands for `original`. */
    adopt(original) {
      this.original = original;
      this.translated = this.read();
      changed.add(this.ref);
    }

    forget() {
      this.original = null;
      this.translated = null;
      changed.delete(this.ref);
    }

    /** The page's own text, also while the translation is shown. */
    get source() {
      this.sync();
      return this.isOurs ? this.original : this.read();
    }

    show(text) {
      const { source } = this;
      if (text === source) return this.restore();
      this.original = source;
      this.translated = text;
      this.writtenFor = source;
      if (this.read() !== text) this.write(text);
      changed.add(this.ref);
    }

    /** Puts the original back, unless the page has written something else since. */
    restore() {
      this.sync();
      if (this.isOurs) this.write(this.original);
      this.forget();
    }
  }

  const textSlots = new WeakMap(); // Text -> Slot
  const attributeSlots = new WeakMap(); // Element -> { attribute: Slot }
  const changed = new Set(); // WeakRefs of the slots that show a translation
  const forgotten = new FinalizationRegistry((ref) => changed.delete(ref));

  function slotOf(owner, attribute) {
    const existing = attribute ? attributeSlots.get(owner)?.[attribute] : textSlots.get(owner);
    if (existing) return existing;
    const slot = new Slot(owner, attribute);
    forgotten.register(slot, slot.ref);
    if (!attribute) textSlots.set(owner, slot);
    else if (attributeSlots.has(owner)) attributeSlots.get(owner)[attribute] = slot;
    else attributeSlots.set(owner, { [attribute]: slot });
    return slot;
  }

  // ---- State of the running translation ----

  const idle = () => ({ active: false, engine: 'google', provider: null, target: null, error: null, generation: (state?.generation ?? 0) + 1 });
  let state;
  state = idle();
  let pending = new Map(); // key -> { segments: Set, parts, keep, pre, engine, provider }
  let memo = new Map(); // key -> result
  const underway = new Set(); // keys that were sent and have no answer yet, also from before a restart
  let waiting = new WeakMap(); // element -> segments that wait until it is near the viewport
  let work = []; // elements to scan, the next one last
  let wave = 0; // counts groups of passages that came into view
  let scanned = new WeakSet();
  let openHosts = new Set(); // custom elements without a shadow root yet
  let mutationObserver;
  let visibility;
  let inFlight = 0;
  let counts = { done: 0, failed: 0 };
  let attempts = 0;
  let rejections = 0;
  let resumeAt = 0;
  let resumes = 0;
  let timers = new Set();
  let scanning = false;

  function later(action, ms) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      action();
    }, ms);
    timers.add(timer);
  }

  // ---- Finding text ----

  const displayOf = (element) => {
    if (element.namespaceURI === SVG) return ['tspan', 'textPath', 'a'].includes(element.localName) ? 'inline' : 'block';
    return getComputedStyle(element).display;
  };
  const INLINE_DISPLAY = new Set(['inline', 'contents', 'ruby', 'ruby-base']);
  const isInline = (element) => INLINE_DISPLAY.has(displayOf(element));

  /** The element whose scan covers this node: its nearest ancestor that is not inline. */
  function blockOf(node) {
    let element = node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? node : node.parentNode;
    while (element?.nodeType === Node.ELEMENT_NODE && element !== document.body && element.parentNode && isInline(element) && !shadowOf(element)) element = element.parentNode;
    return element;
  }

  /** Whether an ancestor keeps this node out of translation, which a scan from above would have noticed. */
  function isBlocked(node, { attributes = false } = {}) {
    for (let element = node; element; element = element.parentNode ?? element.host) {
      if (element.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = tagOf(element);
      const isSelf = element === node;
      if (attributes && isSelf ? NO_ATTRIBUTES.has(tag) : SKIP.has(tag) && tag !== 'HEAD') return true; // an input has a hint, but no text
      if (!isSelf && element.getAttribute('role') === 'textbox') return true;
      if (KEEP.has(tag) || (!attributes && isBareOption(element)) || isExcluded(element) || element === CTE.uiHost) return true;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    return attributes && SKIP.has(tagOf(node)) ? node.isContentEditable : isEditable(node);
  }

  /**
   * Finds the passages directly inside a block: runs of text nodes with only inline elements
   * between them. Blocks inside it are added to the work list, `deep` or if never seen.
   */
  function scan(block, deep) {
    const inside = [];
    let run = [];
    let preserve;
    let nextId = 1;

    const flush = () => {
      if (run.length > 0) addSegment(block, run, preserve);
      run = [];
    };
    /** `path` lists the inline elements around the text, from the outside in. */
    const visit = (parent, path) => {
      for (let node = parent.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === Node.TEXT_NODE) {
          if (node.data === '' && !textSlots.get(node)?.isOurs) continue; // our translation may leave a node empty
          preserve ??= /^(pre|break-spaces)/.test(getComputedStyle(node.parentElement ?? block.host ?? block).whiteSpace);
          run.push({ slot: slotOf(node), path });
          // Thousands of inline elements in a row (transcripts, one span per word) are cut into passages.
          if (run.length >= LONG_RUN && (/[.!?。！？]\s*$/.test(node.data) || run.length >= 2 * LONG_RUN)) flush();
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          visitElement(node, path);
        }
      }
    };
    const visitElement = (element, path) => {
      if (element === CTE.uiHost) return;
      const tag = tagOf(element);
      if (tag === 'BR') return flush();
      if (tag === 'WBR') return;
      const display = displayOf(element);
      const inline = INLINE_DISPLAY.has(display);
      if (isExcluded(element) || KEEP.has(tag)) {
        if (display === 'none') return;
        const text = element.textContent;
        if (text.length > KEEP_CHARS || !inline) return flush();
        if (text.trim() !== '') run.push({ kept: text, path: [...path, { id: nextId++, link: true }] });
        return;
      }
      const skip = SKIP.has(tag);
      if (!skip && isEditable(element)) return flush();
      scanAttributes(element);
      if (skip) {
        if (!['IMG', 'RT', 'RP'].includes(tag) && !inline && display !== 'none') flush();
        return;
      }
      if (isBareOption(element)) return;
      if (inline && !shadowOf(element)) {
        if (isCustom(element)) openHosts.add(new WeakRef(element));
        return visit(element, [...path, { id: nextId++, link: isLink(element) }]);
      }
      if (display !== 'none') flush(); // hidden text does not split the sentence around it
      if (deep || !scanned.has(element)) inside.push({ block: element, deep });
    };

    if (block.nodeType === Node.ELEMENT_NODE) {
      const shadow = shadowOf(block);
      if (shadow) addRoot(shadow);
      else if (isCustom(block)) openHosts.add(new WeakRef(block));
    }
    scanned.add(block);
    visit(block, []);
    flush();
    work.push(...inside.reverse()); // so that the page is scanned from top to bottom
  }

  function addRoot(shadow) {
    if (scanned.has(shadow)) return;
    mutationObserver?.observe(shadow, OBSERVED);
    if (state.active) shadow.addEventListener('load', onLoad, { capture: true, signal: CTE.life.signal });
    work.push({ block: shadow, deep: true });
  }

  function scanAttributes(element) {
    if (NO_ATTRIBUTES.has(tagOf(element))) return;
    for (const name of ATTRIBUTES) {
      if (!element.hasAttribute(name)) continue;
      if (name === 'value') {
        // A named button sends its value to the server, so that text has to stay.
        if (tagOf(element) !== 'INPUT' || !['button', 'submit', 'reset'].includes(element.type) || element.name) continue;
      } else if (name === 'alt' && !['IMG', 'AREA', 'INPUT'].includes(tagOf(element))) {
        continue;
      }
      addSegment(element, [{ slot: slotOf(element, name), path: [] }], false);
    }
  }

  // ---- Segments ----

  /** Another provider does not get the credit for the answers of the one before. */
  const keyOf = ({ passage }, engine) => `${engine === 'ai' ? state.provider : engine}\n${state.target}\n${JSON.stringify(passage)}`;

  /** While set, passages are collected here instead of being queued. */
  let collected = null;

  function addSegment(block, run, pre) {
    // White space at the edges is not part of the passage.
    const text = ({ slot, kept }) => (slot ? slot.source : kept);
    const isBlank = (item) => text(item).trim() === '';
    const first = run.findIndex((item) => !isBlank(item));
    if (first < 0) return;
    const items = run.slice(first, run.findLastIndex((item) => !isBlank(item)) + 1);
    if (!CTE.hasWords(items.map((item) => (item.slot ? text(item) : ' ')).join(''))) return;
    const texts = items.map(text);
    if (texts.reduce((sum, part) => sum + part.length, 0) > LONGEST_PASSAGE) return;

    const slots = items.map((item) => item.slot ?? null);
    const real = slots.filter(Boolean);
    if (real.some((slot) => slot.frozen)) return;
    const passage = {
      parts: texts,
      keep: items.flatMap((item, index) => (item.slot ? [] : [index])),
      pre: Boolean(pre),
      ...CTE.markup(items.map((item) => item.path)),
    };
    const key = JSON.stringify(passage);
    const previous = real[0].segment;
    if (previous && previous.generation === state.generation && previous.key === key
      && previous.slots.length === slots.length && real.every((slot) => slot.segment === previous)) {
      if (collected) collected.push(previous);
      else if (previous.result) show(previous, previous.result); // the page put its text back
      return;
    }
    const segment = { block, slots, passage, key, generation: state.generation, engine: state.engine, result: null };
    for (const slot of real) slot.segment = segment;
    if (collected) return void collected.push(segment);
    const known = memo.get(keyOf(segment, state.engine));
    if (known) finish(segment, known);
    else watch(segment);
  }

  /** Asks for the translation once the block comes near the viewport. */
  function watch(segment) {
    const element = boxOf(segment.block);
    if (!element || !visibility) return request(segment, state.engine);
    if (waiting.has(element)) waiting.get(element).push(segment);
    else waiting.set(element, [segment]);
    visibility.observe(element);
  }

  /** An element with a box of its own, or null for text that is never on the page (the title). */
  function boxOf(block) {
    let element = block.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? block.host : block;
    if (element.tagName === 'TITLE') return null;
    if (element.namespaceURI === SVG) element = element.ownerSVGElement ?? element;
    if (element.tagName === 'OPTION' || element.tagName === 'OPTGROUP') element = element.closest('select') ?? element;
    while (getComputedStyle(element).display === 'contents' && element.parentElement) element = element.parentElement;
    return element;
  }

  function onVisible(entries) {
    wave++;
    const near = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
    for (const { target } of near) {
      visibility.unobserve(target);
      const segments = waiting.get(target) ?? [];
      waiting.delete(target);
      for (const segment of segments) if (isCurrent(segment) && !segment.result && segment.engine === state.engine) request(segment, state.engine);
    }
    pump();
  }

  const isCurrent = (segment) => segment.generation === state.generation
    && segment.slots.every((slot, index) => !slot || (slot.segment === segment && slot.source === segment.passage.parts[index]));

  function request(segment, engine) {
    segment.engine = engine;
    const key = keyOf(segment, engine);
    const known = memo.get(key);
    if (known) return finish(segment, known);
    if (pending.has(key)) {
      pending.get(key).segments.add(segment);
      pending.get(key).wave = wave;
    } else {
      pending.set(key, { key, engine, provider: state.provider, segments: new Set([segment]), passage: segment.passage, wave, sent: false });
    }
    schedulePump();
  }

  // ---- Translating ----

  let pumpScheduled = false;
  function schedulePump() {
    if (pumpScheduled) return;
    pumpScheduled = true;
    queueMicrotask(() => {
      pumpScheduled = false;
      pump();
    });
  }

  /** Google gets a tag of about 22 characters around each inline element. */
  const sizeWithMarkup = ({ parts, paths }) => parts.reduce((sum, text, index) => sum + text.length + 22 * paths[index].length, 0);

  function pump() {
    if (state.error || Date.now() < resumeAt) return;
    while (inFlight < BATCH[state.engine].parallel) {
      const batch = [];
      let chars = 0;
      // What came into view last is what the user looks at now.
      for (const entry of [...pending.values()].sort((a, b) => b.wave - a.wave)) {
        if (entry.sent || underway.has(entry.key) || (batch.length > 0 && (entry.engine !== batch[0].engine || entry.provider !== batch[0].provider))) continue;
        // Text that has left the page in the meantime is not worth paying for.
        if (![...entry.segments].some(isCurrent)) {
          pending.delete(entry.key);
          continue;
        }
        const known = memo.get(entry.key); // an answer to a request from before a restart
        if (known) {
          pending.delete(entry.key);
          for (const segment of entry.segments) if (isCurrent(segment) && segment.engine === entry.engine) finish(segment, known);
          continue;
        }
        const size = sizeWithMarkup(entry.passage);
        if (batch.length > 0 && chars + size > BATCH[entry.engine].chars) break;
        batch.push(entry);
        chars += size;
        if (batch.length >= BATCH[entry.engine].segments) break;
      }
      if (batch.length === 0) return;
      send(batch);
    }
  }

  const BATCH_ERRORS = new Set(['BAD_REQUEST', 'BAD_OUTPUT', 'INTERNAL', 'AI_BAD_REQUEST', 'AI_BAD_OUTPUT', 'AI_REFUSED', 'AI_TIMEOUT', 'CLI_FAILED']);

  async function send(batch) {
    const { generation, target } = state;
    const round = resumes;
    inFlight++;
    for (const entry of batch) {
      entry.sent = true;
      underway.add(entry.key);
    }
    let reply;
    try {
      reply = await CTE.ask({
        type: 'segments', engine: batch[0].engine, provider: batch[0].provider, target, title: document.title.slice(0, 300),
        segments: batch.map(({ passage }, id) => ({ id, ...passage })),
      });
    } catch (error) {
      reply = { results: [], error: error?.code ? error : { code: 'INTERNAL' } };
    }
    const results = new Map(reply.results.map((result) => [result.id, result]));
    batch.forEach(({ key }, id) => {
      underway.delete(key);
      if (!results.has(id) || results.get(id).failed) return;
      if (memo.size >= MEMO_ENTRIES) memo.delete(memo.keys().next().value);
      memo.set(key, results.get(id));
    });
    if (generation !== state.generation) return pump(); // stopped or restarted meanwhile
    inFlight--;
    // Something about this batch is wrong, not about the engine: the rest of the page goes on.
    const rejected = (BATCH_ERRORS.has(reply.error?.code) && ++rejections < MAX_REJECTED)
      || (reply.error?.code === 'PROVIDER_CHANGED' && state.engine === 'google'); // only a paragraph was for the AI
    if (rejected) reply.error = undefined;
    else if (!reply.error) rejections = 0;
    batch.forEach((entry, id) => {
      const result = results.get(id);
      if (reply.error && (!result || result.failed)) {
        entry.sent = false; // stays in the queue
        return;
      }
      pending.delete(entry.key);
      if (!result || result.failed) {
        counts.failed += entry.segments.size;
        return;
      }
      for (const segment of entry.segments) if (isCurrent(segment) && segment.engine === entry.engine) finish(segment, result);
    });
    if (reply.error && round === resumes) onError(reply.error);
    else if (!reply.error) attempts = 0;
    pump();
  }

  function onError(error) {
    if (state.error || Date.now() < resumeAt) return; // another batch of the same burst reported it
    const delay = CTE.retryDelay(error, attempts++);
    if (delay === null) {
      state.error = error;
      CTE.ask({ type: 'page-error', code: error.code }).catch(() => {});
      return;
    }
    resumeAt = Date.now() + delay;
    later(pump, delay + 10);
  }

  function finish(segment, result) {
    if (!segment.result) counts.done++;
    segment.result = result;
    show(segment, result);
  }

  function show(segment, { parts, same }) {
    segment.slots.forEach((slot, index) => {
      slot?.show(same ? segment.passage.parts[index] : parts[index]);
    });
  }

  // ---- Scanning in slices, so that a big page stays responsive ----

  async function runScan() {
    if (scanning) return;
    scanning = true;
    const { generation } = state;
    try {
      while (work.length > 0) {
        const end = performance.now() + SCAN_SLICE_MS;
        for (let step = 0; work.length > 0 && (step % 8 !== 0 || performance.now() < end); step++) {
          const { block, deep } = work.pop();
          if (block.isConnected) scan(block, deep);
        }
        if (work.length > 0) await new Promise((resolve) => setTimeout(resolve));
        if (generation !== state.generation) return;
      }
    } finally {
      scanning = false;
      if (work.length > 0) runScan();
    }
  }

  // ---- Changes made by the page ----

  const OBSERVED = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES };
  let dirty = new Map(); // block -> deep
  let settleTimer;

  function markDirty(block, deep = false) {
    if (!block) return;
    dirty.set(block, deep || dirty.get(block) || false);
    settleTimer ??= setTimeout(settle, SETTLE_MS);
  }

  function settle() {
    settleTimer = undefined;
    const blocks = dirty;
    dirty = new Map();
    for (const [parent, { nodes, history }] of replaced) {
      if (CTE.churn(history, Date.now(), false, { max: 10 }) === 'ok') for (const [node, deep] of nodes) blocks.set(node, deep || blocks.get(node) || false);
      else postpone(history, () => markDirty(parent, true));
    }
    replaced = new Map();
    for (const [block, deep] of blocks) {
      if (!block.isConnected) continue;
      if (block.nodeType === Node.ELEMENT_NODE) markAttribute(block);
      if (!isBlocked(block)) work.push({ block, deep });
    }
    runScan();
  }

  function onMutations(records) {
    const shrunk = new Set(records.filter(({ removedNodes }) => [...removedNodes].some((node) => node !== CTE.uiHost)).map(({ target }) => target));
    for (const { type, target, attributeName, addedNodes, removedNodes } of records) {
      if (type === 'childList') {
        if (addedNodes.length > 0 && removedNodes.length > 0) carryOver(removedNodes, addedNodes);
        for (const node of addedNodes) onAdded(node, shrunk.has(target) ? target : null);
        // A sentence that lost some of its words is a new sentence.
        for (const node of removedNodes) if (node.nodeType === Node.TEXT_NODE ? node.data.trim() : INLINE.has(node.tagName)) markReplaced(blockOf(target));
      } else {
        const slot = type === 'characterData' ? textSlots.get(target) : attributeSlots.get(target)?.[attributeName];
        if (slot && slot.written !== null && slot.read() === slot.written) continue; // our own write
        onRewritten(slot, target, type);
      }
    }
  }

  /** A page that appends to `textContent` or to the markup puts our text into new nodes: they get the originals of the old ones. */
  function carryOver(removedNodes, addedNodes) {
    const textsIn = (nodes) => [...nodes].flatMap((node) => {
      if (node.nodeType === Node.TEXT_NODE) return [node];
      const texts = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (texts.length <= CARRY_NODES && walker.nextNode()) texts.push(walker.currentNode);
      return texts;
    });
    const old = textsIn(removedNodes).map((node) => ({ shown: node.data, slot: textSlots.get(node) }));
    if (old.length > CARRY_NODES || !old.some(({ slot }) => slot?.isOurs)) return;
    const added = textsIn(addedNodes);
    if (added.length > CARRY_NODES) return;
    const adopt = (node, original, shown) => {
      const source = node.data === shown ? original : CTE.recoverSource(node.data, original, shown);
      if (source !== null) slotOf(node).adopt(source);
      return source !== null;
    };
    if (added.length === 1 && old.length > 1) {
      adopt(added[0], old.map(({ slot, shown }) => (slot ? slot.source : shown)).join(''), old.map(({ shown }) => shown).join(''));
      return;
    }
    let next = 0;
    for (const node of added) {
      const at = old.findIndex(({ slot, shown }, index) => index >= next && shown !== '' && slot?.isOurs && adopt(node, slot.original, shown));
      if (at >= 0) next = at + 1;
    }
  }

  /** `parent` is set when the same parent also lost nodes: then this may be the same thing again and again. */
  function onAdded(node, parent) {
    if (node === CTE.uiHost || !node.isConnected) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data.trim()) markReplaced(blockOf(node));
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (!isInline(node)) return parent ? markReplaced(parent, node, true) : markDirty(node, true);
      for (const element of node.getElementsByTagName('*')) scanned.delete(element);
      markReplaced(blockOf(node));
    }
  }

  function onRewritten(slot, target, type) {
    const rescan = () => (type === 'characterData' ? markDirty(blockOf(target)) : markAttribute(target));
    if (!slot) return rescan();
    if (slot.frozen) return;
    const undone = slot.written !== null && slot.read() === slot.writtenFor;
    slot.sync();
    const verdict = CTE.churn(slot.history, Date.now(), undone);
    if (verdict === 'ok') return rescan();
    if (verdict === 'stop') {
      slot.frozen = true;
      slot.forget();
      return;
    }
    postpone(slot.history, rescan);
  }

  /** For text that changes all the time, such as a clock: one translation now and then. */
  function postpone(history, action) {
    if (history.waiting) return;
    history.waiting = true;
    later(() => {
      history.waiting = false;
      action();
    }, TICKER_MS);
  }

  let blockHistory = new WeakMap();
  let replaced = new Map(); // parent -> { nodes: Map(block -> deep), history }

  /** Content that was replaced instead of changed, with the same limit for each parent. */
  function markReplaced(parent, node = parent, deep = false) {
    if (!parent) return;
    if (!blockHistory.has(parent)) blockHistory.set(parent, {});
    if (!replaced.has(parent)) replaced.set(parent, { nodes: new Map(), history: blockHistory.get(parent) });
    const { nodes } = replaced.get(parent);
    nodes.set(node, deep || nodes.get(node) || false);
    settleTimer ??= setTimeout(settle, SETTLE_MS);
  }

  function markAttribute(element) {
    if (!isBlocked(element, { attributes: true })) scanAttributes(element);
  }

  /** `attachShadow` causes no mutation, so custom elements that had no root are looked at again. */
  function checkHosts() {
    for (const ref of openHosts) {
      const host = ref.deref();
      const shadow = host && shadowOf(host);
      if (shadow) addRoot(shadow);
      if (!host || shadow || !host.isConnected) openHosts.delete(ref);
    }
    if (work.length > 0) runScan();
    later(checkHosts, HOST_CHECK_MS);
  }

  /** Content scripts of a new iframe do not know that this page is being translated. */
  let frameTimer;
  function onLoad(event) {
    if (!event.isTrusted || !['IFRAME', 'FRAME'].includes(event.composedPath()[0]?.tagName)) return;
    clearTimeout(frameTimer);
    frameTimer = setTimeout(() => state.active && CTE.ask({ type: 'frame-added' }).catch(() => {}), 300);
  }

  // ---- Commands ----

  function reset() {
    mutationObserver?.disconnect();
    visibility?.disconnect();
    for (const timer of timers) clearTimeout(timer);
    clearTimeout(settleTimer);
    settleTimer = undefined;
    timers = new Set();
    pending = new Map();
    waiting = new WeakMap();
    work = [];
    dirty = new Map();
    replaced = new Map();
    blockHistory = new WeakMap();
    scanned = new WeakSet();
    openHosts = new Set();
    inFlight = 0;
    attempts = 0;
    rejections = 0;
    resumeAt = 0;
    counts = { done: 0, failed: 0 };
    document.removeEventListener('load', onLoad, true);
  }

  function start({ engine, provider = null, target }) {
    if (state.active && !state.error && state.engine === engine && (engine === 'google' || state.provider === provider) && state.target === target) return;
    reset();
    state = { ...idle(), active: true, engine, provider, target };
    mutationObserver = new MutationObserver(onMutations);
    visibility = new IntersectionObserver(onVisible, { rootMargin: '60% 0px', scrollMargin: '60% 0px' });
    mutationObserver.observe(document, OBSERVED);
    document.addEventListener('load', onLoad, { capture: true, signal: CTE.life.signal });
    const title = window === window.top ? document.querySelector('head > title') : null;
    if (title) work.push({ block: title, deep: true });
    if (document.body && !isBlocked(document.body)) {
      scanAttributes(document.body);
      work.push({ block: document.body, deep: true });
    }
    runScan();
    later(checkHosts, HOST_CHECK_MS);
  }

  /** The user wants a paused page to go on. Answers to requests from before no longer pause it. */
  function resume() {
    if (state.error?.code !== 'PAUSED') return;
    state.error = null;
    attempts = 0;
    resumes++;
    pump();
  }

  function restore() {
    reset();
    mutationObserver = undefined;
    visibility = undefined;
    state = idle();
    for (const ref of [...changed]) ref.deref()?.restore();
    changed.clear();
  }

  /** Redoes the block around a node, also on a page that is not being translated. */
  function translateParagraph(node, { engine, provider, target }) {
    const block = blockOf(node);
    if (!block || isBlocked(block)) return;
    if (!state.active) state = { ...state, target, error: null };
    // The rest of a page that waits for another provider stays as it is.
    if (state.engine === 'google' || state.provider === provider) state.error = null;
    state.provider = provider;
    resumeAt = 0;
    const queued = work;
    work = [];
    collected = [];
    scan(block, false);
    const segments = collected;
    collected = null;
    work = state.active ? [...queued, ...work] : [];
    for (const segment of segments) request(segment, engine);
    pump();
    if (work.length > 0) runScan();
  }

  const status = () => ({
    active: state.active, engine: state.engine, provider: state.provider, target: state.target, error: state.error,
    ...counts, pending: [...pending.values()].reduce((sum, entry) => sum + entry.segments.size, 0) + (scanning ? 1 : 0),
    paused: Date.now() < resumeAt, changed: changed.size,
  });

  /** The page keeps what it shows, and nothing more is asked in the name of the provider before. */
  function providerChanged() {
    if (state.active && state.engine === 'ai' && !state.error) state.error = { code: 'PROVIDER_CHANGED' };
  }

  CTE.page = { providerChanged, start, resume, restore, translateParagraph, status };
})();
