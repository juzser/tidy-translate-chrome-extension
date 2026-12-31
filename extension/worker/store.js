import { TranslateError } from '../shared/errors.js';
import { isLanguage, normalizeLanguage } from '../shared/languages.js';

/** Runs async functions one after another, so that read-modify-write steps never interleave. */
export function createLock() {
  let tail = Promise.resolve();
  return (action) => {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  };
}

// ---- Settings ----

/** Until the user chooses: the language of the browser and English, or English and Spanish. */
export function defaultSettings(browserLanguage) {
  const own = normalizeLanguage(browserLanguage);
  const primary = isLanguage(own) ? own : 'en';
  return { primary, secondary: otherThan(primary), theme: 'auto', showIcon: true, checkUpdates: true, autoClaude: false, monthlyLimit: 450_000 };
}

const otherThan = (language) => (language === 'en' ? 'es' : 'en');

const VALID = {
  primary: isLanguage,
  secondary: isLanguage,
  theme: (value) => ['auto', 'light', 'dark'].includes(value),
  showIcon: (value) => typeof value === 'boolean',
  checkUpdates: (value) => typeof value === 'boolean',
  autoClaude: (value) => typeof value === 'boolean',
  monthlyLimit: (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000,
};

/** Keeps only known settings with valid values. */
export function cleanSettings(raw, fallback) {
  const clean = { ...fallback };
  for (const name of Object.keys(VALID)) if (VALID[name](raw?.[name])) clean[name] = raw[name];
  if (clean.primary === clean.secondary) {
    // Choosing the other one's language swaps them instead of leaving a useless pair.
    if (raw?.primary === clean.primary && raw?.secondary !== clean.secondary) clean.secondary = fallback.primary;
    else clean.primary = fallback.secondary;
    if (clean.primary === clean.secondary) clean.secondary = otherThan(clean.primary);
  }
  return clean;
}

export class Settings {
  #storage;
  #secured;
  #defaults;
  #lock = createLock();

  /** `secured` settles when content scripts are shut out of the storage. Until then, and if that fails, the key is not touched. */
  constructor(storage, secured, browserLanguage) {
    this.#storage = storage;
    this.#defaults = defaultSettings(browserLanguage);
    this.#secured = Promise.resolve(secured).then(() => true, () => false);
  }

  async #requireSecured() {
    if (!(await this.#secured)) throw new TranslateError('STORAGE_UNSAFE');
  }

  async get() {
    return cleanSettings((await this.#storage.get('settings')).settings, this.#defaults);
  }

  update(patch) {
    return this.#lock(async () => {
      const settings = cleanSettings(patch, await this.get());
      await this.#storage.set({ settings });
      return settings;
    });
  }

  async getKey() {
    await this.#requireSecured();
    const { googleKey } = await this.#storage.get('googleKey');
    return typeof googleKey === 'string' && googleKey ? googleKey : null;
  }

  /** The characters are limited to what fits in an HTTP header; Google decides whether the key is right. */
  async setKey(key) {
    await this.#requireSecured();
    if (typeof key !== 'string' || !/^[\w.~+/=:-]{10,300}$/.test(key.trim())) throw new TranslateError('KEY_FORMAT');
    await this.#storage.set({ googleKey: key.trim() });
  }

  deleteKey() {
    return this.#storage.remove('googleKey');
  }
}

// ---- Monthly character guard ----

const MONTH = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' });

/** Google Cloud counts months in Pacific time. */
export const billingMonth = (now) => MONTH.format(now).slice(0, 7);

/**
 * Characters are written to storage before the request goes out: a stopped service worker
 * can only make the count too high, never too low.
 */
export class Usage {
  #storage;
  #now;
  #lock = createLock();

  constructor(storage, now = Date.now) {
    this.#storage = storage;
    this.#now = now;
  }

  async get() {
    const month = billingMonth(this.#now());
    const { usage } = await this.#storage.get('usage');
    return usage?.month === month && Number.isSafeInteger(usage.chars) && usage.chars >= 0 ? { month, chars: usage.chars } : { month, chars: 0 };
  }

  /** Counts `chars`, or throws LIMIT_REACHED and counts nothing. Returns what `refund` needs. */
  reserve(chars, limit) {
    return this.#lock(async () => {
      const usage = await this.get();
      if (usage.chars + chars > limit) throw new TranslateError('LIMIT_REACHED');
      await this.#storage.set({ usage: { month: usage.month, chars: usage.chars + chars } });
      return { month: usage.month, chars };
    });
  }

  /** Takes a reservation back when Google refused the request, which is then not billed. */
  refund({ month, chars }) {
    return this.#lock(async () => {
      const usage = await this.get();
      if (usage.month === month) await this.#storage.set({ usage: { month, chars: Math.max(0, usage.chars - chars) } });
    });
  }
}
