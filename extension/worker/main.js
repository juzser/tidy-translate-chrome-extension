import { TranslateError, toErrorReply } from '../shared/errors.js';
import { LANGUAGE_CODES, isLanguage } from '../shared/languages.js';
import { Budget, Cooldown, Limiter, Pacer } from './flow.js';
import { NativeClient, needsSetup } from './native.js';
import { Settings, Usage } from './store.js';
import { Updates } from './update.js';
import { Translator, cleanSegmentsRequest, cleanTextRequest } from './translator.js';

const storage = chrome.storage.local;
// The API key is in this storage: content scripts share a process with pages and must not read it.
const secured = (async () => storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }))();

const settings = new Settings(storage, secured, chrome.i18n.getUILanguage());
const usage = new Usage(storage);
const native = new NativeClient();
const translator = new Translator({ settings, usage, native, limiter: new Limiter(2), pacer: new Pacer(), cooldown: new Cooldown(chrome.storage.session) });

// For page translation only; the bubble always follows a press of the user.
const budget = new Budget(chrome.storage.session);

/** Loaded from a folder. The Chrome Web Store adds `update_url` and updates by itself. */
const isManualInstall = async () => !chrome.runtime.getManifest().update_url && (await chrome.management.getSelf()).installType === 'development';
const updates = new Updates({ storage, settings, version: chrome.runtime.getManifest().version, isManual: isManualInstall });

// ---- Who is asking ----

const OWN_ORIGIN = chrome.runtime.getURL('').slice(0, -1);
const isOwnPage = (sender) => sender.id === chrome.runtime.id && sender.origin === OWN_ORIGIN;
const isContentScript = (sender) => sender.id === chrome.runtime.id && sender.tab !== undefined && sender.origin !== OWN_ORIGIN;

// ---- Claude host ----

async function rememberHost(state) {
  const { hostState } = await storage.get('hostState');
  if (state === 'WORKS') state = hostState === 'HOST_OUTDATED' ? hostState : 'OK'; // a translation does not tell the version
  if (hostState !== state) await storage.set({ hostState: state });
}

/** Asks the host whether it works; also makes it start its waiting processes. */
async function checkHost() {
  let state;
  try {
    const { claude, version } = await native.request({ type: 'ping' });
    state = !claude ? 'CLAUDE_NOT_FOUND' : version === chrome.runtime.getManifest().version ? 'OK' : 'HOST_OUTDATED';
  } catch (error) {
    state = error.code;
  }
  await rememberHost(state);
  return state;
}

/** Runs a translation and keeps the shown host state in step with what really happened. */
async function track(engine, action) {
  if (engine !== 'claude') return action();
  try {
    const reply = await action();
    if (!reply.error) await rememberHost('WORKS');
    else if (isHostState(reply.error.code)) await rememberHost(reply.error.code);
    return reply;
  } catch (error) {
    if (isHostState(error.code)) await rememberHost(error.code);
    throw error;
  }
}

const isHostState = (code) => ['HOST_MISSING', 'HOST_FORBIDDEN', 'HOST_STOPPED', 'CLAUDE_NOT_FOUND', 'CLAUDE_NOT_LOGGED_IN'].includes(code);

// ---- Pages ----

const sendToTab = (tabId, message, options = {}) => chrome.tabs.sendMessage(tabId, message, options).catch(() => undefined);
const pageState = async (tabId) => {
  const state = await sendToTab(tabId, { type: 'page-state' }, { frameId: 0 });
  // The pause may have begun in another frame than the one that answers.
  return state && { ...state, budgetPaused: await budget.isPaused(tabId) };
};
const openOptions = (hash = '') => chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${hash}`) });

async function startPage(tabId, { engine = 'google', target } = {}) {
  if (engine === 'google') {
    try {
      if (!(await settings.getKey())) return void (await openOptions('#key'));
    } catch (error) {
      return setBadge(tabId, error.code);
    }
  }
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-start', engine, target: isLanguage(target) ? target : (await settings.get()).primary });
}

/** After a pause: the user wants this page to go on, in all its frames. */
async function continuePage(tabId) {
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-continue' });
}

async function translateParagraph(tabId, frameId) {
  if (await budget.isPaused(tabId)) await continuePage(tabId);
  else await budget.renew(tabId);
  await sendToTab(tabId, { type: 'paragraph', engine: 'claude', target: (await settings.get()).primary }, { frameId });
}

async function restorePage(tabId) {
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-restore' });
}

async function togglePage(tabId) {
  if ((await pageState(tabId))?.active) await restorePage(tabId);
  else await startPage(tabId);
}

async function setBadge(tabId, errorCode) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: errorCode ? '!' : null }), // null: back to the one for all tabs
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#b45309' }),
    chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage(errorCode ? `error_${errorCode}` : 'appName') }),
  ]).catch(() => {}); // the tab may be gone
}

chrome.tabs.onRemoved.addListener((tabId) => budget.renew(tabId));

// ---- Updates ----

const UPDATE_ALARM = 'update-check';

/** For all tabs; the "!" of a tab with a problem has priority over it. */
async function showUpdateBadge() {
  await chrome.action.setBadgeBackgroundColor({ color: '#0b6e63' });
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text: await updates.notice() ? '•' : '' });
}

async function checkForUpdate() {
  await updates.scheduled();
  await showUpdateBadge();
}

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === UPDATE_ALARM) checkForUpdate();
});
chrome.runtime.onStartup.addListener(checkForUpdate);
// Looks once a day whether the five days are over; only then a request is made.
chrome.alarms.get(UPDATE_ALARM).then((alarm) => alarm ?? chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 24 * 60 }));
showUpdateBadge();

// ---- Messages ----

let messages;

/** Content scripts get all texts at once: chrome.i18n fails there after the extension was reloaded or switched off. */
async function messagesForPages() {
  messages ??= await (await fetch(chrome.runtime.getURL('_locales/en/messages.json'))).json();
  return Object.fromEntries(Object.entries(messages).map(([name, { message }]) => [name, message]));
}

const fromContent = {
  async config() {
    const { primary, secondary, theme, showIcon, autoClaude } = await settings.get();
    return { primary, secondary, theme, showIcon, autoAi: autoClaude, languages: LANGUAGE_CODES, messages: await messagesForPages() };
  },
  async segments(message, sender) {
    const { id: tabId } = sender.tab;
    const request = cleanSegmentsRequest(message);
    const { results, error } = await track(request.engine, () => translator.segments(request, {
      budget: {
        spend: (engine, chars) => budget.spend(tabId, engine, chars),
        giveBack: (engine, chars) => budget.giveBack(tabId, engine, chars),
      },
    }));
    return { results, ...(error ? { error: toErrorReply(error) } : {}) };
  },
  async 'page-error'({ code }, sender) {
    await setBadge(sender.tab.id, typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? code : null);
  },
  /** A new iframe appeared on a translated page: the top frame knows what is going on. */
  async 'frame-added'(message, sender) {
    const state = await pageState(sender.tab.id);
    if (state?.active && !state.error) await sendToTab(sender.tab.id, { type: 'page-start', engine: state.engine, target: state.target });
  },
  warm: async () => void (await checkHost()),
  'open-options': async ({ section }) => void (await openOptions(['key', 'claude'].includes(section) ? `#${section}` : '')),
};

const fromOwnPages = {
  async state() {
    const [key, current, used, { hostState }, update, canUpdate] = await Promise.all([settings.getKey().catch(() => null), settings.get(), usage.get(), storage.get('hostState'), updates.notice(), isManualInstall()]);
    // Options shows only the end of a saved key; the key itself never leaves the service worker.
    return { settings: current, keyEnd: key ? key.slice(-4) : null, usage: used, hostState: hostState ?? null, update, canUpdate, languages: LANGUAGE_CODES };
  },
  async 'settings-save'({ patch }) {
    const after = await settings.update(patch);
    for (const tab of await chrome.tabs.query({})) sendToTab(tab.id, { type: 'config-changed' });
    return after;
  },
  'key-save': ({ key }) => settings.setKey(key),
  'key-delete': () => settings.deleteKey(),
  async 'key-test'() {
    const key = await settings.getKey();
    return key ? translator.testKey(key) : { ok: false, error: { code: 'NO_KEY' } };
  },
  'host-check': checkHost,
  async 'update-check'() {
    const notice = await updates.check({ again: true });
    await showUpdateBadge();
    return notice;
  },
  async 'update-dismiss'({ version }) {
    await updates.dismiss(version);
    await showUpdateBadge();
  },
  'page-state': ({ tabId }) => pageState(tabId),
  'page-start': ({ tabId, engine, target }) => startPage(tabId, { engine: engine === 'claude' ? 'claude' : 'google', target }),
  'page-continue': ({ tabId }) => continuePage(tabId),
  'page-restore': ({ tabId }) => restorePage(tabId),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handlers = isOwnPage(sender) ? fromOwnPages : isContentScript(sender) ? fromContent : {};
  if (typeof message?.type !== 'string' || !Object.hasOwn(handlers, message.type)) return false;
  (async () => handlers[message.type](message, sender))().then(
    (value) => sendResponse({ value }),
    (error) => sendResponse({ error: toErrorReply(error) }),
  );
  return true;
});

/** For requests to Claude that the user did not ask for one by one. */
async function isAutomaticAllowed() {
  const [{ autoClaude }, { hostState }] = await Promise.all([settings.get(), storage.get('hostState')]);
  return autoClaude && !needsSetup(hostState);
}

/** One port per card translation: it carries the streamed text, and closing it cancels. */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'text' || !isContentScript(port.sender)) return port.disconnect();
  const abort = new AbortController();
  const post = (message) => {
    if (!abort.signal.aborted) port.postMessage(message);
  };
  port.onDisconnect.addListener(() => abort.abort());
  let started = false;
  port.onMessage.addListener(async (message) => {
    if (started) return;
    started = true;
    try {
      const request = cleanTextRequest(message);
      if (message.automatic === true && !(await isAutomaticAllowed())) return post({ type: 'skipped' });
      const reply = await track(request.engine, () => translator.text(request, {
        signal: abort.signal,
        onDelta: (text) => post({ type: 'delta', text }),
      }));
      post({ type: 'done', ...reply });
    } catch (error) {
      post({ type: 'error', ...toErrorReply(error) });
    }
  });
});

// ---- Menu and keyboard ----

async function createMenus() {
  await chrome.contextMenus.removeAll();
  const add = (id, contexts) => chrome.contextMenus.create({
    id, contexts, title: chrome.i18n.getMessage(`menu_${id}`), documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
  }, () => void chrome.runtime.lastError);
  add('selection', ['selection']);
  add('selectionClaude', ['selection']);
  add('page', ['page', 'link', 'image', 'selection']);
  add('paragraphClaude', ['page', 'link', 'selection']);
}

/** Chrome runs content scripts only in pages that are loaded afterwards, so open tabs get them here. */
async function injectIntoOpenTabs() {
  const [{ js, matches }] = chrome.runtime.getManifest().content_scripts;
  for (const { id: tabId, discarded } of await chrome.tabs.query({ url: matches })) {
    // Some pages refuse, such as the Chrome Web Store; a discarded tab loads anew anyway.
    if (!discarded) chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/replace.js', ...js] }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  injectIntoOpenTabs();
  if (reason === 'update') indexedDB.deleteDatabase('translations'); // version 0.1.0 stored translations
  createMenus();
  if (reason === 'install') openOptions('#key');
  // The connection to Claude is installed separately and may now be older than the extension.
  else storage.get('hostState').then(({ hostState }) => ['OK', 'HOST_OUTDATED'].includes(hostState) && checkHost());
});

chrome.contextMenus.onClicked.addListener(async ({ menuItemId, frameId }, tab) => {
  if (!tab?.id) return;
  if (menuItemId === 'page') await togglePage(tab.id);
  else if (menuItemId === 'paragraphClaude') await translateParagraph(tab.id, frameId);
  else await sendToTab(tab.id, { type: 'selection', engine: menuItemId === 'selectionClaude' ? 'claude' : 'google' }, { frameId });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab?.id) return;
  if (command === 'translate-page') await togglePage(tab.id);
  else await sendToTab(tab.id, { type: 'selection', keyboard: true, engine: 'google' });
});
