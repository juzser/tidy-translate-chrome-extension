// Runs the extension in a real Chromium with a fresh profile and a mock of Google.
// CTE_E2E_MODULES: a node_modules directory with playwright, react and react-dom (18).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answer } from '../ai-mocks.mjs';

const modules = process.env.CTE_E2E_MODULES;
if (!modules) throw new Error('set CTE_E2E_MODULES to a node_modules directory with playwright, react@18 and react-dom@18');
const require = createRequire(join(modules, 'index.js'));
const { chromium } = require('playwright');

export const KEY = 'AIzaMockKeyForEndToEndTests1234';
const EXTENSION = fileURLToPath(new URL('../../extension/', import.meta.url));
const SPANISH = /[áéíóúñ¿¡]/i;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, message, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${message}`);
    await sleep(40);
  }
}

/** The mock's "Spanish": every word gets a final ñ. */
export const es = (text) => text.replace(/\p{L}+/gu, (word) => `${word}ñ`);

const RATE_LIMITED = { error: { code: 403, message: 'User Rate Limit Exceeded', errors: [{ message: 'User Rate Limit Exceeded', domain: 'usageLimits', reason: 'userRateLimitExceeded' }] } };

/** Where each AI provider's file sends its requests, and the mock that answers instead. */
const AI_URLS = {
  'claude-api': ['worker/providers/claude.js', 'https://api.anthropic.com/v1/messages'], 'gpt-api': ['worker/providers/gpt.js', 'https://api.openai.com/v1/responses'],
  'gemini-api': ['worker/providers/gemini.js', 'https://generativelanguage.googleapis.com/v1beta/interactions'], 'deepseek-api': ['worker/providers/deepseek.js', 'https://api.deepseek.com/chat/completions'],
};
/** The mock AI's "Spanish". */
export const ai = (text) => `AI ${text}`;

/** Behaves like the real service in what matters: see "Findings from the real Google API". */
function createMock() {
  const mock = { ai: { calls: [], mode: 'ok', delay: 2 }, release: [404, {}], releaseCalls: [], calls: [], phrases: {}, fail: null, delay: 60, burst: { calls: 8, ms: 2000 }, refused: 0 };
  const translate = (html, target) => {
    if (mock.phrases[html]) return mock.phrases[html];
    let result = html.replace(/<[^>]*>|&[#\w]+;|\p{L}+/gu, (token) => (/^[<&]/.test(token) ? token : target === 'es' ? `${token}ñ` : token.replace(/ñ$/, '')));
    if (/swap/.test(html)) result = result.replace(/(<span[^>]*>[^<]*<\/span>)( [^<]*)(<span[^>]*>[^<]*<\/span>)/, '$3$2$1');
    return result.replace(/<\/span>(?=[.,;:!?])/g, '</span> ');
  };
  mock.handle = async (request, body) => {
    const now = Date.now();
    const call = { at: now, key: request.headers['x-goog-api-key'], url: request.url, ...body };
    if (mock.calls.filter(({ at }) => at > now - mock.burst.ms).length >= mock.burst.calls) {
      mock.refused++;
      return [403, RATE_LIMITED];
    }
    mock.calls.push(call);
    await sleep(mock.delay);
    if (mock.fail) return mock.fail;
    return [200, { data: { translations: body.q.map((html) => ({
      translatedText: translate(html, body.target),
      ...(body.source ? {} : { detectedSourceLanguage: SPANISH.test(html) ? 'es' : /[ぁ-ヿ]/.test(html) ? 'ja' : /\b(bonjour|maison)\b/i.test(html) ? 'fr' : 'en' }),
    })) } }];
  };
  return mock;
}

export async function launch({ pages = {}, key = KEY, headless = true, colorScheme = 'light', prepareProfile, patches = [] } = {}) {
  const dir = mkdtempSync(join(process.env.CTE_E2E_TMP ?? tmpdir(), 'cte-e2e-'));
  const mock = createMock();
  const files = {
    '/react.js': readFileSync(join(modules, 'react/umd/react.production.min.js')),
    '/react-dom.js': readFileSync(join(modules, 'react-dom/umd/react-dom.production.min.js')),
  };
  const server = createServer(async (request, response) => {
    if (request.method === 'POST') {
      let text = '';
      for await (const chunk of request) text += chunk;
      if (request.url.startsWith('/ai/')) {
        const id = request.url.slice(4);
        const { headers } = request;
        mock.ai.calls.push({ id, headers, body: text });
        const reply = answer(id, JSON.parse(text), mock.ai.mode, ai);
        response.writeHead(reply.status, reply.headers);
        for (const chunk of reply.chunks) {
          await sleep(mock.ai.delay);
          if (response.destroyed) return void (mock.ai.cancelled = (mock.ai.cancelled ?? 0) + 1);
          response.write(chunk);
        }
        return void response.end();
      }
      const [status, body] = await mock.handle(request, JSON.parse(text));
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      return;
    }
    const { pathname } = new URL(request.url, 'http://x');
    if (pathname === '/latest-release') {
      mock.releaseCalls.push(request.headers);
      return response.writeHead(mock.release[0], { 'Content-Type': 'application/json' }).end(JSON.stringify(mock.release[1]));
    }
    if (files[pathname]) return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(files[pathname]);
    const page = pages[pathname];
    response.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }).end(page ? `<!doctype html><meta charset="utf-8">${page}` : '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  // Only this temporary copy knows the mock; the shipped files have no such setting.
  const extension = join(dir, 'extension');
  cpSync(EXTENSION, extension, { recursive: true });
  const replaceIn = (file, from, to) => {
    const text = readFileSync(join(extension, file), 'utf8');
    if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
    writeFileSync(join(extension, file), text.replace(from, to));
  };
  replaceIn('worker/google.js', 'https://translation.googleapis.com/language/translate/v2', `http://127.0.0.1:${port}/translate`);

  replaceIn('worker/update.js', 'https://api.github.com/repos/juzser/tidy-translate-chrome-extension/releases/latest', `http://127.0.0.1:${port}/latest-release`);
  for (const [id, [file, url]] of Object.entries(AI_URLS)) replaceIn(file, url, `http://127.0.0.1:${port}/ai/${id}`);
  for (const patch of patches) replaceIn(...patch);

  const profile = join(dir, 'profile');
  await prepareProfile?.(profile);
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless, colorScheme, viewport: { width: 1000, height: 700 }, deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  // The first installation opens the options page.
  const options = await until(() => context.pages().find((page) => page.url().startsWith(`chrome-extension://${id}/options`)), 'options page opens on install');
  await options.waitForLoadState();
  await options.evaluate(() => chrome.storage.local.set({ settings: { primary: 'es', secondary: 'en' } }));
  await options.reload();
  const errors = [];

  const browser = {
    context, mock, id, port, options, errors, dir, profile,
    url: (path, host = '127.0.0.1') => `http://${host}:${port}${path}`,
    worker: () => context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker'),
    /** Sends a request as the options page would. */
    ask: (message) => browser.options.evaluate(async (m) => {
      const reply = await chrome.runtime.sendMessage(m);
      if (reply?.error) throw new Error(reply.error.code);
      return reply?.value;
    }, message),
    /** What Chrome sends on a keyboard shortcut. Chrome itself has to press the key for the real thing. */
    async command(name, page) {
      const tabId = await browser.tabId(page);
      await (await browser.worker()).evaluate(([command, tab]) => chrome.commands.onCommand.dispatch(command, tab), [name, { id: tabId }]);
    },
    async tabId(page) {
      await page.bringToFront();
      return browser.options.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
    },
    async stopWorker() {
      const session = await context.newCDPSession(browser.options);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
      await sleep(300);
    },
    /** As after an update. The options page is closed by Chrome and opened again here. */
    async reloadExtension() {
      // Without developer mode Chrome switches a reloaded extension off instead of on.
      const settings = await context.newPage();
      await settings.goto('chrome://extensions');
      await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
      const old = await browser.worker();
      const gone = new Promise((resolve) => old.once('close', resolve));
      await old.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 50); });
      await gone;
      await until(() => context.serviceWorkers().some((worker) => worker !== old), 'new worker');
      const page = await context.newPage();
      await until(() => page.goto(`chrome-extension://${id}/options/options.html`).then(() => true, () => false), 'options page');
      await settings.close();
      browser.options = page;
    },
    async open(path, host) {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => message.type() === 'error' && !/favicon|404/.test(message.text()) && errors.push(message.text()));
      await page.goto(browser.url(path, host));
      const view = await contentView(context, page);
      await until(() => view.run('() => Boolean(CTE.page && CTE.selection)').catch(() => false), 'content script');
      return Object.assign(page, { view, tabId: await browser.tabId(page) });
    },
    /** What the options page knows about a provider. */
    provider: async (id) => (await browser.ask({ type: 'state' })).providers.find((provider) => provider.id === id),
    startPage: async (page, options_ = {}) => browser.ask({ type: 'page-start', tabId: page.tabId, engine: 'google', provider: (await browser.ask({ type: 'state' })).settings.aiProvider, target: 'es', ...options_ }),
    restorePage: (page) => browser.ask({ type: 'page-restore', tabId: page.tabId }),
    async close() {
      await context.close();
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
  if (key) await browser.ask({ type: 'key-save', key });
  return browser;
}

/** Runs code in the content script's world, which can see the closed shadow root. */
async function contentView(context, page) {
  const session = await context.newCDPSession(page);
  const contexts = new Map();
  session.on('Runtime.executionContextCreated', ({ context: created }) => {
    if (created.auxData.type === 'isolated' && created.origin.startsWith('chrome-extension://')) contexts.set(created.auxData.frameId, created.id);
  });
  await session.send('Runtime.enable');
  const { frameTree } = await session.send('Page.getFrameTree');
  const view = {
    session,
    frames: () => contexts,
    async run(code, argument, frameId = frameTree.frame.id) {
      const contextId = contexts.get(frameId);
      if (!contextId) throw new Error('no content script');
      const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
        contextId, awaitPromise: true, returnByValue: true, expression: `(${code})(${JSON.stringify(argument ?? null)})`,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    status: () => view.run('() => CTE.page.status()'),
    /** What the bubble shows, or null. */
    bubble: (frameId) => view.run(`() => {
      const root = CTE.uiHost?.isConnected && chrome.dom.openOrClosedShadowRoot(CTE.uiHost);
      const box = root && root.querySelector('.bubble');
      if (!box) return null;
      const rect = box.getBoundingClientRect();
      const text = (selector) => root.querySelector(selector)?.textContent ?? null;
      return { text: text('.text'), quiet: text('.quiet'), problem: text('.problem span'), action: text('.problem button'), busy: box.getAttribute('aria-busy') === 'true',
        icon: box.querySelector('.slot').title, ai: box.querySelector('.slot').classList.contains('ai'), panel: Boolean(root.querySelector('.panel')),
        panelText: text('.panel'), aiFailed: box.querySelector('.slot').classList.contains('ai-failed'), senses: text('.senses'), rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        children: box.childElementCount, focus: root.activeElement?.title || root.activeElement?.getAttribute('aria-label') || null,
        list: root.querySelector('.picker-list') && [...root.querySelectorAll('.picker-name, .picker-none')].map((name) => name.textContent) };
    }`, null, frameId),
    hasIcon: () => view.run('() => CTE.bubble.hasIcon()'),
    async rectOf(selector, frameId) {
      return view.run(`(selector) => {
        const root = CTE.uiHost?.isConnected && chrome.dom.openOrClosedShadowRoot(CTE.uiHost);
        const element = root && root.querySelector(selector);
        if (!element) return null;
        const { left, top, width, height } = element.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2, left, top, width, height };
      }`, selector, frameId);
    },
    /** Where the button, the bubble or the popover is, or null while it is hidden or gone. */
    async at(selector) {
      return view.run(`(selector) => {
        const root = CTE.uiHost?.isConnected && chrome.dom.openOrClosedShadowRoot(CTE.uiHost);
        const element = root && root.querySelector(selector);
        if (!element || getComputedStyle(element).visibility === 'hidden') return null;
        const { left, top } = element.getBoundingClientRect();
        return { left: Math.round(left), top: Math.round(top) };
      }`, selector);
    },
    async click(selector) {
      const rect = await until(() => view.rectOf(selector), `${selector} appears`);
      await sleep(150); // the short appearing animation
      const { x, y } = await view.rectOf(selector) ?? rect;
      await page.mouse.click(x, y);
    },
    /** Chooses a language as a user does. */
    async choose(name, code) {
      await view.click(`[data-name="${name}"]`);
      await until(async () => (await view.bubble()).list, 'list');
      await page.keyboard.type(code);
      await page.keyboard.press('Enter');
    },
  };
  return view;
}

/** Selects an element's text with the mouse, as a user does. */
export async function selectText(page, selector) {
  const rects = await page.evaluate((s) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(s));
    const list = [...range.getClientRects()];
    const [first, last] = [list[0], list.at(-1)];
    return { from: [first.left + 1, first.top + first.height / 2], to: [last.right - 0.5, last.top + last.height / 2] };
  }, selector);
  await page.mouse.move(...rects.from);
  await page.mouse.down();
  await page.mouse.move(...rects.to, { steps: 5 });
  await page.mouse.up();
}
