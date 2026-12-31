// The AI step: hands a message of the protocol to the provider the user chose, and to no other.
import { TranslateError } from '../shared/errors.js';
import { providerOf } from '../shared/providers.js';
import { askApi } from './ai-api.js';
import { needsSetup } from './native.js';
import { claude } from './providers/claude.js';
import { deepseek } from './providers/deepseek.js';
import { gemini } from './providers/gemini.js';
import { gpt } from './providers/gpt.js';
import { aiLimitOf } from './store.js';

export const APIS = { 'claude-api': claude, 'gpt-api': gpt, 'gemini-api': gemini, 'deepseek-api': deepseek };

/** The instructions sent with each request cost something too, so a single word is not counted as five characters. */
export const MIN_CHARS = 500;

/** With one of these as the answer to the request itself, the service did no work and bills nothing. In the middle of an answer it may have. */
const UNBILLED = ['AI_BAD_KEY', 'AI_NO_CREDIT', 'AI_FORBIDDEN', 'AI_BROWSER_BLOCKED', 'AI_NO_MODEL', 'AI_RATE_LIMITED', 'AI_BAD_REQUEST'];

/** What installing the connection again puts right. */
const AFTER_INSTALL = ['HOST_OUTDATED', 'CLAUDE_NOT_FOUND', 'CODEX_NOT_FOUND'];
const HOST_STATES = ['HOST_MISSING', 'HOST_FORBIDDEN', 'HOST_STOPPED', 'HOST_OUTDATED', 'CLAUDE_NOT_FOUND', 'CLAUDE_NOT_LOGGED_IN', 'CODEX_NOT_FOUND', 'CODEX_NOT_LOGGED_IN', 'CODEX_UNSAFE'];
const isHostState = (code) => HOST_STATES.includes(code);

const charsOf = ({ text = '', context, segments = [] }) => text.length + (typeof context === 'string' ? context : context?.title ?? '').length
  + segments.reduce((sum, { parts }) => sum + parts.join('').length, 0);

export class Ai {
  #settings;
  #native;
  #usages;
  #hostState;
  #version;
  #fetch;

  /** `usages`: a Usage per API provider. `hostState`: `get(host)` and `set(host, state)`, what is known about the connection to a CLI. */
  constructor({ settings, native, usages, hostState, version, fetch = (...args) => globalThis.fetch(...args) }) {
    this.#settings = settings;
    this.#native = native;
    this.#usages = usages;
    this.#hostState = hostState;
    this.#version = version;
    this.#fetch = fetch;
  }

  async active() {
    return providerOf((await this.#settings.get()).aiProvider);
  }

  /** Whether a request could work, as far as is known. */
  async isReady({ id, via, host }) {
    if (via === 'host') return !needsSetup(await this.#hostState.get(host));
    return (await this.#settings.getKey(id).catch(() => null)) !== null;
  }

  /**
   * `text` or `batch`, to the active provider. `options.provider`: the one the user saw when asking. If another
   * one is active by now, that one gets nothing: it may be paid, or nobody the user wants to send this text to.
   */
  async request(message, options = {}) {
    const provider = await this.active();
    if (options.provider !== provider.id) throw new TranslateError('PROVIDER_CHANGED');
    return provider.via === 'host' ? this.askHost(provider, message, options) : this.#askApi(provider, message, options);
  }

  /** Asks the host whether a CLI works; also makes it start what it keeps waiting. Resolves with 'OK' or an error code. */
  async checkHost({ host }) {
    let state = await this.#pingHost(host);
    // A host that was started before the user updated the connection goes on running as it was.
    if (AFTER_INSTALL.includes(state) && this.#native.restart()) state = await this.#pingHost(host);
    await this.#hostState.set(host, state);
    return state;
  }

  async #pingHost(host) {
    try {
      const { claude, providers = {}, version } = await this.#native.request({ type: 'ping', ...(host === 'claude' ? {} : { provider: host }) });
      if (host === 'claude' && !claude) return 'CLAUDE_NOT_FOUND';
      return version === this.#version && (host === 'claude' || Object.hasOwn(providers, host)) ? 'OK' : 'HOST_OUTDATED';
    } catch (error) {
      return error.code;
    }
  }

  /** One short real translation, for the button in the options. */
  async test(id) {
    await this.#askApi(providerOf(id), { type: 'text', text: 'Hello', primary: 'es', secondary: 'en' }, {});
  }

  /** `provider.host`: an older host would ignore a name it does not know and answer with Claude. */
  async askHost({ host }, message, options) {
    try {
      let request = message;
      if (host !== 'claude') {
        const { providers = {} } = await this.#native.request({ type: 'ping', provider: host }, { signal: options.signal });
        if (!Object.hasOwn(providers, host)) throw new TranslateError('HOST_OUTDATED');
        request = { ...message, provider: host };
      }
      const reply = await this.#native.request(request, options);
      // A translation does not tell the version, so "outdated" stays.
      if (await this.#hostState.get(host) !== 'HOST_OUTDATED') await this.#hostState.set(host, 'OK');
      return reply;
    } catch (error) {
      if (isHostState(error.code)) await this.#hostState.set(host, error.code);
      throw error;
    }
  }

  async #askApi({ id }, message, { onDelta, signal }) {
    const key = await this.#settings.getKey(id);
    if (!key) throw new TranslateError('AI_NO_KEY');
    const ask = async () => {
      if (signal?.aborted) throw new TranslateError('CANCELLED');
      const limit = aiLimitOf(await this.#settings.get(), id);
      const reservation = await this.#usages[id].reserve(Math.max(MIN_CHARS, charsOf(message)), limit)
        .catch((error) => { throw error.code === 'LIMIT_REACHED' ? new TranslateError('AI_LIMIT_REACHED') : error; });
      try {
        return await askApi(APIS[id], message, { key, onDelta, signal, fetch: this.#fetch });
      } catch (error) {
        if (error.isRefused && UNBILLED.includes(error.code)) await this.#usages[id].refund(reservation);
        throw error;
      }
    };
    const orBadOutput = (error) => { throw error.code === 'AI_BLANK' ? new TranslateError('AI_BAD_OUTPUT') : error; };
    try {
      return await ask();
    } catch (error) {
      if (error.code !== 'AI_BLANK') throw error;
      return ask().catch(orBadOutput); // some services answer with nothing now and then; once more usually helps
    }
  }
}
