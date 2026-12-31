// A small panel on the page for the shortcut and the menu, when the popup is not there: whether to translate whole
// pages with an AI, or what keeps the page from being translated. Only presses of the user count.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  let box = null;
  let returnFocus;

  /** `provider` and `via`, or `problem`: an error code. */
  async function open({ provider, via, problem }) {
    const { el, icon, mount, append, prepare } = CTE.ui;
    let texts;
    try {
      texts = await prepare();
      if (provider && texts.config.ai.id !== provider) { // the news of a change is still on its way
        CTE.forgetConfig();
        texts = await prepare();
      }
    } catch {
      return; // the extension was updated or removed
    }
    const { config, t, explain, explainShort } = texts;
    if (provider && config.ai.id !== provider) return;
    close();
    CTE.bubble.hideIcon();
    CTE.bubble.close();
    mount([...document.querySelectorAll(':modal')].at(-1)); // everything outside a modal dialog cannot be pressed

    const press = (name, text, onclick, className = '') => {
      const button = el('button', { text, className, onclick: (event) => event.isTrusted && onclick() });
      button.dataset.name = name;
      return button;
    };
    const answer = (allowed) => {
      close();
      CTE.ask({ type: 'page-answer', provider, allowed }).catch(() => {});
    };
    const settings = () => {
      close();
      CTE.ask({ type: 'open-options', section: 'ai' }).catch(() => {});
    };
    box = el('div', { className: 'question', role: 'alertdialog', tabIndex: -1, 'aria-labelledby': 'question-title', 'aria-describedby': 'question-text' },
      el('strong', { id: 'question-title' }, icon(problem ? 'warn' : 'ai'), problem ? explainShort(problem) : t('pageAsk', config.ai.name)),
      el('p', { id: 'question-text', text: problem ? explain(problem) : t(via === 'host' ? 'pageAskPlan' : 'pageAskKey') }),
      el('div', { className: 'question-row' }, ...(problem
        ? [press('settings', t('openSettings'), settings, 'primary'), press('no', t('close'), close)]
        : [press('yes', t('pageAskYes'), () => answer(true), 'primary'), press('no', t('cancel'), () => answer(false))])));
    append(box);
    returnFocus = CTE.selection.focused();
    // The box itself, not a button: an Enter meant for the page must not say yes.
    box.focus({ preventScroll: true });
  }

  function close() {
    if (!box) return false;
    const hadFocus = box.matches(':focus-within');
    box.remove();
    box = null;
    if (hadFocus) returnFocus?.focus?.({ preventScroll: true });
    CTE.ui.unmountIfEmpty();
    return true;
  }

  CTE.question = { open, close };
})();
