// The button, the bubble and the popover stay with the selected text.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, selectText, sleep, until } from './harness.mjs';

const filler = (n) => '<p>Filler words</p>'.repeat(n);
const pages = {
  '/long': `<body><div id="above"></div>${filler(8)}<p id="p">Follow these words</p><div id="carousel" style="width:200px;overflow:auto"><div style="width:900px">Slides</div></div>${filler(80)}</body>`,
  '/app': `<body style="margin:0;height:100vh;overflow:hidden;position:relative"><header style="height:60px">Header</header>
    <main id="main" style="height:400px;overflow:auto">${filler(5)}<p id="p">Follow these words</p><textarea id="area" rows="4" cols="40">Field words here</textarea>${filler(60)}</main></body>`,
  '/fixed': `<body><div style="position:fixed;top:40px;left:40px"><p id="p">Pinned words</p></div>${filler(80)}</body>`,
  '/virtual': `<body style="overflow:hidden;height:100vh;margin:0"><div id="stage">${filler(5)}<p id="p">Moved words</p>${filler(60)}</div></body>`,
  '/dialog': `<body>${filler(80)}<dialog id="d" style="height:300px;overflow:auto">${filler(3)}<p id="p">Dialog words</p>${filler(30)}</dialog><script>d.showModal()</script></body>`,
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

const textAt = (page, selector = '#p') => page.evaluate((s) => {
  const { left, top } = document.querySelector(s).getBoundingClientRect();
  return { left, top };
}, selector);
/** The distance from the text, which must never change. */
const offset = async (page, part, selector) => {
  await sleep(120);
  const [at, text] = [await page.view.at(part), await textAt(page, selector)];
  return at && { x: Math.round(at.left - text.left), y: Math.round(at.top - text.top) };
};
const near = (actual, expected, message) => assert.ok(actual && Math.abs(actual.x - expected.x) <= 1 && Math.abs(actual.y - expected.y) <= 1, `${message}: ${JSON.stringify([actual, expected])}`);
const openBubble = async (page, selector = '#p') => {
  await selectText(page, selector);
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.text, 'bubble');
  await sleep(200);
};

test('button: moves with the text, and an unrelated scroll does not hide it', async () => {
  const page = await browser.open('/long');
  await selectText(page, '#p');
  await until(() => page.view.hasIcon(), 'icon');
  await sleep(200);
  const start = await offset(page, '.start');
  await page.evaluate(() => { carousel.scrollLeft = 200; });
  near(await offset(page, '.start'), start, 'carousel');
  await page.evaluate(() => scrollTo(0, 150));
  near(await offset(page, '.start'), start, 'page scroll');
  await page.view.click('.start');
  await until(async () => (await page.view.bubble())?.text, 'still works');
  await page.close();
});

test('page scroll: bubble and popover move with the text, leave the view and come back', async () => {
  const page = await browser.open('/long');
  await openBubble(page);
  await page.view.click('.more');
  await sleep(200);
  const bubble = await offset(page, '.bubble');
  const panel = await offset(page, '.panel');
  for (const y of [40, 200, 1500, 90, 0]) {
    await page.evaluate((top) => scrollTo(0, top), y);
    near(await offset(page, '.bubble'), bubble, `bubble at ${y}`);
    near(await offset(page, '.panel'), panel, `popover at ${y}`);
  }
  await page.evaluate(() => scrollTo(0, 1500));
  await sleep(100);
  assert.ok((await page.view.at('.bubble')).top < -500, 'out of view with the text, not stuck to the edge');
  await page.close();
});

test('an answer that arrives while the text is out of view does not pull the bubble back', async () => {
  const page = await browser.open('/long');
  browser.mock.delay = 600;
  await selectText(page, '#p');
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.busy, 'loading');
  const before = await offset(page, '.bubble');
  await page.evaluate(() => scrollTo(0, 1500));
  await until(async () => (await page.view.bubble())?.text, 'answer');
  near(await offset(page, '.bubble'), before, 'bubble');
  browser.mock.delay = 60;
  await page.close();
});

test('inner container: follows, hides when the text is clipped, comes back; the page gets no scroll bar', async () => {
  const page = await browser.open('/app');
  const size = () => page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth, document.body.scrollHeight]);
  const before = await size();
  await openBubble(page);
  const bubble = await offset(page, '.bubble');
  await page.evaluate(() => { main.scrollTop = 60; });
  near(await offset(page, '.bubble'), bubble, 'inner scroll');
  await page.evaluate(() => { main.scrollTop = 900; });
  assert.equal(await offset(page, '.bubble'), null, 'hidden with the text');
  await page.evaluate(() => { main.scrollTop = 0; });
  near(await offset(page, '.bubble'), bubble, 'back');
  assert.deepEqual(await size(), before);
  await page.close();
});

test('field: follows the field at the place of the press', async () => {
  const page = await browser.open('/app');
  await page.locator('#area').dblclick({ position: { x: 20, y: 12 } });
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.text, 'bubble');
  await sleep(200);
  const bubble = await offset(page, '.bubble', '#area');
  await page.evaluate(() => { main.scrollTop = 50; });
  near(await offset(page, '.bubble', '#area'), bubble, 'field');
  await page.close();
});

test('layout shift, resize and removed text', async () => {
  const page = await browser.open('/long');
  await openBubble(page);
  const bubble = await offset(page, '.bubble');
  await page.evaluate(() => { above.style.height = '130px'; });
  near(await offset(page, '.bubble'), bubble, 'layout shift');
  await page.setViewportSize({ width: 700, height: 600 });
  near(await offset(page, '.bubble'), bubble, 'resize');
  const { top } = await page.view.at('.bubble');
  await page.evaluate(() => { const p = document.getElementById('p'); p.style.visibility = 'hidden'; p.firstChild.remove(); });
  await sleep(120);
  assert.equal((await page.view.at('.bubble')).top, top, 'stays where it was');
  await page.evaluate(() => scrollTo(0, 100));
  await sleep(120);
  assert.equal((await page.view.at('.bubble')).top, top - 100, 'and scrolls with the page');
  await page.close();
});

test('fixed header, virtual scrolling by transform, and a modal dialog', async () => {
  const fixed = await browser.open('/fixed');
  await openBubble(fixed);
  const pinned = await offset(fixed, '.bubble');
  await fixed.evaluate(() => scrollTo(0, 700));
  near(await offset(fixed, '.bubble'), pinned, 'fixed');
  await fixed.close();

  const virtual = await browser.open('/virtual');
  await openBubble(virtual);
  const moved = await offset(virtual, '.bubble');
  await virtual.evaluate(() => { stage.style.transform = 'translateY(-90px)'; });
  near(await offset(virtual, '.bubble'), moved, 'transform');
  await virtual.close();

  const dialog = await browser.open('/dialog');
  await openBubble(dialog);
  const inside = await offset(dialog, '.bubble');
  await dialog.evaluate(() => { d.scrollTop = 40; });
  near(await offset(dialog, '.bubble'), inside, 'dialog');
  await dialog.close();
});

test('scrolling inside the bubble works and does not move it', async () => {
  const page = await browser.open('/long');
  await page.evaluate(() => { document.getElementById('p').textContent = 'Many words to read here. '.repeat(60); });
  await openBubble(page);
  const before = await page.view.at('.bubble');
  const { x, y } = await page.view.rectOf('.content');
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 120);
  await until(() => page.view.run("() => chrome.dom.openOrClosedShadowRoot(CTE.uiHost).querySelector('.content').scrollTop > 50"), 'scrolled inside');
  assert.deepEqual(await page.view.at('.bubble'), before);
  await page.close();
});
