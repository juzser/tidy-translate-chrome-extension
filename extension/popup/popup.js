import { providerOf } from '../shared/providers.js';
import { ask, formatNumber, localize, nameOf, setTheme, showMeter } from '../shared/ui.js';
import { showUpdateNotice } from '../shared/update-notice.js';

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 600;

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let state = await ask({ type: 'state' });
let page = null;
let target = state.settings.primary;
setTheme(state.settings.theme);
const t = localize();
document.title = t('appName');

const activeProvider = () => providerOf(state.settings.aiProvider);

const openOptions = (hash) => {
  chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${hash}`) });
  window.close();
};

function showTargets() {
  const { primary, secondary } = state.settings;
  $('targets').replaceChildren(...[primary, secondary].map((code) => {
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'target', value: code, checked: code === target });
    input.addEventListener('change', () => {
      target = code;
      if (page?.active) start(isAiPage() ? 'ai' : 'google');
    });
    const label = document.createElement('label');
    label.append(input, nameOf(code));
    return label;
  }));
}

/** Whether the active provider translated the page, and not the one before it. */
const isAiPage = () => page?.active && page.engine === 'ai' && page.provider === state.settings.aiProvider;
const isPaused = () => Boolean(page?.active && (page.budgetPaused || page.error?.code === 'PAUSED'));

/** The line under the buttons, and whether it is an error. */
function statusText() {
  if (!page) return [t('pageUnavailable'), false];
  if (isPaused()) return [t('error_PAUSED'), false];
  if (page.error) return [t(`error_${page.error.code}`, activeProvider().name), true];
  if (!page.active) return ['', false];
  if (page.paused) return [t('pageWaiting'), false];
  if (page.pending > 0) return [t('pageWorking'), false];
  if (page.failed > 0) return [t('pageFailed', formatNumber(page.failed)), false];
  return [page.done > 0 ? t('pageDone') : t('pageNothing'), false];
}

function render() {
  const { settings, keyEnd, usage } = state;
  const { name, title } = activeProvider();
  const about = state.providers.find(({ id }) => id === settings.aiProvider);
  const translated = Boolean(page && (page.active || page.changed > 0));
  showUpdateNotice($('update'), state, t, { isOpen: false, onDismiss: refresh });
  $('continue').hidden = !isPaused();
  $('no-key').hidden = Boolean(keyEnd);
  $('main').disabled = !page || (!translated && !keyEnd);
  $('main').textContent = translated ? t('showOriginal') : t('translatePage');
  $('main').classList.toggle('primary', !translated);
  const redoWith = isAiPage() ? 'google' : 'ai';
  $('redo').dataset.engine = redoWith;
  $('redo').disabled = !page || (redoWith === 'google' && !keyEnd);
  $('redo').textContent = redoWith === 'google' ? t('redoGoogle') : t(page?.active ? 'redoAi' : 'withAi', name);
  const [text, isError] = statusText();
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').classList.toggle('error', isError);

  $('usage').textContent = t('usageValue', formatNumber(usage.chars), formatNumber(settings.monthlyLimit));
  showMeter($('meter'), usage, settings.monthlyLimit);
  $('google').textContent = keyEnd ? t('engineReady') : t('engineNoKey');
  $('google').className = `state ${keyEnd ? 'good' : 'bad'}`;
  // Without a contact so far nothing is known about a CLI; a key is there or not.
  const problem = about.hostState && about.hostState !== 'OK' ? about.hostState : null;
  $('ai-name').textContent = title;
  $('ai').textContent = about.isSetUp ? t(problem ? 'engineOutdated' : 'engineReady') : t(problem ? 'engineProblem' : 'hostState' in about ? 'engineUnknown' : 'engineNoKey');
  $('ai').className = `state ${about.isSetUp && !problem ? 'good' : problem || !('hostState' in about) ? 'bad' : ''}`;
  $('ai').title = problem ? t(`error_${problem}`, name) : '';
  $('ai-usage').hidden = !about.usage;
  if (about.usage) $('ai-chars').textContent = t('usageValue', formatNumber(about.usage.chars), formatNumber(about.limit));
  $('show-icon').checked = settings.showIcon;
}

async function refresh() {
  [state, page] = await Promise.all([ask({ type: 'state' }), tab ? ask({ type: 'page-state', tabId: tab.id }) : null]);
  render();
}

async function start(engine) {
  $('main').disabled = $('redo').disabled = true;
  const { aiProvider: provider } = state.settings; // the one the button names
  await ask({ type: 'page-start', tabId: tab.id, engine, provider, target }).catch(() => {}); // changed meanwhile: the new name is shown
  await refresh();
}

$('main').addEventListener('click', async () => {
  if (!page.active && page.changed === 0) return start('google');
  await ask({ type: 'page-restore', tabId: tab.id });
  await refresh();
});
$('continue').addEventListener('click', async () => {
  await ask({ type: 'page-continue', tabId: tab.id });
  await refresh();
});
$('redo').addEventListener('click', () => start($('redo').dataset.engine));
$('settings').addEventListener('click', () => openOptions(''));
$('add-key').addEventListener('click', () => openOptions('#key'));
$('ai').addEventListener('click', () => openOptions('#ai'));
$('show-icon').addEventListener('change', () => ask({ type: 'settings-save', patch: { showIcon: $('show-icon').checked } }));

await refresh();
if (page?.target) target = page.target;
showTargets();
setInterval(() => refresh().catch(() => {}), REFRESH_MS);
