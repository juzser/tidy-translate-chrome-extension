// Run this one alone: other work on the machine changes the numbers.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, until } from './harness.mjs';

const WORDS = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango'.split(' ');
const name = (i) => `${WORDS[i % 20]} ${WORDS[Math.floor(i / 20) % 20]} ${WORDS[Math.floor(i / 400) % 20]}`;
const rows = Array.from({ length: 2500 }, (_, i) => `<div class="row"><p>Row ${name(i)} with <b>bold ${WORDS[i % 7]}</b> and <a href="#">a link</a></p></div>`).join('');
let browser;
before(async () => { browser = await launch({ pages: { '/big': `<body>${rows}</body>` } }); });
after(() => browser.close());

test('page with 10,000 text nodes', async (t) => {
  browser.mock.burst.calls = 1000;
  await browser.ask({ type: 'settings-save', patch: { monthlyLimit: 10_000_000 } });
  const runs = [];
  for (let run = 0; run < 3; run++) {
    const page = await browser.open('/big');
    const nodes = await page.evaluate(() => {
      window.long = [];
      new PerformanceObserver((list) => long.push(...list.getEntries().map(({ duration }) => duration))).observe({ entryTypes: ['longtask'] });
      let count = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) count++;
      return count;
    });
    const chars = (await browser.ask({ type: 'state' })).usage.chars;
    const start = Date.now();
    await browser.startPage(page);
    await until(() => page.evaluate(() => document.querySelector('p').textContent.startsWith('Rowñ')), 'first paragraph', 20_000);
    const first = Date.now() - start;
    await until(async () => { const { pending } = await page.view.status(); return pending === 0; }, 'visible part', 20_000);
    const visible = Date.now() - start;
    const sent = (await browser.ask({ type: 'state' })).usage.chars - chars;
    const long = await page.evaluate(() => window.long.splice(0));
    // Everything at once: ask for all blocks as if they had been scrolled into view.
    const jump = Date.now();
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += innerHeight) { scrollTo(0, y); await new Promise(requestAnimationFrame); } });
    await until(async () => {
      // Nobody reads this much at once, so the budget of the page pauses it now and then.
      if ((await page.view.status()).error?.code === 'PAUSED') await browser.ask({ type: 'page-continue', tabId: page.tabId });
      return page.evaluate(() => [...document.querySelectorAll('p')].every((p) => p.textContent.startsWith('Rowñ')));
    }, 'all rows', 60_000);
    const all = Date.now() - jump;
    const longAll = await page.evaluate(() => window.long.splice(0));
    const restore = await page.view.run('() => { const start = performance.now(); CTE.page.restore(); return performance.now() - start; }');
    assert.equal(await page.evaluate(() => document.body.textContent.includes('ñ')), false);
    runs.push({ nodes, first, visible, sent, longest: Math.round(Math.max(0, ...long)), all, longestAll: Math.round(Math.max(0, ...longAll)), restore: Math.round(restore) });
    await page.close();
  }
  t.diagnostic(JSON.stringify(runs));
  assert.ok(runs.every(({ longest, first }) => longest < 200 && first < 3000), JSON.stringify(runs));
});
