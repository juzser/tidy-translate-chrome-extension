import assert from 'node:assert/strict';
import test from 'node:test';
import { googleTranslate } from '../extension/worker/google.js';

const KEY = 'AIza-secret-key-for-tests';
const reply = (status, body, headers) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const call = (fetch, extra) => googleTranslate({ strings: ['Hello'], target: 'es', key: KEY, fetch, ...extra });
const failure = async (status, body, headers) => {
  const error = await call(reply(status, body, headers)).then(() => assert.fail('no error'), (e) => e);
  assert.ok(!JSON.stringify([error.message, error.stack, { ...error }]).includes(KEY));
  return error;
};

test('the key goes in a header, never in the URL or the body', async () => {
  let seen;
  const result = await call(async (url, options) => {
    seen = { url, ...options };
    return new Response(JSON.stringify({ data: { translations: [{ translatedText: 'Buenos días', detectedSourceLanguage: 'zh' }] } }));
  });
  assert.deepEqual(result, [{ html: 'Buenos días', detected: 'zh-CN' }]);
  assert.equal(seen.url, 'https://translation.googleapis.com/language/translate/v2');
  assert.equal(seen.headers['X-goog-api-key'], KEY);
  assert.ok(!seen.body.includes(KEY));
  assert.deepEqual(JSON.parse(seen.body), { q: ['Hello'], target: 'es', format: 'html' });
});

test('403 User Rate Limit Exceeded is a rate limit, not a bad key', async () => {
  const body = { error: { code: 403, message: 'User Rate Limit Exceeded', errors: [{ message: 'User Rate Limit Exceeded', domain: 'usageLimits', reason: 'userRateLimitExceeded' }] } };
  assert.equal((await failure(403, body)).code, 'RATE_LIMITED');
});

test('errors are told apart by reason', async () => {
  const google = (code, message, reason, detail) => ({ error: { code, message, errors: [{ message, reason }], details: detail ? [{ reason: detail }] : undefined } });
  assert.equal((await failure(400, google(400, 'API key not valid. Please pass a valid API key.', 'badRequest', 'API_KEY_INVALID'))).code, 'BAD_KEY');
  assert.equal((await failure(403, google(403, 'Cloud Translation API has not been used', 'accessNotConfigured', 'SERVICE_DISABLED'))).code, 'API_DISABLED');
  assert.equal((await failure(403, google(403, 'This API method requires billing to be enabled.', 'forbidden', 'BILLING_DISABLED'))).code, 'BILLING');
  assert.equal((await failure(403, google(403, 'blocked', 'forbidden', 'API_KEY_SERVICE_BLOCKED'))).code, 'KEY_RESTRICTED');
  assert.equal((await failure(403, 'not json')).code, 'FORBIDDEN');
  assert.equal((await failure(400, google(400, 'Invalid Value', 'invalid'))).code, 'BAD_REQUEST');
  assert.equal((await failure(503, '')).code, 'SERVICE');
  const limited = await failure(429, {}, { 'Retry-After': '7' });
  assert.deepEqual([limited.code, limited.retryAfterMs], ['RATE_LIMITED', 7000]);
});

test('network failure, cancelling and a malformed answer', async () => {
  await assert.rejects(call(async () => { throw new TypeError('Failed to fetch'); }), { code: 'NETWORK' });
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(call((_, { signal }) => Promise.reject(signal.reason), { signal: abort.signal }), { code: 'CANCELLED' });
  assert.equal((await failure(200, { data: { translations: [] } })).code, 'BAD_OUTPUT');
  assert.equal((await failure(200, '<html>')).code, 'BAD_OUTPUT');
});
