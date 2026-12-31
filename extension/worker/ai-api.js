// Asks an AI service with the user's key: one streamed answer to one `text` or `batch` message of
// the protocol that the native host uses too. What differs between services is in providers/.
import { SYSTEM_PROMPTS, TextOutput, buildContent, parseBatchOutput } from '../shared/ai/protocol.mjs';
import { TranslateError } from '../shared/errors.js';

const TIMEOUT_MS = 60_000;
/** Far above any translation of the texts we send; it ends an answer that never stops. */
const MAX_TOKENS = 16_000;

const BY_STATUS = {
  401: 'AI_BAD_KEY', 402: 'AI_NO_CREDIT', 403: 'AI_FORBIDDEN', 404: 'AI_NO_MODEL', 408: 'AI_TIMEOUT', 429: 'AI_RATE_LIMITED', 504: 'AI_TIMEOUT',
};

/** Splits a stream of server-sent events, cut anywhere, into the data of each event. Comments and names are skipped. */
export function createEventReader(onData) {
  let rest = '';
  let data = [];
  const onLine = (line) => {
    if (line === '' && data.length > 0) {
      onData(data.join('\n'));
      data = [];
    } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
  };
  return (chunk) => {
    const lines = (rest + chunk).split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop();
    lines.forEach(onLine);
  };
}

function parse(data) {
  if (data === '[DONE]') return data;
  try {
    const event = JSON.parse(data);
    if (typeof event === 'object' && event !== null) return event;
  } catch { /* below */ }
  throw new TranslateError('AI_BAD_OUTPUT');
}

/**
 * Resolves with the same answer as the host: `{ text, detected, target }` or `{ segments, failed }`.
 * An error has a code only; what the service wrote may repeat the key or the text.
 */
export async function askApi(api, message, { key, onDelta, onUsage, signal, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = new AbortController(); // ends the request, and what it costs, as soon as the answer is of no use
  try {
    const response = await fetch(api.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...api.headers(key) },
      body: JSON.stringify(api.body({ system: SYSTEM_PROMPTS[message.type], content: buildContent(message), maxTokens: MAX_TOKENS })),
      credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([timeout, stop.signal, ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw await refusal(api, response);
    return await readAnswer(api, response, message, { key, onDelta, onUsage });
  } catch (error) {
    if (signal?.aborted) throw new TranslateError('CANCELLED');
    if (timeout.aborted) throw new TranslateError('AI_TIMEOUT');
    if (error instanceof TranslateError) throw error;
    throw new TranslateError(error?.code === 'BAD_OUTPUT' ? 'AI_BAD_OUTPUT' : 'AI_NETWORK');
  } finally {
    stop.abort();
  }
}

async function refusal(api, response) {
  const body = await response.json().catch(() => null);
  const code = api.errorCode(response.status, typeof body === 'object' && body !== null ? body : {})
    ?? BY_STATUS[response.status] ?? (response.status >= 500 ? 'AI_SERVICE' : 'AI_BAD_REQUEST');
  const seconds = Number(response.headers.get('retry-after'));
  return new TranslateError(code, { isRefused: true, ...(code === 'AI_RATE_LIMITED' && seconds > 0 ? { retryAfterMs: Math.min(seconds, 3600) * 1000 } : {}) });
}

async function readAnswer(api, response, message, { key, onDelta, onUsage }) {
  let all = '';
  let isDone = false;
  const output = message.type === 'text' ? new TextOutput(message, (text) => onDelta?.(text)) : null;
  const read = createEventReader((data) => {
    if (isDone) return;
    const { text, usage, error, done } = api.read(parse(data));
    if (usage) onUsage?.(usage);
    if (typeof text === 'string' && text !== '') {
      all += text;
      // Answers go to web pages, so one that repeats the key must not get any further.
      if (all.includes(key)) throw new TranslateError('AI_BAD_OUTPUT');
      if (all.trim() !== '') output?.push(text);
    }
    if (error) throw new TranslateError(error);
    isDone = Boolean(done);
  });
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  for (let part = await reader.read(); !part.done && !isDone; part = isDone ? part : await reader.read()) read(decoder.decode(part.value, { stream: true }));
  if (!isDone) read('\n\n'); // the last event may lack its empty line
  if (!isDone) throw new TranslateError('AI_NETWORK'); // cut off
  if (all.trim() === '') throw new TranslateError('AI_BLANK');
  return output ? output.end() : parseBatchOutput(all, message.segments);
}
