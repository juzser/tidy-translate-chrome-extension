import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import '../extension/content/core.js';
import '../extension/content/picker.js';
import { LANGUAGE_CODES } from '../extension/shared/languages.js';
import { PROVIDERS } from '../extension/shared/providers.js';
import { MIN_CHARS } from '../extension/worker/ai.js';

const { CTE } = globalThis;

test('hasWords skips numbers, addresses and handles', () => {
  for (const text of ['Hello', '日本語', 'v2 is out', 'see https://a.b/c now']) assert.equal(CTE.hasWords(text), true, text);
  for (const text of ['12:30', '—', ' https://a.b/c ', 'me@example.com', '@user', '#tag', '$5.00']) assert.equal(CTE.hasWords(text), false, text);
});

test('place: below, above, and always inside the viewport', () => {
  const viewport = { width: 1000, height: 800 };
  const box = { width: 400, height: 200 };
  assert.deepEqual(CTE.place({ left: 100, top: 100, bottom: 120 }, box, viewport), { side: 'below', maxHeight: 664, left: 100, top: 128 });
  assert.equal(CTE.place({ left: 100, top: 700, bottom: 720 }, box, viewport).top, 492);
  assert.equal(CTE.place({ left: 900, top: 100, bottom: 120 }, box, viewport).left, 592);
  for (const [width, height] of [[320, 400], [1000, 200], [200, 130]]) {
    for (const top of [-50, 0, 90, 180, 390]) {
      const place = CTE.place({ left: -20, top, bottom: top + 20 }, { width: 300, height: 900 }, { width, height });
      assert.ok(place.left >= 8 && place.top >= 8 && place.top + Math.min(900, place.maxHeight) <= Math.max(height - 8, 8 + place.maxHeight), `${width}x${height} ${top}`);
    }
  }
  assert.equal(CTE.place({ left: 0, top: 100, bottom: 120 }, box, viewport, { side: 'above' }).side, 'above');
  assert.equal(CTE.place({ left: 0, top: -500, bottom: 900 }, box, viewport, { overlap: true }).top, 592);
});

test('contextAround cuts at words and stays within the limit', () => {
  assert.equal(CTE.contextAround('The river ', 'bank', ' was\n  wet.'), 'The river bank was wet.');
  const long = CTE.contextAround('word '.repeat(500), 'bank', ' word'.repeat(500));
  assert.ok(long.length <= 1000 && long.length > 900 && long.startsWith('word') && long.endsWith('word') && long.includes('bank'));
});

test('churn: tickers wait, a page that undoes us wins', () => {
  const ticker = {};
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((i) => CTE.churn(ticker, i * 1000, false)), ['ok', 'ok', 'ok', 'ok', 'ok', 'later']);
  assert.equal(CTE.churn(ticker, 20_000, false), 'ok');
  const fight = {};
  assert.equal([1, 2, 3, 4, 5, 6].map((i) => CTE.churn(fight, i, true)).at(-1), 'stop');
});

test('recoverSource: finds the page\'s own text when the page edited our translation', () => {
  const recover = (value) => CTE.recoverSource(value, 'Hello', 'Buenos días');
  assert.equal(recover('Buenos días world'), 'Hello world');
  assert.equal(recover('Oh, Buenos días'), 'Oh, Hello');
  assert.equal(recover('Oh, Buenos días world'), 'Oh, Hello world');
  assert.equal(recover('Buenos big días'), 'Hello big ', 'the place inside is unknown, but none of our text is kept');
  assert.equal(recover('Buenos'), 'Hello', 'cut short: still ours');
  for (const value of ['', 'Something else', 'B', 'Hello', 'Hello world']) assert.equal(recover(value), null, value);
  assert.equal(CTE.recoverSource('About us', 'Un', 'A'), null, 'a short translation may start any word');
  assert.equal(CTE.recoverSource('A lot', 'Un', 'A'), 'Un lot');
  assert.equal(CTE.recoverSource('new text', 'red ', ''), null);
});

test('retryDelay: waits for a rate limit, gives up on what the user must fix', () => {
  assert.equal(CTE.retryDelay({ code: 'NO_KEY' }, 0), null);
  assert.equal(CTE.retryDelay({ code: 'RATE_LIMITED', retryAfterMs: 12_000 }, 5), 12_250);
  assert.ok(CTE.retryDelay({ code: 'NETWORK' }, 2) > CTE.retryDelay({ code: 'NETWORK' }, 1));
  assert.equal(CTE.retryDelay({ code: 'NETWORK' }, 4), null);
});

test('usefulError: Google\'s problem, unless Google is just not set up', () => {
  const [limit, noKey, timeout] = ['LIMIT_REACHED', 'NO_KEY', 'AI_TIMEOUT'].map((code) => ({ code }));
  assert.equal(CTE.usefulError(limit, timeout), limit);
  assert.equal(CTE.usefulError(noKey, timeout), timeout);
  assert.equal(CTE.usefulError(noKey, undefined), noKey);
  assert.equal(CTE.usefulError(undefined, timeout), timeout);
});

const entries = LANGUAGE_CODES.map(CTE.languageEntry);
const found = (text) => CTE.findLanguages(entries, text).map(({ code }) => code);

test('languages are found by English name, own name and code, without case and accents', () => {
  assert.deepEqual(found('GERM'), ['de']);
  assert.deepEqual(found('deuts'), ['de']);
  assert.deepEqual(found('espanol'), ['es']);
  assert.deepEqual(found('Français'), ['fr']);
  assert.deepEqual(found('turkce'), ['tr']);
  assert.deepEqual(found('日本'), ['ja']);
  assert.deepEqual(found('한'), ['ko']);
  assert.deepEqual(found('  zh-tw '), ['zh-TW']);
  assert.deepEqual(found('chinese'), ['zh-CN', 'zh-TW']);
  assert.deepEqual(found('klingon'), []);
  assert.equal(found('').length, LANGUAGE_CODES.length);
});

test('the best match comes first: the code, then names that start with the text, then by name', () => {
  assert.deepEqual(found('es').slice(0, 2), ['es', 'et'], 'Spanish by its code, Estonian by its name');
  const names = CTE.findLanguages(entries, 'an').map(({ name }) => name);
  assert.ok(names.length > 5);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), 'none starts with it');
  const inside = found('ma'); // Malay, magyar; then German, Romanian ...
  assert.ok(inside.indexOf('ms') < inside.indexOf('de') && inside.indexOf('hu') < inside.indexOf('de'));
  assert.deepEqual(CTE.languageEntry('es'), { code: 'es', name: 'Spanish', own: 'Español' });
  assert.equal(CTE.languageEntry('en').own, '', 'not twice');
});

test('markup drops elements around the whole passage and numbers the rest', () => {
  const a = { id: 10, link: true };
  const b = { id: 11, link: false };
  const c = { id: 12, link: true };
  assert.deepEqual(CTE.markup([[a], [a]]), { paths: [[], []], links: [] });
  assert.deepEqual(CTE.markup([[a], [a, b], [], [c]]), { paths: [[1], [1, 2], [], [3]], links: [1, 3] });
  assert.deepEqual(CTE.markup([[]]), { paths: [[]], links: [] });
});

const read = (path) => readFileSync(new URL(`../extension/${path}`, import.meta.url), 'utf8');
const files = readdirSync(new URL('../extension/', import.meta.url), { recursive: true }).filter((name) => /\.(js|html)$/.test(name));

const messages = JSON.parse(read('_locales/en/messages.json'));

test('every message in use exists', () => {
  const used = files.flatMap((file) => [...read(file).matchAll(/\bt\('(\w+)'|data-i18n(?:-[\w-]+)?="(\w+)"/g)].map((match) => match[1] ?? match[2]));
  used.push(...[...read('manifest.json').matchAll(/__MSG_(\w+)__/g)].map((match) => match[1]));
  for (const name of used) assert.ok(name in messages, name);
  assert.ok(used.length > 40);
});

test('every error code has a message', () => {
  const codes = files.flatMap((file) => [...read(file).matchAll(/TranslateError\('(\w+)'/g)].map((match) => match[1]))
    .concat(['BAD_KEY', 'API_DISABLED', 'BILLING', 'KEY_RESTRICTED', 'FORBIDDEN', 'BAD_REQUEST', 'SERVICE', 'NETWORK', 'TIMEOUT', 'HOST_MISSING', 'HOST_FORBIDDEN', 'HOST_STOPPED', 'RELOAD_PAGE', 'DISCONNECTED',
      ...files.filter((file) => file.startsWith('worker/')).flatMap((file) => [...read(file).matchAll(/'((?:AI|CLI|CLAUDE|CODEX)_[A-Z_]+)'/g)].map((match) => match[1])), 'INTERNAL', 'PAUSED', 'STORAGE_UNSAFE', 'HOST_OUTDATED', 'UPDATE_OFFLINE', 'UPDATE_RATE_LIMITED', 'UPDATE_FAILED']);
  for (const code of codes) if (!['CANCELLED', 'AI_BLANK', 'AI_MONTHLY_LIMIT'].includes(code)) assert.ok(`error_${code}` in messages && `short_${code}` in messages, code);
});

test('the provider is named by the caller, so no message knows one that is not meant', () => {
  const values = Object.entries(messages).filter(([name]) => /^(short|error)_(AI|CLI|HOST)_/.test(name) && !name.endsWith('AI_BROWSER_BLOCKED'));
  assert.ok(values.length > 30);
  for (const [name, { message }] of values) assert.ok(!PROVIDERS.some((provider) => message.includes(provider.name)), name);
  assert.ok(read('options/providers.js').includes(`MIN_CHARS = ${MIN_CHARS};`));
  for (const { id, name, title, company, via, host, keyUrl } of PROVIDERS) {
    assert.ok(id && name && title.startsWith(name) && company && (via === 'host' ? host : new URL(keyUrl)), id);
  }
});

test('no message is left over', () => {
  const code = files.map(read).join('\n');
  const built = /^(short|error|menu|theme)_/;
  for (const name of Object.keys(messages)) assert.ok(built.test(name) || new RegExp(`['"]${name}['"]|__MSG_${name}__`).test(code + read('manifest.json')), name);
});

test('no code can turn text into HTML, and only one file knows the Google address', () => {
  for (const file of files) assert.doesNotMatch(read(file), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|console\.(log|info|warn|error|debug)/, file);
  assert.deepEqual(files.filter((file) => read(file).includes('translation.googleapis.com')), ['worker/google.js']);
  const { host_permissions: hosts, content_scripts: scripts } = JSON.parse(read('manifest.json'));
  for (const { matches } of scripts) assert.deepEqual(hosts, matches, 'no more than the content scripts already have');
});
