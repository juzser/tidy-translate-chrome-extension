// Without a Google key: everything that means "just translate" uses the AI, and nothing ever goes to Google.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { AI_KEYS } from '../ai-mocks.mjs';
import { KEY, ai, es, launch, selectText, sleep, until } from './harness.mjs';

const SENTENCE = 'The bridge was closed.';
const pages = {
  '/article': `<title>Bridges</title><body style="margin:60px;font:19px/1.7 Georgia,serif"><p id="p">${SENTENCE}</p><script>
    window.seen = []; for (const type of ['keydown', 'keyup', 'focusin']) addEventListener(type, (e) => seen.push(type + (e.key ?? '')), true);</script></body>`,
  '/frames': `<body><p id="p">${SENTENCE}</p><iframe id="f" src="/article" width="400" height="200"></iframe></body>`,
};

let browser;
before(async () => {
  browser = await launch({ pages, key: null });
  browser.mock.burst.calls = 1000;
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});

const google = () => browser.mock.calls.length;
const asked = () => browser.mock.ai.calls.length;
const store = (values) => browser.options.evaluate((v) => chrome.storage.local.set(v), values);
const stored = (name) => browser.options.evaluate(async (n) => (await chrome.storage.local.get(n))[n], name);
async function use(id) {
  await browser.ask({ type: 'key-save', key: AI_KEYS[id], provider: id });
  await browser.ask({ type: 'settings-save', patch: { aiProvider: id } });
}
/** As right after the installation. */
async function reset() {
  await browser.options.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: { primary: 'es', secondary: 'en' } });
  });
  await browser.ask({ type: 'settings-save', patch: {} }); // tells the pages
}
beforeEach(async () => {
  Object.assign(browser.mock, { fail: null });
  Object.assign(browser.mock.ai, { mode: 'ok', delay: 2 });
  await reset();
});

const state = (page, check, message, ms) => until(async () => { const b = await page.view.bubble(); return b && check(b) ? b : null; }, message, ms);
const shortcut = (page, name = 'translate-selection') => browser.command(name, page);
const question = (page) => page.view.run(`() => {
  const box = CTE.uiHost?.isConnected && chrome.dom.openOrClosedShadowRoot(CTE.uiHost).querySelector('.question');
  return box ? { text: box.textContent, focus: box.matches(':focus-within') } : null;
}`);
const openedOptions = () => browser.context.pages().find((page) => page !== browser.options && page.url().includes('/options/options.html'));
async function popupFor(page) {
  const popup = await browser.context.newPage();
  await popup.addInitScript((tabId) => { chrome.tabs.query = async () => [{ id: tabId }]; }, page.tabId);
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.waitForSelector('#targets label');
  return popup;
}
async function menu(page, item) {
  const worker = await browser.worker();
  await worker.evaluate(([menuItemId, tab]) => chrome.contextMenus.onClicked.dispatch({ menuItemId, frameId: 0 }, tab), [item, { id: page.tabId }]);
}

test('bubble: icon, shortcut and menu go straight to the AI, whether automatic is on or not', async () => {
  await use('gpt-api');
  const before = google();
  for (const autoAi of [false, true]) {
    await browser.ask({ type: 'settings-save', patch: { autoAi } });
    for (const start of ['icon', 'shortcut', 'menu']) {
      const page = await browser.open('/article');
      const calls = asked();
      await selectText(page, '#p');
      if (start === 'icon') {
        await until(() => page.view.hasIcon(), 'icon');
        await page.view.click('.start');
      } else if (start === 'shortcut') await shortcut(page);
      else await menu(page, 'selection');
      const seen = new Set();
      await until(async () => { const b = await page.view.bubble(); if (b) seen.add(b.problem); return b?.text === ai(SENTENCE) && !b.busy; }, start);
      const bubble = await page.view.bubble();
      assert.deepEqual([bubble.ai, bubble.aiFailed, bubble.icon, [...seen]], [true, false, 'Translated by GPT', [null]], start);
      await shortcut(page);
      await sleep(200);
      assert.equal(asked(), calls + 1, `${start}: the shortcut again does nothing extra`);
      await page.view.click('.more');
      const { panelText } = await state(page, (b) => b.panel, 'popover');
      assert.doesNotMatch(panelText, /Google/);
      await page.close();
    }
  }
  assert.equal(google(), before, 'no request to Google at all');
});

test('a Google key that fails is shown and never leads to the AI by itself', async () => {
  await use('gpt-api');
  await browser.ask({ type: 'key-save', key: KEY });
  const refusals = {
    'Invalid Google key': [400, { error: { code: 400, message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } }],
    'Google is having problems': [500, {}],
  };
  const calls = asked();
  for (const [problem, fail] of Object.entries(refusals)) {
    browser.mock.fail = fail;
    const page = await browser.open('/article');
    await selectText(page, '#p');
    await shortcut(page);
    const bubble = await state(page, (b) => b.problem, problem, 20_000);
    assert.equal(bubble.problem, problem);
    await shortcut(page, 'translate-page');
    await until(async () => (await page.view.status()).error || (await page.view.status()).paused, 'page');
    assert.equal(await question(page), null);
    await page.close();
  }
  browser.mock.fail = null;
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 0 } });
  const page = await browser.open('/article');
  await selectText(page, '#p');
  await shortcut(page);
  assert.equal((await state(page, (b) => b.problem, 'limit')).problem, 'Monthly limit reached');
  await page.close();
  assert.equal(asked(), calls);
});

test('the engine follows what was set up a moment ago, also in a page that did not hear of it', async () => {
  await use('gpt-api');
  const page = await browser.open('/article');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon'); // the page knows: AI
  const [calls, before] = [asked(), google()];
  await store({ googleKey: KEY });
  await page.view.click('.start');
  await state(page, (b) => b.text === es(SENTENCE) && !b.busy && !b.ai, 'Google');
  assert.deepEqual([asked(), google()], [calls, before + 1]);
  await page.close();
});

test('nothing set up: one message in bubble and popup, leading to the start of the options', async () => {
  const before = google();
  const page = await browser.open('/article');
  await selectText(page, '#p');
  await shortcut(page);
  const bubble = await state(page, (b) => b.problem, 'message');
  assert.deepEqual([bubble.problem, bubble.action], ['Set up a translation service', 'Set up']);
  await page.view.click('.problem button');
  const options = await until(openedOptions, 'options');
  assert.match(options.url(), /#start$/);
  await options.close();
  await shortcut(page, 'translate-page');
  await (await until(openedOptions, 'options for the page')).close();
  const popup = await popupFor(page);
  assert.equal(await popup.textContent('#setup strong'), 'Set up a translation service');
  assert.equal(await popup.isDisabled('#main'), true);
  await popup.close();

  // Set up in the meantime: the same shortcut works.
  await use('gpt-api');
  await page.bringToFront();
  await shortcut(page);
  await state(page, (b) => b.text === ai(SENTENCE), 'the AI');
  await page.close();
  assert.equal(google(), before);
});

test('a chosen AI that is broken gives its own error', async () => {
  await use('gpt-api');
  await browser.ask({ type: 'key-delete', provider: 'gpt-api' });
  const page = await browser.open('/article');
  await selectText(page, '#p');
  await shortcut(page);
  assert.deepEqual([(await state(page, (b) => b.problem, 'no key')).problem, (await page.view.bubble()).action], ['No key for GPT yet', 'Set up']);
  await page.keyboard.press('Escape');
  await shortcut(page, 'translate-page');
  assert.match((await until(() => question(page), 'the same for a page')).text, /Add an API key for GPT/);
  const popup = await popupFor(page);
  assert.equal(await popup.isHidden('#setup'), true);
  await popup.click('#main');
  await until(async () => /Add an API key for GPT/.test(await popup.textContent('#status')), 'in the popup');
  await sleep(900);
  assert.match(await popup.textContent('#status'), /Add an API key for GPT/, 'it stays');
  await popup.close();
  await page.close();

  await reset();
  await store({ hostState: 'HOST_MISSING', claudeWorked: true });
  const other = await browser.open('/article');
  await selectText(other, '#p');
  await shortcut(other);
  assert.equal((await state(other, (b) => b.problem, 'connection')).problem, 'Claude is not set up');
  await other.close();
});

test('popup: asks before the first page, no means nothing, yes is remembered', async () => {
  await use('gpt-api');
  const before = google();
  const page = await browser.open('/article');
  const popup = await popupFor(page);
  assert.deepEqual([await popup.isHidden('#setup'), await popup.isHidden('#redo')], [true, true]);
  assert.equal(await popup.textContent('#main'), 'Translate this page');
  const calls = asked();
  await popup.click('#main');
  await popup.waitForSelector('#ask:visible');
  assert.match(await popup.textContent('#ask'), /Translate whole pages with GPT\?.*billed to your API key/s);
  await sleep(900);
  assert.equal(await popup.isVisible('#ask'), true, 'refreshing does not close it');
  await popup.click('#ask-no');
  assert.equal(await popup.isHidden('#ask'), true);
  await sleep(200);
  assert.deepEqual([asked(), await stored('pageConsents')], [calls, undefined]);
  await popup.click('#main');
  await popup.click('#ask-yes');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'page');
  assert.deepEqual(await stored('pageConsents'), ['gpt-api']);
  await popup.click('#main');
  await until(async () => await page.textContent('#p') === SENTENCE, 'original');
  await until(async () => await popup.textContent('#main') === 'Translate this page', 'button');
  await popup.click('#main');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'not asked again');
  await popup.close();
  await page.close();
  assert.equal(google(), before);
});

test('shortcut and menu: the question is on the page; Escape, Cancel, Translate, by keyboard and mouse', async () => {
  await use('gpt-api');
  const page = await browser.open('/frames');
  const calls = asked();
  await shortcut(page, 'translate-page');
  let asks = await until(() => question(page), 'question');
  assert.match(asks.text, /Translate whole pages with GPT\?.*billed to your API key/s);
  assert.equal(asks.focus, true);
  await page.keyboard.press('Enter');
  await sleep(150);
  assert.ok(await question(page), 'a stray Enter says nothing');
  await page.keyboard.press('Escape');
  await until(async () => !(await question(page)), 'Escape');
  await menu(page, 'page');
  await until(() => question(page), 'from the menu');
  await page.view.click('.question [data-name="no"]');
  await until(async () => !(await question(page)), 'Cancel');
  await sleep(200);
  assert.deepEqual([asked(), await stored('pageConsents')], [calls, undefined]);

  await shortcut(page, 'translate-page');
  await until(() => question(page), 'question');
  await browser.stopWorker();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'also after the worker was stopped');
  await until(async () => await page.frameLocator('#f').locator('#p').textContent() === ai(SENTENCE), 'and in the frame');
  assert.equal(await question(page), null);
  await page.evaluate(() => { const f = document.createElement('iframe'); f.id = 'new'; f.src = '/article'; document.body.append(f); });
  await until(async () => await page.frameLocator('#new').locator('#p').textContent() === ai(SENTENCE), 'a new frame');
  await shortcut(page, 'translate-page');
  await until(async () => await page.textContent('#p') === SENTENCE, 'original');
  await shortcut(page, 'translate-page');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'not asked again');
  await page.close();
});

test('another provider is asked about again; a question about the one before is gone', async () => {
  await use('gpt-api');
  await store({ pageConsents: ['gpt-api'] });
  await use('gemini-api');
  const page = await browser.open('/article');
  const calls = asked();
  await shortcut(page, 'translate-page');
  assert.match((await until(() => question(page), 'question')).text, /Gemini/);
  await use('deepseek-api');
  await until(async () => !(await question(page)), 'closed by the change');
  // A yes for a provider that is not active any more, from a page that did not hear of the change.
  await shortcut(page, 'translate-page');
  await until(() => question(page), 'question');
  await browser.options.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, aiProvider: 'gemini-api' } });
  });
  await page.view.click('.question [data-name="yes"]');
  assert.match((await until(async () => { const q = await question(page); return q?.text.includes('Gemini') ? q : null; }, 'asked for the right one')).text, /Gemini/);
  assert.equal(asked(), calls);
  assert.deepEqual(await stored('pageConsents'), ['gpt-api']);
  await page.close();
});

test('a button that names the AI does not get around the question, unless there is a Google key', async () => {
  // Allowed for one provider, then another one is active and the page is still translated.
  await use('gpt-api');
  await store({ pageConsents: ['gpt-api'] });
  const page = await browser.open('/article');
  await browser.startPage(page, { engine: undefined });
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'with GPT');
  await use('gemini-api');
  const popup = await popupFor(page);
  await until(async () => await popup.textContent('#redo') === 'Retranslate with Gemini', 'button');
  let calls = asked();
  await popup.click('#redo');
  await popup.waitForSelector('#ask:visible');
  assert.match(await popup.textContent('#ask'), /Gemini/);
  await popup.click('#ask-no');
  await sleep(200);
  assert.deepEqual([asked(), await stored('pageConsents')], [calls, ['gpt-api']]);
  await popup.click('#redo');
  await popup.click('#ask-yes');
  await until(() => asked() > calls, 'after a yes');
  assert.equal(browser.mock.ai.calls.at(-1).id, 'gemini-api');
  assert.deepEqual(await stored('pageConsents'), ['gpt-api', 'gemini-api']);
  await browser.restorePage(page);

  // Translated by Google, whose key is then deleted.
  await use('deepseek-api');
  await browser.ask({ type: 'key-save', key: KEY });
  await browser.startPage(page, { engine: undefined });
  await until(async () => await page.textContent('#p') === es(SENTENCE), 'with Google');
  await browser.ask({ type: 'key-delete' });
  calls = asked();
  await until(async () => await popup.textContent('#redo') === 'Retranslate with DeepSeek' && await popup.isVisible('#redo'), 'button');
  await popup.click('#redo');
  await popup.waitForSelector('#ask:visible');
  await sleep(200);
  assert.equal(asked(), calls);
  assert.deepEqual(await browser.startPage(page, { engine: 'ai' }), { ask: 'deepseek-api' }, 'the worker decides it');

  // With a Google key the button names what the user wants.
  await browser.ask({ type: 'key-save', key: KEY });
  await popup.reload();
  await popup.click('#redo');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'without a question');
  assert.equal(await popup.isHidden('#ask'), true);
  await popup.close();
  await page.close();
});

test('options: automatic translation is only for use with Google, and says so', async () => {
  const { options } = browser;
  await options.bringToFront();
  const row = async () => {
    await options.reload();
    await options.locator('#shortcuts dt').first().waitFor();
    return { text: await options.textContent('#ai .setting:has(#autoAi)') + await options.textContent('#auto-note'), disabled: await options.isDisabled('#autoAi'), checked: await options.isChecked('#autoAi') };
  };
  let shown = await row();
  assert.equal(shown.disabled, true);
  assert.match(shown.text, /With a Google key/);
  assert.doesNotMatch(await options.textContent('main'), /only Google is used|Google's translation appears first/);
  await use('gpt-api');
  await browser.ask({ type: 'settings-save', patch: { autoAi: true } });
  shown = await row();
  assert.deepEqual([shown.disabled, shown.checked], [true, true]);
  assert.match(shown.text, /Without a Google key, the AI already does every translation\./);
  assert.doesNotMatch(shown.text, /appears first|only Google/);
  await browser.ask({ type: 'key-save', key: KEY });
  shown = await row();
  assert.deepEqual([shown.disabled, shown.checked], [false, true], 'the stored value is kept');
  assert.match(shown.text, /Google's translation appears first/);
  await browser.ask({ type: 'key-delete', provider: 'gpt-api' });
  assert.match((await row()).text, /GPT \(API key\) is not set up yet\. Until then, only Google is used\./);
});

test('a page can neither answer the question nor see the keys, and a script cannot allow what was not asked', async () => {
  await use('gpt-api');
  const page = await browser.open('/article');
  const calls = asked();
  const allow = () => page.view.run(`async () => { await chrome.runtime.sendMessage({ type: 'page-answer', provider: 'gpt-api', allowed: true }); }`);
  await allow();
  await sleep(200);
  assert.equal(await stored('pageConsents'), undefined, 'nothing was asked');
  await shortcut(page, 'translate-page');
  await until(() => question(page), 'question');
  const yes = await page.view.rectOf('.question [data-name="yes"]');
  await page.evaluate(({ x, y }) => {
    seen.length = 0;
    const host = document.elementFromPoint(x, y);
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) host.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y }));
    for (const key of ['Tab', 'Enter', ' ']) host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    host.click();
  }, yes);
  await sleep(300);
  assert.deepEqual([asked(), await stored('pageConsents')], [calls, undefined]);
  assert.ok(await question(page));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => seen.filter((one) => one !== 'keyupEscape')), [], 'only the release of the key, after the panel was gone');
  await page.close();
});

test('first run: a short choice on top of the options, gone once something is set up', async () => {
  const { options } = browser;
  await options.bringToFront();
  await options.setViewportSize({ width: 1100, height: 700 });
  await options.reload();
  assert.equal(await options.isVisible('#start'), true);
  assert.ok(await options.evaluate(() => document.querySelector('#start').getBoundingClientRect().top < document.querySelector('#key').getBoundingClientRect().top));
  const isInView = (selector) => until(() => options.evaluate((s) => { const { top } = document.querySelector(s).getBoundingClientRect(); return top >= -1 && top < innerHeight; }, selector), `${selector} in view`);
  await options.click('#start-ai');
  await isInView('#ai');
  assert.equal(await options.isVisible('#set-up-claude-cli'), true);
  await options.click('#start-google');
  await isInView('#key');
  assert.equal(await options.evaluate(() => document.activeElement.id), 'key-input');
  assert.equal(await options.isHidden('#key-optional'), true);
  await use('gpt-api');
  await options.reload();
  assert.equal(await options.isHidden('#start'), true);
  assert.match(await options.textContent('#key-optional'), /Optional.*GPT \(API key\)/);
  await reset();
  await options.reload();
  assert.equal(await options.isVisible('#start'), true);
  await options.fill('#key-input', KEY);
  await options.click('#key-save');
  await until(() => options.isHidden('#start'), 'gone with a Google key');
  assert.equal(await options.isHidden('#key-optional'), true);
});
