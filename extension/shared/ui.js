// Shared by the popup and the options page.

/** Sends a request to the service worker; rejects with `{ code }`. */
export async function ask(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply?.error) throw reply.error;
  return reply?.value;
}

/** Fills in the texts of the page and returns the translate function. */
export function localize() {
  const t = (name, ...values) => chrome.i18n.getMessage(name, values.map(String));
  for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
  for (const element of document.querySelectorAll('[data-i18n-label]')) {
    element.setAttribute('aria-label', t(element.dataset.i18nLabel));
    element.title = t(element.dataset.i18nLabel);
  }
  return t;
}

const systemDark = matchMedia('(prefers-color-scheme: dark)');
let theme = 'auto';

function applyTheme() {
  document.documentElement.dataset.theme = theme === 'dark' || (theme === 'auto' && systemDark.matches) ? 'dark' : 'light';
}

export function setTheme(value) {
  theme = value;
  applyTheme();
}
systemDark.addEventListener('change', applyTheme);
applyTheme();

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
export const nameOf = (code) => languageNames.of({ 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' }[code] ?? code);

const numbers = new Intl.NumberFormat('en');
export const formatNumber = (value) => numbers.format(value);

export function showMeter(meter, { chars }, limit) {
  const share = limit > 0 ? Math.min(1, chars / limit) : 1;
  meter.classList.toggle('near', share >= 0.9);
  meter.firstElementChild.style.width = `${share * 100}%`;
}
