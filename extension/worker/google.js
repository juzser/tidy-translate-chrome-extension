// Everything we assume about Google Cloud Translation v2 is in this file. What was checked
// against the live service is in docs/DESIGN.md, "Findings from the real Google API"; the
// size limit and most error reasons are from memory.
import { TranslateError } from '../shared/errors.js';
import { normalizeLanguage } from '../shared/languages.js';

const ENDPOINT = 'https://translation.googleapis.com/language/translate/v2';
const TIMEOUT_MS = 20_000;

/** Per request. `chars` counts the text as sent, markup included, because that is what is billed. */
export const GOOGLE_LIMITS = { chars: 5000, strings: 100 };

/** Translates HTML strings. Returns `[{ html, detected }]` in the same order. */
export async function googleTranslate({ strings, target, source, key, signal, fetch = globalThis.fetch }) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let status;
  let headers;
  let body;
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-goog-api-key': key },
      body: JSON.stringify({ q: strings, target, format: 'html', ...(source ? { source } : {}) }),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    ({ status, headers } = response);
    body = await response.json().catch((error) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
  } catch {
    if (signal?.aborted) throw new TranslateError('CANCELLED');
    throw new TranslateError(timeout.aborted ? 'TIMEOUT' : 'NETWORK');
  }
  if (status !== 200) throw errorFor(status, body, headers);
  return parseTranslations(body, strings.length, source, key);
}

function parseTranslations(body, count, source, key) {
  const list = body?.data?.translations;
  if (!Array.isArray(list) || list.length !== count || list.some((item) => typeof item?.translatedText !== 'string')) {
    throw new TranslateError('BAD_OUTPUT');
  }
  // Translations go to web pages, so an answer that repeats the key must not get any further.
  if (list.some((item) => item.translatedText.includes(key))) throw new TranslateError('BAD_OUTPUT');
  return list.map((item) => ({ html: item.translatedText, detected: source ?? normalizeLanguage(item.detectedSourceLanguage) }));
}

const REASONS = {
  RATE_LIMITED: ['userRateLimitExceeded', 'rateLimitExceeded', 'dailyLimitExceeded', 'quotaExceeded', 'RATE_LIMIT_EXCEEDED'],
  API_DISABLED: ['accessNotConfigured', 'SERVICE_DISABLED'],
  BILLING: ['billingNotEnabled', 'BILLING_DISABLED'],
  BAD_KEY: ['keyInvalid', 'keyExpired', 'API_KEY_INVALID'],
  KEY_RESTRICTED: ['ipRefererBlocked', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
    'API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED'],
};

/** A 403 can mean many things, so the machine-readable reasons decide before the status does. */
function errorFor(status, body, headers) {
  const error = body?.error ?? {};
  const reasons = [...asArray(error.errors), ...asArray(error.details)].map((item) => item?.reason);
  const message = typeof error.message === 'string' ? error.message : '';
  let code = Object.keys(REASONS).find((name) => reasons.some((reason) => REASONS[name].includes(reason)));
  if (status === 429) code = 'RATE_LIMITED';
  else if (status >= 500) code = 'SERVICE';
  else if (/\bbilling\b/i.test(message) && code !== 'RATE_LIMITED') code = 'BILLING';
  else if (!code && /API key (not valid|expired)/i.test(message)) code = 'BAD_KEY';
  code ??= { 401: 'BAD_KEY', 403: 'FORBIDDEN' }[status] ?? 'BAD_REQUEST';
  const seconds = Number(headers?.get('retry-after'));
  return new TranslateError(code, seconds > 0 ? { retryAfterMs: Math.min(seconds, 3600) * 1000 } : {});
}

const asArray = (value) => (Array.isArray(value) ? value : []);
