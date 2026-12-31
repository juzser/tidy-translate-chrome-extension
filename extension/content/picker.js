// The language picker of the popover and of the options page: a button that opens a list with a search field.
(() => {
  const CTE = (globalThis.CTE ??= {});
  if (CTE.isComplete) return;

  // ---- Names and search ----

  const SCRIPTS = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };

  function nameIn(locale, code) {
    try {
      const name = new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' }).of(SCRIPTS[code] ?? code);
      return name[0].toLocaleUpperCase(locale) + name.slice(1);
    } catch {
      return code;
    }
  }

  CTE.languageName = (code) => nameIn('en', code);

  /** Without case and accents, so that "espanol" finds "Español". */
  const fold = (text) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').trim();

  /** What the picker shows for a language: `{ code, name, own }`, with its name in the language itself. */
  CTE.languageEntry = (code) => {
    const name = CTE.languageName(code);
    const own = nameIn(SCRIPTS[code] ?? code, code);
    return { code, name, own: own === name ? '' : own };
  };

  /** Entries whose names or code contain the text; the code itself first, then names that start with it, then by name. */
  CTE.findLanguages = (entries, text) => {
    const wanted = fold(text);
    const rank = ({ code, name, own }) => {
      const names = [name, own].map(fold);
      if (fold(code) === wanted) return 0;
      if (names.some((one) => one.startsWith(wanted))) return 1;
      return [...names, fold(code)].some((one) => one.includes(wanted)) ? 2 : 3;
    };
    return entries.map((entry) => ({ entry, rank: rank(entry) })).filter((found) => found.rank < 3)
      .sort((a, b) => a.rank - b.rank || a.entry.name.localeCompare(b.entry.name)).map(({ entry }) => entry);
  };

  // ---- The control ----

  let count = 0;
  const PAGE = 7;

  /**
   * `t`: texts. `label`: what is chosen here. `scope`: where a press outside closes the list (a document or shadow root).
   * `onChoose(code)`. `onOpen(picker)` and `onClose()`. `place(list, button)`: puts the list next to the button; without it, CSS does.
   */
  class LanguagePicker {
    constructor({ t, label, name, scope, onChoose, onOpen, onClose, place }) {
      Object.assign(this, { t, label, scope, onChoose, onOpen, onClose, place, id: `languages-${++count}`, isOpen: false, value: undefined, usual: [] });
      const make = (tag, className, attributes = {}) => {
        const element = document.createElement(tag);
        element.className = className;
        for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
        return element;
      };
      this.make = make;
      this.button = make('button', 'picker-button', { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', title: label });
      this.button.dataset.name = name;
      this.shown = make('span', 'picker-value');
      this.button.append(this.shown);
      this.button.addEventListener('click', (event) => { if (event.isTrusted) this.toggle(); });
      this.input = make('input', 'picker-input', {
        type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-autocomplete': 'list', 'aria-controls': this.id, 'aria-label': `${label}: ${t('languageSearch')}`,
        placeholder: t('languageSearch'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      });
      this.options = make('div', 'picker-options', { role: 'listbox', id: this.id, 'aria-label': label });
      this.list = make('div', 'picker-list');
      this.list.append(this.input, this.options);
      // Pressing a language must not take the focus from the field.
      this.list.addEventListener('mousedown', (event) => { if (event.target !== this.input) event.preventDefault(); });
      this.options.addEventListener('click', (event) => {
        const option = event.target.closest('[role="option"]');
        if (event.isTrusted && option) this.choose(this.visible[option.dataset.index]);
      });
      this.options.addEventListener('pointermove', (event) => {
        const option = event.target.closest('[role="option"]');
        if (option) this.activate(Number(option.dataset.index), false);
      });
      // On a web page keys.js passes these events on instead.
      this.button.addEventListener('keydown', (event) => this.handle(event));
      for (const type of ['keydown', 'input']) this.input.addEventListener(type, (event) => this.handle(event));
      this.onOutside = (event) => {
        const path = event.composedPath();
        if (!path.includes(this.list) && !path.includes(this.button)) this.close({ focus: false });
      };
      this.element = make('span', 'picker');
      this.element.append(this.button);
    }

    /** `usual`: codes to offer first; '' is "detect". `text`: what the button says, if not the name of `value`. */
    update({ value, text, languages, usual }) {
      const entryOf = (code) => (code === '' ? { code, name: this.t('autoDetect'), own: '' } : CTE.languageEntry(code));
      if (this.languages !== languages) {
        this.languages = languages;
        this.all = languages.map(entryOf).sort((a, b) => a.name.localeCompare(b.name));
      }
      this.value = value;
      this.usual = [...new Set(usual)].map(entryOf);
      this.shown.textContent = text ?? entryOf(value).name;
      this.button.setAttribute('aria-label', `${this.label}: ${this.shown.textContent}`);
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    open(text = '') {
      if (this.isOpen) return;
      this.isOpen = true;
      this.onOpen?.(this);
      this.button.setAttribute('aria-expanded', 'true');
      this.input.value = text;
      if (this.place) this.scope.querySelector('.root').append(this.list);
      else this.element.append(this.list);
      this.show();
      this.move();
      this.input.focus({ preventScroll: true });
      this.scope.addEventListener('pointerdown', this.onOutside, true);
    }

    move() {
      if (!this.isOpen) return;
      if (this.place) return this.place(this.list, this.button);
      const { top, bottom } = this.button.getBoundingClientRect();
      const [above, below] = [top - 12, innerHeight - bottom - 12];
      this.list.style.maxHeight = '';
      const isAbove = this.list.offsetHeight > below && above > below;
      this.list.classList.toggle('above', isAbove);
      this.list.style.maxHeight = `${Math.max(160, isAbove ? above : below)}px`;
    }

    /** `focus`: back to the button, which unlike a text field leaves the page's selection alone. */
    close({ focus = true } = {}) {
      if (!this.isOpen) return false;
      this.isOpen = false;
      this.scope.removeEventListener('pointerdown', this.onOutside, true);
      this.button.setAttribute('aria-expanded', 'false');
      if (focus) this.button.focus({ preventScroll: true });
      this.list.remove();
      this.onClose?.();
      return true;
    }

    show() {
      const text = this.input.value;
      const isSearch = text.trim() !== '';
      const detect = this.usual.filter(({ code }) => code === '');
      this.visible = isSearch ? CTE.findLanguages([...detect, ...this.all], text) : [...this.usual, ...this.all];
      const items = this.visible.map(({ code, name, own }, index) => {
        const option = this.make('div', 'picker-option', { role: 'option', id: `${this.id}-${index}`, 'aria-selected': String(code === this.value) });
        option.dataset.index = index;
        if (!isSearch && index === this.usual.length && index > 0) option.classList.add('first');
        const label = this.make('span', 'picker-name');
        label.textContent = name;
        option.append(label);
        if (own) {
          const quiet = this.make('span', 'picker-own', { lang: code, dir: 'auto' });
          quiet.textContent = own;
          option.append(quiet);
        }
        return option;
      });
      if (items.length === 0) {
        const none = this.make('div', 'picker-none', { role: 'status' });
        none.textContent = this.t('languageNone');
        items.push(none);
      }
      this.options.replaceChildren(...items);
      this.options.scrollTop = 0;
      this.active = -1;
      const current = isSearch ? 0 : this.usual.findIndex(({ code }) => code === this.value);
      this.activate(Math.max(0, current));
    }

    activate(index, scroll = true) {
      if (this.visible.length === 0) return void this.input.removeAttribute('aria-activedescendant');
      const next = Math.min(Math.max(index, 0), this.visible.length - 1);
      if (next === this.active) return;
      this.options.children[this.active]?.classList.remove('active');
      const option = this.options.children[next];
      this.active = next;
      option.classList.add('active');
      this.input.setAttribute('aria-activedescendant', option.id);
      if (!scroll) return;
      const { options } = this; // scrollIntoView would also scroll the page
      if (option.offsetTop < options.scrollTop) options.scrollTop = option.offsetTop;
      else if (option.offsetTop + option.offsetHeight > options.scrollTop + options.clientHeight) options.scrollTop = option.offsetTop + option.offsetHeight - options.clientHeight;
    }

    choose(entry) {
      if (!entry) return;
      this.close();
      if (entry.code !== this.value) this.onChoose(entry.code);
    }

    /** Returns whether the event was used up here. */
    handle(event) {
      const { type, key } = event;
      if (!event.isTrusted) return false;
      const isTyping = event.isComposing || event.keyCode === 229; // an input method is at work: its Enter and arrows are its own
      if (type === 'input') {
        if (this.isOpen) this.show();
        return true;
      }
      const use = () => {
        event.preventDefault();
        event.stopPropagation();
        return true;
      };
      if (!this.isOpen) {
        // Enter and Space press the button, which opens the list too.
        if (type !== 'keydown' || event.metaKey || event.ctrlKey || event.altKey) return false;
        if (['ArrowDown', 'ArrowUp'].includes(key)) {
          this.open();
          return use();
        }
        if (key.length !== 1 || key === ' ') return false;
        this.open(); // the search field has the focus now, so the browser types the character there
        return true;
      }
      if (type !== 'keydown' || isTyping) return true;
      const steps = { ArrowDown: this.active + 1, ArrowUp: this.active - 1, PageDown: this.active + PAGE, PageUp: this.active - PAGE, Home: 0, End: Infinity };
      if (key in steps && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        this.activate(steps[key]);
        return use();
      }
      if (key === 'Enter') {
        this.choose(this.visible[this.active]);
        return use();
      }
      if (key === 'Escape') {
        this.close();
        return use();
      }
      if (key === 'Tab') this.close(); // the focus is on the button again, and the browser moves it on from there
      return true;
    }
  }
  CTE.LanguagePicker = LanguagePicker;

  CTE.pickerStyle = `
.picker { position: relative; display: block; min-width: 0; }
.picker-button { appearance: none; display: flex; align-items: center; width: 100%; padding: 0 26px 0 10px; border: 1px solid var(--line); border-radius: 8px; color: inherit; font: inherit; font-weight: 400; text-align: left; cursor: pointer;
  background: none; }
.picker-button::after { content: ""; position: absolute; right: 11px; top: calc(50% - 5px); width: 6px; height: 6px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); pointer-events: none; }
.picker-button:hover, .picker-button[aria-expanded="true"] { background: var(--soft); }
.picker-value { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-list { position: absolute; z-index: 5; display: flex; flex-direction: column; width: 268px; max-width: calc(100vw - 16px); height: 296px; border: 1px solid var(--line); border-radius: 12px; background: var(--bg); overflow: hidden;
  box-shadow: var(--shadow, 0 1px 2px rgb(16 24 32 / 8%), 0 10px 28px rgb(16 24 32 / 18%)); }
.picker > .picker-list { right: 0; top: calc(100% + 4px); }
.picker > .picker-list.above { top: auto; bottom: calc(100% + 4px); }
.picker-list > .picker-input { flex: none; width: 100%; height: 38px; margin: 0; padding: 0 13px; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; outline: none; background: none; color: inherit; font: inherit; }
.picker-input::placeholder { color: var(--muted); opacity: 1; }
.picker-options { position: relative; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 5px; }
.picker-option { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 5px 9px; border-radius: 7px; line-height: 20px; white-space: nowrap; cursor: pointer; }
.picker-option.first { margin-top: 11px; }
.picker-option.first::before { content: ""; position: absolute; left: 5px; right: 5px; margin-top: -11px; border-top: 1px solid var(--line); }
.picker-option.active { background: var(--soft); }
.picker-option[aria-selected="true"] .picker-name { color: var(--accent); font-weight: 600; }
.picker-name { overflow: hidden; text-overflow: ellipsis; }
.picker-own { flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; color: var(--muted); font-size: 12px; }
.picker-none { padding: 14px 9px; color: var(--muted); text-align: center; }
`;
})();
