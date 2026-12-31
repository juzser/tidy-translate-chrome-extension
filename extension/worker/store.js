import { TranslateError } from '../shared/errors.js';
import { isLanguage, normalizeLanguage } from '../shared/languages.js';
import { PROVIDERS, providerOf } from '../shared/providers.js';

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
  return { primary, secondary: otherThan(primary), theme: 'auto', showIcon: true, checkUpdates: true, aiProvider: PROVIDERS[0].id, autoAi: false, monthlyLimit: 450_000, aiLimits: {} };
}

const otherThan = (language) => (language === 'en' ? 'es' : 'en');

const isLimit = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;

/** For each provider that is paid by use. Low on purpose; docs/PROVIDERS.md says what it can cost. */
export const AI_MONTHLY_LIMIT = 300_000;
export const aiLimitOf = ({ aiLimits }, id) => aiLimits[id] ?? AI_MONTHLY_LIMIT;

const VALID = {
  primary: isLanguage,
  secondary: isLanguage,
  theme: (value) => ['auto', 'light', 'dark'].includes(value),
  showIcon: (value) => typeof value === 'boolean',
  checkUpdates: (value) => typeof value === 'boolean',
  aiProvider: (value) => providerOf(value) !== undefined,
  autoAi: (value) => typeof value === 'boolean',
  monthlyLimit: isLimit,
};

/** Keeps only known settings with valid values. */
export function cleanSettings(raw, fallback) {
  const clean = { ...fallback };
  for (const name of Object.keys(VALID)) if (VALID[name](raw?.[name])) clean[name] = raw[name];
  if (raw?.autoAi === undefined && typeof raw?.autoClaude === 'boolean') clean.autoAi = raw.autoClaude; // its name before there were other providers
  const limits = Object.entries(raw?.aiLimits ?? {}).filter(([id, value]) => providerOf(id) && isLimit(value));
  clean.aiLimits = { ...fallback.aiLimits, ...Object.fromEntries(limits) };
  if (clean.primary === clean.secondary) {
    // Choosing the other one's language swaps them instead of leaving a useless pair.
    if (raw?.primary === clean.primary && raw?.secondary !== clean.secondary) clean.secondary = fallback.primary;
    else clean.primary = fallback.secondary;
    if (clean.primary === clean.secondary) clean.secondary = otherThan(clean.primary);
  }
  return clean;
}

const keyName = (id) => (id === undefined ? 'googleKey' : `key:${id}`);
/** These manage a whole organization: far too powerful to keep in a browser. */
const ADMIN = /^sk-(?:ant-)?admin/;
/** Prefixes that belong to one service only. A plain `sk-` key can be from OpenAI or DeepSeek. */
const OWNERS = [['sk-ant-', ['claude-api']], ['sk-proj-', ['gpt-api']], ['sk-svcacct-', ['gpt-api']], ['sk-', ['claude-api', 'gpt-api', 'deepseek-api']], ['AIza', [undefined, 'gemini-api']]];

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

  /** `id`: a provider, or nothing for Google Cloud Translation. */
  async getKey(id) {
    await this.#requireSecured();
    const name = keyName(id);
    const { [name]: key } = await this.#storage.get(name);
    return typeof key === 'string' && key ? key : null;
  }

  /** The characters are limited to what fits in an HTTP header; the service decides whether the key is right. */
  async setKey(key, id) {
    await this.#requireSecured();
    if (typeof key !== 'string' || !/^[\w.~+/=:-]{10,300}$/.test(key.trim())) throw new TranslateError('KEY_FORMAT');
    if (ADMIN.test(key.trim())) throw new TranslateError('KEY_ADMIN');
    // A key pasted into the wrong field would be sent to another company.
    if (OWNERS.some(([prefix, owners]) => key.trim().startsWith(prefix) && !owners.includes(id))) throw new TranslateError('KEY_OTHER');
    await this.#storage.set({ [keyName(id)]: key.trim() });
  }

  deleteKey(id) {
    return this.#storage.remove(keyName(id));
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
  #name;
  #lock = createLock();

  /** `id`: a provider, or nothing for Google Cloud Translation. */
  constructor(storage, now = Date.now, id = undefined) {
    this.#storage = storage;
    this.#now = now;
    this.#name = id === undefined ? 'usage' : `usage:${id}`;
  }

  async get() {
    const month = billingMonth(this.#now());
    const { [this.#name]: usage } = await this.#storage.get(this.#name);
    return usage?.month === month && Number.isSafeInteger(usage.chars) && usage.chars >= 0 ? { month, chars: usage.chars } : { month, chars: 0 };
  }

  /** Counts `chars`, or throws LIMIT_REACHED and counts nothing. Returns what `refund` needs. */
  reserve(chars, limit) {
    return this.#lock(async () => {
      const usage = await this.get();
      if (usage.chars + chars > limit) throw new TranslateError('LIMIT_REACHED');
      await this.#storage.set({ [this.#name]: { month: usage.month, chars: usage.chars + chars } });
      return { month: usage.month, chars };
    });
  }

  /** Takes a reservation back when the service refused the request, which is then not billed. */
  refund({ month, chars }) {
    return this.#lock(async () => {
      const usage = await this.get();
      if (usage.month === month) await this.#storage.set({ [this.#name]: { month, chars: Math.max(0, usage.chars - chars) } });
    });
  }
}

// ---- Languages chosen lately ----

const MAX_RECENT = 3;

export class RecentLanguages {
  #storage;
  #lock = createLock();

  constructor(storage) {
    this.#storage = storage;
  }

  async get() {
    const { recentLanguages } = await this.#storage.get('recentLanguages');
    return Array.isArray(recentLanguages) ? recentLanguages.filter(isLanguage).slice(0, MAX_RECENT) : [];
  }

  /** `usual`: languages that are offered first anyway. */
  add(code, usual) {
    return this.#lock(async () => {
      if (!isLanguage(code) || usual.includes(code)) return;
      const others = (await this.get()).filter((other) => other !== code);
      await this.#storage.set({ recentLanguages: [code, ...others].slice(0, MAX_RECENT) });
    });
  }
}

// ---- Whole pages with an AI ----

/** The providers for which the user said that whole pages may be translated, although that costs more. */
export class PageConsents {
  #storage;
  #lock = createLock();

  constructor(storage) {
    this.#storage = storage;
  }

  async #all() {
    const { pageConsents } = await this.#storage.get('pageConsents');
    return Array.isArray(pageConsents) ? pageConsents : [];
  }

  async has(id) {
    return (await this.#all()).includes(id);
  }

  add(id) {
    return this.#lock(async () => {
      const all = await this.#all();
      if (!all.includes(id)) await this.#storage.set({ pageConsents: [...all, id] });
    });
  }
}
