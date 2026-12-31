import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { KEY, launch, sleep, until } from './harness.mjs';

const pages = { '/page': `<title>T</title><body>${Array.from({ length: 30 }, (_, i) => `<p>Words number ${'abcdefghij'[i % 10]}${'xyz'[Math.floor(i / 10)]}</p>`).join('')}</body>` };

let browser;
before(async () => { browser = await launch({ pages, key: null }); });
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});

test('options: type a key, show it, save, test, delete', async () => {
  const { options, mock } = browser;
  await options.bringToFront();
  assert.match(options.url(), /#start$/);
  await options.click('#start-google');
  assert.equal(await options.evaluate(() => document.activeElement.id), 'key-input', 'the field is ready');
  await options.fill('#key-input', 'not a key');
  await options.click('#key-save');
  await options.waitForSelector('#key-result.bad');
  await options.fill('#key-input', ` ${KEY} `);
  assert.equal(await options.getAttribute('#key-input', 'type'), 'password');
  await options.click('#key-toggle');
  assert.equal(await options.getAttribute('#key-input', 'type'), 'text');
  await options.click('#key-save');
  await until(async () => /1234$/.test(await options.textContent('#key-current')), 'saved');
  assert.equal(await options.inputValue('#key-input'), '');
  await options.click('#key-test');
  await options.waitForSelector('#key-result.good');
  assert.deepEqual([mock.calls.length, mock.calls[0].key, mock.calls[0].url, mock.calls[0].q], [1, KEY, '/translate', ['Hello']]);
  mock.fail = [403, { error: { code: 403, message: 'User Rate Limit Exceeded', errors: [{ message: 'User Rate Limit Exceeded', domain: 'usageLimits', reason: 'userRateLimitExceeded' }] } }];
  await options.click('#key-test');
  await options.waitForSelector('#key-result.bad');
  assert.match(await options.textContent('#key-result'), /Google accepted the key.*quota/);
  mock.fail = null;
  await options.click('#key-test');
  await options.waitForSelector('#key-result.good');
  assert.ok(!(await options.content()).includes(KEY));
  await options.click('#key-delete');
  await until(() => options.isHidden('#key-current'), 'deleted');
  assert.equal((await browser.ask({ type: 'state' })).keyEnd, null);
});

test('with nothing set up, translating the page opens the start of the options', async () => {
  const page = await browser.open('/page');
  await browser.command('translate-page', page);
  const opened = await until(() => browser.context.pages().find((p) => p !== browser.options && p.url().endsWith('options/options.html#start')), 'options');
  await opened.close();
  await browser.ask({ type: 'key-save', key: KEY });
  await browser.command('translate-page', page);
  await until(async () => await page.textContent('p') === 'Wordsñ numberñ axñ', 'translated');
  await browser.command('translate-page', page);
  await until(async () => await page.textContent('p') === 'Words number ax', 'the same shortcut restores');
  await page.close();
});

test('a content script can reach neither the key nor the settings messages, even after a browser-like restart', async () => {
  const page = await browser.open('/page');
  const attempt = () => page.view.run(`async () => {
    const tries = {};
    for (const area of ['local', 'session']) tries[area] = await chrome.storage[area].get(null).then((data) => JSON.stringify(data), (error) => 'refused');
    for (const type of ['state', 'key-save', 'key-delete', 'key-test', 'settings-save', 'update-check', 'update-dismiss', 'host-check']) {
      tries[type] = await Promise.race([chrome.runtime.sendMessage({ type, key: 'AIzaEvilKeyFromThePage', patch: {} }).then((r) => JSON.stringify(r ?? null), () => 'refused'), new Promise((r) => setTimeout(r, 500, 'no answer'))]);
    }
    tries.config = JSON.stringify(await chrome.runtime.sendMessage({ type: 'config' }));
    return tries;
  }`);
  for (const round of ['running', 'stopped']) {
    if (round === 'stopped') await browser.stopWorker();
    const tries = await attempt();
    assert.ok(!JSON.stringify(tries).includes(KEY), round);
    assert.equal(tries.local, 'refused');
    for (const type of ['state', 'key-save', 'key-delete', 'key-test', 'settings-save', 'update-check', 'update-dismiss', 'host-check']) assert.ok(['null', 'refused', 'no answer'].includes(tries[type]), `${type}: ${tries[type]}`);
  }
  assert.equal((await browser.ask({ type: 'state' })).keyEnd, '1234');
  assert.equal(await page.evaluate(() => typeof window.CTE), 'undefined');
  await page.close();
});

test('stopping the service worker loses neither settings nor counted characters', async () => {
  await browser.ask({ type: 'settings-save', patch: { theme: 'dark' } });
  const { usage } = await browser.ask({ type: 'state' });
  assert.ok(usage.chars > 0);
  browser.mock.delay = 1500;
  const page = await browser.open('/page');
  await browser.startPage(page);
  const calls = browser.mock.calls.length;
  await until(() => browser.mock.calls.length > calls, 'the request is under way');
  await browser.stopWorker();
  browser.mock.delay = 30;
  const state = await browser.ask({ type: 'state' });
  assert.equal(state.settings.theme, 'dark');
  const sent = browser.mock.calls.slice(calls).reduce((sum, { q }) => sum + q.join('').length, 0);
  assert.ok(state.usage.chars >= usage.chars + sent, `${state.usage.chars} >= ${usage.chars} + ${sent}`);
  await until(async () => await page.textContent('p') === 'Wordsñ numberñ axñ', 'the page asks again by itself');
  await browser.ask({ type: 'settings-save', patch: { theme: 'auto' } });
  await page.close();
});

test('the character limit stops the page with a clear reason', async () => {
  const { usage } = await browser.ask({ type: 'state' });
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: usage.chars } });
  const calls = browser.mock.calls.length;
  const page = await browser.open('/page');
  await browser.startPage(page);
  await until(async () => (await page.view.status()).error?.code === 'LIMIT_REACHED', 'error');
  assert.equal(browser.mock.calls.length, calls);
  assert.equal(await browser.options.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), page.tabId), '!');
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 450_000 } });
  await browser.startPage(page);
  await until(async () => await page.textContent('p') === 'Wordsñ numberñ axñ', 'goes on after raising the limit');
  assert.equal(await browser.options.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), page.tabId), '');
  await page.close();
});

test('popup: translate, change target, restore', async () => {
  const page = await browser.open('/page');
  const popup = await browser.context.newPage();
  // As a tab the popup would look at itself, so it is told which tab is active.
  await popup.addInitScript((tabId) => { chrome.tabs.query = async () => [{ id: tabId }]; }, page.tabId);
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.locator('#main:enabled').waitFor();
  assert.equal(await popup.textContent('#main'), 'Translate this page');
  await popup.click('#main');
  await page.bringToFront();
  await until(async () => await page.textContent('p') === 'Wordsñ numberñ axñ', 'translated');
  await until(async () => await popup.textContent('#main') === 'Show original', 'button changes');
  await popup.click('#main');
  await until(async () => await page.textContent('p') === 'Words number ax', 'restored');
  assert.match(await popup.textContent('#usage'), /^[\d,]+ \/ 450,000$/);
  await popup.close();
  await page.close();
});

test('the shortcuts are registered', async () => {
  const commands = await browser.options.evaluate(() => chrome.commands.getAll());
  assert.deepEqual(commands.filter(({ name }) => name.startsWith('translate')).map(({ name, shortcut }) => [name, shortcut]).sort(), [['translate-page', '⌥⇧T'], ['translate-selection', '⌥T']]);
});

test('first use: languages from the browser, English texts, and an error in the toolbar title', async () => {
  const { options } = browser;
  const saved = await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  await options.evaluate(() => chrome.storage.local.remove('settings'));
  const [own, first] = [await options.evaluate(() => chrome.i18n.getUILanguage()), (await browser.ask({ type: 'state' })).settings];
  assert.match(own, /^en/);
  assert.deepEqual([first.primary, first.secondary], ['en', 'es']);
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), saved);

  await options.bringToFront();
  await options.reload();
  assert.equal(await options.textContent('#key-save'), 'Save');
  assert.equal(await options.title(), 'Tidy Translate – Settings');
  assert.deepEqual(await options.evaluate(() => [...document.querySelectorAll('[data-i18n], [data-i18n-label]')].filter((e) => !e.textContent.trim() && !e.title).map((e) => e.outerHTML)), [], 'no empty text');
  const page = await browser.open('/page');
  const title = () => options.evaluate((tabId) => chrome.action.getTitle({ tabId }), page.tabId);
  assert.equal(await title(), 'Tidy Translate');
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 0 } });
  await browser.startPage(page);
  await until(async () => /^You have reached/.test(await title()), 'error title');
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 450_000 } });
  await page.close();
});

test('if Chrome cannot protect the storage, no path saves or uses the key', async () => {
  const broken = await launch({ pages, key: null, patches: [['worker/main.js', 'storage.setAccessLevel(', '(() => { throw new Error("refused"); })(']] });
  try {
    await assert.rejects(broken.ask({ type: 'key-save', key: KEY }), /STORAGE_UNSAFE/);
    const stored = () => broken.options.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
    assert.ok(!(await stored()).includes(KEY));
    await broken.options.evaluate((googleKey) => chrome.storage.local.set({ googleKey }), KEY); // left over from before
    assert.equal((await broken.ask({ type: 'state' })).keyEnd, null);
    await assert.rejects(broken.ask({ type: 'key-test' }), /STORAGE_UNSAFE/);
    const page = await broken.open('/page');
    await broken.command('translate-page', page);
    await until(async () => await broken.options.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), page.tabId) === '!', 'badge');
    const worker = await broken.worker();
    await worker.evaluate((tab) => chrome.contextMenus.onClicked.dispatch({ menuItemId: 'page', frameId: 0 }, tab), { id: page.tabId });
    await page.evaluate(() => getSelection().selectAllChildren(document.querySelector('p')));
    await broken.command('translate-selection', page);
    await until(async () => (await page.view.bubble())?.problem === 'The key cannot be kept private', 'text port');
    await page.keyboard.press('Escape');
    await worker.evaluate((tab) => chrome.contextMenus.onClicked.dispatch({ menuItemId: 'selection', frameId: 0 }, tab), { id: page.tabId });
    await until(async () => (await page.view.bubble())?.problem === 'The key cannot be kept private', 'context menu');
    const reply = await page.view.run(`async () => JSON.stringify(await chrome.runtime.sendMessage({ type: 'segments', engine: 'google', target: 'es', segments: [{ id: 1, parts: ['Hello'] }] }))`);
    assert.match(reply, /STORAGE_UNSAFE/);
    assert.equal(broken.mock.calls.length, 0);
    await broken.ask({ type: 'key-delete' });
    assert.ok(!(await stored()).includes(KEY));
  } finally {
    await broken.close();
  }
});

test('options: key and usage first, two columns, one on a narrow window, in reading order', async () => {
  const { options } = browser;
  await options.bringToFront();
  const boxes = async (width) => {
    await options.setViewportSize({ width, height: 800 });
    await sleep(100);
    return options.evaluate(() => Object.fromEntries([...document.querySelectorAll('main section:not(#start)')].map(({ id, offsetLeft, offsetTop, offsetWidth }) => [id, { left: offsetLeft, top: offsetTop, width: offsetWidth }])));
  };
  const wide = await boxes(1100);
  assert.deepEqual(Object.keys(wide).slice(0, 2), ['key', 'limit']);
  assert.equal(wide.key.top, wide.limit.top);
  assert.ok(wide.key.left + wide.key.width < wide.limit.left);
  const others = Object.entries(wide).slice(2);
  assert.ok(others.every(([, { top }]) => top > wide.key.top));
  assert.equal(new Set(others.map(([, { left }]) => left)).size, 2);
  const narrow = Object.values(await boxes(600));
  assert.equal(new Set(narrow.map(({ left }) => left)).size, 1);
  assert.ok(narrow.every(({ top }, i) => i === 0 || top > narrow[i - 1].top), 'the order of the document is the order on screen');
  assert.ok(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
});

test('options: the command to connect Claude has the version, and an older connection asks for an update', async () => {
  const { options } = browser;
  const version = await options.evaluate(() => chrome.runtime.getManifest().version);
  assert.equal(await options.textContent('#set-up-claude-cli code'), `npx --yes github:juzser/tidy-translate-chrome-extension#v${version}`);
  assert.equal(await options.locator('#set-up-claude-cli ol > li').count(), 3);
  assert.equal(await options.getAttribute('#set-up-claude-cli a', 'href'), 'https://code.claude.com');
  const worker = await browser.worker();
  const answerWith = (answer) => worker.evaluate((v) => {
    self.realConnect ??= chrome.runtime.connectNative;
    chrome.runtime.connectNative = () => {
      let onMessage;
      return { onMessage: { addListener: (f) => { onMessage = f; } }, onDisconnect: { addListener() {} }, disconnect() {}, postMessage: ({ id }) => setTimeout(() => onMessage({ id, type: 'pong', version: v, claude: true })) };
    };
  }, answer);
  await answerWith('0.1.0');
  await options.click('#set-up-claude-cli .check');
  await until(async () => /older version/.test(await options.textContent('#set-up-claude-cli .result')), 'update notice');
  assert.equal((await browser.provider('claude-cli')).hostState, 'HOST_OUTDATED');
  await browser.stopWorker(); // drops the fake connection
});

test('updates: badge dot, notice in options and popup, dismiss, and failures of "Check now"', async () => {
  const { options, mock } = browser;
  await options.bringToFront();
  await options.reload();
  const badge = (tabId) => options.evaluate((id) => chrome.action.getBadgeText(id ? { tabId: id } : {}), tabId);
  assert.equal(mock.releaseCalls.length, 0, 'nothing was asked right after installing');
  assert.equal(await options.isHidden('#update'), true);
  mock.release = [200, { tag_name: 'v9.1.0', draft: false, prerelease: false, body: '<img src=x onerror=alert(1)>' }];
  await options.click('#update-check');
  await until(async () => await options.isVisible('#update'), 'notice');
  assert.match(await options.textContent('#update'), /Version 9\.1\.0 is available/);
  assert.deepEqual(await options.locator('#update a').evaluateAll((links) => links.map(({ href }) => href)), [
    'https://github.com/juzser/tidy-translate-chrome-extension/releases/tag/v9.1.0',
    'https://github.com/juzser/tidy-translate-chrome-extension/releases/download/v9.1.0/tidy-translate-9.1.0.zip',
  ]);
  assert.equal(await badge(), '•');
  const request = mock.releaseCalls[0];
  assert.ok(!request.cookie && !request.referer && !JSON.stringify(request).includes('AIza'));

  // The "!" of a tab wins over the dot, and the dot comes back afterwards.
  const page = await browser.open('/page');
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 0 } });
  await browser.startPage(page);
  await until(async () => await badge(page.tabId) === '!', 'error badge');
  await browser.restorePage(page);
  await until(async () => await badge(page.tabId) === '•', 'dot again');
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 450_000 } });
  await page.close();

  const popup = await browser.context.newPage();
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.locator('#update:visible').waitFor();
  await popup.click('#update summary');
  await sleep(1500);
  assert.equal(await popup.getAttribute('#update details', 'open'), '', 'refreshing does not close the steps');
  await popup.click('#update button');
  await until(() => popup.isHidden('#update'), 'dismissed');
  assert.equal(await badge(), '');
  await popup.close();
  await options.bringToFront();
  for (const [release, message] of [[[403, {}], /GitHub accepts no more requests/], [[200, { tag_name: 'nightly' }], /Could not check/], [[200, { tag_name: 'v0.0.1' }], /latest version/]]) {
    mock.release = release;
    await options.click('#update-check');
    await until(async () => message.test(await options.textContent('#update-result')), String(message));
  }
});

test('updates: the alarm respects the option and the interval', async () => {
  const worker = await browser.worker();
  const alarm = () => worker.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: 'update-check' }));
  const { mock } = browser;
  assert.equal(await worker.evaluate(async () => (await chrome.alarms.get('update-check')).periodInMinutes), 1440);
  mock.release = [200, { tag_name: 'v9.2.0' }];
  const before = mock.releaseCalls.length;
  await alarm();
  await sleep(300);
  assert.equal(mock.releaseCalls.length, before, 'checked a moment ago');
  await browser.options.evaluate(() => chrome.storage.local.set({ update: {} }));
  await browser.ask({ type: 'settings-save', patch: { checkUpdates: false } });
  await alarm();
  await sleep(300);
  assert.equal(mock.releaseCalls.length, before, 'switched off');
  await browser.ask({ type: 'settings-save', patch: { checkUpdates: true } });
  await alarm();
  await until(async () => (await browser.ask({ type: 'state' })).update?.version === '9.2.0', 'scheduled check');
  assert.equal(mock.releaseCalls.length, before + 1);
});

test('nothing about translated text is stored', async () => {
  const page = await browser.open('/page');
  await browser.startPage(page);
  await until(async () => await page.textContent('p') === 'Wordsñ numberñ axñ', 'translated');
  const stored = await browser.options.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null), await chrome.storage.sync.get(null), await indexedDB.databases()]));
  assert.ok(!stored.includes('Words') && !stored.includes('translations'), stored);
  await page.close();
});
