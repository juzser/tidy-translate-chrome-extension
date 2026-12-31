// The searchable language picker, in the popover of the bubble and on the options page.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { es, launch, selectText, sleep, until } from './harness.mjs';

const SENTENCE = 'The bridge was closed.';
const pages = {
  // Shortcuts, a focus trap and an own listener for everything, registered as early as a page can.
  '/busy': `<script>
      window.seen = [];
      for (const type of ['keydown', 'keypress', 'keyup', 'input', 'beforeinput', 'focusin', 'compositionstart']) window.addEventListener(type, (e) => {
        seen.push(type + ':' + (e.key ?? ''));
        if (type === 'keydown') e.preventDefault();
        if (type === 'focusin') document.querySelector('#own')?.focus();
      }, true);
    </script>
    <body style="margin:60px;font:19px/1.7 Georgia,serif"><button id="own">Own</button><p id="p">${SENTENCE}</p></body>`,
  // A dialog in a web component: then even the shadow host of the bubble is hidden from listeners on the window.
  ...Object.fromEntries(['open', 'closed'].map((mode) => [`/component-${mode}`, `<body style="margin:60px"><my-dialog></my-dialog><script>
      window.seen = [];
      for (const type of ['keydown', 'keyup', 'input', 'beforeinput', 'paste']) window.addEventListener(type, (e) => { seen.push(type + ':' + (e.key ?? '')); }, true);
      const root = document.querySelector('my-dialog').attachShadow({ mode: '${mode}' });
      root.innerHTML = '<dialog style="font:19px/1.7 Georgia,serif;width:600px;height:500px"><p>${SENTENCE}</p></dialog>';
      const dialog = root.querySelector('dialog');
      for (const type of ['keydown', 'input']) dialog.addEventListener(type, (e) => { seen.push('dialog ' + type); });
      dialog.addEventListener('close', () => { seen.push('closed'); });
      dialog.showModal();
      window.select = () => { const p = root.querySelector('p'); const { left, top, width, height } = p.getBoundingClientRect(); return [left, top + height / 2]; };
      window.selected = () => root.getSelection().toString();
    </script></body>`])),
  '/low': `<body style="margin:0;font:19px/1.7 Georgia,serif;height:3000px"><p id="p" style="position:absolute;top:560px;left:760px">${SENTENCE}</p></body>`,
  '/field': `<body style="margin:60px"><textarea id="area" cols="50" rows="4">My draft sentence here</textarea></body>`,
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

const bubble = (page) => page.view.bubble();
const listed = (page) => until(async () => (await bubble(page))?.list, 'list');
const selection = (page) => page.evaluate(() => getSelection().toString());
async function openPopover(path = '/busy') {
  const page = await browser.open(path);
  await selectText(page, '#p');
  await browser.command('translate-selection', page);
  await until(async () => (await bubble(page))?.text === es(SENTENCE), 'Google');
  await page.view.click('.more');
  await until(async () => (await bubble(page)).panel, 'popover');
  return page;
}
const calls = () => browser.mock.calls;

test('popover: find by English name, own name without accents and code; one choice starts one translation', async () => {
  const page = await openPopover();
  for (const [typed, target, name] of [['germ', 'de', 'German'], ['francais', 'fr', 'French'], ['ja', 'ja', 'Japanese']]) {
    await page.view.click('[data-name="target"]');
    const all = await listed(page);
    assert.ok(all.length > 40);
    await page.keyboard.type(typed);
    assert.equal((await bubble(page)).list[0], name);
    const before = calls().length;
    await page.keyboard.press('Enter');
    await until(() => calls().length > before, 'translated');
    await sleep(300);
    assert.equal(calls().length, before + 1, 'once');
    assert.equal(calls().at(-1).target, target);
    assert.equal((await bubble(page)).list, null);
  }
  assert.deepEqual(await page.evaluate(() => seen.filter((one) => /^(key|input|before|comp)/.test(one))), [], 'the page saw no key');
  assert.equal(await selection(page), SENTENCE, 'the selection is back');
  await page.close();
});

test('popover: detect, usual and recent languages first; nothing found; the current one changes nothing', async () => {
  const page = await openPopover();
  await page.view.click('[data-name="source"]');
  assert.deepEqual((await listed(page)).slice(0, 7), ['Detect automatically', 'Spanish', 'English', 'Japanese', 'French', 'German', 'Arabic'], 'the last three chosen, then all');
  await page.view.click('[data-name="source"]');
  await until(async () => (await bubble(page)).list === null, 'the button closes it too');
  await page.view.click('[data-name="target"]');
  assert.deepEqual((await listed(page)).slice(0, 3), ['Spanish', 'English', 'Japanese']);
  const before = calls().length;
  const height = async () => [(await page.view.rectOf('.picker-list')).height, (await page.view.rectOf('.panel')).height];
  const whole = await height();
  await page.keyboard.type('klingon');
  assert.deepEqual((await bubble(page)).list, ['No language found']);
  assert.deepEqual(await height(), whole, 'nothing jumps');
  await page.keyboard.press('Enter');
  assert.ok((await bubble(page)).list, 'still open');
  for (let i = 0; i < 7; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('span');
  await page.view.click('.picker-option');
  await sleep(200);
  assert.deepEqual([calls().length, (await bubble(page)).list], [before, null]);
  await page.close();
});

test('popover by keyboard alone: Tab only moves, Enter, Space, arrows and letters open, arrows, Home and End, Escape one step at a time', async () => {
  const page = await openPopover();
  await page.view.click('.more');
  await until(async () => !(await bubble(page)).panel, 'closed');
  await page.keyboard.press('Escape');
  await browser.command('translate-selection', page);
  await until(async () => (await bubble(page))?.text === es(SENTENCE), 'Google');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await until(async () => (await bubble(page)).panel, 'popover');
  assert.deepEqual([(await bubble(page)).focus, (await bubble(page)).list], ['Source language', null]);
  await page.keyboard.press('Tab');
  await sleep(150);
  assert.deepEqual([(await bubble(page)).focus, (await bubble(page)).list], ['Translate to', null], 'Tab opens nothing');
  for (const key of ['Enter', 'Space', 'ArrowUp']) {
    await page.keyboard.press(key);
    await listed(page);
    assert.ok((await bubble(page)).list.length > 40, `${key} is not typed`);
    await page.keyboard.press('Escape');
    await until(async () => !(await bubble(page)).list, 'closed');
  }
  await page.keyboard.type('po');
  assert.deepEqual((await listed(page)).slice(0, 2), ['Polish', 'Portuguese'], 'letters open it and are searched');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  await listed(page);
  assert.match((await bubble(page)).focus, /^Translate to: /, 'the search field of the second picker');
  const active = () => page.view.run(`() => chrome.dom.openOrClosedShadowRoot(CTE.uiHost).querySelector('.picker-option.active .picker-name').textContent`);
  assert.equal(await active(), 'Spanish');
  await page.keyboard.press('ArrowDown');
  assert.equal(await active(), 'English');
  await page.keyboard.press('End');
  assert.equal(await active(), (await bubble(page)).list.at(-1));
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  assert.equal(await active(), 'Spanish');
  await page.keyboard.press('Escape');
  let now = await bubble(page);
  assert.deepEqual([now.list, now.panel, now.focus], [null, true, 'Translate to']);
  await page.keyboard.press('ArrowDown');
  await listed(page);
  await page.keyboard.press('Tab');
  now = await bubble(page);
  assert.equal(now.list, null);
  assert.notEqual(now.focus, 'Translate to', 'Tab moves on');
  await page.keyboard.press('Escape');
  now = await bubble(page);
  assert.deepEqual([now.panel, now.text], [false, es(SENTENCE)]);
  await page.keyboard.press('Escape');
  assert.equal(await bubble(page), null);
  assert.equal(await selection(page), SENTENCE);
  await page.close();
});

test('an input method: Enter while composing confirms the word and chooses nothing', async () => {
  const page = await openPopover();
  await page.view.click('[data-name="target"]');
  await listed(page);
  const before = calls().length;
  const { session } = page.view;
  await session.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'Enter', windowsVirtualKeyCode: 229 });
  await sleep(150);
  assert.ok((await bubble(page)).list, 'open');
  assert.equal(calls().length, before);
  await session.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await session.send('Input.insertText', { text: '日本' });
  await until(async () => (await bubble(page)).list[0] === 'Japanese', 'found');
  await page.keyboard.press('Escape');
  await page.close();
});

test('the list fits the window and moves with the bubble; a page cannot type in it', async () => {
  const page = await openPopover('/low');
  await page.view.click('[data-name="target"]');
  await listed(page);
  await sleep(200);
  const at = await page.view.rectOf('.picker-list');
  assert.ok(at.left >= 8 && at.top >= 8 && at.left + at.width <= 992 && at.top + at.height <= 692, JSON.stringify(at));
  await page.evaluate(() => {
    const host = document.activeElement;
    for (const key of ['ArrowDown', 'Enter', 'Escape']) host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
  });
  assert.ok((await bubble(page)).list, 'events made by the page do nothing');
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, 120);
  await until(async () => Math.abs((await page.view.rectOf('.picker-list')).top - (at.top - 120)) < 2, 'moves along');
  assert.ok((await bubble(page)).list);
  await page.mouse.click(100, 100);
  await until(async () => await bubble(page) === null, 'a click outside closes everything');
  await page.close();
});

for (const mode of ['open', 'closed']) {
  test(`in a dialog of a web component (${mode} shadow root): typed keys stay with us, and presses do not close the bubble`, async () => {
    const page = await browser.open(`/component-${mode}`);
    const [x, y] = await page.evaluate(() => select());
    await page.mouse.move(x + 1, y);
    await page.mouse.down();
    await page.mouse.move(x + 300, y, { steps: 5 });
    await page.mouse.up();
    await until(() => page.view.hasIcon(), 'icon');
    await page.view.click('.start');
    await until(async () => (await bubble(page))?.text === es(SENTENCE), 'Google');
    await page.view.click('.more');
    await page.evaluate(() => { seen.length = 0; });
    await page.view.click('[data-name="target"]');
    await listed(page);
    await page.keyboard.type('germ');
    await until(async () => (await bubble(page)).list?.[0] === 'German', 'filtered');
    await page.keyboard.press('Enter');
    await until(() => calls().at(-1).target === 'de', 'German');
    await page.keyboard.press('Escape');
    assert.deepEqual([(await bubble(page)).panel, await page.evaluate(() => seen)], [false, []]);
    assert.equal(await page.evaluate(() => selected()), SENTENCE);
    await page.close();
  });
}

test('a page sees no event at all while the user types, composes, pastes, cuts and drops in the search field', async () => {
  const page = await openPopover('/low');
  await browser.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('span'));
  await page.view.click('[data-name="target"]');
  await listed(page);
  await page.evaluate(() => {
    window.seen = new Set();
    const names = new Set(['textInput', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'focusin', 'focusout', 'DOMActivate']);
    for (const object of [window, document, document.body, Element.prototype, HTMLElement.prototype]) for (const name in object) if (/^on[a-z]/.test(name)) names.add(name.slice(2));
    const passive = /^(pointer|mouse|animation|transition|scroll|resize|device|.*unload)/; // not about what is typed
    for (const name of names) if (!passive.test(name)) window.addEventListener(name, (event) => seen.add(name), true);
    window.names = names.size;
  });
  assert.ok(await page.evaluate(() => names) > 80);
  const { session } = page.view;
  const cdp = (method, params) => session.send(method, params);
  await page.keyboard.type('ge');
  await page.keyboard.press('Backspace');
  await cdp('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await cdp('Input.insertText', { text: 'にほん' });
  const press = (key, commands) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: `Key${key.toUpperCase()}`, modifiers: 4, commands }).then(() => cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: `Key${key.toUpperCase()}`, modifiers: 4 }));
  await press('a', ['selectAll']);
  await press('c', ['copy']);
  await press('x', ['cut']);
  await press('v', ['paste']);
  await until(async () => (await bubble(page)).list?.length > 0, 'still open');
  const box = await page.view.rectOf('.picker-input');
  const data = { items: [{ mimeType: 'text/plain', data: 'fr' }], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp('Input.dispatchDragEvent', { type, x: box.x, y: box.y, data });
  await sleep(200);
  assert.deepEqual(await page.evaluate(() => [...seen]), []);
  await page.keyboard.press('Escape');
  await page.view.click('[data-name="copy"]');
  await until(async () => await page.evaluate(() => navigator.clipboard.readText()) === es(SENTENCE), 'the copy button still works');
  await page.close();
});

test('a text field of the page keeps its selection and gets the focus back', async () => {
  const page = await browser.open('/field');
  await page.focus('#area');
  await page.evaluate(() => area.setSelectionRange(3, 8));
  await browser.command('translate-selection', page);
  await until(async () => (await bubble(page))?.text === 'draftñ', 'Google');
  await page.view.click('.more');
  await page.view.choose('target', 'fr');
  await until(() => calls().at(-1).target === 'fr', 'French');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, area.selectionStart, area.selectionEnd, area.value]), ['area', 3, 8, 'My draft sentence here']);
  await page.close();
});

test('options: the same picker saves a language, by mouse and by keyboard, also in a narrow window', async () => {
  const { options } = browser;
  await options.bringToFront();
  await options.reload();
  const settings = async () => (await browser.ask({ type: 'state' })).settings;
  await options.click('#primary button');
  assert.equal(await options.locator('.picker-list select').count(), 0);
  await options.keyboard.type('norsk');
  assert.deepEqual(await options.locator('.picker-option .picker-name').allTextContents(), ['Norwegian']);
  await options.click('.picker-option');
  await until(async () => (await settings()).primary === 'no', 'saved');
  await until(async () => await options.textContent('#primary .picker-value') === 'Norwegian', 'shown');
  await options.setViewportSize({ width: 380, height: 600 });
  await options.locator('#primary button').focus();
  await options.keyboard.press('Tab');
  assert.equal(await options.locator('.picker-list').count(), 0, 'Tab opens nothing');
  await options.keyboard.type('zh-TW');
  await sleep(100);
  const box = await options.locator('.picker-list').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 380 && box.y >= 0 && box.y + box.height <= 600, JSON.stringify(box));
  await options.keyboard.press('Enter');
  await until(async () => (await settings()).secondary === 'zh-TW', 'saved');
  await until(async () => await options.textContent('#secondary .picker-value') === 'Chinese (Traditional)', 'shown');
  await options.click('#secondary button');
  await options.keyboard.press('Escape');
  assert.equal(await options.locator('.picker-list').count(), 0);
  assert.equal(await options.evaluate(() => document.activeElement.dataset.name), 'secondary');
  await options.evaluate(() => chrome.storage.local.get(['recentLanguages', 'settings'])).then(({ recentLanguages, settings: stored }) => {
    assert.ok(recentLanguages.length <= 3 && recentLanguages.every((code) => /^[a-z]{2,3}(-[A-Z]{2})?$/.test(code)), JSON.stringify(recentLanguages));
    assert.equal(stored.primary, 'no');
  });
});
