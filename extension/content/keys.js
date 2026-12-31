// Runs before the page's own scripts, so that this is the first listener on the window. What the user types
// in the bubble must not trigger the page's shortcuts, nor a dialog's attempts to keep the focus.
(() => {
  if (globalThis.tidyTranslateKeys) return; // injected twice
  globalThis.tidyTranslateKeys = true;
  const TYPES = [
    'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'textInput', 'compositionstart', 'compositionupdate', 'compositionend',
    'beforecopy', 'copy', 'beforecut', 'cut', 'beforepaste', 'paste', 'dragenter', 'dragover', 'dragleave', 'drop',
    'selectstart', 'selectionchange', 'focus', 'focusin', 'focusout', 'blur',
  ];
  for (const type of TYPES) {
    addEventListener(type, (event) => {
      const { isOwnEvent, onOwnEvent } = globalThis.CTE ?? {};
      if (!isOwnEvent?.(event)) return;
      event.stopImmediatePropagation();
      if (event.isTrusted) onOwnEvent?.(event);
    }, true);
  }
})();
