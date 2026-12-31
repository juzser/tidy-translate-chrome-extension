/** Languages the user can choose. Same codes as host/languages.mjs (a test compares them). */
export const LANGUAGE_CODES = ['ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi', 'fil', 'fr', 'he',
  'hi', 'hr', 'hu', 'id', 'it', 'ja', 'km', 'ko', 'lo', 'lt', 'lv', 'ms', 'my', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl',
  'sr', 'sv', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'vi', 'zh-CN', 'zh-TW'];

export const isLanguage = (code) => LANGUAGE_CODES.includes(code);

const ALIASES = {
  iw: 'he', tl: 'fil', in: 'id', nb: 'no', nn: 'no', zh: 'zh-CN', 'zh-hans': 'zh-CN', 'zh-sg': 'zh-CN', 'zh-cn': 'zh-CN',
  'zh-hant': 'zh-TW', 'zh-hk': 'zh-TW', 'zh-mo': 'zh-TW', 'zh-tw': 'zh-TW',
};

/**
 * Maps a code from a translation service to ours. Languages we do not list keep their base
 * code (`la`, `haw`); anything that is not a language becomes null.
 */
export function normalizeLanguage(code) {
  if (typeof code !== 'string' || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(code)) return null;
  const lower = code.toLowerCase();
  if (lower === 'und') return null;
  const base = lower.split('-')[0];
  return ALIASES[lower] ?? ALIASES[base] ?? base;
}

/** The direction rule: a forced target wins, primary goes to secondary, the rest to primary. */
export const targetFor = (source, { primary, secondary }) => (source === primary ? secondary : primary);
