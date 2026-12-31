// The button next to a selection, the one-row bubble `[icon] translation [three dots]` and the
// popover behind the dots. All live in one closed shadow root, so the page can neither read a
// translation nor press a button.
(() => {
  const { CTE } = globalThis;
  if (CTE.isComplete) return;

  const SVG = 'http://www.w3.org/2000/svg';
  const PATHS = {
    translate: 'M3 5.5h10L10.5 3M13 10.5H3L5.5 13',
    spinner: 'M8 2a6 6 0 1 0 6 6',
    claude: 'M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8',
    dots: 'M8 3v.01M8 8v.01M8 13v.01',
    copy: 'M6 6V3.5a1 1 0 0 1 1-1h5.5a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1H10M3.5 6H9a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z',
    check: 'M3 8.5L6.5 12 13 4.5',
    swap: 'M5 3L2.5 5.5 5 8M2.5 5.5h9M11 8l2.5 2.5L11 13M13.5 10.5h-9',
    settings: 'M2 5h6.5M12.5 5H14M2 11h1.5M7.5 11H14M10.5 3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM5.5 9a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
    down: 'M3 6l5 5 5-5',
    warn: 'M8 5v3.5M8 11v.01M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2z',
  };

  function icon(name, { size = 16, className = '' } = {}) {
    const svg = document.createElementNS(SVG, 'svg');
    const attributes = {
      viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'dots' ? 2.4 : 1.6,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: className,
    };
    for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', PATHS[name]);
    svg.append(path);
    return svg;
  }

  function el(tag, { className, text, label, ...properties } = {}, ...children) {
    const element = document.createElement(tag);
    if (tag === 'button') element.type = 'button';
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    if (label) setLabel(element, label);
    for (const [name, value] of Object.entries(properties)) {
      if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
      else if (name in element) element[name] = value;
      else element.setAttribute(name, value);
    }
    element.append(...children);
    return element;
  }

  function setLabel(element, label) {
    element.title = label;
    element.setAttribute('aria-label', label);
  }

  let root; // the element in the shadow root that holds everything
  let config;
  let t;

  async function prepare() {
    config = await CTE.config();
    t = (name, ...values) => CTE.format(config.messages, name, ...values);
  }

  /** Everything outside a modal dialog is inert, so for a selection in one the host goes into it. */
  function mount(parent = document.documentElement) {
    if (!CTE.uiHost) {
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CTE.bubbleStyle);
      shadow.adoptedStyleSheets = [sheet];
      root = el('div', { className: 'root' });
      shadow.append(root);
      // Keys and clicks in here are not meant for the page.
      for (const type of ['keydown', 'keyup', 'keypress', 'click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'contextmenu', 'wheel']) {
        shadow.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
      }
      host.popover = 'manual'; // the top layer, above dialogs of the page
      CTE.uiHost = host;
    }
    const { uiHost } = CTE;
    if (uiHost.parentNode !== parent) parent.append(uiHost);
    if (!uiHost.matches(':popover-open')) uiHost.showPopover();
    root.classList.toggle('dark', config.theme === 'dark' || (config.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches));
    root.lang = 'en';
  }

  function unmountIfEmpty() {
    if (root?.childElementCount === 0) CTE.uiHost.remove();
  }

  /** Pressing something here must not take the selection or the focus from the page. */
  const keepFocus = (event) => {
    if (!event.target.closest('select, .text, .original, .senses')) event.preventDefault();
  };

  function languageName(code) {
    try {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
      return name[0].toUpperCase() + name.slice(1);
    } catch {
      return code;
    }
  }

  // ---- The button next to the selection ----

  let button;
  let buttonFloat;
  let buttonAnchor;

  async function showIcon(anchor, parent, onPress) {
    await prepare();
    hideIcon();
    mount(parent);
    button = el('button', {
      className: 'start', label: t('iconLabel'), onmousedown: keepFocus,
      onclick: (event) => {
        if (!event.isTrusted) return;
        hideIcon();
        onPress();
      },
    }, icon('translate', { size: 18 }));
    root.append(button);
    buttonAnchor = anchor;
    buttonFloat = CTE.float(button, anchor);
    placeButton();
  }

  function placeButton() {
    const { icon: beside, viewport } = buttonAnchor.base;
    const { left, top } = CTE.place({ left: beside.right + 4, top: beside.top, bottom: beside.bottom }, { width: 30, height: 30 }, viewport, { gap: 6, overlap: true });
    buttonFloat.put(left, top);
  }

  function hideIcon() {
    buttonFloat?.remove();
    button?.remove();
    button = undefined;
    unmountIfEmpty();
  }

  // ---- The bubble ----

  /** Claude answers a single word with its translation, then a few "(noun) meaning" lines. */
  function splitSenses(original, text) {
    const [first, ...rest] = text.split('\n');
    const senses = rest.join('\n').trim();
    return original.trim().length <= 40 && senses.startsWith('(') ? { text: first, senses } : { text, senses: '' };
  }

  class Bubble {
    constructor({ text, context, anchor, engine, keyboard }) {
      this.request = { text, context, source: undefined, target: undefined };
      this.anchor = anchor;
      this.keyboard = keyboard;
      this.results = {}; // per engine, for the chosen languages
      this.shown = null; // the result whose text is visible
      this.error = null;
      this.build();
      this.translate(engine);
    }

    build() {
      this.slot = el('button', { className: 'slot', onclick: () => this.useClaude(), onpointerenter: () => this.warm() });
      this.content = el('div', { className: 'content', 'aria-live': 'polite' });
      this.more = el('button', { className: 'slot more', label: t('more'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.togglePanel() }, icon('dots'));
      this.box = el('div', { className: 'bubble', role: 'dialog', 'aria-label': t('bubble'), onmousedown: keepFocus }, this.slot, this.content, this.more);
      root.append(this.box);
      this.boxFloat = CTE.float(this.box, this.anchor);
      this.resize = new ResizeObserver(() => this.move());
      this.resize.observe(this.box);
    }

    /** Places the bubble for its size, where the text was at first; from there it moves with the text. */
    move() {
      const { all, viewport } = this.anchor.base;
      const size = { width: this.box.offsetWidth, height: this.box.offsetHeight };
      const { left, top, side } = CTE.place(all, size, viewport, { side: this.side, overlap: true });
      this.side = side; // it stays on that side while text streams in
      this.place = { left, top, ...size };
      this.boxFloat.put(left, top);
      this.movePanel();
    }

    /** The window has another size. */
    placeAnew() {
      this.side = undefined;
      if (this.panel) this.panelBase = { x: 0, y: 0, viewport: this.anchor.base.viewport };
      this.move();
    }

    // ---- Translating ----

    get isWorking() {
      return Boolean(this.port || this.timer);
    }

    useClaude() {
      if (this.engine !== 'claude' || (this.error && !this.isWorking)) this.translate('claude');
    }

    /** Starts the CLI while the pointer is on its way, which saves about a second. */
    warm() {
      if (this.warmed || this.engine === 'claude') return;
      this.warmed = true;
      CTE.ask({ type: 'warm' }).catch(() => {});
    }

    translate(engine) {
      this.cancel();
      this.engine = engine;
      this.error = null;
      this.attempt = 0;
      const known = this.results[engine];
      if (known) this.showResult(known);
      else this.send();
    }

    changeLanguage(which, code) {
      this.request[which] = code || undefined;
      const { source, target } = this.request;
      // Giving one side the language of the other frees the other side.
      if (source && source === target) this.request[which === 'source' ? 'target' : 'source'] = undefined;
      this.results = {};
      this.translate(this.engine);
    }

    send() {
      let port;
      try {
        port = chrome.runtime.connect({ name: 'text' });
      } catch {
        return this.showError({ code: 'RELOAD_PAGE' });
      }
      this.port = port;
      this.render();
      const { engine } = this;
      let text = '';
      port.onMessage.addListener((message) => {
        if (this.port !== port) return;
        if (message.type === 'delta') {
          text += message.text;
          this.showText(splitSenses(this.request.text, text).text);
          return;
        }
        this.port = null;
        port.disconnect();
        if (message.type === 'done') {
          this.results[engine] = message;
          this.showResult(message);
        } else {
          this.onError(message);
        }
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (this.port !== port) return;
        this.port = null;
        this.onError({ code: chrome.runtime?.id ? 'DISCONNECTED' : 'RELOAD_PAGE' });
      });
      port.postMessage({ ...this.request, engine });
    }

    onError(error) {
      // Chrome may stop the service worker at any time; asking once more starts it again.
      if (error.code === 'DISCONNECTED' && this.attempt++ === 0) return this.send();
      if (error.code === 'RATE_LIMITED' && error.retryAfterMs <= 60_000 && this.attempt++ < 3) return this.waitAndRetry(error.retryAfterMs);
      this.showError(error);
    }

    waitAndRetry(ms) {
      const end = Date.now() + ms;
      const label = el('div', { className: 'quiet' });
      const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000);
        if (left > 0) {
          label.textContent = t('waitingSeconds', left);
          return;
        }
        clearInterval(this.timer);
        this.timer = undefined;
        this.shown = null;
        this.send();
      };
      this.timer = setInterval(tick, 500);
      tick();
      this.render();
      this.content.replaceChildren(label);
    }

    cancel() {
      clearInterval(this.timer);
      this.timer = undefined;
      const { port } = this;
      this.port = null;
      port?.disconnect();
    }

    // ---- What is shown ----

    showText(text, lang = '') {
      const current = this.content.querySelector('.text');
      if (current) Object.assign(current, { textContent: text, lang });
      else this.content.replaceChildren(el('div', { className: 'text', dir: 'auto', lang, text }));
      this.move();
    }

    showResult(result) {
      this.shown = result;
      this.showText(splitSenses(this.request.text, result.text).text, result.target);
      this.content.scrollTop = 0;
      this.render();
    }

    showError(error) {
      this.error = error;
      const { code } = error;
      const press = (text, onclick) => el('button', { text, onclick });
      const settings = (section, text) => press(text, () => CTE.ask({ type: 'open-options', section }).catch(() => {}));
      let action = press(t('retry'), () => this.translate(this.engine));
      if (code === 'NO_KEY') action = settings('key', t('addKey'));
      else if (['BAD_KEY', 'KEY_RESTRICTED', 'API_DISABLED', 'BILLING', 'FORBIDDEN', 'LIMIT_REACHED'].includes(code)) action = settings('key', t('openSettings'));
      else if (['HOST_MISSING', 'HOST_FORBIDDEN', 'CLAUDE_NOT_FOUND'].includes(code)) action = settings('claude', t('setUp'));
      else if (['TOO_LONG', 'RELOAD_PAGE'].includes(code)) action = null;
      this.content.replaceChildren(el('div', { className: 'problem', role: 'alert', title: t(`error_${code}`) }, el('span', { text: t(`short_${code}`) }), ...(action ? [action] : [])));
      this.render();
    }

    /** Brings the icon and the popover in line with the state; the text has its own functions. */
    render() {
      const { engine, isWorking, error } = this;
      const byClaude = engine === 'claude';
      this.box.setAttribute('aria-busy', String(isWorking));
      if (isWorking && !this.content.querySelector('.text')) {
        this.content.replaceChildren(el('div', { className: 'quiet', role: 'status', text: t(byClaude ? 'claudeWorking' : 'translating') }));
      }
      const look = isWorking ? (byClaude ? icon('claude', { className: 'pulse' }) : icon('spinner', { className: 'spin' }))
        : error ? icon('warn') : icon(byClaude ? 'claude' : 'translate');
      this.slot.replaceChildren(look);
      this.slot.classList.toggle('claude', byClaude && !error);
      this.slot.classList.toggle('failed', Boolean(error) && !isWorking);
      this.slot.disabled = byClaude && !error;
      setLabel(this.slot, !byClaude || error ? t('withClaude') : t(isWorking ? 'claudeWorking' : 'fromClaude'));
      if (this.panel) this.fillPanel();
      this.move();
    }

    // ---- The popover ----

    togglePanel() {
      if (this.panel) return this.closePanel();
      this.warm();
      this.panel = el('div', { className: 'panel', role: 'dialog', 'aria-label': t('details'), onmousedown: keepFocus });
      this.more.setAttribute('aria-expanded', 'true');
      root.append(this.panel);
      const { x, y } = this.anchor.sample();
      this.panelBase = { x, y, viewport: CTE.viewport() };
      this.panelFloat = CTE.float(this.panel, this.anchor);
      this.fillPanel();
      this.resize.observe(this.panel);
      if (this.more.matches(':focus-visible')) this.panel.querySelector('select').focus();
    }

    closePanel() {
      if (!this.panel) return false;
      const hadFocus = this.panel.matches(':focus-within');
      this.resize.unobserve(this.panel);
      this.panelFloat.remove();
      this.panel.remove();
      this.panel = null;
      this.more.setAttribute('aria-expanded', 'false');
      if (hadFocus) this.more.focus();
      return true;
    }

    movePanel() {
      if (!this.panel) return;
      this.panel.style.maxHeight = '';
      const { x, y, viewport } = this.panelBase; // how things were when it was opened
      const box = { left: this.place.left + x, top: this.place.top + y };
      const [width, height] = [this.panel.offsetWidth, this.panel.offsetHeight];
      const { left, top, maxHeight } = CTE.place({ left: box.left + this.place.width - width, top: box.top, bottom: box.top + this.place.height }, { width, height }, viewport, { gap: 6 });
      this.panel.style.maxHeight = `${maxHeight}px`;
      this.panelFloat.put(left, top, { x, y });
    }

    fillPanel() {
      const { primary, secondary, languages } = config;
      const { source, target, text } = this.request;
      const { shown, error, isWorking } = this;
      const focused = this.panel.querySelector(':focus')?.dataset.name;
      const result = !error && !isWorking ? shown : null;
      const detected = source ?? shown?.detected ?? null;
      const current = target ?? shown?.target ?? (detected === primary ? secondary : primary);
      const byName = languages.map((code) => ({ value: code, text: languageName(code) })).sort((a, b) => a.text.localeCompare(b.text));
      const pick = (which, label, options, value) => {
        const select = el('select', { label, onchange: () => this.changeLanguage(which, select.value) }, ...options.map((option) => el('option', option)));
        select.dataset.name = which;
        select.value = value;
        return el('span', { className: 'language' }, select, icon('down', { size: 10 }));
      };
      const press = (name, symbol, label, onclick, disabled = false) => {
        const item = el('button', { onclick, disabled }, icon(symbol, { size: 15 }), label);
        item.dataset.name = name;
        return item;
      };
      const automatic = { value: '', text: detected && !source ? languageName(detected) : t('autoDetect') };
      const first = [primary, secondary];
      const other = first.find((code) => code !== current && code !== detected);
      const { senses } = result ? splitSenses(text, result.text) : { senses: '' };

      this.panel.replaceChildren(
        ...(error && !isWorking ? [el('section', { className: 'explain', text: t(`error_${error.code}`) })] : []),
        ...(senses ? [el('section', {}, el('div', { className: 'senses', dir: 'auto', lang: result.target, text: senses }))] : []),
        el('section', {}, el('h2', { text: t('original') }), el('div', { className: 'original', dir: 'auto', lang: detected ?? '', text })),
        el('section', { className: 'languages' },
          pick('source', t('sourceLabel'), [automatic, ...byName], source ?? ''),
          el('span', { className: 'arrow', text: '→', 'aria-hidden': 'true' }),
          pick('target', t('targetLabel'), [...byName].sort((a, b) => first.includes(b.value) - first.includes(a.value)), current)),
        el('div', { className: 'menu' },
          ...(other ? [press('swap', 'swap', t('useTarget', languageName(other)), () => this.changeLanguage('target', other))] : []),
          press('copy', 'copy', t('copy'), () => this.copy(), !result),
          this.engine === 'claude' ? press('engine', 'translate', t('withGoogle'), () => this.translate('google')) : press('engine', 'claude', t('withClaude'), () => this.translate('claude')),
          press('settings', 'settings', t('openSettings'), () => CTE.ask({ type: 'open-options' }).catch(() => {}))),
      );
      if (focused) (this.panel.querySelector(`[data-name="${focused}"]:not(:disabled)`) ?? this.panel.querySelector('select')).focus();
      this.movePanel();
    }

    async copy() {
      const { text } = this.shown;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        copyWithoutPermission(text); // plain http pages have no clipboard API
      }
      this.panel?.querySelector('[data-name="copy"]')?.replaceChildren(icon('check', { size: 15 }), t('copied'));
      setTimeout(() => this.panel?.querySelector('[data-name="copy"]')?.replaceChildren(icon('copy', { size: 15 }), t('copy')), 1500);
    }

    destroy() {
      this.cancel();
      this.resize.disconnect();
      const hadFocus = this.box.matches(':focus-within') || this.panel?.matches(':focus-within');
      this.boxFloat.remove();
      this.panelFloat?.remove();
      this.panel?.remove();
      this.box.remove();
      if (hadFocus) this.returnFocus?.focus?.({ preventScroll: true });
    }
  }

  function copyWithoutPermission(text) {
    const onCopy = (event) => {
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    addEventListener('copy', onCopy, true);
    document.execCommand('copy');
    removeEventListener('copy', onCopy, true);
  }

  let bubble = null;

  /** `keyboard`: the same shortcut again, for the same text, asks Claude. */
  async function open(request) {
    if (bubble && request.keyboard && bubble.request.text === request.text) return bubble.useClaude();
    try {
      await prepare();
    } catch {
      return; // the extension was updated or removed; the page has to be reloaded
    }
    hideIcon();
    close();
    mount(request.parent);
    bubble = new Bubble(request);
  }

  function close() {
    if (!bubble) return false;
    bubble.destroy();
    bubble = null;
    unmountIfEmpty();
    return true;
  }

  /** Escape: first the popover, then the bubble. */
  const back = () => bubble?.closePanel() || close();

  /** After the shortcut, Tab leads into the bubble; it never takes the focus by itself. */
  function enter() {
    if (!bubble?.keyboard || document.activeElement === CTE.uiHost) return false;
    bubble.returnFocus = document.activeElement;
    bubble.more.focus();
    return true;
  }

  addEventListener('resize', () => {
    const anchor = bubble?.anchor ?? (button && buttonAnchor);
    if (!anchor?.rebase()) return;
    if (bubble) bubble.placeAnew();
    else placeButton();
  }, { signal: CTE.life.signal });

  CTE.bubble = { open, close, back, enter, useClaude: () => bubble?.useClaude(), isOpen: () => bubble !== null, showIcon, hideIcon, hasIcon: () => button !== undefined };
})();
