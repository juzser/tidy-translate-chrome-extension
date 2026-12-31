// Watches the selection, offers the button and opens the bubble.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  const MAX_CHARS = 100_000; // the service worker has its own, lower limit and explains it
  const USER_ACTION_MS = 5000;
  const FIELD_TYPES = ['text', 'search', 'url', 'email', 'tel'];
  const isField = (element) => element?.tagName === 'TEXTAREA' || (element?.tagName === 'INPUT' && FIELD_TYPES.includes(element.type));

  let pointer = null; // where the last press ended, because the text of a field has no rectangle

  function focusedElement() {
    let element = document.activeElement;
    for (let inner; element instanceof HTMLElement && (inner = chrome.dom.openOrClosedShadowRoot(element)?.activeElement);) element = inner;
    return element;
  }

  /** The selection of the document, or of the shadow root the last press was in. */
  function currentSelection() {
    const inShadow = pointer?.root.getSelection?.();
    const selection = inShadow && !inShadow.isCollapsed ? inShadow : document.getSelection();
    return selection && selection.rangeCount > 0 && !selection.isCollapsed ? selection : null;
  }

  const modalOf = (element) => element?.closest(':modal') ?? undefined;

  /** `{ text, parent, anchor(), context() }` or null. */
  function read() {
    const field = focusedElement();
    if (!CTE.bubble.hasFocus() && isField(field)) {
      const { value, selectionStart: start, selectionEnd: end } = field;
      if (start === end) return null;
      return {
        text: value.slice(start, end), parent: modalOf(field),
        anchor: () => CTE.anchorOfField(field, pointer),
        context: () => CTE.contextAround(value.slice(0, start), value.slice(start, end), value.slice(end)),
      };
    }
    const selection = currentSelection();
    if (!selection) return null;
    const range = selection.getRangeAt(0);
    const text = selection.toString();
    return { text, parent: modalOf(range.startContainer.parentElement), anchor: () => CTE.anchorOfRange(range), context: () => contextOf(range, text) };
  }

  function contextOf(range, text) {
    let block = range.commonAncestorContainer;
    while (block.parentElement && (block.nodeType !== Node.ELEMENT_NODE || getComputedStyle(block).display.startsWith('inline'))) block = block.parentElement;
    const rest = (setEdge) => {
      const part = document.createRange();
      part.selectNodeContents(block);
      setEdge(part);
      return part.toString();
    };
    return CTE.contextAround(
      rest((part) => part.setEnd(range.startContainer, range.startOffset)), text,
      rest((part) => part.setStart(range.endContainer, range.endOffset)),
    );
  }

  const isUsable = (selected) => selected && selected.text.length <= MAX_CHARS && CTE.hasWords(selected.text);

  /** Without `engine`: the one for "just translate", which the service worker chooses. */
  function translate({ engine, keyboard = false } = {}) {
    const selected = read();
    if (!isUsable(selected)) {
      if (keyboard) CTE.bubble.useAi(); // the page may have dropped the selection meanwhile
      return;
    }
    const { text, parent, anchor, context } = selected;
    CTE.bubble.open({ text: text.trim(), parent, anchor: anchor(), context: context(), engine, keyboard });
  }

  // ---- The button ----

  let timer;
  let offered = ''; // the text that already has its button

  function offerSoon(delay) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const selected = read();
      if (!isUsable(selected)) return CTE.bubble.hideIcon();
      if (CTE.bubble.isOpen() || (selected.text === offered && CTE.bubble.hasIcon())) return;
      const { showIcon } = await CTE.config();
      if (!showIcon || CTE.bubble.isOpen() || read()?.text !== selected.text) return;
      offered = selected.text;
      await CTE.bubble.showIcon(selected.anchor(), selected.parent, () => translate());
    }, delay);
  }

  const isInside = (event) => CTE.isOwnEvent(event);
  const listen = (type, listener) => addEventListener(type, (event) => event.isTrusted && listener(event), { capture: true, passive: type !== 'keydown', signal: CTE.life.signal });

  let isPressed = false;
  let lastAction = -Infinity; // the last thing the user did here with the mouse or the keyboard

  function notePointer(event) {
    pointer = { x: event.clientX, y: event.clientY, root: CTE.elementAt(event).getRootNode?.() ?? document };
    lastAction = performance.now();
  }

  listen('pointerdown', (event) => {
    if (isInside(event)) return;
    isPressed = true;
    notePointer(event);
    CTE.bubble.hideIcon();
    CTE.bubble.close();
  });

  for (const type of ['pointerup', 'mouseup', 'pointercancel', 'dragend']) {
    listen(type, (event) => {
      isPressed = false;
      if (event.button > 0 || isInside(event)) return;
      if (type === 'pointerup' || type === 'mouseup') notePointer(event);
      offerSoon(30); // a click that clears the selection does so after this event
    });
  }

  listen('pointermove', (event) => {
    if (event.buttons !== 0) lastAction = performance.now();
    else isPressed = false; // the page kept the release to itself
  });

  listen('keyup', (event) => {
    if (isInside(event)) return;
    lastAction = performance.now();
    if (event.shiftKey || event.key === 'Shift' || (event.key === 'a' && (event.metaKey || event.ctrlKey))) offerSoon(250);
  });

  /** For pages that stop the events above. Only right after something the user did, never for a selection made by the page. */
  document.addEventListener('selectionchange', (event) => {
    if (!event.isTrusted || !(navigator.userActivation.isActive || performance.now() - lastAction < USER_ACTION_MS)) return;
    offerSoon(isPressed ? 1000 : 300); // while the button is down the selection still grows
  }, { signal: CTE.life.signal });

  function onKeydown(event) {
    lastAction = performance.now();
    const handled = event.key === 'Escape' ? CTE.question.close() || CTE.bubble.back() : event.key === 'Tab' && !event.shiftKey && CTE.bubble.enter();
    if (event.key === 'Escape') CTE.bubble.hideIcon();
    if (!handled) return;
    // The same key would otherwise also close a dialog of the page.
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  listen('keydown', onKeydown);
  // keys.js keeps what happens in the bubble from the page, and from the listener above.
  CTE.onOwnEvent = (event) => {
    if (!CTE.bubble.onEvent(event) && event.type === 'keydown') onKeydown(event);
  };

  CTE.selection = { translate, current: currentSelection, focused: focusedElement };
})();
