// "Translate with Claude automatically": a mock Google and a stand-in for the Claude CLI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { es, launch, selectText, sleep, until } from './harness.mjs';

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const MODES = ['ok', 'late', 'forced', 'hang', 'server', 'rate', 'partial-then-hang'];
const line = (mode) => `Some words FAKE:${mode}`;
const pages = { '/auto': `<body style="margin:60px;font:19px/1.7 Georgia,serif">${MODES.map((mode) => `<p id="${mode}">${line(mode)}</p>`).join('')}</body>` };

let browser;
let log;
before(async () => {
  browser = await launch({
    pages,
    prepareProfile: (profile) => {
      log = join(profile, '..', 'claude.log');
      const fake = join(profile, '..', 'claude');
      writeFileSync(fake, `#!/bin/sh\nexec '${process.execPath}' '${path('../host-fake-claude.mjs')}' '${log}' "$@"\n`);
      chmodSync(fake, 0o755);
      execFileSync(process.execPath, [path('../../host/install.mjs'), '--user-data-dir', profile, '--claude', fake]);
    },
  });
  browser.mock.burst.calls = 1000;
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});
beforeEach(async () => {
  Object.assign(browser.mock, { fail: null, delay: 60 });
  await browser.ask({ type: 'settings-save', patch: { autoClaude: true, monthlyLimit: 450_000 } });
  await browser.options.evaluate(() => chrome.storage.local.set({ hostState: 'OK' }));
});

const events = (name) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((text) => JSON.parse(text)).filter(({ event }) => event === name) : []);
const asked = () => events('request').length;
const state = (page, check, message, ms) => until(async () => { const b = await page.view.bubble(); return b && check(b) ? b : null; }, message, ms);
const shortcut = (page) => browser.command('translate-selection', page);
async function start(mode) {
  const page = await browser.open('/auto');
  await selectText(page, `#${mode}`);
  const before = { claude: asked(), google: browser.mock.calls.length };
  await shortcut(page);
  return { page, before };
}

test('off by default: Claude waits for the user', async () => {
  await browser.options.evaluate(() => chrome.storage.local.set({ settings: { primary: 'es', secondary: 'en' } }));
  await browser.ask({ type: 'settings-save', patch: {} });
  const { page, before } = await start('ok');
  await state(page, (b) => b.text === es(line('ok')) && !b.busy && !b.claude, 'Google');
  await sleep(500);
  assert.equal(asked(), before.claude);
  await page.close();
});

test('Google first, readable until the answer of Claude is complete', async () => {
  const page = await browser.open('/auto');
  await selectText(page, '#late');
  await until(() => page.view.hasIcon(), 'icon');
  await page.view.click('.start');
  const first = await state(page, (b) => b.text, 'Google');
  assert.deepEqual([first.text, first.busy, first.claude, first.icon], [es(line('late')), true, true, 'Claude is translating…']);
  const seen = new Set();
  await until(async () => { const b = await page.view.bubble(); seen.add(b.text); return !b.busy; }, 'Claude');
  assert.deepEqual([...seen], [es(line('late')), 'Half done'], 'no half sentence');
  const last = await page.view.bubble();
  assert.deepEqual([last.claude, last.icon, last.aiFailed], [true, 'Translated by Claude', false]);
  await page.close();
});

test('Claude first: its text stays when Google answers, and Google\'s is there on request', async () => {
  browser.mock.delay = 1500;
  const { page, before } = await start('ok');
  await state(page, (b) => b.text === 'Buenos días' && !b.busy && b.claude, 'Claude');
  await sleep(1800);
  assert.equal((await page.view.bubble()).text, 'Buenos días');
  await page.view.click('.more');
  await page.view.click('[data-name="engine"]');
  await state(page, (b) => b.text === es(line('ok')) && !b.claude, 'Google\'s version');
  assert.equal(browser.mock.calls.length, before.google + 1, 'without asking Google again');
  await page.close();
});

test('Claude fails: Google\'s text stays, with a sign, the reason and another try', async () => {
  const { page, before } = await start('server');
  const failed = await state(page, (b) => b.aiFailed, 'sign');
  assert.deepEqual([failed.text, failed.problem, failed.busy, failed.claude], [es(line('server')), null, false, false]);
  assert.match(failed.icon, /Claude ran into an error/);
  await page.view.click('.more');
  assert.match((await state(page, (b) => b.panel, 'popover')).panelText, /The Claude CLI ran into an error.*Try Claude again/s);
  const once = asked();
  await page.view.click('.bubble .slot');
  await state(page, (b) => b.busy && b.text === es(line('server')) && !b.aiFailed, 'at work again');
  await state(page, (b) => b.aiFailed && b.text === es(line('server')), 'failed again');
  assert.equal(asked(), once + 1);
  assert.ok(once > before.claude);
  assert.equal(browser.mock.calls.length, before.google + 1);
  await page.close();
});

test('Claude fails before Google answers: no error in between', async () => {
  browser.mock.delay = 1500;
  const { page } = await start('rate');
  const problems = new Set();
  const last = await until(async () => { const b = await page.view.bubble(); problems.add(b?.problem ?? null); return b?.text ? b : null; }, 'Google');
  assert.deepEqual([...problems], [null]);
  assert.deepEqual([last.text, last.aiFailed, last.busy], [es(line('rate')), true, false]);
  await page.close();
});

test('Google fails: Claude\'s text is shown, also with no key, the limit reached or a rate limit', async () => {
  const google = () => browser.mock.calls.length;
  for (const [name, prepare, undo] of [
    ['no key', () => browser.ask({ type: 'key-delete' }), () => browser.ask({ type: 'key-save', key: 'AIzaMockKeyForEndToEndTests1234' })],
    ['limit', () => browser.ask({ type: 'settings-save', patch: { monthlyLimit: 0 } }), () => {}],
  ]) {
    await prepare();
    const { page, before } = await start('ok');
    const done = await state(page, (b) => !b.busy, name);
    assert.deepEqual([done.text, done.problem, done.claude], ['Buenos días', null, true], name);
    assert.equal(google(), before.google, `${name}: nothing goes to Google`);
    await page.close();
    await undo();
  }
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 450_000 } });
  browser.mock.fail = [403, { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }] } }];
  const { page } = await start('late');
  await state(page, (b) => b.text === 'Half done' && !b.busy && b.claude, 'rate limit');
  const calls = google();
  browser.mock.fail = null;
  await sleep(3000);
  assert.equal(google(), calls, 'Google is not asked again once Claude answered');
  assert.equal((await page.view.bubble()).text, 'Half done');
  await page.close();
  await browser.options.evaluate(() => chrome.storage.session.clear()); // the pause after the rate limit
});

test('both fail: one error, the more useful one, and trying again starts both', async () => {
  browser.mock.fail = [400, { error: { code: 400, message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } }];
  const first = await start('server');
  await state(first.page, (b) => b.problem === 'Invalid Google key' && !b.busy, 'Google\'s error');
  await first.page.view.click('.more');
  assert.match((await state(first.page, (b) => b.panel, 'popover')).panelText, /Google rejected this key.*The Claude CLI ran into an error/s);
  await first.page.close();

  browser.mock.fail = null;
  await browser.ask({ type: 'key-delete' });
  const { page, before } = await start('server');
  const error = await state(page, (b) => b.problem && !b.busy, 'Claude\'s error');
  assert.deepEqual([error.problem, error.action], ['Claude ran into an error', 'Try again']);
  await browser.ask({ type: 'key-save', key: 'AIzaMockKeyForEndToEndTests1234' });
  await page.view.click('.problem button');
  await state(page, (b) => b.text === es(line('server')) && b.aiFailed, 'Google works now');
  assert.equal(browser.mock.calls.length, before.google + 1);
  await page.close();
});

test('"Show Google translation" while Claude works stops Claude and stands, also after a language change', async () => {
  const { page, before } = await start('hang');
  await state(page, (b) => b.busy && b.text === es(line('hang')), 'Google, Claude at work');
  await until(() => asked() === before.claude + 1, 'Claude was asked');
  const stopped = events('sigterm').length;
  await page.view.click('.more');
  assert.match((await state(page, (b) => b.panel, 'popover')).panelText, /Show Google translation/);
  await page.view.click('[data-name="engine"]');
  await state(page, (b) => !b.busy && !b.claude && !b.aiFailed && b.text === es(line('hang')), 'Google stands');
  await until(() => events('sigterm').length > stopped, 'the request to Claude is cancelled');
  await page.view.choose('target', 'fr');
  await until(() => browser.mock.calls.at(-1).target === 'fr', 'Google again');
  await sleep(500);
  assert.equal(asked(), before.claude + 1, 'but not Claude');
  await page.close();
});

test('changing the language starts both again', async () => {
  const { page, before } = await start('forced');
  await state(page, (b) => b.text === 'C(en>es)' && !b.busy, 'Claude');
  await page.view.click('.more');
  await page.view.choose('target', 'fr');
  await state(page, (b) => b.text === 'C(en>fr)' && !b.busy, 'Claude in French');
  await until(() => browser.mock.calls.at(-1).target === 'fr', 'Google in French');
  assert.deepEqual([asked() - before.claude, browser.mock.calls.length - before.google], [2, 2]);
  await page.close();
});

test('the shortcut again does nothing extra while Claude works; closing cancels both', async () => {
  browser.mock.delay = 1200;
  const { page, before } = await start('partial-then-hang');
  await shortcut(page);
  await shortcut(page);
  await until(() => asked() === before.claude + 1, 'Claude was asked');
  await sleep(300);
  assert.equal((await page.view.bubble()).text, null, 'nothing half done is shown while Google is on its way');
  assert.deepEqual([asked(), browser.mock.calls.length], [before.claude + 1, before.google + 1]);
  const stopped = events('sigterm').length;
  await page.keyboard.press('Escape');
  await until(() => events('sigterm').length > stopped, 'Claude is cancelled');
  await sleep(1300);
  assert.equal(await page.view.bubble(), null);
  await page.close();
});

test('a connection known to be missing is not tried: Google quietly, and the reason in options', async () => {
  const { options } = browser;
  await browser.options.evaluate(() => chrome.storage.local.set({ hostState: 'HOST_MISSING' }));
  const { page, before } = await start('ok');
  const bubble = await state(page, (b) => !b.busy, 'Google');
  assert.deepEqual([bubble.text, bubble.aiFailed, bubble.claude, bubble.icon], [es(line('ok')), false, false, 'Translate with Claude']);
  await sleep(300);
  assert.equal(asked(), before.claude);
  assert.equal(await options.evaluate(async () => (await chrome.storage.local.get('hostState')).hostState), 'HOST_MISSING');
  await page.close();

  await options.bringToFront();
  await options.reload();
  assert.equal(await options.isChecked('#autoClaude'), true);
  assert.match(await options.textContent('#auto-note'), /Connect Claude first/);
  await options.click('#host-check');
  await until(async () => await options.textContent('#auto-note') === '', 'the note goes away once connected');
});

test('"Try again" really asks Claude, also when its connection was missing before', async () => {
  await browser.options.evaluate(() => chrome.storage.local.set({ hostState: 'HOST_MISSING' }));
  browser.mock.fail = [500, {}];
  const { page, before } = await start('ok');
  const failed = await state(page, (b) => b.problem && !b.busy, 'Google\'s error', 20_000);
  assert.deepEqual([failed.problem, failed.action, asked()], ['Google is having problems', 'Try again', before.claude]);
  await page.view.click('.problem button');
  await state(page, (b) => b.text === 'Buenos días' && b.claude && !b.busy, 'Claude');
  await page.close();
});

test('option off: the popover explains only the error that is shown', async () => {
  await browser.ask({ type: 'settings-save', patch: { autoClaude: false } });
  await browser.ask({ type: 'key-delete' });
  const { page } = await start('server');
  await state(page, (b) => b.problem === 'No Google key yet', 'no key');
  await shortcut(page);
  await state(page, (b) => b.problem === 'Claude ran into an error' && !b.busy, 'Claude\'s error');
  await page.view.click('.more');
  const { panelText } = await state(page, (b) => b.panel, 'popover');
  await browser.ask({ type: 'key-save', key: 'AIzaMockKeyForEndToEndTests1234' });
  assert.match(panelText, /The Claude CLI ran into an error/);
  assert.doesNotMatch(panelText, /Google API key/);
  await page.close();
});

test('a rate limit of Google after Claude answered causes no further request until the user asks', async () => {
  Object.assign(browser.mock, { delay: 1500, fail: [403, { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }] } }] });
  const { page, before } = await start('ok');
  await state(page, (b) => b.text === 'Buenos días' && !b.busy, 'Claude');
  await sleep(1600); // Google's refusal
  Object.assign(browser.mock, { delay: 60, fail: null });
  await browser.options.evaluate(() => chrome.storage.session.clear()); // so that only the bubble could wait
  await sleep(16_000);
  assert.equal(browser.mock.calls.length, before.google + 1);
  assert.equal((await page.view.bubble()).text, 'Buenos días');
  await page.view.click('.more');
  await page.view.click('[data-name="engine"]');
  await state(page, (b) => b.text === es(line('ok')) && !b.claude, 'Google on demand', 20_000);
  await page.close();
});

test('"Show Google translation" while Google is still at work shows that, not Claude\'s text', async () => {
  browser.mock.delay = 2500;
  const { page, before } = await start('ok');
  await state(page, (b) => b.text === 'Buenos días' && !b.busy, 'Claude');
  await page.view.click('.more');
  await page.view.click('[data-name="engine"]');
  const waiting = await page.view.bubble();
  assert.deepEqual([waiting.text, waiting.quiet, waiting.busy, waiting.claude], [null, 'Translating…', true, false]);
  await state(page, (b) => b.text === es(line('ok')) && !b.busy, 'Google');
  assert.equal(browser.mock.calls.length, before.google + 1);
  await page.close();
});

test('options: the toggle saves, and turning it on checks the connection', async () => {
  const { options } = browser;
  await browser.ask({ type: 'settings-save', patch: { autoClaude: false } });
  await options.evaluate(() => chrome.storage.local.remove('hostState'));
  await options.bringToFront();
  await options.reload();
  await options.locator('#autoClaude').click();
  await until(async () => (await browser.ask({ type: 'state' })).hostState === 'OK', 'checked');
  assert.equal((await browser.ask({ type: 'state' })).settings.autoClaude, true);
  await until(async () => await options.textContent('#auto-note') === '', 'no note');
});

test('a page is still translated by Google alone', async () => {
  const page = await browser.open('/auto');
  const before = asked();
  await browser.startPage(page);
  await until(async () => await page.textContent('#ok') === es(line('ok')), 'page');
  await sleep(300);
  assert.equal(asked(), before);
  await page.close();
});
