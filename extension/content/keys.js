// Runs before the page's own scripts, so that this is the first listener for keys. What the user types
// in the bubble must not trigger the page's shortcuts, nor a dialog's attempts to keep the focus.
(() => {
  if (globalThis.tidyTranslateKeys) return; // injected twice
  globalThis.tidyTranslateKeys = true;
  const TYPES = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'focus', 'focusin', 'focusout', 'blur'];
  for (const type of TYPES) {
    addEventListener(type, (event) => {
      const { uiHost, onOwnEvent } = globalThis.CTE ?? {}; // the bubble is in a closed shadow root: from outside, its host is the target
      if (!uiHost || event.target !== uiHost) return;
      event.stopImmediatePropagation();
      if (event.isTrusted) onOwnEvent?.(event);
    }, true);
  }
})();
