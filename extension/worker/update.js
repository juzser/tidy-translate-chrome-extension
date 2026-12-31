// Looks for a newer release on GitHub. The answer only decides whether there is a newer
// version number: links are built here, and nothing else of the answer is kept or shown.
import { TranslateError } from '../shared/errors.js';

export const REPOSITORY = 'https://github.com/juzser/tidy-translate-chrome-extension';
const LATEST = 'https://api.github.com/repos/juzser/tidy-translate-chrome-extension/releases/latest';
const INTERVAL_MS = 14 * 24 * 3600 * 1000;
const TIMEOUT_MS = 15_000;

/** `v1.2.3` -> `1.2.3`; anything else -> null. */
export const parseTag = (tag) => (typeof tag === 'string' && /^v(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(tag) ? tag.slice(1) : null);

export function isNewer(version, than) {
  const [a, b] = [version, than].map((text) => text.split('.').map(Number));
  const at = a.findIndex((number, index) => number !== b[index]);
  return at >= 0 && a[at] > b[at];
}

export class Updates {
  #storage;
  #settings;
  #version;
  #isManual;
  #fetch;
  #now;

  /** `isManual` resolves to true when the extension was loaded from a folder; the Chrome Web Store updates by itself. */
  constructor({ storage, settings, version, isManual, fetch = (...args) => globalThis.fetch(...args), now = Date.now }) {
    this.#storage = storage;
    this.#settings = settings;
    this.#version = version;
    this.#isManual = isManual;
    this.#fetch = fetch;
    this.#now = now;
  }

  async #load() {
    return (await this.#storage.get('update')).update ?? {};
  }

  /** What to tell the user: `{ version, url, zip }`, or null. */
  async notice() {
    const { latest, dismissed } = await this.#load();
    // Stored values are checked again: links are made of them.
    if (!parseTag(`v${latest}`) || latest === dismissed || !isNewer(latest, this.#version) || !(await this.#isManual())) return null;
    return {
      version: latest,
      url: `${REPOSITORY}/releases/tag/v${latest}`,
      zip: `${REPOSITORY}/releases/download/v${latest}/tidy-translate-${latest}.zip`,
    };
  }

  /** At most one request every two weeks, and none when the option is off. Never fails. */
  async scheduled() {
    if (!(await this.#settings.get()).checkUpdates || !(await this.#isManual())) return;
    const { checkedAt = 0 } = await this.#load();
    const age = this.#now() - checkedAt;
    if (age >= 0 && age < INTERVAL_MS) return;
    await this.check().catch(() => {});
  }

  /** Asks now. Rejects with an UPDATE_ error. A version that was dismissed is shown again. */
  async check({ again = false } = {}) {
    if (!(await this.#isManual())) return null;
    await this.#storage.set({ update: { ...await this.#load(), checkedAt: this.#now() } }); // a failure also waits for the next turn
    const latest = await this.#ask();
    const { dismissed, ...rest } = await this.#load();
    await this.#storage.set({ update: { ...rest, ...(dismissed && !again ? { dismissed } : {}), latest } });
    return this.notice();
  }

  async #ask() {
    let response;
    let release;
    try {
      response = await this.#fetch(LATEST, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) release = await response.json();
    } catch (error) {
      throw new TranslateError(error instanceof SyntaxError ? 'UPDATE_FAILED' : 'UPDATE_OFFLINE');
    }
    if (response.status === 403 || response.status === 429) throw new TranslateError('UPDATE_RATE_LIMITED');
    const version = parseTag(release?.tag_name);
    if (!version || release.draft || release.prerelease) throw new TranslateError('UPDATE_FAILED');
    return version;
  }

  async dismiss(version) {
    const state = await this.#load();
    if (state.latest === version) await this.#storage.set({ update: { ...state, dismissed: version } });
  }
}
