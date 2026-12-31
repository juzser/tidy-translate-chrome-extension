import assert from 'node:assert/strict';
import test from 'node:test';
import { LANGUAGES } from '../host/languages.mjs';
import { LIMITS } from '../host/protocol.mjs';
import { TranslateError, toErrorReply } from '../extension/shared/errors.js';
import { LANGUAGE_CODES, normalizeLanguage } from '../extension/shared/languages.js';
import { Budget, Cooldown, Limiter, Pacer } from '../extension/worker/flow.js';
import { googleTranslate } from '../extension/worker/google.js';
import { NativeClient, needsSetup } from '../extension/worker/native.js';
import { Settings, Usage, billingMonth, cleanSettings, defaultSettings } from '../extension/worker/store.js';
import { AI_LIMITS, Translator, cleanSegmentsRequest, cleanTextRequest, pack } from '../extension/worker/translator.js';
import { FakeStorage } from './ext-fakes.mjs';

test('languages and limits agree with the host', () => {
  assert.deepEqual([...LANGUAGE_CODES].sort(), Object.keys(LANGUAGES).sort());
  assert.ok(AI_LIMITS.chars <= LIMITS.batchChars && AI_LIMITS.segments <= LIMITS.segments && AI_LIMITS.parts <= LIMITS.parts);
  assert.ok(AI_LIMITS.textChars <= LIMITS.textChars && AI_LIMITS.contextChars <= LIMITS.contextChars);
});

test('language codes are normalised', () => {
  const cases = { iw: 'he', tl: 'fil', zh: 'zh-CN', 'zh-Hant': 'zh-TW', 'pt-BR': 'pt', 'ja-Latn': 'ja', la: 'la', und: null, '<b>': null };
  for (const [code, expected] of Object.entries(cases)) assert.equal(normalizeLanguage(code), expected, code);
});

test('settings ignore bad values and never have the same language twice', () => {
  const defaults = defaultSettings('de');
  const pair = (raw, fallback = defaults) => { const { primary, secondary } = cleanSettings(raw, fallback); return [primary, secondary]; };
  assert.deepEqual(cleanSettings({ primary: 'xx', theme: 1, evil: true }, defaults), defaults);
  assert.deepEqual(pair({ primary: 'en' }), ['en', 'de'], 'swapped');
  assert.deepEqual(pair({ secondary: 'de' }), ['en', 'de'], 'swapped');
  for (const code of ['fr', 'en', 'es']) assert.notEqual(...pair({ primary: code, secondary: code }));
});

test('on first use the primary language is the one of the browser, and the secondary English or Spanish', () => {
  const cases = { 'de-AT': ['de', 'en'], 'zh-TW': ['zh-TW', 'en'], iw: ['he', 'en'], es: ['es', 'en'], 'en-US': ['en', 'es'], eu: ['en', 'es'], '': ['en', 'es'] };
  for (const [language, expected] of Object.entries({ ...cases })) {
    const { primary, secondary } = defaultSettings(language);
    assert.deepEqual([primary, secondary], expected, language);
  }
});

test('stored settings are kept whatever the browser language is; unknown ones are ignored', async () => {
  const storage = new FakeStorage();
  storage.data = { settings: { primary: 'fr', secondary: 'ja', oldSetting: 'fr', theme: 'dark', showIcon: false, monthlyLimit: 5 }, googleKey: 'AIzaKept_123' };
  const settings = new Settings(storage, undefined, 'de');
  const expected = { primary: 'fr', secondary: 'ja', theme: 'dark', showIcon: false, checkUpdates: true, aiProvider: 'claude-cli', autoAi: false, monthlyLimit: 5, aiLimits: {} };
  assert.deepEqual(await settings.get(), expected);
  await settings.update({ theme: 'light' });
  assert.deepEqual(storage.data.settings, { ...expected, theme: 'light' });
  assert.equal(await settings.getKey(), 'AIzaKept_123');
});

test('the AI translates automatically only when the user turned that on', async () => {
  const settings = new Settings(new FakeStorage(), undefined, 'es');
  assert.equal((await settings.get()).autoAi, false);
  for (const value of ['yes', 1, null]) assert.equal((await settings.update({ autoAi: value })).autoAi, false);
  assert.equal((await settings.update({ autoAi: true })).autoAi, true);
});

test('only a connection that is known to be missing stops automatic requests', () => {
  for (const state of ['HOST_MISSING', 'HOST_FORBIDDEN', 'CLAUDE_NOT_FOUND', 'CODEX_NOT_FOUND']) assert.equal(needsSetup(state), true, state);
  for (const state of [undefined, 'OK', 'HOST_OUTDATED', 'HOST_STOPPED', 'CLAUDE_NOT_LOGGED_IN', 'CODEX_NOT_LOGGED_IN', 'CODEX_UNSAFE']) assert.equal(needsSetup(state), false, state);
});

test('settings saved at the same time do not overwrite each other', async () => {
  const settings = new Settings(new FakeStorage());
  await Promise.all([settings.update({ primary: 'fr' }), settings.update({ showIcon: false }), settings.update({ theme: 'dark' })]);
  const { primary, showIcon, theme } = await settings.get();
  assert.deepEqual([primary, showIcon, theme], ['fr', false, 'dark']);
});

test('a key with other characters is refused without repeating it', async () => {
  const settings = new Settings(new FakeStorage());
  await assert.rejects(settings.setKey('bad key\n with spaces'), (error) => error.code === 'KEY_FORMAT' && !error.message.includes('bad'));
  await settings.setKey('  AIzaGoodKey_123-x ');
  assert.equal(await settings.getKey(), 'AIzaGoodKey_123-x');
});

test('without protected storage the key is neither saved, read nor used', async () => {
  const storage = new FakeStorage();
  storage.data.googleKey = 'AIzaOldKey_123';
  const settings = new Settings(storage, Promise.reject(new Error('no access level')), 'es');
  await assert.rejects(settings.setKey('AIzaNewKey_123'), { code: 'STORAGE_UNSAFE' });
  await assert.rejects(settings.getKey(), { code: 'STORAGE_UNSAFE' });
  assert.equal(storage.data.googleKey, 'AIzaOldKey_123');
  assert.equal((await settings.get()).primary, 'es', 'other settings still work');
  await settings.deleteKey();
  assert.ok(!('googleKey' in storage.data));
});

test('usage: concurrent reservations never pass the limit, and are stored', async () => {
  const storage = new FakeStorage();
  const usage = new Usage(storage);
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => usage.reserve(10, 105)));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 10);
  assert.ok(results.every(({ status, reason }) => status === 'fulfilled' || reason.code === 'LIMIT_REACHED'));
  assert.equal((await new Usage(storage).get()).chars, 100);
});

test('usage starts again each month, in Pacific time', async () => {
  let now = Date.UTC(2027, 0, 1, 7, 59);
  assert.equal(billingMonth(now), '2026-12');
  const usage = new Usage(new FakeStorage(), () => now);
  const old = await usage.reserve(50, 100);
  now += 120_000;
  assert.deepEqual(await usage.get(), { month: '2027-01', chars: 0 });
  await usage.reserve(5, 100);
  await usage.refund(old);
  assert.equal((await usage.get()).chars, 5);
});

test('limiter: at most N at once, urgent work first', async () => {
  const limiter = new Limiter(2);
  const order = [];
  let running = 0;
  let most = 0;
  const task = (name) => async () => {
    most = Math.max(most, ++running);
    order.push(name);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    if (name === 'b') throw new Error('x');
  };
  await Promise.allSettled(['a', 'b', 'c', 'd'].map((name) => limiter.run(task(name))).concat(limiter.run(task('card'), { urgent: true })));
  assert.equal(most, 2);
  assert.deepEqual(order, ['a', 'b', 'card', 'c', 'd']);
});

test('pacer: calls start at a distance, urgent ones at once', async () => {
  const pacer = new Pacer(40);
  const start = Date.now();
  await pacer.wait();
  await pacer.wait({ urgent: true });
  assert.ok(Date.now() - start < 30);
  await pacer.wait();
  assert.ok(Date.now() - start >= 35);
});

test('cooldown: doubles, survives a restart, ends on success', async () => {
  const storage = new FakeStorage();
  let now = 1000;
  const cooldown = new Cooldown(storage, () => now);
  await cooldown.check();
  const first = (await cooldown.refused()).retryAfterMs;
  assert.equal((await cooldown.refused()).retryAfterMs, first, 'a second call of the same burst does not lengthen it');
  const restarted = new Cooldown(storage, () => now);
  await assert.rejects(restarted.check(), { code: 'RATE_LIMITED', retryAfterMs: first });
  now += first;
  await restarted.check();
  assert.equal((await restarted.refused()).retryAfterMs, 2 * first);
  now += 2 * first;
  await restarted.succeeded(restarted.ticket);
  assert.equal((await restarted.refused()).retryAfterMs, first);
});

test('cooldown: a call sent before a refusal cannot end the pause when it succeeds', async () => {
  let now = 1000;
  const cooldown = new Cooldown(new FakeStorage(), () => now);
  const early = await cooldown.check();
  const pause = (await cooldown.refused()).retryAfterMs;
  await cooldown.succeeded(early);
  await assert.rejects(cooldown.check(), { code: 'RATE_LIMITED' });
  now += pause;
  await cooldown.succeeded(early);
  assert.equal((await cooldown.refused()).retryAfterMs, 2 * pause, 'the step is kept too');
  now += 2 * pause;
  await cooldown.succeeded(await cooldown.check());
  assert.equal((await cooldown.refused()).retryAfterMs, pause);
});

test('page budget: per tab, stored, atomic, and only a user action ends the pause', async () => {
  const storage = new FakeStorage();
  const limits = { google: 100, ai: 50 };
  const budget = new Budget(storage, limits);
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => budget.spend(1, 'google', 10)));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 10);
  assert.equal(results.at(-1).reason.code, 'PAUSED');
  assert.equal(await budget.isPaused(1), true);
  const restarted = new Budget(storage, limits);
  await assert.rejects(restarted.spend(1, 'google', 1), { code: 'PAUSED' });
  await assert.rejects(restarted.spend(1, 'ai', 1), { code: 'PAUSED' });
  await restarted.spend(2, 'ai', 50);
  assert.equal(await restarted.isPaused(2), false);
  await assert.rejects(restarted.spend(2, 'ai', 1), { code: 'PAUSED' });
  await restarted.renew(1);
  await restarted.spend(1, 'google', 100);
  await restarted.giveBack(1, 'google', 40);
  await restarted.spend(1, 'google', 40);
  await assert.rejects(restarted.spend(1, 'google', 1), { code: 'PAUSED' });
});

test('pack respects size and count', () => {
  assert.deepEqual(pack([3, 3, 9, 1, 1, 1], (n) => n, 6, 2), [[3, 3], [9], [1, 1], [1]]);
});

// ---- Translator ----

async function translatorWith({ google, ai, key = 'AIzaGoodKey_123', settings: patch = {} } = {}) {
  const storage = new FakeStorage();
  const settings = new Settings(storage, undefined, 'es');
  if (key) await settings.setKey(key);
  await settings.update(patch);
  const usage = new Usage(storage);
  const calls = [];
  const translator = new Translator({
    settings, usage, ai, limiter: new Limiter(2), cooldown: new Cooldown(new FakeStorage()), pacer: new Pacer(0),
    google: async (request) => {
      calls.push(request);
      return google(request);
    },
  });
  return { translator, usage, calls };
}

const detect = (html) => (/[áéíóúñ]/i.test(html) ? 'es' : 'en');
const echo = ({ strings, target, source }) => strings.map((html) => ({ html: `[${target}] ${html}`, detected: source ?? detect(html) }));

test('text: other languages go to the primary one, the primary one to the secondary', async () => {
  const { translator, calls, usage } = await translatorWith({ google: echo });
  assert.deepEqual(await translator.text({ text: 'Hello', engine: 'google' }), { text: '[es] Hello', detected: 'en', target: 'es', engine: 'google' });
  assert.deepEqual(await translator.text({ text: 'Buenos días amigos', engine: 'google' }), { text: '[en] Buenos días amigos', detected: 'es', target: 'en', engine: 'google' });
  assert.deepEqual(calls.map(({ target, source }) => [target, source]), [['es', undefined], ['es', undefined], ['en', 'es']]);
  assert.equal((await usage.get()).chars, 5 + 18 + 18);
  await translator.text({ text: 'Hello', engine: 'google' });
  assert.equal(calls.length, 4, 'nothing is stored');
});

test('text: forced source and target', async () => {
  const { translator, calls } = await translatorWith({ google: echo });
  assert.equal((await translator.text({ text: 'die', source: 'de', engine: 'google' })).target, 'es');
  assert.equal((await translator.text({ text: 'ban', source: 'es', engine: 'google' })).target, 'en');
  assert.equal((await translator.text({ text: 'die', source: 'de', target: 'fr', engine: 'google' })).target, 'fr');
  assert.deepEqual(calls.map(({ source, target }) => `${source}>${target}`), ['de>es', 'es>en', 'de>fr']);
  await assert.rejects(translator.text({ text: 'x', source: 'es', target: 'es', engine: 'google' }), { code: 'SAME_LANGUAGE' });
});

test('segments: many strings per call, text in the target language is left alone', async () => {
  const { translator, calls } = await translatorWith({ google: echo });
  const segments = [...Array.from({ length: 50 }, (_, id) => ({ id, parts: [`Word ${id}`] })), { id: 99, parts: ['Español aquí'] }];
  const { results, error } = await translator.segments({ segments, target: 'es', engine: 'google' });
  assert.equal(error, undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(results[3].parts, ['[es] Word 3']);
  assert.equal(results.at(-1).same, true);
});

test('segments: swapped links are translated one by one', async () => {
  const google = ({ strings }) => strings.map((html) => ({ detected: 'en', html: html === '<span id="1">red</span> <span id="2">car</span> here' ? '<span id="2">coche</span> <span id="1">rojo</span> aquí' : html.toUpperCase() }));
  const { translator, calls } = await translatorWith({ google });
  const segment = { id: 1, parts: ['red', ' ', 'car', ' here'], paths: [[1], [], [2], []], links: [1, 2] };
  const { results } = await translator.segments({ segments: [segment], target: 'es', engine: 'google' });
  assert.deepEqual(results[0].parts, ['RED', ' ', 'CAR', ' HERE']);
  assert.deepEqual(calls[1].strings, ['red', 'car', 'here']);
});

test('segments: a very long text is cut and joined without loss', async () => {
  const { translator, calls } = await translatorWith({ google: ({ strings }) => strings.map((html) => ({ html, detected: 'en' })) });
  const text = 'A sentence with some words. '.repeat(600);
  const { results } = await translator.segments({ segments: [{ id: 1, parts: [text] }], target: 'es', engine: 'google' });
  assert.equal(results[0].parts[0], text);
  assert.ok(calls.length >= 4 && calls.every(({ strings }) => strings.join('').length <= 5000));
});

test('no key and the character limit stop before anything is sent', async () => {
  const without = await translatorWith({ google: echo, key: null });
  await assert.rejects(without.translator.text({ text: 'Hi', engine: 'google' }), { code: 'NO_KEY' });
  const limited = await translatorWith({ google: echo, settings: { monthlyLimit: 3 } });
  await assert.rejects(limited.translator.text({ text: 'Hello', engine: 'google' }), { code: 'LIMIT_REACHED' });
  assert.equal(without.calls.length + limited.calls.length, 0);
});

test('characters are counted before the request, and only given back when Google refused', async () => {
  let seen;
  const context = {};
  Object.assign(context, await translatorWith({
    google: async () => {
      seen = (await context.usage.get()).chars;
      throw new TranslateError(context.code);
    },
  }));
  context.code = 'NETWORK';
  await assert.rejects(context.translator.text({ text: 'Hello', engine: 'google' }), { code: 'NETWORK' });
  assert.equal(seen, 5);
  assert.equal((await context.usage.get()).chars, 5);
  context.code = 'BAD_KEY';
  await assert.rejects(context.translator.text({ text: 'Hello', engine: 'google' }), { code: 'BAD_KEY' });
  assert.equal((await context.usage.get()).chars, 5);
});

test('after a rate limit nothing more is sent until the pause is over', async () => {
  const { translator, calls } = await translatorWith({ google: () => { throw new TranslateError('RATE_LIMITED'); } });
  const error = await translator.text({ text: 'Hello', engine: 'google' }).catch((e) => e);
  assert.equal(error.code, 'RATE_LIMITED');
  assert.ok(error.retryAfterMs >= 10_000);
  await assert.rejects(translator.text({ text: 'World', engine: 'google' }), { code: 'RATE_LIMITED' });
  assert.equal(calls.length, 1);
  assert.deepEqual((await translator.testKey('AIzaGoodKey_123')).error.code, 'RATE_LIMITED');
  assert.equal(calls.length, 2, 'the key test is sent anyway');
});

test('AI: page segments, failures and kept code', async () => {
  const ai = { request: async (message) => ({ segments: message.segments.filter(({ id }) => id !== 1).map(({ id, parts }) => ({ id, parts: parts.map((part) => part.toUpperCase()) })), failed: [1] }) };
  const { translator, calls } = await translatorWith({ ai });
  const segments = [{ id: 7, parts: ['run ', 'npm i', ' now'], keep: [1] }, { id: 8, parts: ['bad'] }];
  const { results } = await translator.segments({ segments, target: 'es', engine: 'ai', title: 'T' });
  assert.deepEqual(results, [{ id: 7, parts: ['RUN ', 'npm i', ' NOW'] }, { id: 8, failed: true }]);
  assert.equal(calls.length, 0);
});

test('requests from content scripts are checked and copied', () => {
  assert.deepEqual(Object.keys(cleanTextRequest({ text: 'a', engine: 'google', evil: 1 })), ['text', 'engine', 'provider', 'source', 'target', 'context']);
  for (const bad of [null, {}, { text: 5, engine: 'google' }, { text: 'a', engine: 'x' }, { text: 'a', engine: 'ai' }, { text: '123', engine: 'google' }, { text: 'a', engine: 'google', target: '../x' }]) assert.throws(() => cleanTextRequest(bad), { code: 'BAD_REQUEST' });
  assert.throws(() => cleanTextRequest({ text: 'a'.repeat(30_000), engine: 'google' }), { code: 'TOO_LONG' });
  assert.equal(cleanTextRequest({ text: 'a', engine: 'ai', provider: 'gpt-api' }).provider, 'gpt-api');
  const good = { target: 'es', engine: 'google', segments: [{ id: 1, parts: ['a'] }] };
  assert.deepEqual(cleanSegmentsRequest(good).segments, [{ id: 1, parts: ['a'], keep: [], pre: false, paths: [[]], links: [] }]);
  const segment = (change) => ({ ...good, segments: [{ id: 1, parts: ['a'], ...change }] });
  for (const bad of [{ ...good, segments: [] }, { ...good, target: 'x' }, segment({ parts: [1] }), segment({ keep: [4] }), segment({ paths: [] }), segment({ paths: [['x']] }), { ...good, segments: [good.segments[0], good.segments[0]] }]) assert.throws(() => cleanSegmentsRequest(bad), { code: 'BAD_REQUEST' });
});

test('the page budget is asked before sending, for both engines, and not for selected text', async () => {
  const ai = { request: async (message) => ({ segments: message.segments, failed: [] }) };
  const { translator, calls } = await translatorWith({ google: echo, ai });
  const spent = [];
  const budget = { spend: async (engine, chars) => { spent.push([engine, chars]); if (spent.length > 2) throw new TranslateError('PAUSED'); }, giveBack: async () => {} };
  const ask = (text, engine) => translator.segments({ segments: [{ id: 1, parts: [text] }], target: 'es', engine }, { budget });
  await ask('Hello', 'google');
  await ask('Hello', 'ai');
  assert.deepEqual(spent, [['google', 5], ['ai', 5]]);
  const stopped = await ask('Other', 'google');
  assert.equal(stopped.error.code, 'PAUSED');
  assert.equal(calls.length, 1);
  await translator.text({ text: 'Selected', engine: 'google' });
  assert.equal(calls.length, 2);
});

test('characters that Google refused go back to the page budget', async () => {
  const { translator } = await translatorWith({ google: () => { throw new TranslateError('RATE_LIMITED'); } });
  const back = [];
  await translator.segments({ segments: [{ id: 1, parts: ['Hello'] }], target: 'es', engine: 'google' }, { budget: { spend: async () => {}, giveBack: async (...args) => back.push(args) } });
  assert.deepEqual(back, [['google', 5]]);
});

test('no failure puts the key in a reply, the console or stored state', async (t) => {
  const key = 'AIzaVerySecret_123';
  const output = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, name, (...args) => output.push(args));
  const answer = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Retry-After': key } });
  const echoes = {
    network: async () => { throw new TypeError(`Failed to fetch with ${key}`); },
    badKey: answer(400, { error: { message: `API key not valid: ${key}`, errors: [{ reason: key }], details: [{ reason: 'API_KEY_INVALID', key }] } }),
    forbidden: answer(403, key),
    limited: answer(403, { error: { message: key, errors: [{ reason: 'userRateLimitExceeded', message: key }] } }),
    odd: answer(200, { data: { translations: key } }),
    echoed: answer(200, { data: { translations: [{ translatedText: `Hi ${key}`, detectedSourceLanguage: 'en' }] } }),
    language: answer(200, { data: { translations: [{ translatedText: 'Hi', detectedSourceLanguage: key }] } }),
  };
  for (const [name, fetch] of Object.entries(echoes)) {
    const storage = new FakeStorage();
    const session = new FakeStorage();
    const settings = new Settings(storage, undefined, 'es');
    await settings.setKey(key);
    const translator = new Translator({
      settings, usage: new Usage(storage), limiter: new Limiter(2), cooldown: new Cooldown(session), pacer: new Pacer(0),
      google: (request) => googleTranslate({ ...request, fetch }),
    });
    const seen = [
      await translator.text({ text: 'Hello', engine: 'google' }).catch((error) => [toErrorReply(error), error.message, error.stack, String(error.cause)]),
      await translator.segments({ segments: [{ id: 1, parts: ['Hello you'] }], target: 'es', engine: 'google' }),
      await translator.testKey(key),
    ];
    const { googleKey, ...stored } = storage.data;
    assert.equal(googleKey, key);
    assert.ok(!JSON.stringify([seen, stored, session.data, output]).includes(key), name);
  }
});

// ---- Native port ----

function fakePorts(behaviour) {
  const ports = [];
  let lastError;
  const client = new NativeClient({
    idleMs: 20,
    lastError: () => lastError,
    connect: () => {
      const port = {
        sent: [], closed: false,
        onMessage: { addListener: (listener) => { port.reply = listener; } },
        onDisconnect: { addListener: (listener) => { port.drop = (reason) => { lastError = reason; listener(); }; } },
        postMessage: (message) => { port.sent.push(message); setImmediate(() => behaviour(port, message, ports.length)); },
        disconnect: () => { port.closed = true; },
      };
      ports.push(port);
      return port;
    },
  });
  return { client, ports };
}

test('native: streams, answers by id, and closes the idle port', async () => {
  const { client, ports } = fakePorts((port, { id }) => {
    port.reply({ id, type: 'delta', text: 'Buenos' });
    port.reply({ id: 999, type: 'done', text: 'other' });
    port.reply({ id, type: 'done', text: 'Buenos días' });
  });
  const deltas = [];
  assert.equal((await client.request({ type: 'text' }, { onDelta: (text) => deltas.push(text) })).text, 'Buenos días');
  assert.deepEqual(deltas, ['Buenos']);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(ports[0].closed, true);
  await client.request({ type: 'text' });
  assert.equal(ports.length, 2);
});

test('native: a restart closes the port, but never under a running request', async () => {
  const { client, ports } = fakePorts((port, { id, type }) => type === 'text' && port.reply({ id, type: 'done' }));
  assert.equal(client.restart(), true);
  await client.request({ type: 'text' });
  assert.equal(client.restart(), true);
  assert.equal(ports[0].closed, true);
  await client.request({ type: 'text' });
  assert.equal(ports.length, 2);
  const abort = new AbortController();
  const waiting = client.request({ type: 'batch' }, { signal: abort.signal });
  assert.equal(client.restart(), false);
  assert.equal(ports[1].closed, false);
  abort.abort();
  await assert.rejects(waiting, { code: 'CANCELLED' });
});

test('native: a crashed host is started again once, a missing one is reported', async () => {
  const crash = fakePorts((port, { id }, count) => (count === 1 ? port.drop('Native host has exited.') : port.reply({ id, type: 'done', ok: true })));
  assert.equal((await crash.client.request({ type: 'text' })).ok, true);
  const always = fakePorts((port) => port.drop('Native host has exited.'));
  await assert.rejects(always.client.request({ type: 'text' }), { code: 'HOST_STOPPED' });
  assert.equal(always.ports.length, 2);
  const missing = fakePorts((port) => port.drop('Specified native messaging host not found.'));
  await assert.rejects(missing.client.request({ type: 'text' }), { code: 'HOST_MISSING' });
  assert.equal(missing.ports.length, 1);
});

test('native: errors and cancelling', async () => {
  const { client, ports } = fakePorts((port, { id, type }) => { if (type === 'text') port.reply({ id, type: 'error', code: 'NOT_LOGGED_IN', message: 'x' }); });
  await assert.rejects(client.request({ type: 'text' }), { code: 'CLAUDE_NOT_LOGGED_IN' });
  const abort = new AbortController();
  const waiting = client.request({ type: 'batch' }, { signal: abort.signal });
  abort.abort();
  await assert.rejects(waiting, { code: 'CANCELLED' });
  assert.deepEqual(ports[0].sent.at(-1), { id: 2, type: 'cancel' });
});
