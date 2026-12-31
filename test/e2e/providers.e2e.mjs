// The AI providers in the real browser: options, bubble, page and popup, with mocks of all services and stand-ins for both CLIs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AI_KEYS } from '../ai-mocks.mjs';
import { ai, es, launch, selectText, sleep, until } from './harness.mjs';

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const SENTENCE = 'The bridge was closed.';
const pages = { '/article': `<title>Bridges</title><body style="margin:60px;font:19px/1.7 Georgia,serif"><p id="p">${SENTENCE}</p><p id="rich">Read <a href="#x">the story</a> about it.</p></body>` };
const NAMES = { 'claude-api': 'Claude', 'gpt-api': 'GPT', 'gemini-api': 'Gemini', 'deepseek-api': 'DeepSeek' };
const IDS = Object.keys(NAMES);

let browser;
let profileDir;
before(async () => {
  browser = await launch({
    pages,
    prepareProfile: (profile) => {
      profileDir = profile;
      const program = (name, ...args) => {
        const file = join(profile, '..', name);
        writeFileSync(file, `#!/bin/sh\nexec ${[process.execPath, ...args].map((arg) => `'${arg}'`).join(' ')} "$@"\n`);
        chmodSync(file, 0o755);
        return file;
      };
      const claude = program('claude', path('../host-fake-claude.mjs'), join(profile, '..', 'claude.log'));
      const codex = program('codex', path('../host-fake-codex.mjs'), 'good', join(profile, '..', 'codex.log'));
      execFileSync(process.execPath, [path('../../host/install.mjs'), '--user-data-dir', profile, '--claude', claude, '--codex', codex]);
    },
  });
  browser.mock.burst.calls = 1000;
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});
beforeEach(() => {
  Object.assign(browser.mock.ai, { mode: 'ok', delay: 2 });
});

const setUp = (id) => browser.options.locator(`#set-up-${id}`);
const row = (id) => browser.options.locator(`.provider[data-id="${id}"]`);
const active = async () => (await browser.ask({ type: 'state' })).settings.aiProvider;
const state = (page, check, message, ms) => until(async () => { const b = await page.view.bubble(); return b && check(b) ? b : null; }, message, ms);
async function use(id) {
  if (AI_KEYS[id]) await browser.ask({ type: 'key-save', key: AI_KEYS[id], provider: id });
  await browser.ask({ type: 'settings-save', patch: { aiProvider: id } });
}
async function start() {
  const page = await browser.open('/article');
  await selectText(page, '#p');
  await browser.command('translate-selection', page);
  await state(page, (b) => b.text === es(SENTENCE) && !b.busy, 'Google');
  return page;
}

test('options: one row is open, a provider without a key cannot be switched on, then save, test and switch', async () => {
  const { options, mock } = browser;
  await options.bringToFront();
  await options.reload();
  assert.deepEqual(await options.locator('.opener strong').allTextContents(), ['Claude (CLI)', 'Claude (API key)', 'GPT (Codex CLI)', 'GPT (API key)', 'Gemini (API key)', 'DeepSeek (API key)']);
  const open = () => options.locator('.set-up:visible').evaluateAll((all) => all.map(({ id }) => id));
  assert.deepEqual(await open(), ['set-up-claude-cli'], 'the active one');
  assert.equal(await row('gpt-api').locator('input[type=radio]').isDisabled(), true);
  await row('gpt-api').locator('.opener').click();
  assert.deepEqual(await open(), ['set-up-gpt-api']);

  const input = setUp('gpt-api').locator('input').first();
  await input.fill(AI_KEYS['claude-api']);
  await setUp('gpt-api').locator('button[type=submit]').click();
  await until(async () => /belongs to another service/.test(await setUp('gpt-api').textContent()), 'a key of someone else is refused');
  await input.fill(AI_KEYS['gpt-api']);
  assert.equal(await input.getAttribute('type'), 'password');
  await setUp('gpt-api').locator('button[type=submit]').click();
  await until(async () => /Saved key ending in …2222/.test(await setUp('gpt-api').locator('.current').textContent()), 'saved');
  assert.equal(await input.inputValue(), '');
  assert.equal(await active(), 'claude-cli', 'saving a key does not switch');
  assert.ok(!(await options.content()).includes(AI_KEYS['gpt-api']));

  await setUp('gpt-api').locator('.test').click();
  await setUp('gpt-api').locator('.result.good').waitFor();
  assert.deepEqual([mock.ai.calls.at(-1).id, mock.ai.calls.at(-1).headers.authorization], ['gpt-api', `Bearer ${AI_KEYS['gpt-api']}`]);
  mock.ai.mode = 'badKey';
  await setUp('gpt-api').locator('.test').click();
  await until(async () => /GPT rejected the API key/.test(await setUp('gpt-api').textContent()), 'a wrong key');
  assert.match(await setUp('gpt-api').locator('.line .numbers').textContent(), /^500 \/ 300,000$/, 'one test counted, the refused one not');

  await row('gpt-api').locator('input[type=radio]').click();
  await until(async () => await active() === 'gpt-api', 'switched');
  assert.equal(await options.locator('input[name=aiProvider]:checked').count(), 1);
  assert.match(await options.textContent('#privacy-text'), /now GPT from OpenAI/);
  const limit = setUp('gpt-api').locator('.limit');
  await limit.fill('1234');
  await limit.press('Tab');
  await until(async () => (await browser.provider('gpt-api')).limit === 1234, 'own limit');
  assert.equal((await browser.provider('claude-api')).limit, 300_000);
  await limit.fill('300000');
  await limit.press('Tab');
  await setUp('gpt-api').locator('.danger').click();
  await until(async () => (await browser.provider('gpt-api')).keyEnd === null, 'deleted');
  assert.equal(await active(), 'gpt-api', 'it never switches by itself');
});

test('each service: one selection, its name in the bubble, its key only at its own address', async () => {
  const { mock } = browser;
  for (const id of IDS) {
    await use(id);
    mock.ai.delay = 25;
    const page = await start();
    assert.equal((await page.view.bubble()).icon, `Translate with ${NAMES[id]}`);
    const before = mock.ai.calls.length;
    await browser.command('translate-selection', page);
    const working = await state(page, (b) => b.busy, 'at work');
    assert.deepEqual([working.icon, working.ai], [`${NAMES[id]} is translating…`, true]);
    const done = await state(page, (b) => !b.busy, 'done');
    assert.deepEqual([done.text, done.icon, done.problem], [ai(SENTENCE), `Translated by ${NAMES[id]}`, null]);
    const calls = mock.ai.calls.slice(before);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, id);
    const sent = JSON.stringify(calls[0]);
    assert.ok(sent.includes(AI_KEYS[id]) && !calls[0].body.includes(AI_KEYS[id]));
    for (const other of IDS) if (other !== id) assert.ok(!sent.includes(AI_KEYS[other]), `${id} got the key of ${other}`);
    assert.ok(!sent.includes('AIzaMockKeyForEndToEndTests'), 'nor the one for Google Cloud');
    assert.equal(calls[0].headers.cookie, undefined);
    await page.close();
  }
});

test('page and paragraph with a service, and a new provider does not reuse the old answers', async () => {
  const { mock } = browser;
  await use('gemini-api');
  const page = await browser.open('/article');
  await browser.startPage(page, { engine: 'ai' });
  await until(async () => await page.textContent('#rich a') === ai('the story'), 'page');
  assert.equal(await page.textContent('#p'), ai(SENTENCE));
  await browser.restorePage(page);
  const before = mock.ai.calls.length;
  await browser.startPage(page, { engine: 'ai' });
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'again');
  assert.equal(mock.ai.calls.length, before, 'remembered in the page');
  await browser.restorePage(page);
  await use('deepseek-api');
  await browser.startPage(page, { engine: 'ai' });
  await until(() => mock.ai.calls.length > before, 'asked anew');
  assert.equal(mock.ai.calls.at(-1).id, 'deepseek-api');
  await page.close();
});

test('an open bubble does not send to a provider that was switched on meanwhile', async () => {
  const { mock } = browser;
  await use('claude-api');
  let page = await start();
  await use('gpt-api');
  await until(async () => await page.view.bubble() === null, 'the bubble that names Claude is closed');
  await page.close();

  // The message about the change is late, as in a tab that sleeps.
  await use('claude-api');
  page = await start();
  await browser.options.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, aiProvider: 'gpt-api' } });
  });
  const before = mock.ai.calls.length;
  assert.equal((await page.view.bubble()).icon, 'Translate with Claude');
  await browser.command('translate-selection', page);
  const bubble = await state(page, (b) => b.problem, 'refused');
  assert.deepEqual([bubble.problem, bubble.action], ['AI service changed', 'Translate with GPT']);
  assert.equal(mock.ai.calls.length, before, 'nothing is sent');
  await page.view.click('.problem button');
  await state(page, (b) => b.text === ai(SENTENCE) && b.icon === 'Translated by GPT', 'asked for GPT');
  assert.equal(mock.ai.calls.at(-1).id, 'gpt-api');
  await page.close();
});

test('the same for a page, a new frame and the popup', async () => {
  const { mock } = browser;
  await use('claude-api');
  const page = await browser.open('/article');
  await browser.startPage(page, { engine: 'ai' });
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'page');
  await use('gpt-api');
  await until(async () => (await page.view.status()).error?.code === 'PROVIDER_CHANGED', 'the page stops asking');
  const before = mock.ai.calls.length;
  await page.evaluate(() => { const p = document.createElement('p'); p.id = 'late'; p.textContent = 'Late words'; document.body.append(p); });
  await sleep(500);
  assert.equal(mock.ai.calls.length, before);
  await assert.rejects(browser.startPage(page, { engine: 'ai', provider: 'claude-api' }), /PROVIDER_CHANGED/);
  await assert.rejects(browser.startPage(page, { engine: 'ai', provider: undefined }), /PROVIDER_CHANGED/);
  const popup = await browser.context.newPage();
  await popup.addInitScript((tabId) => { chrome.tabs.query = async () => [{ id: tabId }]; }, page.tabId);
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.locator('#redo:enabled').waitFor();
  assert.equal(await popup.textContent('#redo'), 'Retranslate with GPT');
  await popup.click('#redo');
  await until(async () => await page.textContent('#late') === ai('Late words'), 'with GPT');
  assert.ok(mock.ai.calls.slice(before).every(({ id }) => id === 'gpt-api'));
  await popup.close();
  await page.close();
  const answer = await (async () => { const other = await browser.open('/article'); const reply = await other.view.run(`async () => JSON.stringify(await chrome.runtime.sendMessage({ type: 'segments', engine: 'ai', provider: 'claude-api', target: 'es', segments: [{ id: 1, parts: ['Hello'] }] }))`); await other.close(); return reply; })();
  assert.match(answer, /PROVIDER_CHANGED/);
});

test('failures: what is wrong, where to go, and never another provider', async () => {
  const { mock } = browser;
  await use('claude-api');
  const expected = {
    badKey: ['Invalid key for Claude', 'Settings'], noCredit: ['No credit left for Claude', 'Settings'], rate: ["Claude's rate limit reached", 'Try again'], overload: ['Claude is having problems', 'Try again'],
    cors: ['Key not allowed in a browser', 'Settings'], cut: ['No connection to Claude', 'Try again'], length: ["Could not use Claude's answer", 'Try again'], refusal: ['Claude declined to translate this', 'Try again'],
  };
  for (const [mode, [problem, action]] of Object.entries(expected)) {
    mock.ai.mode = mode;
    const page = await start();
    const before = mock.ai.calls.length;
    await browser.command('translate-selection', page);
    const bubble = await state(page, (b) => b.problem && !b.busy, mode);
    assert.deepEqual([bubble.problem, bubble.action], [problem, action], mode);
    assert.ok(mock.ai.calls.slice(before).every(({ id }) => id === 'claude-api'), mode);
    assert.ok(!JSON.stringify(bubble).includes('Mock_'));
    await page.close();
  }
  mock.ai.mode = 'ok';
  await browser.ask({ type: 'settings-save', patch: { aiLimits: { 'claude-api': 0 } } });
  const page = await start();
  const before = mock.ai.calls.length;
  await browser.command('translate-selection', page);
  assert.equal((await state(page, (b) => b.problem, 'limit')).problem, 'Monthly limit for Claude reached');
  assert.equal(mock.ai.calls.length, before, 'nothing is sent');
  await browser.ask({ type: 'settings-save', patch: { aiLimits: { 'claude-api': 300_000 } } });
  await page.close();
});

test('automatic translation works with a service, and stays off without its key', async () => {
  const { mock } = browser;
  await use('gpt-api');
  mock.ai.delay = 25;
  await browser.ask({ type: 'settings-save', patch: { autoAi: true } });
  let page = await browser.open('/article');
  await selectText(page, '#p');
  await browser.command('translate-selection', page);
  await state(page, (b) => b.text === es(SENTENCE) && b.busy && b.ai, 'Google first');
  await state(page, (b) => b.text === ai(SENTENCE) && !b.busy, 'then GPT');
  await page.close();
  await browser.ask({ type: 'key-delete', provider: 'gpt-api' });
  const before = mock.ai.calls.length;
  page = await start();
  await sleep(300);
  assert.deepEqual([mock.ai.calls.length, (await page.view.bubble()).aiFailed], [before, false]);
  await browser.command('translate-selection', page);
  await browser.ask({ type: 'settings-save', patch: { autoAi: false } });
  await page.close();
});

test('closing the bubble ends the request', async () => {
  const { mock } = browser;
  await use('gpt-api');
  mock.ai.delay = 400;
  const page = await start();
  const before = mock.ai.cancelled ?? 0;
  await browser.command('translate-selection', page);
  await state(page, (b) => b.busy, 'at work');
  await sleep(500);
  await page.keyboard.press('Escape');
  await until(() => (mock.ai.cancelled ?? 0) > before, 'the connection is closed');
  await page.close();
});

test('content scripts get no key and no setting of any provider', async () => {
  for (const id of IDS) await browser.ask({ type: 'key-save', key: AI_KEYS[id], provider: id });
  const page = await browser.open('/article');
  const answers = await page.view.run(`async (ids) => {
    const all = [];
    const tries = ids.flatMap((provider) => ['state', 'key-test', 'key-delete', 'key-save', 'host-check'].map((type) => ({ type, provider, key: 'sk-Evil_123456' }))).concat({ type: 'config' }, { type: 'language-chosen', code: 'fr' });
    for (const message of tries) all.push(await Promise.race([chrome.runtime.sendMessage(message).then((r) => r ?? null, () => 'refused'), new Promise((r) => setTimeout(r, 100, 'no answer'))]));
    all.push(await chrome.storage.local.get(null).catch(() => 'refused'));
    return JSON.stringify(all);
  }`, IDS);
  assert.ok(answers.endsWith('"refused"]'));
  for (const id of IDS) {
    assert.ok(!answers.includes(AI_KEYS[id]) && !answers.includes('keyEnd'), id);
    assert.equal((await browser.provider(id)).keyEnd, AI_KEYS[id].slice(-4), 'still there');
  }
  await page.close();
});

test('popup: name, state and use of the active provider', async () => {
  await use('deepseek-api');
  const page = await browser.open('/article');
  const popup = await browser.context.newPage();
  await popup.addInitScript((tabId) => { chrome.tabs.query = async () => [{ id: tabId }]; }, page.tabId);
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.locator('#redo:enabled').waitFor();
  assert.deepEqual([await popup.textContent('#ai-name'), await popup.textContent('#ai'), await popup.textContent('#redo')], ['DeepSeek (API key)', 'Ready', 'Translate with DeepSeek']);
  assert.match(await popup.textContent('#ai-chars'), /^[\d,]+ \/ 300,000$/);
  await popup.click('#redo');
  await until(async () => await page.textContent('#p') === ai(SENTENCE), 'page with DeepSeek');
  await popup.close();
  await page.close();
});

test('the menu is named after the provider', async () => {
  const worker = await browser.worker();
  await worker.evaluate(() => { self.titles = []; const { create } = chrome.contextMenus; chrome.contextMenus.create = (item, done) => { self.titles.push(item.title); return create.call(chrome.contextMenus, item, done); }; });
  await use('gemini-api');
  assert.deepEqual(await worker.evaluate(() => self.titles), ['Translate selection', 'Translate selection with Gemini', 'Translate page / Show original', 'Retranslate paragraph with Gemini']);
});

test('GPT through the Codex CLI: login missing, then checked, switched on and used; nothing goes to a paid key', async () => {
  const { options, mock } = browser;
  await browser.ask({ type: 'key-save', key: AI_KEYS['gpt-api'], provider: 'gpt-api' });
  await options.bringToFront();
  await options.reload();
  await row('gpt-cli').locator('.opener').click();
  assert.match(await setUp('gpt-cli').locator('code').nth(1).textContent(), / codex-login$/);
  await setUp('gpt-cli').locator('.check').click();
  await until(async () => /not logged in with ChatGPT/.test(await setUp('gpt-cli').textContent()), 'no login', 30_000);
  assert.equal(await row('gpt-cli').locator('input[type=radio]').isDisabled(), true);
  execFileSync(process.execPath, [path('../../host/codex-login.mjs'), '--user-data-dir', profileDir, '--codex', join(profileDir, '..', 'codex')]);
  await setUp('gpt-cli').locator('.check').click();
  await setUp('gpt-cli').locator('.result.good').waitFor();
  await row('gpt-cli').locator('input[type=radio]').click();
  await until(async () => await active() === 'gpt-cli', 'switched');
  const before = mock.ai.calls.length;
  const page = await start();
  await browser.command('translate-selection', page);
  const done = await state(page, (b) => b.text === 'Buenos días' && !b.busy, 'Codex', 20_000);
  assert.equal(done.icon, 'Translated by GPT');
  assert.equal(mock.ai.calls.length, before);
  await page.close();
});

test('an older connection cannot be asked for GPT: update message, no answer of Claude under its name', async () => {
  await browser.options.evaluate(async () => { // a choice made before, now with an older connection
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, aiProvider: 'gpt-cli' } });
  });
  await browser.stopWorker(); // drops the open connection
  await browser.ask({ type: 'state' });
  const fresh = browser.context.serviceWorkers().at(-1);
  await fresh.evaluate(() => {
    self.sent = [];
    chrome.runtime.connectNative = () => {
      let onMessage;
      return { onMessage: { addListener: (f) => { onMessage = f; } }, onDisconnect: { addListener() {} }, disconnect() {}, postMessage: (m) => { self.sent.push(m.type); setTimeout(() => onMessage(m.type === 'ping' ? { id: m.id, type: 'pong', version: '0.2.0', claude: true } : { id: m.id, type: 'done', text: 'by Claude', target: 'es', detected: 'en' })); } };
    };
  });
  const page = await start();
  await browser.command('translate-selection', page);
  const bubble = await state(page, (b) => b.problem, 'problem');
  assert.deepEqual([bubble.problem, bubble.action], ['Update the connection to GPT', 'Set up']);
  assert.ok(!(await fresh.evaluate(() => self.sent)).includes('text'));
  await page.close();
});
