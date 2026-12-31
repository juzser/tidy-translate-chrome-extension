import { TranslateError, toErrorReply } from '../shared/errors.js';
import { isLanguage, normalizeLanguage, targetFor } from '../shared/languages.js';
import { GOOGLE_LIMITS, googleTranslate } from './google.js';
import { decodeSegment, encodeSegment, fitSpacing, splitLong } from './markers.js';

/** From LIMITS in the protocol, with some room left. */
export const AI_LIMITS = { chars: 7500, segments: 200, parts: 500, textChars: 5000, contextChars: 1000 };

/** Marker tags add characters, so a single piece of text stays well below the request limit. */
const PIECE_CHARS = 4000;

const HAS_LETTER = /\p{L}/u;
const sizeOf = ({ parts }) => parts.reduce((sum, part) => sum + part.length, 0);

/** Splits a list into groups that respect a size and a count limit; an oversized item gets its own group. */
export function pack(items, size, maxSize, maxCount) {
  const groups = [];
  let total = Infinity;
  for (const item of items) {
    const itemSize = size(item);
    if (total + itemSize > maxSize || groups.at(-1).length >= maxCount) {
      groups.push([]);
      total = 0;
    }
    groups.at(-1).push(item);
    total += itemSize;
  }
  return groups;
}

/** Translates with Google (`google`) or the active AI provider (`ai`). Knows about Google's cost guard and the engines' limits. */
export class Translator {
  #settings;
  #usage;
  #ai;
  #limiter;
  #cooldown;
  #pacer;
  #google;

  constructor({ settings, usage, ai, limiter, cooldown, pacer, google = googleTranslate }) {
    this.#settings = settings;
    this.#usage = usage;
    this.#ai = ai;
    this.#limiter = limiter;
    this.#cooldown = cooldown;
    this.#pacer = pacer;
    this.#google = google;
  }

  // ---- Selected text ----

  /** Returns `{ text, detected, target, engine }`. */
  async text({ text, engine, provider, source, target, context }, { onDelta, signal } = {}) {
    const { primary, secondary } = await this.#settings.get();
    const forced = target ?? (source && targetFor(source, { primary, secondary }));
    if (forced && forced === source) throw new TranslateError('SAME_LANGUAGE');
    if (engine === 'ai') {
      if (text.length > AI_LIMITS.textChars) throw new TranslateError('TOO_LONG');
      const reply = await this.#ai.request({ type: 'text', text, primary, secondary, source, target: forced, context }, { provider, onDelta, signal });
      return { text: reply.text, detected: normalizeLanguage(reply.detected), target: reply.target, engine };
    }
    const translateTo = async (to, from) => {
      const { results, error } = await this.segments({ segments: [{ id: 0, parts: [text], pre: true }], target: to, source: from, engine }, { urgent: true, signal });
      if (error) throw error;
      return { text: results[0].parts?.[0] ?? text, detected: results[0].detected ?? from ?? null, target: to, engine };
    };
    if (forced) return translateTo(forced, source);
    const result = await translateTo(primary);
    return result.detected === primary ? translateTo(secondary, primary) : result;
  }

  // ---- Page segments ----

  /**
   * Translates `[{ id, parts, keep?, pre? }]`. Every segment gets a result: `{ id, parts }`,
   * `{ id, same: true }` when it is already in the target language, or `{ id, failed: true }`.
   * After an error the finished segments are still returned, next to `error`.
   * `budget` is asked before anything is sent; it limits what a page can cause by itself.
   */
  async segments({ segments, target, source, engine, provider, title }, { urgent = false, signal, budget } = {}) {
    const results = new Map();
    const failures = [];
    const run = engine === 'ai' ? this.#aiGroup : this.#googleGroup;
    const limits = engine === 'ai'
      ? [sizeOf, AI_LIMITS.chars, AI_LIMITS.segments]
      : [(segment) => encodeSegment(segment).length, GOOGLE_LIMITS.chars, GOOGLE_LIMITS.strings];
    await Promise.all(pack(segments, ...limits).map(async (group) => {
      try {
        const translated = await run.call(this, group, { target, source, provider, title, urgent, signal, budget });
        group.forEach(({ id }, index) => results.set(id, { ...translated[index], id }));
      } catch (error) {
        failures.push(error instanceof TranslateError ? error : new TranslateError('INTERNAL'));
      }
    }));
    return {
      results: segments.map(({ id }) => results.get(id) ?? { id, failed: true }),
      error: failures[0],
    };
  }

  async #googleGroup(segments, options) {
    const whole = segments.filter((segment) => encodeSegment(segment).length <= GOOGLE_LIMITS.chars);
    const answers = new Map();
    if (whole.length > 0) {
      const replies = await this.#callGoogle(whole.map(encodeSegment), options);
      whole.forEach((segment, index) => {
        const { html, detected } = replies[index];
        if (detected === options.target) answers.set(segment, { same: true, detected });
        else {
          const parts = decodeSegment(html, segment, options.target);
          if (parts) answers.set(segment, { parts, detected });
        }
      });
    }
    // Too long, or the markers came back in an order the page's nodes cannot follow.
    const loose = segments.filter((segment) => !answers.has(segment));
    const jobs = await this.#translateLoose(loose, options, async (strings) => {
      const groups = pack(strings, (html) => html.length, GOOGLE_LIMITS.chars, GOOGLE_LIMITS.strings);
      return (await Promise.all(groups.map((group) => this.#callGoogle(group, options)))).flat();
    });
    return segments.map((segment) => answers.get(segment) ?? jobs.get(segment));
  }

  /** Translates each part on its own, cutting long ones, and puts the segment together again. */
  async #translateLoose(segments, { target }, translate) {
    const result = new Map();
    if (segments.length === 0) return result;
    const pieces = [];
    for (const segment of segments) {
      segment.parts.forEach((part, index) => {
        if (segment.keep?.includes(index) || !HAS_LETTER.test(part)) return;
        for (const text of splitLong(part, PIECE_CHARS)) pieces.push({ segment, index, text, single: { parts: [text], pre: segment.pre } });
      });
    }
    const replies = await translate(pieces.map(({ single }) => encodeSegment(single)));
    for (const segment of segments) {
      const translated = segment.parts.map((part) => part);
      const languages = new Set();
      segment.parts.forEach((part, index) => {
        const own = pieces.flatMap((piece, at) => (piece.segment === segment && piece.index === index ? [{ ...piece, ...replies[at] }] : []));
        if (own.length === 0) return;
        own.forEach(({ detected }) => languages.add(detected));
        translated[index] = own.map(({ text, single, html, detected }) => (detected === target ? text : decodeSegment(html, single, target)[0])).join('');
      });
      const detected = [...languages].find((code) => code !== target) ?? target;
      result.set(segment, languages.size === 1 && languages.has(target) ? { same: true, detected } : { parts: translated, detected });
    }
    return result;
  }

  /** The only place that talks to Google for users' text: guard first, then the request. */
  #callGoogle(strings, { target, source, urgent, signal, budget }) {
    return this.#limiter.run(async () => {
      if (signal?.aborted) throw new TranslateError('CANCELLED');
      const key = await this.#settings.getKey();
      if (!key) throw new TranslateError('NO_KEY');
      await this.#cooldown.check();
      await this.#pacer.wait({ urgent });
      const ticket = await this.#cooldown.check();
      if (signal?.aborted) throw new TranslateError('CANCELLED');
      const chars = strings.reduce((sum, text) => sum + text.length, 0);
      await budget?.spend('google', chars);
      const { monthlyLimit } = await this.#settings.get();
      const reservation = await this.#usage.reserve(chars, monthlyLimit);
      try {
        const replies = await this.#google({ strings, target, source, key, signal });
        await this.#cooldown.succeeded(ticket);
        return replies;
      } catch (error) {
        const refused = !['NETWORK', 'TIMEOUT', 'CANCELLED', 'SERVICE', 'BAD_OUTPUT'].includes(error.code);
        if (refused) {
          await this.#usage.refund(reservation);
          await budget?.giveBack('google', chars);
        }
        if (error.code === 'RATE_LIMITED') throw await this.#cooldown.refused(error.retryAfterMs);
        throw error;
      }
    }, { urgent });
  }

  /** One tiny real translation. Ignores the pause after a rate limit: the user asked for it. */
  async testKey(key) {
    const { monthlyLimit } = await this.#settings.get();
    const strings = ['Hello'];
    const { ticket } = this.#cooldown;
    const reservation = await this.#usage.reserve(strings[0].length, monthlyLimit);
    try {
      await this.#google({ strings, target: 'es', key });
      await this.#cooldown.succeeded(ticket);
      return { ok: true };
    } catch (error) {
      if (!['NETWORK', 'TIMEOUT', 'SERVICE', 'BAD_OUTPUT'].includes(error.code)) await this.#usage.refund(reservation);
      return { ok: false, error: toErrorReply(error) };
    }
  }

  async #aiGroup(segments, options) {
    const { target, title, provider, signal, budget } = options;
    const fits = (segment) => sizeOf(segment) <= AI_LIMITS.chars && segment.parts.length <= AI_LIMITS.parts;
    const ask = async (list) => {
      await budget?.spend('ai', list.reduce((sum, segment) => sum + sizeOf(segment), 0));
      const reply = await this.#ai.request({ type: 'batch', target, segments: list.map(({ parts }, id) => ({ id, parts })), context: { title: String(title ?? '').slice(0, 300) } }, { provider, signal });
      return new Map(reply.segments.map(({ id, parts }) => [id, parts]));
    };
    const answers = new Map();
    const whole = segments.filter(fits);
    if (whole.length > 0) {
      const replies = await ask(whole);
      whole.forEach((segment, index) => {
        const parts = replies.get(index);
        answers.set(segment, parts ? { parts: fitSpacing(segment.parts, parts, target, segment.keep) } : { failed: true });
      });
    }
    for (const segment of segments.filter((item) => !fits(item))) {
      const pieces = segment.parts.flatMap((part, index) => (segment.keep?.includes(index) || !HAS_LETTER.test(part)
        ? [] : splitLong(part, PIECE_CHARS).map((text) => ({ index, parts: [text] }))));
      const translated = new Array(pieces.length);
      for (const group of pack(pieces.map((piece, at) => ({ ...piece, at })), sizeOf, AI_LIMITS.chars, AI_LIMITS.segments)) {
        const replies = await ask(group);
        group.forEach(({ at, parts }, index) => { translated[at] = replies.has(index) ? fitSpacing(parts, replies.get(index), target)[0] : null; });
      }
      answers.set(segment, translated.includes(null) ? { failed: true } : {
        parts: segment.parts.map((part, index) => pieces.map((piece, at) => (piece.index === index ? translated[at] : '')).join('') || part),
      });
    }
    return segments.map((segment) => answers.get(segment));
  }
}

// ---- Requests from content scripts ----

const MAX_TEXT_CHARS = 20_000;
const MAX_SEGMENTS = 200;
const MAX_PARTS = 5000;
const MAX_BATCH_CHARS = 500_000;

const ensure = (condition) => {
  if (!condition) throw new TranslateError('BAD_REQUEST');
};
const isEngine = (engine) => engine === 'google' || engine === 'ai';
/** Every request for the AI names the provider that the user saw. */
const isAsker = ({ engine, provider }) => isEngine(engine) && (engine === 'google' || typeof provider === 'string');
const providerIn = ({ engine, provider }) => (engine === 'ai' ? provider : undefined);

/** Copies only known, valid fields; content scripts share a process with untrusted pages. */
export function cleanTextRequest(raw) {
  ensure(raw && typeof raw.text === 'string' && HAS_LETTER.test(raw.text) && isAsker(raw));
  if (raw.text.length > MAX_TEXT_CHARS) throw new TranslateError('TOO_LONG');
  for (const name of ['source', 'target']) ensure(raw[name] === undefined || isLanguage(raw[name]));
  ensure(raw.context === undefined || typeof raw.context === 'string');
  return { text: raw.text, engine: raw.engine, provider: providerIn(raw), source: raw.source, target: raw.target, context: raw.context?.slice(0, AI_LIMITS.contextChars) };
}

export function cleanSegmentsRequest(raw) {
  ensure(raw && Array.isArray(raw.segments) && raw.segments.length > 0 && raw.segments.length <= MAX_SEGMENTS);
  ensure(isLanguage(raw.target) && isAsker(raw));
  let chars = 0;
  const ids = new Set();
  const segments = raw.segments.map((segment) => {
    ensure(segment && Number.isSafeInteger(segment.id) && !ids.has(segment.id));
    ids.add(segment.id);
    ensure(Array.isArray(segment.parts) && segment.parts.length > 0 && segment.parts.length <= MAX_PARTS);
    ensure(segment.parts.every((part) => typeof part === 'string'));
    chars += sizeOf(segment);
    ensure(HAS_LETTER.test(segment.parts.join('')));
    const keep = segment.keep ?? [];
    ensure(Array.isArray(keep) && keep.every((index) => Number.isInteger(index) && index >= 0 && index < segment.parts.length));
    const { paths = segment.parts.map(() => []), links = [] } = segment;
    const isIds = (list) => Array.isArray(list) && list.length <= 100 && list.every((id) => Number.isInteger(id) && id > 0 && id <= 100_000);
    ensure(Array.isArray(paths) && paths.length === segment.parts.length && paths.every(isIds));
    ensure(Array.isArray(links) && links.length <= 100_000 && links.every(Number.isInteger));
    return { id: segment.id, parts: segment.parts, keep, pre: segment.pre === true, paths, links };
  });
  ensure(chars <= MAX_BATCH_CHARS);
  return { segments, target: raw.target, engine: raw.engine, provider: providerIn(raw), title: typeof raw.title === 'string' ? raw.title : '' };
}
