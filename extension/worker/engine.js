// The one rule for everything that means "just translate": the icon, the shortcuts, the menu, the page button.
import { PROVIDERS, providerOf } from '../shared/providers.js';

export class Engines {
  #settings;
  #hostState;

  /** `hostState`: `get(host)`, and `hasWorked(host)`, whether the connection to a CLI ever worked. */
  constructor({ settings, hostState }) {
    this.#settings = settings;
    this.#hostState = hostState;
  }

  /**
   * Whether the user may switch it on. A connection of another version counts: it usually works, and `askHost`
   * sends nothing to one that does not know the CLI.
   */
  async isSetUp({ id, via, host }) {
    if (via === 'api') return (await this.#settings.getKey(id).catch(() => null)) !== null;
    return ['OK', 'HOST_OUTDATED'].includes(await this.#hostState.get(host));
  }

  /**
   * Google if there is a key, else the active AI, else null. It never depends on whether Google works: a key that
   * fails must not lead to a paid AI. An AI that is broken now stays the one, so that its own error is shown.
   */
  async first() {
    // Storage that cannot be protected is reported by the request to Google.
    if (await this.#settings.getKey().catch(() => true)) return { engine: 'google' };
    const provider = providerOf((await this.#settings.get()).aiProvider);
    return await this.isSetUp(provider) || await this.#wasChosen(provider) ? { engine: 'ai', provider: provider.id } : null;
  }

  /** Every provider except the first one is only active because the user switched it on. */
  async #wasChosen({ id, host }) {
    if (id !== PROVIDERS[0].id || await this.#hostState.hasWorked(host)) return true;
    return ![null, 'HOST_MISSING', 'HOST_FORBIDDEN'].includes(await this.#hostState.get(host));
  }
}
