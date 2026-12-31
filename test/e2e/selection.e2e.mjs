import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, selectText, sleep, until } from './harness.mjs';

const pages = {
  '/article': `<body style="margin:40px;font:18px/1.6 Georgia"><p>Before it. <span id="word">bank</span> after it.</p><p id="sentence">The bridge was closed.</p>
    <p id="es">Buenos días a todos</p><p id="fr">bonjour maison</p><p id="numbers">12 345</p>
    <textarea id="area" rows="3" cols="40">My draft sentence here</textarea><input id="field" value="Some field words"><input id="secret" type="password" value="hunter two">
    <div id="open"></div><p id="long">${'A very long sentence that keeps going on and on. '.repeat(40)}</p><p id="huge">${'Far too much text to select at once. '.repeat(700)}</p>
    <script>document.getElementById('open').attachShadow({ mode: 'open' }).innerHTML = '<p id="inner">Shadow words</p>';
      window.keys = []; addEventListener('keydown', (e) => keys.push(e.key)); window.focusLog = []; addEventListener('focusin', (e) => focusLog.push(e.target.id || e.target.tagName));</script></body>`,
  '/edge': '<body style="margin:0;height:3000px"><p id="corner" style="position:fixed;right:4px;bottom:4px;margin:0">Corner words</p><p id="top" style="position:fixed;left:0;top:0;margin:0">Top words</p></body>',
  '/frames': '<body><p>Outer words</p><iframe id="inner" src="/article" width="800" height="500"></iframe></body>',
  '/dialog': '<body><dialog id="d"><p id="p">Dialog words</p></dialog><script>d.showModal(); window.closed = false; d.addEventListener("close", () => { closed = true; });</script></body>',
};

let browser;
before(async () => {
  browser = await launch({ pages });
  browser.mock.burst.calls = 100;
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});

const shown = (page, text, frameId) => until(async () => {
  const bubble = await page.view.bubble(frameId);
  return bubble && !bubble.busy && (text === undefined || bubble.text === text) ? bubble : null;
}, `bubble with ${text}`);
const shortcut = (page) => browser.command('translate-selection', page);

test('select, press the icon, get one row: icon, translation, dots', async () => {
  const page = await browser.open('/article');
  await selectText(page, '#sentence');
  await until(() => page.view.hasIcon(), 'icon');
  await page.view.click('.start');
  const bubble = await shown(page, 'Theñ bridgeñ wasñ closedñ.');
  assert.equal(bubble.children, 3);
  assert.equal(bubble.panel, false);
  assert.equal(bubble.icon, 'Translate with Claude');
  assert.equal(await page.evaluate(() => getSelection().toString()), 'The bridge was closed.', 'the selection stays');
  assert.deepEqual(await page.evaluate(() => focusLog), []);
  await page.mouse.click(5, 5);
  await until(async () => await page.view.bubble() === null, 'closes on a click outside');
  assert.equal(await page.evaluate(() => document.documentElement.children.length), 2, 'nothing is left in the page');
  await page.close();
});

test('the primary language goes to the secondary one', async () => {
  const page = await browser.open('/article');
  await selectText(page, '#es');
  await shortcut(page);
  await shown(page, 'Buenos días a todos');
  assert.deepEqual(browser.mock.calls.slice(-2).map(({ target, source }) => [target, source]), [['es', undefined], ['en', 'es']]);
  await page.close();
});

test('popover: original, languages, swap, copy; Escape closes it first, then the bubble', async () => {
  const page = await browser.open('/article');
  await selectText(page, '#fr');
  await shortcut(page);
  await shown(page, 'bonjourñ maisonñ');
  await page.view.click('.more');
  let bubble = await until(async () => { const b = await page.view.bubble(); return b.panel ? b : null; }, 'popover');
  assert.match(bubble.panelText, /bonjour maison/);
  assert.match(bubble.panelText, /French/);
  await page.view.click('[data-name="swap"]');
  await until(() => browser.mock.calls.at(-1).target === 'en', 'swap to English');
  await page.view.choose('source', 'ro');
  await until(() => browser.mock.calls.at(-1).source === 'ro', 'corrected source');
  await page.view.choose('target', 'ja');
  await until(() => browser.mock.calls.at(-1).target === 'ja', 'other target');
  await shown(page);
  await browser.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.view.click('[data-name="copy"]');
  await until(async () => await page.evaluate(() => navigator.clipboard.readText()) === (await page.view.bubble()).text, 'copied');
  await page.keyboard.press('Escape');
  bubble = await until(async () => { const b = await page.view.bubble(); return b && !b.panel ? b : null; }, 'popover closed');
  await page.keyboard.press('Escape');
  await until(async () => await page.view.bubble() === null, 'bubble closed');
  assert.deepEqual(await page.evaluate(() => keys.filter((key) => key === 'Escape')), []);
  await page.close();
});

test('shortcut: takes no focus, Tab enters the bubble, Escape gives the focus back', async () => {
  const page = await browser.open('/article');
  await page.focus('#area');
  await page.evaluate(() => { area.setSelectionRange(3, 8); focusLog.length = 0; });
  await shortcut(page);
  await shown(page, 'draftñ');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'area');
  await page.keyboard.press('Tab');
  assert.equal((await page.view.bubble()).focus, 'More options');
  await page.keyboard.press('Enter');
  await until(async () => (await page.view.bubble()).panel, 'popover by keyboard');
  assert.equal((await page.view.bubble()).focus, 'Source language');
  assert.equal((await page.view.bubble()).list, null, 'the list waits until it is wanted');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await page.view.bubble(), null);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, area.selectionStart, area.selectionEnd, area.value]), ['area', 3, 8, 'My draft sentence here']);
  await page.close();
});

test('shortcut in an input, a shadow root, an iframe and never in a password', async () => {
  const page = await browser.open('/article');
  await page.focus('#field');
  await page.evaluate(() => field.setSelectionRange(5, 10));
  await shortcut(page);
  await shown(page, 'fieldñ');
  await page.keyboard.press('Escape');
  await page.focus('#secret');
  await page.evaluate(() => secret.select());
  await shortcut(page);
  await sleep(200);
  assert.equal(await page.view.bubble(), null);
  await page.locator('#inner').dblclick({ position: { x: 20, y: 12 } });
  await shortcut(page);
  await shown(page, 'Shadowñ');
  await page.close();

  const outer = await browser.open('/frames');
  const frame = outer.frameLocator('#inner');
  await frame.locator('#word').dblclick();
  await shortcut(outer);
  const { frameTree } = await outer.view.session.send('Page.getFrameTree');
  const childId = frameTree.childFrames[0].frame.id;
  await shown(outer, 'bankñ', childId);
  assert.equal(await outer.view.bubble(), null, 'only the frame with the focus answers');
  await outer.close();
});

test('the shortcut again, or the icon, asks Claude; without the host it says what is missing', async () => {
  const page = await browser.open('/article');
  await selectText(page, '#word');
  await shortcut(page);
  await shown(page, 'bankñ');
  await shortcut(page);
  const bubble = await until(async () => { const b = await page.view.bubble(); return b.problem ? b : null; }, 'error');
  assert.equal(bubble.problem, 'Claude is not set up');
  assert.equal(bubble.action, 'Set up');
  await page.view.click('.more');
  await page.view.click('[data-name="engine"]');
  await shown(page);
  await page.close();
});

test('error lines: wrong key, rate limit with its own retry, too long', async () => {
  const page = await browser.open('/article');
  browser.mock.fail = [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }];
  await page.evaluate(() => { const p = document.createElement('p'); p.id = 'fresh'; p.textContent = 'Fresh words'; document.body.prepend(p); });
  await selectText(page, '#fresh');
  await shortcut(page);
  assert.equal((await until(async () => { const b = await page.view.bubble(); return b?.problem ? b : null; }, 'error')).problem, 'Invalid Google key');
  browser.mock.fail = [403, { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }] } }];
  await page.keyboard.press('Escape');
  await shortcut(page);
  await until(async () => /Retrying in \d+ s/.test((await page.view.bubble())?.quiet ?? ''), 'waiting line');
  browser.mock.fail = null;
  await until(async () => (await page.view.bubble())?.text === 'Freshñ wordsñ', 'retries by itself', 20_000);
  await page.keyboard.press('Escape');
  await page.evaluate(() => getSelection().selectAllChildren(document.getElementById('huge')));
  await shortcut(page);
  await until(async () => (await page.view.bubble())?.problem === 'The selection is too long', 'too long');
  await page.close();
});

test('stays inside the viewport, also with long text and at the edges', async () => {
  const page = await browser.open('/edge');
  for (const selector of ['#corner', '#top']) {
    await selectText(page, selector);
    await shortcut(page);
    await shown(page);
    await sleep(200);
    const { rect } = await page.view.bubble();
    assert.ok(rect.left >= 8 && rect.top >= 8 && rect.right <= 992 && rect.bottom <= 692, JSON.stringify(rect));
    await page.view.click('.more');
    await sleep(100);
    const panel = await page.view.rectOf('.panel');
    assert.ok(panel.left >= 8 && panel.top >= 8 && panel.left + panel.width <= 992 && panel.top + panel.height <= 692, JSON.stringify(panel));
    await page.mouse.click(500, 350);
  }
  await page.close();
  const article = await browser.open('/article');
  await article.evaluate(() => { document.getElementById('long').scrollIntoView(); getSelection().selectAllChildren(document.getElementById('long')); });
  await shortcut(article);
  await shown(article);
  await sleep(200); // the appearing animation moves it a little
  const { rect } = await article.view.bubble();
  assert.ok(rect.bottom <= 692 && rect.top >= 8 && rect.bottom - rect.top < 230, JSON.stringify(rect));
  await article.close();
});

test('above a modal dialog of the page; Escape does not close that dialog', async () => {
  const page = await browser.open('/dialog');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon');
  await page.view.click('.start');
  await shown(page, 'Dialogñ wordsñ');
  await page.view.click('.more');
  await until(async () => (await page.view.bubble()).panel, 'usable although the rest of the page is inert');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await page.view.bubble(), null);
  assert.equal(await page.evaluate(() => window.closed), false);
  await page.close();
});

test('an icon that was about to appear does not cover a bubble that opened first', async () => {
  const page = await browser.open('/article');
  await page.view.run(`async () => {
    getSelection().selectAllChildren(document.querySelector('#sentence'));
    const anchor = CTE.anchorOfRange(getSelection().getRangeAt(0));
    CTE.selection.translate();
    await CTE.bubble.showIcon(anchor, undefined, () => {});
  }`);
  await shown(page);
  assert.equal(await page.view.hasIcon(), false);
  await page.close();
});

test('the icon can be turned off, numbers get none, and a stopped service worker is no problem', async () => {
  const page = await browser.open('/article');
  await selectText(page, '#numbers');
  await sleep(300);
  assert.equal(await page.view.hasIcon(), false);
  await browser.ask({ type: 'settings-save', patch: { showIcon: false } });
  await selectText(page, '#sentence');
  await sleep(300);
  assert.equal(await page.view.hasIcon(), false);
  await browser.ask({ type: 'settings-save', patch: { showIcon: true } });
  await browser.stopWorker();
  await selectText(page, '#word');
  await until(() => page.view.hasIcon(), 'icon after the worker was stopped');
  await browser.stopWorker();
  await page.view.click('.start');
  await shown(page, 'bankñ');
  await page.close();
});
