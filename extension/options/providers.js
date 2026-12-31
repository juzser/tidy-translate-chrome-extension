// The section "AI translation": one row for each provider, with its set-up under the row that is open.
import { PROVIDERS, providerOf } from '../shared/providers.js';
import { ask, formatNumber, showMeter } from '../shared/ui.js';
import { connectCommand } from '../shared/update-notice.js';

const MIN_CHARS = 500; // as in worker/ai.js; a test compares them
const VERSION = chrome.runtime.getManifest().version;

function make(tag, { data = {}, ...properties } = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  Object.assign(element.dataset, data);
  element.append(...children);
  return element;
}

export function say(element, text, kind = '') {
  element.textContent = text;
  element.className = `result ${kind}`;
}

const result = () => {
  const element = make('p', { className: 'result' });
  element.setAttribute('role', 'status');
  return element;
};

/** `save(patch)` stores settings and shows them; `refresh()` reads the state again. */
export function createProviders(box, t, { save, refresh }) {
  const link = (name, href, ...values) => make('a', { href, target: '_blank', rel: 'noreferrer', textContent: t(name, ...values) });
  const button = (name, onclick, className = '') => make('button', { type: 'button', textContent: t(name), onclick, className });
  const step = (...children) => make('li', {}, ...children);

  function command(text) {
    const copy = button('copy', async () => {
      await navigator.clipboard.writeText(text);
      copy.textContent = t('copied');
      setTimeout(() => { copy.textContent = t('copy'); }, 1500);
    });
    return make('div', { className: 'command' }, make('code', { textContent: text }), copy);
  }

  // ---- A CLI on this computer ----

  function cliSetUp({ id, name, host }) {
    const outcome = result();
    const show = (state) => {
      if (state === 'OK') say(outcome, t('cliWorks', providerOf(id).title), 'good');
      else if (state) say(outcome, t(`error_${state}`, name), 'bad');
    };
    async function check() {
      checkButton.disabled = true;
      say(outcome, t('cliChecking'));
      const state = await ask({ type: 'host-check', provider: id }).catch(({ code }) => code);
      await refresh();
      show(state);
      checkButton.disabled = false;
    }
    const checkButton = button('cliCheck', check, 'check');
    const isCodex = host === 'gpt';
    const steps = make('ol', {},
      isCodex ? step(t('codexStep1'), ' ', link('linkCodex', 'https://developers.openai.com/codex/cli')) : step(t('claudeStep1'), ' ', link('linkClaude', 'https://code.claude.com')),
      step(t('cliStepConnect'), command(connectCommand(VERSION))),
      ...(isCodex ? [step(t('codexStepLogin'), command(`${connectCommand(VERSION)} codex-login`))] : []),
      step(t('cliStepCheck')));
    return {
      check,
      element: make('div', {}, steps, make('div', { className: 'row' }, checkButton, outcome), ...(isCodex ? [make('p', { className: 'hint', textContent: t('codexNote') })] : [])),
      update: ({ hostState }) => { if (!checkButton.disabled) show(hostState); },
    };
  }

  // ---- A service with a key ----

  function keySetUp({ id, name, company, title, keyUrl, policyUrl, note, keyNote }) {
    const outcome = result();
    const current = make('p', { className: 'current', hidden: true });
    const input = make('input', { type: 'password', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', id: `key-${id}` });
    const toggle = button('keyShow', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      showToggle();
    });
    toggle.setAttribute('aria-controls', input.id);
    const showToggle = () => { toggle.textContent = t(input.type === 'password' ? 'keyShow' : 'keyHide'); };
    const saveButton = make('button', { type: 'submit', className: 'primary', textContent: t('keySave'), disabled: true });
    input.addEventListener('input', () => { saveButton.disabled = input.value.trim() === ''; });
    const form = make('form', { autocomplete: 'off' }, make('label', { htmlFor: input.id, textContent: t('aiKeyLabel', name) }),
      make('div', { className: 'row' }, make('div', { className: 'field' }, input, toggle), saveButton));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await ask({ type: 'key-save', key: input.value, provider: id });
      } catch ({ code }) {
        return say(outcome, t(`error_${code}`, name), 'bad');
      }
      Object.assign(input, { value: '', type: 'password' });
      showToggle();
      saveButton.disabled = true;
      await refresh();
      say(outcome, t('aiKeySaved', title));
    });
    const testButton = button('keyTest', async () => {
      testButton.disabled = true;
      say(outcome, t('keyTesting'));
      const { ok, error } = await ask({ type: 'key-test', provider: id }).catch((failure) => ({ ok: false, error: failure }));
      await refresh();
      say(outcome, ok ? t('keyWorks') : t(`error_${error.code}`, name), ok ? 'good' : 'bad');
    }, 'test');
    const deleteButton = button('keyDelete', async () => {
      await ask({ type: 'key-delete', provider: id });
      await refresh();
      say(outcome, t('keyDeleted'));
    }, 'danger');

    const used = make('span', { className: 'numbers' });
    const meter = make('div', { className: 'meter' }, make('div'));
    const limitNote = result();
    const limitInput = make('input', { className: 'numbers limit', type: 'number', min: 0, step: 10_000, inputMode: 'numeric' });
    limitInput.addEventListener('change', () => {
      const { valueAsNumber } = limitInput;
      if (Number.isSafeInteger(valueAsNumber) && valueAsNumber >= 0) save({ aiLimits: { [id]: valueAsNumber } });
      else say(limitNote, t('limitInvalid'), 'bad');
    });
    return {
      element: make('div', {},
        make('p', { className: 'hint', textContent: t('aiKeyIntro', company) }), form, current,
        ...(keyNote ? [make('p', { className: 'hint', textContent: t(keyNote) })] : []),
        make('div', { className: 'row' }, testButton, deleteButton), outcome,
        ...(note ? [make('p', { className: 'hint note', textContent: t(note) })] : []),
        make('p', { className: 'links' }, link('linkConsole', keyUrl), ...(policyUrl ? [link('linkPolicy', policyUrl, name)] : [])),
        make('div', { className: 'line' }, make('span', { textContent: t('usageTitle') }), used), meter,
        make('label', { className: 'setting' }, make('span', { textContent: t('limitLabel') }), limitInput),
        make('p', { className: 'hint', textContent: t('aiLimitIntro', formatNumber(MIN_CHARS)) }), limitNote),
      update({ keyEnd, usage, limit }) {
        input.placeholder = t(keyEnd ? 'keyReplace' : 'keyPlaceholder');
        current.hidden = !keyEnd;
        current.textContent = keyEnd ? t('keySaved', `…${keyEnd}`) : '';
        testButton.disabled = deleteButton.disabled = !keyEnd;
        used.textContent = t('usageValue', formatNumber(usage.chars), formatNumber(limit));
        showMeter(meter, usage, limit);
        if (document.activeElement !== limitInput) limitInput.value = limit;
        say(limitNote, '');
      },
    };
  }

  // ---- The rows ----

  const HINTS = { claude: 'hintClaudeCli', gpt: 'hintCodexCli' };
  const rows = PROVIDERS.map((provider) => {
    const { id, title, company, via, host } = provider;
    const setUp = via === 'host' ? cliSetUp(provider) : keySetUp(provider);
    Object.assign(setUp.element, { className: 'set-up', id: `set-up-${id}`, hidden: true });
    const status = make('span', { className: 'state' });
    const opener = make('button', { type: 'button', className: 'opener', onclick: () => open(opener.getAttribute('aria-expanded') === 'true' ? null : id) },
      make('strong', { textContent: title }), make('small', { textContent: via === 'host' ? t(HINTS[host]) : t('hintApi', company) }));
    opener.setAttribute('aria-controls', setUp.element.id);
    const radio = make('input', { type: 'radio', name: 'aiProvider', className: 'switch', value: id });
    radio.setAttribute('aria-label', t('useProvider', title));
    radio.addEventListener('change', async () => {
      open(id);
      await save({ aiProvider: id }).catch(refresh); // not set up any more
    });
    const element = make('div', { className: 'provider', data: { id } }, make('div', { className: 'head' }, opener, status, radio), setUp.element);
    return { id, element, opener, radio, status, setUp };
  });

  function open(id) {
    for (const row of rows) {
      row.opener.setAttribute('aria-expanded', String(row.id === id));
      row.setUp.element.hidden = row.id !== id;
    }
  }

  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('aiTitle'));
  box.replaceChildren(...rows.map(({ element }) => element));

  return {
    open,
    check: (id) => rows.find((row) => row.id === id).setUp.check?.(),
    update({ providers, settings }) {
      for (const row of rows) {
        const about = providers.find(({ id }) => id === row.id);
        const isActive = row.id === settings.aiProvider;
        row.radio.checked = isActive;
        row.radio.disabled = !about.isSetUp && !isActive;
        row.radio.title = row.radio.disabled ? t('providerNotSetUp') : '';
        row.element.classList.toggle('active', isActive);
        row.status.textContent = about.hostState === 'HOST_OUTDATED' ? t('engineOutdated') : about.isSetUp ? t('engineReady') : t('providerNotSetUp');
        row.status.classList.toggle('good', about.isSetUp && about.hostState !== 'HOST_OUTDATED');
        row.setUp.update(about);
      }
    },
  };
}
