import { TranslateError, toErrorReply } from '../shared/errors.js';
import { LANGUAGE_CODES, isLanguage } from '../shared/languages.js';
import { PROVIDERS, providerOf } from '../shared/providers.js';
import { Ai } from './ai.js';
import { Engines } from './engine.js';
import { Budget, Cooldown, Limiter, Pacer } from './flow.js';
import { NativeClient } from './native.js';
import { PageConsents, RecentLanguages, Settings, Usage, aiLimitOf, createLock } from './store.js';
import { Updates } from './update.js';
import { Translator, cleanSegmentsRequest, cleanTextRequest } from './translator.js';

const storage = chrome.storage.local;
// The API key is in this storage: content scripts share a process with pages and must not read it.
const secured = (async () => storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }))();

const settings = new Settings(storage, secured, chrome.i18n.getUILanguage());
const usage = new Usage(storage);
const usages = Object.fromEntries(PROVIDERS.filter(({ via }) => via === 'api').map(({ id }) => [id, new Usage(storage, Date.now, id)]));
const recent = new RecentLanguages(storage);

const hostStateName = (host) => (host === 'claude' ? 'hostState' : `hostState:${host}`);
/** What the last contact with a CLI told: 'OK', an error code, or null before the first one. */
const hostState = {
  async get(host) {
    const name = hostStateName(host);
    return (await storage.get(name))[name] ?? null;
  },
  async set(host, state) {
    const before = await hostState.get(host);
    if (before === state) return;
    await storage.set({ [hostStateName(host)]: state, ...([before, state].includes('OK') ? { [`${host}Worked`]: true } : {}) });
    await tellPages();
  },
  /** Tells a connection that was removed from one that was never there. */
  hasWorked: async (host) => await hostState.get(host) === 'OK' || (await storage.get(`${host}Worked`))[`${host}Worked`] === true,
};
const engines = new Engines({ settings, hostState });
const consents = new PageConsents(storage);
const ai = new Ai({ settings, native: new NativeClient(), usages, hostState, version: chrome.runtime.getManifest().version });
const translator = new Translator({ settings, usage, ai, limiter: new Limiter(2), pacer: new Pacer(), cooldown: new Cooldown(chrome.storage.session) });

// For page translation only; the bubble always follows a press of the user.
const budget = new Budget(chrome.storage.session);

/** Loaded from a folder. The Chrome Web Store adds `update_url` and updates by itself. */
const isManualInstall = async () => !chrome.runtime.getManifest().update_url && (await chrome.management.getSelf()).installType === 'development';
const updates = new Updates({ storage, settings, version: chrome.runtime.getManifest().version, isManual: isManualInstall });

// ---- Who is asking ----

const OWN_ORIGIN = chrome.runtime.getURL('').slice(0, -1);
const isOwnPage = (sender) => sender.id === chrome.runtime.id && sender.origin === OWN_ORIGIN;
const isContentScript = (sender) => sender.id === chrome.runtime.id && sender.tab !== undefined && sender.origin !== OWN_ORIGIN;

// ---- The AI provider ----

/** For the options page and the popup. Of a saved key they get the end only; the key itself never leaves the service worker. */
async function describeProvider(provider) {
  const { id, via, host } = provider;
  const about = { id, isSetUp: await engines.isSetUp(provider) };
  if (via === 'host') return { ...about, hostState: await hostState.get(host) };
  const [key, usage, current] = await Promise.all([settings.getKey(id).catch(() => null), usages[id].get(), settings.get()]);
  return { ...about, keyEnd: keyEndOf(key), usage, limit: aiLimitOf(current, id) };
}

const keyEndOf = (key) => (key ? key.slice(-4) : null);

// ---- Pages ----

const sendToTab = (tabId, message, options = {}) => chrome.tabs.sendMessage(tabId, message, options).catch(() => undefined);
/** The pages ask again for the settings when they need them. */
async function tellPages(news = {}) {
  for (const tab of await chrome.tabs.query({})) sendToTab(tab.id, { type: 'config-changed', ...news });
}
const pageState = async (tabId) => {
  const state = await sendToTab(tabId, { type: 'page-state' }, { frameId: 0 });
  // The pause may have begun in another frame than the one that answers.
  return state && { ...state, budgetPaused: await budget.isPaused(tabId) };
};
const openOptions = (hash = '') => chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${hash}`) });

/** The provider the user saw, for a page or a menu, has to be the active one still. */
async function requireActive(provider) {
  if ((await ai.active()).id !== provider) throw new TranslateError('PROVIDER_CHANGED');
}

async function allowPages(provider) {
  await requireActive(provider);
  await consents.add(provider);
}

/** Questions on pages that wait for an answer; a stopped worker must not forget them. */
const questions = {
  name: (tabId) => `pageQuestion:${tabId}`,
  put: (tabId, provider) => chrome.storage.session.set({ [questions.name(tabId)]: provider }),
  async take(tabId) {
    const name = questions.name(tabId);
    const { [name]: provider } = await chrome.storage.session.get(name);
    await chrome.storage.session.remove(name);
    return provider;
  },
};

/** What is wrong with the active AI, or null. Asks a CLI anew: the user may have repaired it. */
async function problemOf(provider) {
  if (provider.via === 'api') return await engines.isSetUp(provider) ? null : 'AI_NO_KEY';
  if (await engines.isSetUp(provider)) return null;
  const state = await ai.checkHost(provider);
  return await engines.isSetUp(provider) ? null : state;
}

/**
 * Without `engine` it is the one for "just translate". When there is no Google key and the user never allowed whole
 * pages with the AI, nothing starts and the answer is `{ ask: provider }`, whichever button was pressed. With a Google
 * key, only a button that names the AI leads to it. Throws what is missing.
 */
async function startPage(tabId, { engine, provider, target } = {}) {
  if (!engine) {
    const first = await engines.first();
    if (!first) throw new TranslateError('NOT_SET_UP');
    ({ engine, provider } = first);
    if (engine === 'ai') {
      const problem = await problemOf(providerOf(provider));
      if (problem) throw new TranslateError(problem);
    }
  }
  if (engine === 'ai') {
    await requireActive(provider);
    const hasGoogle = await settings.getKey().catch(() => null);
    if (!hasGoogle && !(await consents.has(provider))) return { ask: provider };
  } else if (!(await settings.getKey())) throw new TranslateError('NO_KEY');
  await questions.take(tabId);
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-start', engine, provider, target: isLanguage(target) ? target : (await settings.get()).primary });
}

/** After a pause: the user wants this page to go on, in all its frames. */
async function continuePage(tabId) {
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-continue' });
}

async function translateParagraph(tabId, frameId, provider) {
  if (await budget.isPaused(tabId)) await continuePage(tabId);
  else await budget.renew(tabId);
  await sendToTab(tabId, { type: 'paragraph', engine: 'ai', provider, target: (await settings.get()).primary }, { frameId });
}

async function restorePage(tabId) {
  await budget.renew(tabId);
  await setBadge(tabId, null);
  await sendToTab(tabId, { type: 'page-restore' });
}

async function togglePage(tabId) {
  if ((await pageState(tabId))?.active) return restorePage(tabId);
  const show = (message) => sendToTab(tabId, { type: 'page-question', ...message }, { frameId: 0 });
  try {
    const { ask } = await startPage(tabId) ?? {};
    if (!ask) return;
    await questions.put(tabId, ask);
    await show({ provider: ask, via: providerOf(ask).via });
  } catch ({ code }) {
    if (code === 'NOT_SET_UP') return void (await openOptions('#start'));
    await setBadge(tabId, code);
    if (code !== 'STORAGE_UNSAFE') await show({ problem: code });
  }
}

async function setBadge(tabId, errorCode) {
  const { name } = await ai.active();
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: errorCode ? '!' : null }), // null: back to the one for all tabs
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#b45309' }),
    chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage(errorCode ? `error_${errorCode}` : 'appName', [name]) }),
  ]).catch(() => {}); // the tab may be gone
}

chrome.tabs.onRemoved.addListener((tabId) => {
  budget.renew(tabId);
  questions.take(tabId);
});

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
// Looks once a day whether the two weeks are over; only then a request is made.
chrome.alarms.get(UPDATE_ALARM).then((alarm) => alarm ?? chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 24 * 60 }));
showUpdateBadge();

// ---- Messages ----

let messages;

/** Content scripts get all texts at once: chrome.i18n fails there after the extension was reloaded or switched off. */
async function messagesForPages() {
  messages ??= await (await fetch(chrome.runtime.getURL('_locales/en/messages.json'))).json();
  return Object.fromEntries(Object.entries(messages).map(([name, { message }]) => [name, message]));
}

async function rememberLanguage({ code }) {
  const { primary, secondary } = await settings.get();
  await recent.add(code, [primary, secondary]);
  return recent.get();
}

function keyOwner(id) {
  if (id !== undefined && providerOf(id)?.via !== 'api') throw new TranslateError('BAD_REQUEST');
  return id;
}

function cliOf(id) {
  const provider = providerOf(id);
  if (provider?.via !== 'host') throw new TranslateError('BAD_REQUEST');
  return provider;
}

const fromContent = {
  async config() {
    const { primary, secondary, theme, showIcon, autoAi } = await settings.get();
    const { id, name } = await ai.active();
    return { primary, secondary, theme, showIcon, autoAi, ai: { id, name }, first: await engines.first(), hasGoogle: await settings.getKey().catch(() => true) !== null, recent: await recent.get(), languages: LANGUAGE_CODES, messages: await messagesForPages() };
  },
  async segments(message, sender) {
    const { id: tabId } = sender.tab;
    const request = cleanSegmentsRequest(message);
    const { results, error } = await translator.segments(request, {
      budget: {
        spend: (engine, chars) => budget.spend(tabId, engine, chars),
        giveBack: (engine, chars) => budget.giveBack(tabId, engine, chars),
      },
    });
    return { results, ...(error ? { error: toErrorReply(error) } : {}) };
  },
  async 'page-error'({ code }, sender) {
    await setBadge(sender.tab.id, typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? code : null);
  },
  /** A new iframe appeared on a translated page: the top frame knows what is going on. */
  async 'frame-added'(message, sender) {
    const state = await pageState(sender.tab.id);
    if (state?.active && !state.error) await sendToTab(sender.tab.id, { type: 'page-start', engine: state.engine, provider: state.provider, target: state.target });
  },
  /** The bubble is about to need the AI: a CLI takes a moment to start. */
  async warm() {
    const provider = await ai.active();
    if (provider.via === 'host') await ai.checkHost(provider);
  },
  'language-chosen': rememberLanguage,
  /** To the question that `togglePage` sent to this tab, and to no other: a page's process must not allow it by itself. */
  async 'page-answer'({ provider, allowed }, sender) {
    const { id: tabId } = sender.tab;
    if (sender.frameId !== 0 || await questions.take(tabId) !== provider || allowed !== true) return;
    try {
      await allowPages(provider);
    } catch {
      return togglePage(tabId); // changed meanwhile: about the new one the user has to be asked too
    }
    await startPage(tabId, { engine: 'ai', provider });
  },
  'open-options': async ({ section }) => void (await openOptions(['start', 'key', 'ai'].includes(section) ? `#${section}` : '')),
};

const fromOwnPages = {
  async state() {
    const [key, current, used, providers, first, latest, update, canUpdate] = await Promise.all([settings.getKey().catch(() => null), settings.get(), usage.get(), Promise.all(PROVIDERS.map(describeProvider)), engines.first(), recent.get(), updates.notice(), isManualInstall()]);
    return { settings: current, keyEnd: keyEndOf(key), usage: used, providers, first, recent: latest, update, canUpdate, languages: LANGUAGE_CODES };
  },
  async 'settings-save'({ patch }) {
    const { aiProvider: before } = await settings.get();
    const wanted = providerOf(patch?.aiProvider);
    if (wanted && wanted.id !== before && !(await engines.isSetUp(wanted))) throw new TranslateError(wanted.via === 'api' ? 'AI_NO_KEY' : 'HOST_MISSING');
    const after = await settings.update(patch);
    const providerChanged = after.aiProvider !== before;
    if (providerChanged) await createMenus();
    await tellPages({ providerChanged });
    return after;
  },
  // `provider`: the id of one that takes a key, or nothing for Google Cloud Translation.
  async 'key-save'({ key, provider }) {
    await settings.setKey(key, keyOwner(provider));
    await tellPages();
  },
  async 'key-delete'({ provider }) {
    await settings.deleteKey(keyOwner(provider));
    await tellPages();
  },
  async 'key-test'({ provider }) {
    if (keyOwner(provider)) return ai.test(provider).then(() => ({ ok: true }), (error) => ({ ok: false, error: toErrorReply(error) }));
    const key = await settings.getKey();
    return key ? translator.testKey(key) : { ok: false, error: { code: 'NO_KEY' } };
  },
  'host-check': ({ provider }) => ai.checkHost(cliOf(provider)),
  'language-chosen': rememberLanguage,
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
  // No `engine`: just translate. `allowed`: the user said yes to whole pages with this provider.
  async 'page-start'({ tabId, engine, provider, target, allowed }) {
    if (allowed) await allowPages(provider);
    return startPage(tabId, { engine: ['google', 'ai'].includes(engine) ? engine : undefined, provider, target });
  },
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

/** For requests to the AI that the user did not ask for one by one. */
const isAutomaticAllowed = async () => (await settings.get()).autoAi && ai.isReady(await ai.active());

const isSame = (first, { engine, provider }) => first?.engine === engine && (engine === 'google' || first.provider === provider);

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
      // "Just translate" was pressed, and the page may not know what was set up or removed since.
      if (message.isFirst === true && !isSame(await engines.first(), request)) return post({ type: 'changed' });
      if (message.automatic === true && !(await isAutomaticAllowed())) return post({ type: 'skipped' });
      const reply = await translator.text(request, {
        signal: abort.signal,
        onDelta: (text) => post({ type: 'delta', text }),
      });
      post({ type: 'done', ...reply });
    } catch (error) {
      post({ type: 'error', ...toErrorReply(error) });
    }
  });
});

// ---- Menu and keyboard ----

const menuLock = createLock(); // two rebuilds at once would leave the entries of both
const createMenus = () => menuLock(async () => {
  const { id: provider, name } = await ai.active();
  await chrome.contextMenus.removeAll();
  const add = (id, contexts) => chrome.contextMenus.create({
    id: id.endsWith('Ai') ? `${id}:${provider}` : id, contexts, title: chrome.i18n.getMessage(`menu_${id}`, [name]), documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
  }, () => void chrome.runtime.lastError);
  add('selection', ['selection']);
  add('selectionAi', ['selection']);
  add('page', ['page', 'link', 'image', 'selection']);
  add('paragraphAi', ['page', 'link', 'selection']);
});

/** Chrome runs content scripts only in pages that are loaded afterwards, so open tabs get them here. */
async function injectIntoOpenTabs() {
  const { content_scripts: scripts } = chrome.runtime.getManifest();
  const [{ matches }] = scripts;
  const js = scripts.flatMap((script) => script.js);
  for (const { id: tabId, discarded } of await chrome.tabs.query({ url: matches })) {
    // Some pages refuse, such as the Chrome Web Store; a discarded tab loads anew anyway.
    if (!discarded) chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/replace.js', ...js] }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  injectIntoOpenTabs();
  if (reason === 'update') indexedDB.deleteDatabase('translations'); // version 0.1.0 stored translations
  createMenus();
  if (reason === 'install') openOptions('#start');
  // The connection to a CLI is installed separately and may now be older than the extension.
  else for (const provider of PROVIDERS.filter(({ via }) => via === 'host')) hostState.get(provider.host).then((state) => ['OK', 'HOST_OUTDATED'].includes(state) && ai.checkHost(provider));
});

chrome.contextMenus.onClicked.addListener(async ({ menuItemId, frameId }, tab) => {
  if (!tab?.id) return;
  if (menuItemId === 'page') return togglePage(tab.id);
  const [item, provider] = menuItemId.split(':'); // the provider its title named
  if (provider && (await ai.active()).id !== provider) return; // changed at this very moment; the menu is being renamed
  if (item === 'paragraphAi') await translateParagraph(tab.id, frameId, provider);
  else await sendToTab(tab.id, { type: 'selection', engine: provider ? 'ai' : undefined }, { frameId });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab?.id) return;
  if (command === 'translate-page') await togglePage(tab.id);
  else await sendToTab(tab.id, { type: 'selection', keyboard: true });
});
