// Tabs that were open before the extension was installed, updated or reloaded.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, selectText, sleep, until } from './harness.mjs';

const BLOCKER = `<script>for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup', 'click']) addEventListener(type, (e) => e.stopImmediatePropagation(), true);</script>`;
const pages = {
  '/article': '<title>Article title</title><body><h1 id="h">Hello world</h1><p id="p">Some words to select</p><input id="i" placeholder="Your name"><iframe id="f" src="/inner" width="400" height="120"></iframe></body>',
  '/inner': '<body><p id="p">Inner words here</p></body>',
  '/blocker': `${BLOCKER}<body><p id="p">Guarded words here</p></body>`,
  '/self': '<body><p id="p">Chosen by the page</p><script>setTimeout(() => getSelection().selectAllChildren(document.getElementById("p")), 700)</script></body>',
  '/drag': '<body><p id="p">Drag these words</p><p id="other">Drop them here</p></body>',
};

let browser;
before(async () => {
  browser = await launch({ pages });
  browser.mock.burst.calls = 1000;
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});

const hosts = (page) => page.evaluate(() => document.documentElement.children.length - 2);
const text = (page, selector) => page.evaluate((s) => document.querySelector(s).textContent, selector);

test('reload with an open tab: the page gets its original back and the new version works, once', async () => {
  const page = await browser.open('/article');
  await browser.startPage(page);
  await until(async () => await text(page, '#h') === 'Helloñ worldñ' && await page.frameLocator('#f').locator('p').textContent() === 'Innerñ wordsñ hereñ', 'translated');
  await selectText(page, '#p');
  await browser.command('translate-selection', page);
  await until(async () => await page.view.bubble(), 'bubble of the old version');
  await browser.options.evaluate(async () => {
    await new Promise((resolve) => { const open = indexedDB.open('translations', 1); open.onupgradeneeded = () => open.result.createObjectStore('entries'); open.onsuccess = () => { open.result.close(); resolve(); }; });
  });
  const before = await browser.ask({ type: 'state' });
  await browser.reloadExtension();
  await until(() => browser.options.evaluate(async () => (await indexedDB.databases()).length === 0), 'the stored cache of version 0.1.0 is deleted');
  const later = await browser.ask({ type: 'state' });
  assert.deepEqual([later.settings, later.keyEnd], [before.settings, before.keyEnd]);
  assert.ok(later.usage.chars >= before.usage.chars && before.usage.chars > 0);
  await until(async () => await text(page, '#h') === 'Hello world', 'original text');
  assert.equal(await text(page, '#p'), 'Some words to select');
  assert.equal(await page.title(), 'Article title');
  assert.equal(await page.getAttribute('#i', 'placeholder'), 'Your name');
  await until(async () => await page.frameLocator('#f').locator('p').textContent() === 'Inner words here', 'original in the frame');
  assert.equal(await hosts(page), 0, 'the old bubble is gone');
  await until(() => page.view.run('() => CTE.isAlive() && Boolean(CTE.page)').catch(() => false), 'new content script');

  await page.mouse.click(600, 400);
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon');
  await sleep(300);
  assert.equal(await hosts(page), 1, 'one button, not two');
  await page.view.click('.start');
  await until(async () => (await page.view.bubble())?.text, 'translation');
  await page.keyboard.press('Escape');
  await page.bringToFront();
  await browser.startPage(page);
  await until(async () => await text(page, '#h') === 'Helloñ worldñ', 'page translation');
  await browser.restorePage(page);
  await until(async () => await text(page, '#h') === 'Hello world', 'restore');
  await page.close();
});

test('injecting into a page whose content script is alive changes nothing', async () => {
  const page = await browser.open('/article');
  await browser.startPage(page);
  await until(async () => await text(page, '#h') === 'Helloñ worldñ', 'translated');
  await (await browser.worker()).evaluate(async (tabId) => {
    const [{ js }] = chrome.runtime.getManifest().content_scripts;
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/replace.js', ...js] });
  }, page.tabId);
  assert.equal(await text(page, '#h'), 'Helloñ worldñ');
  assert.equal((await page.view.status()).active, true);
  // Nor can the page itself switch the live script off.
  await page.evaluate(() => document.dispatchEvent(new Event('tidy-translate:replaced')));
  assert.equal(await text(page, '#h'), 'Helloñ worldñ');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon');
  await sleep(300);
  assert.equal(await hosts(page), 1);
  await page.close();
});

test('pages that keep pointer and key events to themselves still get the button', async () => {
  const page = await browser.open('/blocker');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon through selectionchange');
  await page.close();
});

test('a selection made by the page alone gets no button', async () => {
  const page = await browser.open('/self');
  await until(() => page.view.run('() => getSelection().toString().length > 0'), 'selected'); // page.evaluate would count as an action of the user
  await sleep(700);
  assert.equal(await page.view.hasIcon(), false);
  await page.close();
});

test('dragging the selected text cancels the press, and the button comes back', async () => {
  const page = await browser.open('/drag');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon');
  await page.evaluate(() => { window.seen = []; for (const type of ['pointercancel', 'dragstart', 'dragend']) addEventListener(type, () => seen.push(type), true); });
  const [from, to] = [await page.locator('#p').boundingBox(), await page.locator('#other').boundingBox()];
  await page.mouse.move(from.x + 20, from.y + 8);
  await page.mouse.down();
  await sleep(400); // macOS starts to drag text only after a short hold
  await page.mouse.move(to.x + 40, to.y + 8, { steps: 6 });
  await page.mouse.up();
  assert.ok((await page.evaluate(() => seen)).includes('dragstart'), 'a real drag');
  await until(() => page.view.hasIcon(), 'icon after the drag');
  await page.close();
});

test('the permissions add no warning beyond the one of the content scripts', async () => {
  const warnings = await browser.options.evaluate(async () => {
    const manifest = chrome.runtime.getManifest();
    const ask = (m) => chrome.management.getPermissionWarningsByManifest(JSON.stringify(m));
    const { default_locale: _, ...now } = { ...manifest, name: 'x', description: 'x' };
    const old = { ...now, permissions: ['nativeMessaging', 'storage', 'contextMenus'], host_permissions: ['https://translation.googleapis.com/*'] };
    return [await ask(now), await ask(old)];
  });
  assert.deepEqual(warnings[0], warnings[1]);
  assert.ok(warnings[0].length > 0);
});
