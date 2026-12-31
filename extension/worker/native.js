import { TranslateError } from '../shared/errors.js';

export const HOST_NAME = 'com.chrome_translate_ext.host';

const IDLE_MS = 5 * 60_000;
/** The host's codes for what went wrong with a CLI, as the ones that have a message. */
const HOST_CODES = {
  BAD_REQUEST: 'AI_BAD_REQUEST', TIMEOUT: 'AI_TIMEOUT', BAD_OUTPUT: 'AI_BAD_OUTPUT', RATE_LIMITED: 'CLI_LIMIT', UNKNOWN_PROVIDER: 'HOST_OUTDATED',
  CLAUDE_NOT_FOUND: 'CLAUDE_NOT_FOUND', NOT_LOGGED_IN: 'CLAUDE_NOT_LOGGED_IN',
  CODEX_NOT_FOUND: 'CODEX_NOT_FOUND', CODEX_NOT_LOGGED_IN: 'CODEX_NOT_LOGGED_IN', CODEX_UNSAFE: 'CODEX_UNSAFE', CODEX_STOPPED: 'CODEX_STOPPED',
};

/** Whether the user has to install something before a request can work. */
export const needsSetup = (hostState) => ['HOST_MISSING', 'HOST_FORBIDDEN', 'CLAUDE_NOT_FOUND', 'CODEX_NOT_FOUND'].includes(hostState);

/** Requests to the native host over one shared port, opened when needed and closed when idle. */
export class NativeClient {
  #connect;
  #lastError;
  #idleMs;
  #port = null;
  #pending = new Map();
  #nextId = 1;
  #idleTimer;

  constructor({
    connect = () => chrome.runtime.connectNative(HOST_NAME),
    lastError = () => chrome.runtime.lastError?.message,
    idleMs = IDLE_MS,
  } = {}) {
    this.#connect = connect;
    this.#lastError = lastError;
    this.#idleMs = idleMs;
  }

  /** Resolves with the final message. A host that died before answering is started again once. */
  async request(message, { onDelta, signal } = {}) {
    let answered = false;
    const attempt = () => this.#send(message, (text) => {
      answered = true;
      onDelta?.(text);
    }, signal);
    try {
      return await attempt();
    } catch (error) {
      if (error.code !== 'HOST_STOPPED' || answered || signal?.aborted) throw error;
      return attempt();
    }
  }

  #send(message, onDelta, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new TranslateError('CANCELLED'));
      const id = this.#nextId++;
      const finish = (settle, value) => {
        this.#pending.delete(id);
        signal?.removeEventListener('abort', cancel);
        this.#restIfIdle();
        settle(value);
      };
      const cancel = () => {
        this.#post({ id, type: 'cancel' });
        finish(reject, new TranslateError('CANCELLED'));
      };
      this.#pending.set(id, { onDelta, resolve: (value) => finish(resolve, value), reject: (error) => finish(reject, error) });
      signal?.addEventListener('abort', cancel);
      clearTimeout(this.#idleTimer);
      this.#post({ ...message, id });
    });
  }

  #post(message) {
    try {
      this.#open().postMessage(message);
    } catch {
      this.#pending.get(message.id)?.reject(new TranslateError('HOST_STOPPED'));
    }
  }

  #open() {
    if (this.#port) return this.#port;
    const port = this.#connect();
    this.#port = port;
    port.onMessage.addListener((message) => this.#onMessage(message));
    port.onDisconnect.addListener(() => {
      const reason = this.#lastError() ?? '';
      if (this.#port === port) this.#port = null;
      const code = /not found/i.test(reason) ? 'HOST_MISSING' : /forbidden/i.test(reason) ? 'HOST_FORBIDDEN' : 'HOST_STOPPED';
      for (const { reject } of [...this.#pending.values()]) reject(new TranslateError(code));
    });
    return port;
  }

  #onMessage(message) {
    const request = this.#pending.get(message?.id);
    if (!request) return;
    if (message.type === 'delta') request.onDelta(String(message.text));
    else if (message.type === 'error') request.reject(new TranslateError(Object.hasOwn(HOST_CODES, message.code) ? HOST_CODES[message.code] : 'CLI_FAILED'));
    else request.resolve(message);
  }

  /** Lets the next request start the host anew, as it is installed now. False while the host is busy. */
  restart() {
    if (this.#pending.size > 0) return false;
    clearTimeout(this.#idleTimer);
    this.#port?.disconnect();
    this.#port = null;
    return true;
  }

  /** An open port keeps the service worker and two waiting CLI processes alive. */
  #restIfIdle() {
    if (this.#pending.size > 0) return;
    clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => {
      this.#port?.disconnect();
      this.#port = null;
    }, this.#idleMs);
  }
}
