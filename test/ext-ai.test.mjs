import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { toErrorReply, TranslateError } from '../extension/shared/errors.js';
import { PROVIDERS, providerOf } from '../extension/shared/providers.js';
import { APIS, Ai, MIN_CHARS } from '../extension/worker/ai.js';
import { askApi, createEventReader } from '../extension/worker/ai-api.js';
import { AI_MONTHLY_LIMIT, RecentLanguages, Settings, Usage } from '../extension/worker/store.js';
import { AI_KEYS, answer } from './ai-mocks.mjs';
import { FakeStorage } from './ext-fakes.mjs';

const IDS = Object.keys(APIS);
const HOSTS = { 'claude-api': 'api.anthropic.com', 'gpt-api': 'api.openai.com', 'gemini-api': 'generativelanguage.googleapis.com', 'deepseek-api': 'api.deepseek.com' };
const text = (extra) => ({ type: 'text', text: 'Hello', primary: 'es', secondary: 'en', ...extra });
const batch = { type: 'batch', target: 'fr', segments: [{ id: 7, parts: ['See ', 'the guide', '.'] }, { id: 8, parts: ['日本語 "x"\n\\'] }], context: { title: 'T' } };

/** A fetch in front of the mock; `modes` are used one after another, the last one again and again. */
function serve(id, ...modes) {
  const requests = [];
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, ...options, body });
    options.signal.throwIfAborted();
    const mode = modes.length > 1 ? modes.shift() : modes[0];
    if (mode === 'hang') return new Promise((_, reject) => { options.signal.addEventListener('abort', () => reject(options.signal.reason)); });
    if (mode === 'offline') throw new TypeError(`Failed to fetch ${AI_KEYS[id]}`);
    const { status, headers, chunks } = answer(id, body, mode);
    return new Response(new ReadableStream({
      start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); controller.close(); },
    }), { status, headers });
  };
  return { fetch, requests };
}

async function setup(id, ...modes) {
  const storage = new FakeStorage();
  const settings = new Settings(storage, undefined, 'es');
  const service = serve(id, ...modes);
  const usages = Object.fromEntries(IDS.map((name) => [name, new Usage(storage, undefined, name)]));
  const host = { state: undefined, get: async () => host.state, set: async (name, state) => { host.state = state; host.name = name; } };
  const native = { requests: [], restarts: 0, restart() { this.restarts++; return true; }, reply: async () => ({ text: 'Hola', detected: 'en', target: 'es' }), async request(message) { this.requests.push(message); return this.reply(message); } };
  const ai = new Ai({ settings, native, usages, hostState: host, version: '0.3.0', fetch: service.fetch });
  for (const name of IDS) await settings.setKey(AI_KEYS[name], name);
  await settings.update({ aiProvider: id });
  ai.request = (message, options) => Ai.prototype.request.call(ai, message, { provider: id, ...options }); // what a page does
  return { ai, storage, settings, usages, host, native, ...service };
}

test('the prompts and the parsing are the same as in the host', () => {
  for (const name of ['protocol.mjs', 'languages.mjs']) {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.equal(read(`../extension/shared/ai/${name}`), read(`../host/${name}`), `copy host/${name} to extension/shared/ai/`);
  }
});

test('events are read wherever the stream is cut', () => {
  const stream = ': keep-alive\n\nevent: a\ndata: {"x":1}\n\ndata:two\r\ndata: lines\r\n\r\n: c\r\rdata: [DONE]\n\n';
  for (let cut = 0; cut <= stream.length; cut++) {
    const seen = [];
    const read = createEventReader((data) => seen.push(data));
    read(stream.slice(0, cut));
    read(stream.slice(cut));
    assert.deepEqual(seen, ['{"x":1}', 'two\nlines', '[DONE]'], String(cut));
  }
});

for (const id of IDS) {
  test(`${id}: text, streamed without the language line`, async () => {
    const { fetch, requests } = serve(id, 'ok');
    const [deltas, usage] = [[], {}];
    const ask = (message) => askApi(APIS[id], message, { key: AI_KEYS[id], fetch, onDelta: (part) => deltas.push(part), onUsage: (part) => Object.assign(usage, Object.fromEntries(Object.entries(part).filter(([, n]) => n !== undefined))) });
    assert.deepEqual(await ask(text()), { detected: 'en', target: 'es', text: 'Añadió: Hello' });
    assert.equal(deltas.join(''), 'Añadió: Hello');
    assert.ok(deltas.length > 1);
    assert.deepEqual(usage, { input: 20, output: 9 });
    assert.equal((await ask(text({ target: 'ja', source: 'de', context: 'Hello there' }))).target, 'ja');
    assert.equal((await ask(text({ source: 'es' }))).target, 'en');

    const [{ url, headers, body, ...options }] = requests;
    const { host, protocol, href } = new URL(url);
    assert.deepEqual([protocol, host], ['https:', HOSTS[id]]);
    assert.ok(!href.includes(AI_KEYS[id]) && !JSON.stringify(body).includes(AI_KEYS[id]), 'the key is only in a header');
    assert.equal(Object.values(headers).filter((value) => value.includes(AI_KEYS[id])).length, 1);
    assert.deepEqual([options.method, options.credentials, options.redirect, options.referrerPolicy, options.cache], ['POST', 'omit', 'error', 'no-referrer', 'no-store']);
    assert.equal(body.stream, true);
    assert.equal(body.model, APIS[id].model);
  });

  test(`${id}: a batch keeps parts and ids`, async () => {
    const { fetch } = serve(id, 'ok');
    assert.deepEqual(await askApi(APIS[id], batch, { key: AI_KEYS[id], fetch }), {
      segments: [{ id: 7, parts: ['Añadió: See ', 'Añadió: the guide', 'Añadió: .'] }, { id: 8, parts: ['Añadió: 日本語 "x"\n\\'] }], failed: [],
    });
  });

  test(`${id}: every failure has its own code, and none repeats the key or the text`, async (t) => {
    const output = [];
    for (const name of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, name, (...args) => output.push(args));
    const expected = {
      badKey: 'AI_BAD_KEY', noCredit: 'AI_NO_CREDIT', rate: 'AI_RATE_LIMITED', overload: 'AI_SERVICE', overloadMid: 'AI_SERVICE', length: 'AI_BAD_OUTPUT', garbage: 'AI_BAD_OUTPUT',
      blank: 'AI_BLANK', cut: 'AI_NETWORK', offline: 'AI_NETWORK', refusal: id === 'gemini-api' ? 'AI_SERVICE' : 'AI_REFUSED',
      ...(id === 'claude-api' ? { spend: 'AI_NO_CREDIT', cors: 'AI_BROWSER_BLOCKED' } : {}), ...(id === 'gemini-api' ? { badKey400: 'AI_BAD_KEY' } : {}),
    };
    for (const [mode, code] of Object.entries(expected)) {
      const error = await askApi(APIS[id], text(), { key: AI_KEYS[id], fetch: serve(id, mode).fetch }).then(() => assert.fail(mode), (e) => e);
      assert.ok(error instanceof TranslateError, mode);
      assert.equal(error.code, code, mode);
      assert.deepEqual([error.message, error.cause], [code, undefined]);
    }
    const key = AI_KEYS[id];
    const answers = [[400, key], [401, { error: { message: key, code: key, type: key } }], [429, { error: { message: key, details: [key] } }], [500, `<h1>${key}`], [418, 'null'], [200, `data: ${key}\n\n`], [200, `data: {"${key}":1}\n\n`]];
    for (const [status, body] of answers) {
      const fetch = async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'retry-after': key } });
      const error = await askApi(APIS[id], text(), { key, fetch }).then(() => assert.fail(), (e) => e);
      assert.ok(!JSON.stringify([toErrorReply(error), error.message, error.stack, String(error.cause)]).includes(key));
    }
    const { fetch } = serve(id, 'ok');
    const seen = [];
    await assert.rejects(askApi(APIS[id], text({ text: `Hi ${key}` }), { key, fetch, onDelta: (part) => seen.push(part) }), { code: 'AI_BAD_OUTPUT' }, 'an answer that repeats the key');
    assert.ok(!seen.join('').includes(key));
    assert.ok(!JSON.stringify(output).includes(key));
  });

  test(`${id}: cancelling and the time limit end the request`, async () => {
    const abort = new AbortController();
    const { fetch, requests } = serve(id, 'hang');
    const waiting = askApi(APIS[id], text(), { key: AI_KEYS[id], fetch, signal: abort.signal });
    abort.abort();
    await assert.rejects(waiting, { code: 'CANCELLED' });
    assert.equal(requests[0].signal.aborted, true);
    // Node may end before a timer that keeps nothing alive.
    const alive = setTimeout(() => {}, 2000);
    await assert.rejects(askApi(APIS[id], text(), { key: AI_KEYS[id], fetch, timeoutMs: 30 }), { code: 'AI_TIMEOUT' });
    clearTimeout(alive);
  });
}

test('the retry delay of a service is passed on', async () => {
  for (const id of ['claude-api', 'gpt-api']) await assert.rejects(askApi(APIS[id], text(), { key: AI_KEYS[id], fetch: serve(id, 'rate').fetch }), { code: 'AI_RATE_LIMITED', retryAfterMs: 7000 });
});

test('only the chosen provider is asked, with its own key', async () => {
  for (const id of IDS) {
    const { ai, requests, native } = await setup(id, 'ok');
    assert.equal((await ai.request(text())).text, 'Añadió: Hello');
    assert.equal(native.requests.length, 0);
    assert.deepEqual(requests.map(({ url }) => new URL(url).host), [HOSTS[id]]);
    for (const other of IDS) assert.equal(JSON.stringify(requests).includes(AI_KEYS[other]), other === id);
  }
  const { ai, requests, native } = await setup('claude-cli', 'ok');
  assert.equal((await ai.request(text())).text, 'Hola');
  assert.deepEqual(native.requests, [text()], 'no provider name: hosts before 0.3.0 get the same message as ever');
  native.reply = async () => { throw new TranslateError('HOST_MISSING'); };
  await assert.rejects(ai.request(text()), { code: 'HOST_MISSING' });
  assert.equal(requests.length, 0, 'never from the CLI to a paid key');
});

test('characters are counted before sending, at least the minimum, for the provider alone', async () => {
  const { ai, usages, settings, storage, requests } = await setup('gpt-api', 'ok');
  await ai.request(text());
  assert.equal((await usages['gpt-api'].get()).chars, MIN_CHARS);
  await ai.request(text({ text: 'a'.repeat(900), context: 'b'.repeat(100) }));
  assert.equal((await usages['gpt-api'].get()).chars, MIN_CHARS + 1000);
  assert.equal((await usages['claude-api'].get()).chars, 0);
  assert.equal(storage.data.usage, undefined, 'not mixed with Google Cloud Translation');
  await settings.update({ aiLimits: { 'gpt-api': MIN_CHARS + 1000 } });
  await assert.rejects(ai.request(text()), { code: 'AI_LIMIT_REACHED' });
  assert.equal(requests.length, 2);
  assert.ok(AI_MONTHLY_LIMIT <= 500_000);
});

test('a refused request is not counted, an unclear one is; a blank answer is asked for once more', async () => {
  for (const [mode, chars, calls] of [['badKey', 0, 1], ['noCredit', 0, 1], ['rate', 0, 1], ['cut', MIN_CHARS, 1], ['overload', MIN_CHARS, 1], ['blank', 2 * MIN_CHARS, 2]]) {
    const { ai, usages, requests } = await setup('deepseek-api', mode);
    await assert.rejects(ai.request(text()), (error) => error.code !== 'AI_BLANK', mode);
    assert.deepEqual([(await usages['deepseek-api'].get()).chars, requests.length], [chars, calls], mode);
  }
  const { ai } = await setup('deepseek-api', 'blank', 'ok');
  assert.equal((await ai.request(batch)).segments.length, 2);
});

test('an error in the middle of an answer is counted, whatever its code: the service has worked', async () => {
  for (const [id, error] of [['claude-api', { type: 'error', error: { type: 'rate_limit_error', message: 'x' } }], ['gemini-api', { event_type: 'error', error: { code: 'rate_limit_exceeded', message: 'x' } }]]) {
    const { settings, native, usages, host } = await setup(id, 'ok');
    const fetch = async () => new Response(`data: ${JSON.stringify(error)}\n\n`, { status: 200 });
    const ai = new Ai({ settings, native, usages, hostState: host, version: '0.3.0', fetch });
    await assert.rejects(ai.request(text(), { provider: id }), { code: 'AI_RATE_LIMITED' }, id);
    assert.equal((await usages[id].get()).chars, MIN_CHARS, id);
  }
});

test('a request for a provider that is no longer the active one goes nowhere', async () => {
  const { ai, native, settings, requests, usages } = await setup('gpt-api', 'ok');
  assert.equal((await ai.request(text(), { provider: 'gpt-api' })).target, 'es');
  await settings.update({ aiProvider: 'claude-cli' });
  await assert.rejects(ai.request(text(), { provider: 'gpt-api' }), { code: 'PROVIDER_CHANGED' });
  await settings.update({ aiProvider: 'gpt-api' });
  await assert.rejects(ai.request(text(), { provider: 'claude-cli' }), { code: 'PROVIDER_CHANGED' });
  await assert.rejects(ai.request(text(), { provider: undefined }), { code: 'PROVIDER_CHANGED' }, 'nor without a name');
  assert.deepEqual([requests.length, native.requests.length, (await usages['gpt-api'].get()).chars], [1, 0, MIN_CHARS]);
});

test('without a key nothing is sent; the test button uses the row it belongs to', async () => {
  const { ai, settings, requests } = await setup('claude-api', 'ok');
  assert.equal(await ai.isReady(providerOf('claude-api')), true);
  await settings.deleteKey('claude-api');
  assert.equal(await ai.isReady(providerOf('claude-api')), false);
  await assert.rejects(ai.request(text()), { code: 'AI_NO_KEY' });
  assert.equal(requests.length, 0);
  const other = await setup('claude-cli', 'ok');
  const gemini = serve('gemini-api', 'ok');
  const tester = new Ai({ settings: other.settings, native: other.native, usages: other.usages, hostState: other.host, fetch: gemini.fetch });
  await tester.test('gemini-api');
  assert.equal(new URL(gemini.requests[0].url).host, HOSTS['gemini-api']);
  assert.equal((await other.settings.get()).aiProvider, 'claude-cli');
});

test('a second CLI is only asked through a host that knows it', async () => {
  const { ai, native, host } = await setup('claude-cli', 'ok');
  const second = { host: 'gpt' };
  native.reply = async ({ type }) => (type === 'ping' ? { version: '0.2.0', claude: true } : assert.fail('an old host would answer with Claude'));
  await assert.rejects(ai.askHost(second, text(), {}), { code: 'HOST_OUTDATED' });
  assert.equal(host.state, 'HOST_OUTDATED');
  native.reply = async ({ type }) => (type === 'ping' ? { providers: { claude: true, gpt: true } } : { text: 'Hola' });
  await ai.askHost(second, text(), {});
  assert.equal(native.requests.at(-1).provider, 'gpt');
  assert.equal(host.name, 'gpt');
});

test('checking a CLI: what it says, and whether the connection has this version', async () => {
  const { ai, native, host } = await setup('claude-cli', 'ok');
  const check = async (name, answer) => {
    native.reply = async () => { if (answer instanceof Error) throw answer; return answer; };
    const state = await ai.checkHost({ host: name });
    assert.deepEqual([host.name, host.state], [name, state]);
    return state;
  };
  const providers = { claude: true, gpt: true };
  assert.equal(await check('claude', { claude: true, version: '0.3.0', providers }), 'OK');
  assert.deepEqual(native.requests.at(-1), { type: 'ping' });
  assert.equal(await check('claude', { claude: false, version: '0.3.0', providers }), 'CLAUDE_NOT_FOUND');
  assert.equal(await check('claude', { claude: true, version: '0.2.0' }), 'HOST_OUTDATED');
  assert.equal(await check('gpt', { claude: true, version: '0.2.0' }), 'HOST_OUTDATED');
  assert.equal(await check('gpt', { claude: false, version: '0.3.0', providers }), 'OK');
  assert.deepEqual(native.requests.at(-1), { type: 'ping', provider: 'gpt' });
  assert.equal(await check('gpt', new TranslateError('CODEX_UNSAFE')), 'CODEX_UNSAFE');
});

test('an update of the connection is seen at once, although the old host is still running', async () => {
  for (const [old, updated] of [
    [{ claude: true, version: '0.2.0' }, { claude: true, version: '0.3.0' }],
    [{ claude: false, version: '0.3.0' }, { claude: true, version: '0.3.0' }],
  ]) {
    const { ai, native, host } = await setup('claude-cli', 'ok');
    native.reply = async () => (native.restarts ? updated : old);
    assert.equal(await ai.checkHost({ host: 'claude' }), 'OK');
    assert.deepEqual([native.restarts, native.requests.length, host.state], [1, 2, 'OK']);
  }
  const { ai, native } = await setup('claude-cli', 'ok');
  native.reply = async () => ({ claude: true, version: '0.2.0' });
  assert.equal(await ai.checkHost({ host: 'claude' }), 'HOST_OUTDATED');
  assert.equal(native.restarts, 1, 'once is enough');
  native.restart = () => false; // busy with a translation
  assert.equal(await ai.checkHost({ host: 'claude' }), 'HOST_OUTDATED');
  assert.equal(native.requests.length, 3);
});

test('keys: one per provider, refused in the wrong field, never without protected storage', async () => {
  const storage = new FakeStorage();
  const settings = new Settings(storage);
  await settings.setKey(AI_KEYS['gpt-api'], 'gpt-api');
  assert.equal(await settings.getKey(), null);
  assert.equal(await settings.getKey('deepseek-api'), null);
  for (const [key, id] of [[AI_KEYS['claude-api'], 'gpt-api'], [AI_KEYS['claude-api'], undefined], [AI_KEYS['gpt-api'], 'deepseek-api'], [AI_KEYS['deepseek-api'], 'gemini-api'], ['AIzaMockKey_12', 'claude-api']]) {
    await assert.rejects(settings.setKey(key, id), { code: 'KEY_OTHER' }, `${key} for ${id}`);
  }
  for (const id of [undefined, ...IDS]) {
    for (const key of ['sk-admin-Mock_12', 'sk-ant-admin01-Mock_1']) await assert.rejects(settings.setKey(key, id), { code: 'KEY_ADMIN' }, `${key} for ${id}`);
    if (id !== 'gpt-api') await assert.rejects(settings.setKey('sk-svcacct-Mock_12', id), { code: 'KEY_OTHER' }, String(id));
  }
  await settings.setKey('sk-svcacct-Mock_12', 'gpt-api');
  await settings.deleteKey('gpt-api');
  assert.deepEqual(storage.data, {});
  const open = new Settings(new FakeStorage(), Promise.reject(new Error('no access level')));
  for (const id of IDS) {
    await assert.rejects(open.setKey(AI_KEYS[id], id), { code: 'STORAGE_UNSAFE' });
    await assert.rejects(open.getKey(id), { code: 'STORAGE_UNSAFE' });
  }
});

test('an update keeps the choice for automatic translation and Claude (CLI) as the provider', async () => {
  const storage = new FakeStorage();
  storage.data = { settings: { primary: 'fr', secondary: 'en', autoClaude: true, monthlyLimit: 5 }, googleKey: 'AIzaKept_123', usage: { month: '2026-12', chars: 9 } };
  const settings = new Settings(storage);
  const { autoAi, aiProvider } = await settings.get();
  assert.deepEqual([autoAi, aiProvider], [true, 'claude-cli']);
  await settings.update({ theme: 'dark' });
  assert.equal((await settings.get()).autoAi, true);
  await settings.update({ autoAi: false });
  assert.equal((await settings.get()).autoAi, false);
  assert.deepEqual([storage.data.googleKey, storage.data.usage.chars, storage.data.settings.monthlyLimit], ['AIzaKept_123', 9, 5]);
  await settings.update({ aiLimits: { 'gpt-api': 7 } });
  await settings.update({ aiLimits: { 'claude-api': 8, evil: 1, 'gemini-api': -1 } });
  assert.deepEqual((await settings.get()).aiLimits, { 'gpt-api': 7, 'claude-api': 8 });
  assert.equal((await settings.update({ aiProvider: 'evil' })).aiProvider, 'claude-cli');
});

test('every provider that is called directly has its facts, and each file only one host', () => {
  assert.deepEqual(PROVIDERS.filter(({ via }) => via === 'api').map(({ id }) => id), IDS);
  assert.equal(new Set(PROVIDERS.map(({ id }) => id)).size, PROVIDERS.length);
  for (const id of IDS) assert.equal(new URL(APIS[id].url).host, HOSTS[id]);
});

test('recent languages: three codes, the latest first, without the usual ones', async () => {
  const storage = new FakeStorage();
  const recent = new RecentLanguages(storage);
  for (const code of ['fr', 'de', 'es', 'ja', 'xx', 'fr', 'ko']) await recent.add(code, ['es', 'en']);
  assert.deepEqual(await recent.get(), ['ko', 'fr', 'ja']);
  assert.deepEqual(storage.data, { recentLanguages: ['ko', 'fr', 'ja'] });
});
