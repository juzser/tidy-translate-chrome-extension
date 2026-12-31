import { providerOf } from '../shared/providers.js';
import { ask, formatNumber, localize, setTheme, showMeter } from '../shared/ui.js';
import { showUpdateNotice } from '../shared/update-notice.js';
import { createProviders, say } from './providers.js';

const $ = (id) => document.getElementById(id);
const FREE_CHARS = 500_000;

let state = await ask({ type: 'state' });
const t = localize();
const { LanguagePicker, pickerStyle } = globalThis.CTE; // from content/picker.js, which the popover uses too
const sheet = new CSSStyleSheet();
sheet.replaceSync(pickerStyle);
document.adoptedStyleSheets = [sheet];

const providers = createProviders(document.getElementById('providers'), t, { save, refresh });
const activeProvider = () => providerOf(state.settings.aiProvider);

const pickers = Object.fromEntries(['primary', 'secondary'].map((id) => {
  const picker = new LanguagePicker({
    t, name: id, label: t(`${id}Label`), scope: document,
    onChoose: async (code) => {
      await ask({ type: 'language-chosen', code });
      await save({ [id]: code });
    },
  });
  $(id).replaceWith(picker.element);
  picker.element.id = id;
  return [id, picker];
}));

async function render() {
  const { settings, keyEnd, usage, languages, recent } = state;
  setTheme(settings.theme);
  document.title = `${t('appName')} – ${t('optionsTitle')}`;

  $('key-input').placeholder = keyEnd ? t('keyReplace') : t('keyPlaceholder');
  showKeyToggle();
  $('key-current').hidden = !keyEnd;
  $('key-current').textContent = keyEnd ? t('keySaved', `…${keyEnd}`) : '';
  $('key-test').disabled = $('key-delete').disabled = !keyEnd;

  for (const [id, picker] of Object.entries(pickers)) picker.update({ value: settings[id], languages, usual: [settings.primary, settings.secondary, ...recent] });
  $('theme').value = settings.theme;
  $('showIcon').checked = settings.showIcon;
  $('monthlyLimit').value = settings.monthlyLimit;
  $('usage').textContent = t('usageValue', formatNumber(usage.chars), formatNumber(settings.monthlyLimit));
  showMeter($('meter'), usage, settings.monthlyLimit);
  say($('limit-note'), settings.monthlyLimit > FREE_CHARS ? t('limitWarning') : '', 'bad');
  $('updates').hidden = !state.canUpdate;
  $('version').textContent = t('versionNow', chrome.runtime.getManifest().version);
  $('checkUpdates').checked = settings.checkUpdates;
  showUpdateNotice($('update'), state, t, { isOpen: true, onDismiss: refresh });
  providers.update(state);
  const { name, title, company } = activeProvider();
  $('autoAi').checked = settings.autoAi;
  $('start').hidden = state.first !== null;
  const { isSetUp } = state.providers.find(({ id }) => id === settings.aiProvider);
  // It means "Google and the AI together", so without a Google key it has no effect; the choice is kept for later.
  $('autoAi').disabled = !keyEnd;
  $('auto-hint').textContent = keyEnd ? t('autoAiHint') : isSetUp ? t('autoAiNoGoogle') : t('autoAiNeedsGoogle');
  say($('auto-note'), keyEnd && settings.autoAi && !isSetUp ? t('autoAiNote', title) : '');
  $('key-optional').hidden = Boolean(keyEnd) || !isSetUp;
  $('key-optional').textContent = t('keyOptional', title);
  $('privacy-text').textContent = t('privacyText', name, company);
  await showShortcuts();
}

async function refresh() {
  state = await ask({ type: 'state' });
  await render();
}

let toastTimer;
async function save(patch) {
  await ask({ type: 'settings-save', patch });
  await refresh();
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 1200);
}

// ---- Key ----

function showKeyToggle() {
  $('key-toggle').textContent = $('key-input').type === 'password' ? t('keyShow') : t('keyHide');
}

$('key-input').addEventListener('input', () => { $('key-save').disabled = $('key-input').value.trim() === ''; });
$('key-toggle').addEventListener('click', () => {
  $('key-input').type = $('key-input').type === 'password' ? 'text' : 'password';
  showKeyToggle();
});
$('key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await ask({ type: 'key-save', key: $('key-input').value });
  } catch ({ code }) {
    say($('key-result'), t(`error_${code}`), 'bad');
    return;
  }
  $('key-input').value = '';
  $('key-input').type = 'password';
  $('key-save').disabled = true;
  await refresh();
  say($('key-result'), t('keySavedNow'));
});
$('key-test').addEventListener('click', async () => {
  $('key-test').disabled = true;
  say($('key-result'), t('keyTesting'));
  const { ok, error } = await ask({ type: 'key-test' }).catch((failure) => ({ ok: false, error: failure }));
  await refresh();
  if (ok) say($('key-result'), t('keyWorks'), 'good');
  else say($('key-result'), error.code === 'RATE_LIMITED' ? t('keyQuota') : t(`error_${error.code}`), 'bad');
});
$('key-delete').addEventListener('click', async () => {
  await ask({ type: 'key-delete' });
  await refresh();
  say($('key-result'), t('keyDeleted'));
});

// ---- First run ----

const reveal = (id) => $(id).scrollIntoView({ block: 'start' });
$('start-google').addEventListener('click', () => {
  reveal('key');
  $('key-input').focus({ preventScroll: true });
});
$('start-ai').addEventListener('click', () => {
  providers.open(state.settings.aiProvider);
  reveal('ai');
});

// ---- Settings ----

$('theme').addEventListener('change', () => save({ theme: $('theme').value }));
$('showIcon').addEventListener('change', () => save({ showIcon: $('showIcon').checked }));
$('monthlyLimit').addEventListener('change', () => {
  const { valueAsNumber } = $('monthlyLimit');
  if (Number.isSafeInteger(valueAsNumber) && valueAsNumber >= 0) save({ monthlyLimit: valueAsNumber });
  else say($('limit-note'), t('limitInvalid'), 'bad');
});

// ---- AI, shortcuts, updates ----

$('autoAi').addEventListener('change', async () => {
  const autoAi = $('autoAi').checked;
  await save({ autoAi });
  if (autoAi) await providers.check(state.settings.aiProvider);
});

const COMMANDS = { 'translate-selection': () => t('commandSelection'), 'translate-page': () => t('commandPage') };

async function showShortcuts() {
  const commands = await chrome.commands.getAll();
  $('shortcuts').replaceChildren(...commands.filter(({ name }) => name in COMMANDS).flatMap(({ name, shortcut }) => {
    const term = document.createElement('dt');
    term.textContent = COMMANDS[name]();
    const value = document.createElement('dd');
    if (shortcut) {
      value.append(document.createElement('kbd'));
      value.firstChild.textContent = shortcut;
    } else {
      value.className = 'none';
      value.textContent = t('shortcutNone');
    }
    return [term, value];
  }));
}
$('shortcuts-change').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('checkUpdates').addEventListener('change', () => save({ checkUpdates: $('checkUpdates').checked }));
$('update-check').addEventListener('click', async () => {
  $('update-check').disabled = true;
  say($('update-result'), t('updateChecking'));
  try {
    const notice = await ask({ type: 'update-check' });
    await refresh();
    say($('update-result'), notice ? t('updateAvailable', notice.version) : t('updateNone'), 'good');
  } catch ({ code }) {
    say($('update-result'), t(`error_${code}`), 'bad');
  }
  $('update-check').disabled = false;
});

await render();
providers.open(state.settings.aiProvider);
if (location.hash === '#key' && !state.keyEnd) $('key-input').focus();
if (location.hash.length > 1 && location.hash !== '#start') $(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
