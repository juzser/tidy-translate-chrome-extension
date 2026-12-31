import { ask, formatNumber, localize, nameOf, setTheme, showMeter } from '../shared/ui.js';
import { connectCommand, showUpdateNotice } from '../shared/update-notice.js';

const $ = (id) => document.getElementById(id);
const FREE_CHARS = 500_000;

let state = await ask({ type: 'state' });
const t = localize();

async function render() {
  const { settings, keyEnd, usage, languages, hostState } = state;
  setTheme(settings.theme);
  document.title = `${t('appName')} – ${t('optionsTitle')}`;

  $('key-input').placeholder = keyEnd ? t('keyReplace') : t('keyPlaceholder');
  showKeyToggle();
  $('key-current').hidden = !keyEnd;
  $('key-current').textContent = keyEnd ? t('keySaved', `…${keyEnd}`) : '';
  $('key-test').disabled = $('key-delete').disabled = !keyEnd;

  const sorted = [...languages].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  for (const id of ['primary', 'secondary']) $(id).replaceChildren(...sorted.map((code) => new Option(nameOf(code), code)));
  for (const id of ['primary', 'secondary', 'theme']) $(id).value = settings[id];
  $('showIcon').checked = settings.showIcon;
  $('monthlyLimit').value = settings.monthlyLimit;
  $('usage').textContent = t('usageValue', formatNumber(usage.chars), formatNumber(settings.monthlyLimit));
  showMeter($('meter'), usage, settings.monthlyLimit);
  say($('limit-note'), settings.monthlyLimit > FREE_CHARS ? t('limitWarning') : '', 'bad');
  $('updates').hidden = !state.canUpdate;
  $('version').textContent = t('versionNow', chrome.runtime.getManifest().version);
  $('checkUpdates').checked = settings.checkUpdates;
  showUpdateNotice($('update'), state, t, { isOpen: true, onDismiss: refresh });
  $('command').textContent = connectCommand(chrome.runtime.getManifest().version);
  $('autoClaude').checked = settings.autoClaude;
  showAutoNote();
  if (hostState) showHost(hostState);
  await showShortcuts();
}

async function refresh() {
  state = await ask({ type: 'state' });
  await render();
}

function say(element, text, kind = '') {
  element.textContent = text;
  element.className = `result ${kind}`;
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

// ---- Settings ----

for (const id of ['primary', 'secondary', 'theme']) $(id).addEventListener('change', () => save({ [id]: $(id).value }));
$('showIcon').addEventListener('change', () => save({ showIcon: $('showIcon').checked }));
$('monthlyLimit').addEventListener('change', () => {
  const { valueAsNumber } = $('monthlyLimit');
  if (Number.isSafeInteger(valueAsNumber) && valueAsNumber >= 0) save({ monthlyLimit: valueAsNumber });
  else say($('limit-note'), t('limitInvalid'), 'bad');
});

// ---- Claude, shortcuts, updates ----

function showHost(code) {
  if (code === 'OK') say($('host-result'), t('claudeWorks'), 'good');
  else say($('host-result'), t(`error_${code}`), 'bad');
}

const showAutoNote = () => say($('auto-note'), [null, 'HOST_MISSING', 'HOST_FORBIDDEN', 'CLAUDE_NOT_FOUND'].includes(state.hostState) ? t('autoClaudeNote') : '');

async function checkHost() {
  $('host-check').disabled = true;
  say($('host-result'), t('claudeChecking'));
  state.hostState = await ask({ type: 'host-check' }).catch(({ code }) => code);
  showHost(state.hostState);
  showAutoNote();
  $('host-check').disabled = false;
}
$('host-check').addEventListener('click', checkHost);
$('autoClaude').addEventListener('change', async () => {
  const autoClaude = $('autoClaude').checked;
  await save({ autoClaude });
  if (autoClaude) await checkHost();
});
$('command-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('command').textContent);
  $('command-copy').textContent = t('copied');
  setTimeout(() => { $('command-copy').textContent = t('copy'); }, 1500);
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
if (location.hash === '#key' && !state.keyEnd) $('key-input').focus();
if (location.hash) $(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
