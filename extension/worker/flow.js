import { TranslateError } from '../shared/errors.js';
import { createLock } from './store.js';

/** Runs at most `max` tasks at once; urgent ones (the card) overtake waiting ones (the page). */
export class Limiter {
  #max;
  #running = 0;
  #waiting = [];

  constructor(max) {
    this.#max = max;
  }

  async run(task, { urgent = false } = {}) {
    if (this.#running >= this.#max) {
      await new Promise((resolve) => {
        if (urgent) this.#waiting.splice(this.#waiting.findIndex((item) => !item.urgent) >>> 0, 0, { urgent, resolve });
        else this.#waiting.push({ urgent, resolve });
      });
    } else {
      this.#running++;
    }
    try {
      return await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next.resolve(); // hands its place over
      else this.#running--;
    }
  }
}

/** Keeps a distance between the starts of calls: Google refuses bursts of small calls. Urgent ones do not wait. */
export class Pacer {
  #gapMs;
  #next = 0;

  constructor(gapMs = 500) {
    this.#gapMs = gapMs;
  }

  async wait({ urgent = false } = {}) {
    const now = Date.now();
    const at = urgent ? now : Math.max(now, this.#next);
    this.#next = Math.max(this.#next, at + this.#gapMs);
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
  }
}

const FIRST_PAUSE_MS = 12_000;
const LONGEST_PAUSE_MS = 300_000;

/**
 * After a rate limit nothing is sent until the pause is over; each further refusal doubles it.
 * The state is stored, so a restarted service worker does not start hammering again.
 */
export class Cooldown {
  #storage;
  #now;
  #state;
  #refusals = 0;

  constructor(storage, now = Date.now) {
    this.#storage = storage;
    this.#now = now;
  }

  async #load() {
    return (this.#state ??= (await this.#storage.get('cooldown')).cooldown ?? { until: 0, step: 0 });
  }

  /** Throws during a pause. Returns a ticket that says what the call to come already knows. */
  async check() {
    const { until } = await this.#load();
    if (until > this.#now()) throw new TranslateError('RATE_LIMITED', { retryAfterMs: until - this.#now() });
    return this.ticket;
  }

  get ticket() {
    return this.#refusals;
  }

  /** Requests that were already under way when the pause began do not lengthen it. */
  async refused(retryAfterMs) {
    this.#refusals++;
    const state = await this.#load();
    if (state.until <= this.#now()) {
      state.until = this.#now() + (retryAfterMs ?? Math.min(FIRST_PAUSE_MS * 2 ** state.step, LONGEST_PAUSE_MS));
      state.step = Math.min(state.step + 1, 10);
      await this.#storage.set({ cooldown: { ...state } });
    }
    return new TranslateError('RATE_LIMITED', { retryAfterMs: state.until - this.#now() });
  }

  /** Only a call that was sent after the latest refusal shows that Google accepts calls again. */
  async succeeded(ticket) {
    const state = await this.#load();
    if (ticket !== this.#refusals || (state.step === 0 && state.until === 0)) return;
    this.#state = { until: 0, step: 0 };
    await this.#storage.set({ cooldown: this.#state });
  }
}

/** Characters sent for one tab since its user last asked for something. */
export const PAGE_BUDGET = { google: 60_000, claude: 30_000 };

/**
 * Stops page translation when a page keeps producing new text by itself. Counts all frames of
 * a tab together. The state is stored, so a restarted service worker does not start again at 0.
 */
export class Budget {
  #storage;
  #limits;
  #lock = createLock();

  constructor(storage, limits = PAGE_BUDGET) {
    this.#storage = storage;
    this.#limits = limits;
  }

  async #load(tabId) {
    const name = `budget:${tabId}`;
    return (await this.#storage.get(name))[name] ?? { google: 0, claude: 0, paused: false };
  }

  #save(tabId, state) {
    return this.#storage.set({ [`budget:${tabId}`]: state });
  }

  /** Counts characters about to be sent, or throws PAUSED. The pause lasts until `renew`. */
  spend(tabId, engine, chars) {
    return this.#lock(async () => {
      const state = await this.#load(tabId);
      if (!state.paused && state[engine] + chars <= this.#limits[engine]) return this.#save(tabId, { ...state, [engine]: state[engine] + chars });
      if (!state.paused) await this.#save(tabId, { ...state, paused: true });
      throw new TranslateError('PAUSED');
    });
  }

  giveBack(tabId, engine, chars) {
    return this.#lock(async () => {
      const state = await this.#load(tabId);
      await this.#save(tabId, { ...state, [engine]: Math.max(0, state[engine] - chars) });
    });
  }

  async isPaused(tabId) {
    return (await this.#load(tabId)).paused;
  }

  /** The user did something on this tab, or the tab is gone. */
  renew(tabId) {
    return this.#lock(() => this.#storage.remove(`budget:${tabId}`));
  }
}
