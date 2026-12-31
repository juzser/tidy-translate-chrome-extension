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
      if (page?.active) start(page.engine);
    });
    const label = document.createElement('label');
    label.append(input, nameOf(code));
    return label;
  }));
}

const isPaused = () => Boolean(page?.active && (page.budgetPaused || page.error?.code === 'PAUSED'));

/** The line under the buttons, and whether it is an error. */
function statusText() {
  if (!page) return [t('pageUnavailable'), false];
  if (isPaused()) return [t('error_PAUSED'), false];
  if (page.error) return [t(`error_${page.error.code}`), true];
  if (!page.active) return ['', false];
  if (page.paused) return [t('pageWaiting'), false];
  if (page.pending > 0) return [t('pageWorking'), false];
  if (page.failed > 0) return [t('pageFailed', formatNumber(page.failed)), false];
  return [page.done > 0 ? t('pageDone') : t('pageNothing'), false];
}

function render() {
  const { settings, keyEnd, usage, hostState } = state;
  const translated = Boolean(page && (page.active || page.changed > 0));
  showUpdateNotice($('update'), state, t, { isOpen: false, onDismiss: refresh });
  $('continue').hidden = !isPaused();
  $('no-key').hidden = Boolean(keyEnd);
  $('main').disabled = !page || (!translated && !keyEnd);
  $('main').textContent = translated ? t('showOriginal') : t('translatePage');
  $('main').classList.toggle('primary', !translated);
  const redoWith = page?.active && page.engine === 'claude' ? 'google' : 'claude';
  $('redo').dataset.engine = redoWith;
  $('redo').disabled = !page || (redoWith === 'google' && !keyEnd);
  $('redo').textContent = redoWith === 'google' ? t('redoGoogle') : page?.active ? t('redoClaude') : t('withClaude');
  const [text, isError] = statusText();
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').classList.toggle('error', isError);

  $('usage').textContent = t('usageValue', formatNumber(usage.chars), formatNumber(settings.monthlyLimit));
  showMeter($('meter'), usage, settings.monthlyLimit);
  $('google').textContent = keyEnd ? t('engineReady') : t('engineNoKey');
  $('google').className = `state ${keyEnd ? 'good' : 'bad'}`;
  $('claude').textContent = hostState === 'OK' ? t('engineReady') : hostState === 'HOST_OUTDATED' ? t('engineOutdated') : hostState ? t('engineProblem') : t('engineUnknown');
  $('claude').className = `state ${hostState === 'OK' ? 'good' : hostState ? 'bad' : ''}`;
  $('claude').title = hostState && hostState !== 'OK' ? t(`error_${hostState}`) : '';
  $('show-icon').checked = settings.showIcon;
}

async function refresh() {
  [state, page] = await Promise.all([ask({ type: 'state' }), tab ? ask({ type: 'page-state', tabId: tab.id }) : null]);
  render();
}

async function start(engine) {
  $('main').disabled = $('redo').disabled = true;
  await ask({ type: 'page-start', tabId: tab.id, engine, target });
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
$('claude').addEventListener('click', () => openOptions('#claude'));
$('show-icon').addEventListener('change', () => ask({ type: 'settings-save', patch: { showIcon: $('show-icon').checked } }));

await refresh();
if (page?.target) target = page.target;
showTargets();
setInterval(() => refresh().catch(() => {}), REFRESH_MS);
