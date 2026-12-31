import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, sleep, until, es } from './harness.mjs';

const WATCH = `<script>
  window.moved = [];
  addEventListener('DOMContentLoaded', () => new MutationObserver((records) => {
    for (const r of records) for (const n of [...r.addedNodes, ...r.removedNodes]) if (!window.expected?.(n)) moved.push(n.nodeName);
  }).observe(document, { childList: true, subtree: true }));
  window.snapshot = (root = document) => {
    const list = [];
    const walk = (node) => {
      list.push([node, node.nodeType === 3 ? node.data : node.nodeType === 1 ? node.cloneNode(false).outerHTML : '']);
      if (node.shadowRoot) walk(node.shadowRoot);
      for (const child of node.childNodes) walk(child);
    };
    walk(root);
    return list;
  };
</script>`;

const pages = {
  '/equal': '<title>Equal</title><body><p>Same words</p><p>Same words</p><p>Same words</p></body>',
  '/basic': `<title>Page title</title>${WATCH}<body>
    <h1 id="h">Hello world</h1>
    <p id="inline">
      Read <a href="#x">the guide</a> with <b>care</b>, then run <code>npm install</code> now.
    </p>
    <p id="real">The <b>very old</b> <i>wooden bridge</i> was closed.</p>
    <p id="links">One <a href="#1">swap red</a> and <a href="#2">blue car</a> here.</p>
    <p id="spaces"><b>Bold</b> <i>italic</i><u>glued</u></p>
    <pre id="pre">do not touch</pre><p id="no" translate="no">Brand name</p><p class="notranslate" id="no2">Brand two</p>
    <div id="edit" contenteditable>my own words</div><textarea id="area">my draft</textarea>
    <p id="es">Esto ya está en español</p><p id="number">12:30</p><script>var secret = 'some words';</script><style>.words { color: red }</style>
    <input id="input" placeholder="Your name" value="typed text"><input id="submit" type="submit" value="Send it"><input id="named" type="submit" name="action" value="Delete">
    <img id="img" alt="A red car" title="Car title" src="data:,"><button id="button" aria-label="Close window">x</button>
    <select id="select"><option value="1">First choice</option><option id="bare">Second choice</option></select>
    <svg id="svg" width="100" height="20"><style>.svgwords{fill:red}</style><text y="15">Chart label</text></svg>
    <p id="prewrap" style="white-space: pre-wrap">line one\n\n  line two</p>
    <p id="script-text">a &lt;img src=x onerror="window.hacked=1"&gt; b</p>
    <div id="open"></div><div id="closed"></div><late-element id="late"></late-element>
    <div id="menu" style="display:none">Hidden menu</div>
    <script>
      document.getElementById('open').attachShadow({ mode: 'open' }).innerHTML = '<p>Open shadow</p>';
      window.closedRoot = document.getElementById('closed').attachShadow({ mode: 'closed' });
      closedRoot.innerHTML = '<p>Closed shadow <slot></slot></p>';
    </script></body>`,
  '/frames': `<body><p id="p">Top text</p><iframe id="same" src="/frame"></iframe><iframe id="srcdoc" srcdoc="<p>Srcdoc text</p>"></iframe>
    <script>const cross = document.createElement('iframe'); cross.id = 'cross'; cross.src = 'http://localhost:' + location.port + '/frame'; document.body.append(cross);</script></body>`,
  '/frame': '<body><p>Frame text</p></body>',
  '/react': `${WATCH}<body><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script>
    const e = React.createElement;
    window.expected = () => true;
    function App() {
      const [count, setCount] = React.useState(1);
      const [name, setName] = React.useState('first person');
      const [route, setRoute] = React.useState('home');
      const [bold, setBold] = React.useState(true);
      const [items, setItems] = React.useState(['apple pie', 'banana bread', 'cherry cake']);
      Object.assign(window, { setCount, setName, setRoute, setBold, setItems });
      return e('main', null,
        e('p', { id: 'counter' }, 'You have ', count, ' new messages'),
        e('p', { id: 'name' }, 'Written by ', bold ? e('b', null, name) : name, ' today'),
        e('ul', { id: 'list' }, items.map((item) => e('li', { key: item }, item))),
        route === 'home' ? e('section', { id: 'home' }, e('h2', null, 'Home screen')) : e('article', { id: 'about' }, 'About ', e('i', null, 'this place')),
        e('button', { id: 'more', title: 'Add one ' + (count > 1 ? 'more' : 'thing'), onClick: () => setCount(count + 1) }, 'Add'));
    }
    ReactDOM.createRoot(document.getElementById('root')).render(e(React.StrictMode, null, e(App)));
  </script></body>`,
  '/scroll': `<body><div id="feed"></div><script>
    const feed = document.getElementById('feed');
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
    const add = () => { for (let i = 0; i < 40; i++) { const p = document.createElement('p'); p.style.height = '60px'; p.textContent = 'Post ' + String(feed.childElementCount).split('').map((d) => words[d]).join(' '); feed.append(p); } };
    add(); addEventListener('scroll', () => { if (innerHeight + scrollY > document.body.scrollHeight - 300 && feed.childElementCount < 200) add(); });
  </script></body>`,
  '/hostile': `<body><p id="fight">Fixed words</p><p id="clock">Now zero</p><script>
    window.fights = 0; const fight = document.getElementById('fight').firstChild;
    new MutationObserver(() => { if (fight.data !== 'Fixed words') { fights++; fight.data = 'Fixed words'; } }).observe(fight, { characterData: true });
    const names = 'abcdefghijklmnopqrstuvwxyz'; let n = 0;
    setInterval(() => { document.getElementById('clock').textContent = 'Now ' + names[n % 26] + names[(n / 26 | 0) % 26] + 'tick'; n++; }, 100);
  </script></body>`,
  '/replace': `<body><div id="box"></div><script>
    const names = 'abcdefghijklmnopqrstuvwxyz'; window.n = 0;
    window.replace = () => { box.innerHTML = '<div>Replaced ' + names[n % 26] + names[(n / 26 | 0) % 26] + 'word</div>'; n++; };
    replace();
  </script></body>`,
  '/flood': `<body><p id="p">Start words</p><script>
    const names = 'abcdefghijklmnopqrstuvwxyz'; let n = 0;
    window.flood = () => setInterval(() => { const s = document.createElement('section'); s.style = 'position:absolute;top:50px;height:20px;overflow:hidden';
      const id = names[n % 26] + names[(n / 26 | 0) % 26]; s.innerHTML = '<div>' + ('Flood' + id + ' of new words. ').repeat(120) + '</div>'; document.body.append(s); n++; }, 60);
  </script></body>`,
  '/attributes': `<body><div id="box"><p>Some words</p></div><input id="field" placeholder="Old hint"><img id="pic" src="data:,"><div translate="no" id="brand"><input id="kept"></div><select id="list"><option value="1">One choice</option></select></body>`,
  '/append': '<body><p id="a">Hello there</p><p id="b">Good morning</p><p id="c">Nice <b>red</b> house</p><p id="d">Second line</p><p id="e" title="Some title">Third line</p></body>',
  '/many': `<body>${Array.from({ length: 60 }, (_, i) => `<p>${`Text${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10)]} with quite some words in it to fill the batches. `.repeat(12)}</p>`).join('')}</body>`,
};

let browser;
before(async () => {
  browser = await launch({ pages });
  // Modelled on a real answer of Google, which swaps the two inline elements.
  browser.mock.phrases['The <span id="1">very old</span> <span id="2">wooden bridge</span> was closed.'] = '<span id="2">El puente de madera</span> <span id="1">muy antiguo</span> fue cerrado.';
});
after(async () => {
  await browser.close();
  assert.deepEqual(browser.errors, []);
});

const textOf = (page, selector) => page.evaluate((s) => document.querySelector(s).textContent, selector);
const settled = async (page) => {
  await sleep(250);
  await until(async () => {
    const { pending, paused, done } = await page.view.status();
    return done > 0 && pending === 0 && !paused;
  }, 'page is translated', 40_000);
};

test('basic page: everything visible is translated, nothing is added, removed or moved, and restore is exact', async () => {
  const page = await browser.open('/basic');
  await page.evaluate(() => { window.before = snapshot(); window.beforeClosed = snapshot(closedRoot); });
  await browser.startPage(page);
  await settled(page);
  assert.equal(await textOf(page, '#h'), 'Helloñ worldñ');
  assert.equal(await page.title(), 'Pageñ titleñ');
  assert.equal((await textOf(page, '#inline')).trim(), 'Readñ theñ guideñ withñ careñ, thenñ runñ npm install nowñ.');
  assert.equal(await textOf(page, '#inline a'), 'theñ guideñ');
  assert.equal(await textOf(page, '#inline code'), 'npm install');
  assert.equal(await textOf(page, '#links a:first-of-type'), 'swapñ redñ', 'swapped links keep their own words');
  assert.equal(await textOf(page, '#links a:last-of-type'), 'blueñ carñ');
  assert.equal((await textOf(page, '#real')).trim(), 'El puente de madera muy antiguo fue cerrado.');
  assert.equal(await textOf(page, '#spaces'), 'Boldñ italicñgluedñ');
  for (const [selector, text] of [['#pre', 'do not touch'], ['#no', 'Brand name'], ['#no2', 'Brand two'], ['#edit', 'my own words'], ['#es', 'Esto ya está en español'], ['#number', '12:30'], ['#menu', 'Hidden menu'], ['#bare', 'Second choice'], ['#svg style', '.svgwords{fill:red}']]) {
    assert.equal(await textOf(page, selector), text, selector);
  }
  const attributes = await page.evaluate(() => Object.fromEntries([['input', 'placeholder'], ['input', 'value'], ['submit', 'value'], ['named', 'value'], ['img', 'alt'], ['img', 'title'], ['button', 'aria-label']].map(([id, name]) => [`${id}.${name}`, document.getElementById(id).getAttribute(name)])));
  assert.deepEqual(attributes, { 'input.placeholder': 'Yourñ nameñ', 'input.value': 'typed text', 'submit.value': 'Sendñ itñ', 'named.value': 'Delete', 'img.alt': 'Añ redñ carñ', 'img.title': 'Carñ titleñ', 'button.aria-label': 'Closeñ windowñ' });
  assert.equal(await page.evaluate(() => document.getElementById('area').value), 'my draft');
  assert.equal(await textOf(page, '#svg text'), 'Chartñ labelñ');
  assert.equal(await textOf(page, '#prewrap'), 'lineñ oneñ\n\nlineñ twoñ');
  assert.equal(await textOf(page, '#script-text'), 'añ <imgñ srcñ=xñ onerrorñ="windowñ.hackedñ=1"> bñ');
  assert.equal(await page.evaluate(() => document.getElementById('open').shadowRoot.textContent), 'Openñ shadowñ');
  assert.equal((await page.evaluate(() => closedRoot.textContent)).trim(), 'Closedñ shadowñ');
  assert.equal(await textOf(page, '#select option'), 'Firstñ choiceñ');

  await page.evaluate(() => { document.getElementById('menu').setAttribute('style', 'display:block'); });
  await until(async () => await textOf(page, '#menu') === 'Hiddenñ menuñ', 'a menu is translated once it opens');
  // A custom element that gets its shadow root later causes no mutation at all.
  await page.evaluate(() => { document.getElementById('late').attachShadow({ mode: 'open' }).innerHTML = '<p>Late words</p>'; });
  await until(() => page.evaluate(() => document.getElementById('late').shadowRoot.textContent === 'Lateñ wordsñ'), 'late shadow root');

  assert.deepEqual(await page.evaluate(() => window.moved), []);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  assert.equal(await page.evaluate(() => { const now = snapshot(); return now.filter(([node]) => node.getRootNode().host?.id !== 'late').every(([node], i) => node === window.before[i][0]); }), true);
  await page.evaluate(() => { document.getElementById('menu').setAttribute('style', 'display:none'); });
  await browser.restorePage(page);
  await sleep(100);
  const differences = await page.evaluate(() => {
    const now = [...snapshot().filter(([node]) => node.getRootNode().host?.id !== 'late'), ...snapshot(closedRoot)];
    const old = [...window.before, ...window.beforeClosed];
    return now.flatMap(([node, text], i) => (node === old[i][0] && text === old[i][1] ? [] : [[old[i][1], text]])).concat(now.length === old.length ? [] : [['length']]);
  });
  assert.deepEqual(differences, []);
  await page.close();
});

for (const [when, wait] of [['after', 1600], ['before', 150]]) test(`equal passages are sent once; starting again ${when} the answer to a stopped request sends nothing`, async () => {
  const page = await browser.open('/equal');
  const from = browser.mock.calls.length;
  browser.mock.delay = 700;
  await browser.startPage(page);
  await until(() => browser.mock.calls.length > from, 'request');
  await browser.restorePage(page);
  await sleep(wait);
  assert.equal(await textOf(page, 'p'), 'Same words');
  await browser.startPage(page);
  await settled(page);
  browser.mock.delay = 60;
  assert.equal(await textOf(page, 'body'), 'Sameñ wordsñ'.repeat(3));
  assert.deepEqual(browser.mock.calls.slice(from).flatMap(({ q }) => q).sort(), ['Equal', 'Same words']);
  await page.close();
});

test('translating again after restore needs no new request, a reloaded page does', async () => {
  const page = await browser.open('/basic');
  await browser.startPage(page);
  await settled(page);
  const calls = browser.mock.calls.length;
  await browser.restorePage(page);
  await browser.startPage(page);
  await settled(page);
  assert.equal(await textOf(page, '#h'), 'Helloñ worldñ');
  assert.equal(browser.mock.calls.length, calls);
  await page.reload();
  await until(() => page.view.run('() => Boolean(CTE.page)').catch(() => false), 'content script');
  await browser.startPage(page);
  await settled(page);
  assert.equal(await textOf(page, '#h'), 'Helloñ worldñ');
  assert.ok(browser.mock.calls.length > calls);
  await page.close();
});

test('iframes: same origin, srcdoc, cross origin, and one that is added later', async () => {
  const page = await browser.open('/frames');
  const inFrame = (selector) => page.frameLocator(selector).locator('p').textContent();
  await page.frameLocator('#cross').locator('p').waitFor();
  await browser.startPage(page);
  await until(async () => await inFrame('#same') === 'Frameñ textñ' && await inFrame('#srcdoc') === 'Srcdocñ textñ' && await inFrame('#cross') === 'Frameñ textñ', 'all frames');
  await page.evaluate(() => { const f = document.createElement('iframe'); f.id = 'new'; f.src = '/frame'; document.body.append(f); });
  await until(async () => await inFrame('#new') === 'Frameñ textñ', 'the new frame');
  await browser.restorePage(page);
  await until(async () => await inFrame('#cross') === 'Frame text' && await inFrame('#new') === 'Frame text' && await textOf(page, '#p') === 'Top text', 'all restored');
  await page.close();
});

test('React: re-rendering translated text works and the new text is translated', async () => {
  const page = await browser.open('/react');
  await browser.startPage(page);
  await settled(page);
  assert.equal(await textOf(page, '#counter'), 'Youñ haveñ 1 newñ messagesñ');
  assert.equal(await textOf(page, '#name'), 'Writtenñ byñ firstñ personñ todayñ');
  await page.click('#more');
  await until(async () => await textOf(page, '#counter') === 'Youñ haveñ 2 newñ messagesñ', 'counter');
  await until(() => page.evaluate(() => document.getElementById('more').title === 'Addñ oneñ moreñ'), 'changed title');
  await page.evaluate(() => setName('second person'));
  await until(async () => await textOf(page, '#name') === 'Writtenñ byñ secondñ personñ todayñ', 'new name');
  await page.evaluate(() => setBold(false));
  await until(async () => await textOf(page, '#name') === 'Writtenñ byñ secondñ personñ todayñ' && await page.evaluate(() => !document.querySelector('#name b')), 'bold removed');
  await page.evaluate(() => setItems(['cherry cake', 'date roll', 'apple pie']));
  await until(async () => await textOf(page, '#list') === 'cherryñ cakeñdateñ rollñappleñ pieñ', 'keyed list');
  await page.evaluate(() => { setRoute('about'); history.pushState({}, '', '/react/about'); });
  await until(async () => await page.evaluate(() => document.getElementById('about')?.textContent) === 'Aboutñ thisñ placeñ', 'route change');
  await page.evaluate(() => { setItems([]); setCount(9); });
  await until(async () => await textOf(page, '#counter') === 'Youñ haveñ 9 newñ messagesñ', 'counter again');
  await browser.restorePage(page);
  assert.equal(await textOf(page, '#counter'), 'You have 9 new messages');
  assert.equal(await textOf(page, '#about'), 'About this place');
  assert.equal(await textOf(page, '#name'), 'Written by second person today');
  await page.evaluate(() => { setBold(true); setRoute('home'); setCount(10); });
  assert.equal(await textOf(page, '#counter'), 'You have 10 new messages');
  assert.equal(await textOf(page, '#name'), 'Written by second person today');
  await page.close();
});

test('infinite scroll: text is translated as it comes near, not before', async () => {
  const page = await browser.open('/scroll');
  await browser.startPage(page);
  await settled(page);
  const [first, last] = await page.evaluate(() => { const list = document.querySelectorAll('#feed p'); return [list[0].textContent, list[39].textContent]; });
  assert.equal(first, 'Postñ zeroñ');
  assert.equal(last, 'Post three nine', 'far below the viewport');
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, 900);
    await sleep(120);
  }
  await settled(page);
  const visible = await page.evaluate(() => [...document.querySelectorAll('#feed p')].filter((p) => { const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((p) => p.textContent));
  assert.ok(visible.length > 5 && visible.every((text) => text === es(text.replaceAll('ñ', ''))), visible.join());
  await page.close();
});

test('a page that undoes the translation wins, a ticker does not cause a flood', async () => {
  const page = await browser.open('/hostile');
  const calls = browser.mock.calls.length;
  await browser.startPage(page);
  await sleep(4000);
  const fights = await page.evaluate(() => window.fights);
  assert.ok(fights > 0 && fights <= 7, `${fights} fights`);
  assert.equal(await textOf(page, '#fight'), 'Fixed words');
  assert.ok(browser.mock.calls.length - calls <= 8, `${browser.mock.calls.length - calls} calls for a ticker`);
  await page.close();
});

test('replacing an element again and again does not translate every version', async () => {
  const page = await browser.open('/replace');
  await browser.startPage(page);
  await settled(page);
  const before = browser.mock.calls.length;
  for (let i = 0; i < 40; i++) {
    await page.evaluate(() => replace());
    await sleep(150);
  }
  const sent = browser.mock.calls.slice(before).reduce((sum, { q }) => sum + q.length, 0);
  assert.ok(sent > 0 && sent <= 14, `${sent} passages for 40 versions`);
  await until(() => page.evaluate(() => box.textContent.startsWith('Replacedñ')), 'the last version is translated in the end', 12_000);
  await page.close();
});

test('attributes that are added or changed later are translated', async () => {
  const page = await browser.open('/attributes');
  await browser.startPage(page);
  await until(() => page.evaluate(() => field.placeholder === 'Oldñ hintñ'), 'first placeholder');
  // One at a time: a rescan of the whole block for one change must not hide a gap in another.
  const step = async (change, read, expected) => {
    await page.evaluate(`(() => { const add = (html, parent = document.body) => parent.append(document.createRange().createContextualFragment(html)); ${change} })()`);
    await until(async () => await page.evaluate(read) === expected, change);
  };
  await step("field.placeholder = 'New hint'", 'field.placeholder', 'Newñ hintñ');
  await step("pic.alt = 'Red car'", 'pic.alt', 'Redñ carñ');
  await step("add('<input id=alone placeholder=\"Alone hint\">')", 'alone.placeholder', 'Aloneñ hintñ');
  await step("add('<textarea id=area2 placeholder=\"Area hint\">my text</textarea>')", 'area2.placeholder', 'Areañ hintñ');
  await step("add('<img id=pic2 style=display:block alt=\"Blue car\" src=\"data:,\">')", 'pic2.alt', 'Blueñ carñ');
  await step("add('<div id=titled title=\"Box title\"><label><input id=nested placeholder=\"Nested hint\"></label></div>')", 'titled.title + nested.placeholder', 'Boxñ titleñNestedñ hintñ');
  await page.evaluate(() => {
    kept.placeholder = 'Brand hint';
    document.body.append(Object.assign(document.createElement('style'), { id: 'sheet', title: 'Alternate sheet' }));
    list.append(Object.assign(document.createElement('option'), { id: 'bare2', textContent: 'Bare choice' }));
  });
  await sleep(600);
  const read = () => page.evaluate(() => [field.placeholder, pic.alt, alone.placeholder, area2.placeholder, pic2.alt, titled.title, nested.placeholder].join('|'));
  assert.deepEqual(await page.evaluate(() => [kept.placeholder, area2.value, sheet.title, bare2.textContent]), ['Brand hint', 'my text', 'Alternate sheet', 'Bare choice']);
  await browser.restorePage(page);
  await until(async () => await read() === 'New hint|Red car|Alone hint|Area hint|Blue car|Box title|Nested hint', 'restored');
  await page.close();
});

test('text the page adds to a translated node keeps the true original', async () => {
  const page = await browser.open('/append');
  await browser.startPage(page);
  await settled(page);
  const from = browser.mock.calls.length;
  await page.evaluate(() => {
    a.firstChild.appendData(' world');
    b.firstChild.insertData(0, 'Very ');
    c.innerHTML += ' today';
    d.textContent += ' grows';
    e.title += ' longer';
  });
  const read = () => page.evaluate(() => [a.textContent, b.textContent, c.textContent, d.textContent, e.title].join('|'));
  const original = 'Hello there world|Very Good morning|Nice red house today|Second line grows|Some title longer';
  await until(async () => await read() === es(original), 'translated from the whole original');
  assert.ok(!JSON.stringify(browser.mock.calls.slice(from).map(({ q }) => q)).includes('ñ'), 'our own text is never sent');
  await browser.restorePage(page);
  await until(async () => await read() === original, 'restored');
  // Restoring right after the change, before the page observer has reported it.
  await browser.startPage(page);
  await until(async () => await read() === es(original), 'again');
  await page.view.run("() => { document.getElementById('a').firstChild.appendData('!'); CTE.page.restore(); }");
  assert.equal(await textOf(page, '#a'), 'Hello there world!');
  await page.close();
});

test('a page that keeps adding text is paused, also after a worker restart, until the user goes on', async () => {
  const page = await browser.open('/flood');
  browser.mock.burst = { calls: 1000, ms: 1000 };
  await browser.startPage(page);
  await settled(page);
  const from = browser.mock.calls.length;
  const sentSince = (index) => browser.mock.calls.slice(index).reduce((sum, { q }) => sum + q.join('').length, 0);
  await page.evaluate(() => { flood(); });
  const state = () => browser.ask({ type: 'page-state', tabId: page.tabId });
  await until(async () => (await state()).budgetPaused, 'pause', 25_000);
  assert.ok(sentSince(from) <= 60_000 && sentSince(from) > 50_000, `${sentSince(from)} characters`);
  assert.equal(await browser.options.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), page.tabId), '!');
  await browser.stopWorker();
  const paused = browser.mock.calls.length;
  await page.evaluate(() => { const f = document.createElement('iframe'); f.src = '/frame'; document.body.prepend(f); });
  await sleep(1500);
  assert.equal(browser.mock.calls.length, paused, 'nothing is sent while paused, not even by a new frame');
  await page.evaluate(() => getSelection().selectAllChildren(p));
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.text, 'the bubble still works');
  await page.keyboard.press('Escape');

  const popup = await browser.context.newPage();
  await popup.addInitScript((tabId) => { chrome.tabs.query = async () => [{ id: tabId }]; }, page.tabId);
  await popup.goto(`chrome-extension://${browser.id}/popup/popup.html`);
  await popup.locator('#continue:visible').waitFor();
  assert.match(await popup.textContent('#status'), /translation is paused/);
  if (process.env.CTE_E2E_SHOTS) await popup.locator('body').screenshot({ path: `${process.env.CTE_E2E_SHOTS}/popup-paused-light.png` });
  const resumed = browser.mock.calls.length;
  await popup.click('#continue');
  await page.bringToFront();
  await until(() => sentSince(resumed) > 5000, 'goes on');
  await popup.close();
  await page.close();
  browser.mock.burst = { calls: 8, ms: 2000 };
});

test('only the clicked paragraph is redone by the paragraph command', async () => {
  const page = await browser.open('/frames');
  await page.click('#p', { button: 'right' });
  await page.evaluate(() => document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))); // a page cannot choose the paragraph
  const worker = await browser.worker();
  await worker.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'paragraph', engine: 'google', target: 'es' }, { frameId: 0 }), page.tabId);
  await until(async () => await textOf(page, '#p') === 'Topñ textñ', 'paragraph');
  assert.equal(await page.frameLocator('#same').locator('p').textContent(), 'Frame text');
  assert.equal((await page.view.status()).active, false);
  await browser.restorePage(page);
  assert.equal(await textOf(page, '#p'), 'Top text');
  await page.close();
});

test('rate limit: the page waits and goes on by itself', async () => {
  await sleep(2000);
  const page = await browser.open('/many');
  browser.mock.burst = { calls: 2, ms: 1500 };
  await browser.startPage(page);
  await page.evaluate(() => scrollTo(0, 1500));
  await until(async () => browser.mock.refused > 0, 'a refusal');
  await until(async () => (await page.view.status()).paused, 'waiting state');
  assert.equal((await page.view.status()).error, null);
  const calls = browser.mock.calls.length + browser.mock.refused;
  await sleep(5000);
  assert.equal(browser.mock.calls.length + browser.mock.refused, calls, 'nothing is sent during the pause');
  browser.mock.burst = { calls: 8, ms: 2000 };
  await settled(page);
  await page.evaluate(() => scrollTo(0, 0));
  await settled(page);
  assert.equal((await page.view.status()).failed, 0);
  assert.match(await textOf(page, 'p'), /^Textakñ withñ/);
  await page.close();
});
