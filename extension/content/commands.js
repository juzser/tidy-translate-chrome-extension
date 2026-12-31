// Orders from the service worker, which gets them from the popup, the menu and the keyboard.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  let clicked = null; // what the context menu was opened on
  addEventListener('contextmenu', (event) => {
    if (event.isTrusted) clicked = new WeakRef(event.composedPath()[0]); // the page must not choose the paragraph
  }, { capture: true, signal: CTE.life.signal });

  /** The keyboard command goes to all frames; only the one with the focus answers. */
  const hasFocus = () => document.hasFocus() && !['IFRAME', 'FRAME'].includes(document.activeElement?.tagName);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    switch (message.type) {
      case 'page-state':
        sendResponse(CTE.page.status());
        break;
      case 'page-start':
        CTE.question.close();
        CTE.page.start(message);
        break;
      case 'page-continue':
        CTE.page.resume();
        break;
      case 'page-restore':
        CTE.page.restore();
        break;
      case 'paragraph': {
        const node = clicked?.deref();
        if (node?.isConnected) CTE.page.translateParagraph(node, message);
        break;
      }
      case 'selection':
        if (!message.keyboard || hasFocus()) CTE.selection.translate(message);
        break;
      case 'page-question':
        CTE.question.open(message);
        break;
      case 'config-changed':
        CTE.forgetConfig();
        if (!message.providerChanged) break;
        CTE.page.providerChanged();
        CTE.bubble.close(); // it names the provider before
        CTE.question.close();
        break;
    }
  });

  CTE.isComplete = true;
})();
