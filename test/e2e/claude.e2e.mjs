// Real translations through the installed host and the logged-in Claude CLI: about 6 calls a run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, selectText, sleep, until } from './harness.mjs';

const script = (name) => fileURLToPath(new URL(`../../host/${name}`, import.meta.url));
const pages = {
  '/river': `<title>River walk</title><body style="margin:60px;font:19px/1.7 Georgia,serif;max-width:640px"><h1 style="font-size:30px">A walk by the river</h1>
    <p id="p">We sat on the <span id="word">bank</span> of the river and watched the boats go by.</p>
    <p id="idiom">After the storm, the whole village pitched in to rebuild the old bridge.</p>
    <p id="rich">Read <a href="#x">the full story</a> about the <b>old bridge</b>, or run <code>npm install</code> first.</p></body>`,
};
const hostPids = (profile) => {
  try {
    return execFileSync('pgrep', ['-f', 'host/main.mjs']).toString().trim().split('\n').filter((pid) => execFileSync('ps', ['-Eww', '-p', pid]).toString().includes(profile));
  } catch {
    return [];
  }
};

let browser;
let profileDir;
before(async () => {
  browser = await launch({
    pages,
    prepareProfile: (profile) => {
      profileDir = profile;
      execFileSync(process.execPath, [script('install.mjs'), '--user-data-dir', profile]);
    },
  });
  browser.mock.phrases = {
    'bank': 'banco',
    'After the storm, the whole village pitched in to rebuild the old bridge.': 'Después de la tormenta, todo el pueblo ayudó a reconstruir el viejo puente.',
  };
});
after(async () => {
  await browser.close();
  await until(() => hostPids(profileDir).length === 0, 'the host ends with the browser');
});

const shoot = async (page, name) => {
  if (process.env.CTE_E2E_SHOTS) await page.screenshot({ path: join(process.env.CTE_E2E_SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: 760, height: 560 } });
};
const timed = async (t, label, action) => {
  const start = Date.now();
  const value = await action();
  t.diagnostic(`${label}: ${Date.now() - start} ms`);
  return value;
};

test('Chrome starts the host and it answers', async (t) => {
  assert.equal(await timed(t, 'start and ping', () => browser.ask({ type: 'host-check', provider: 'claude-cli' })), 'OK');
  assert.equal(hostPids(profileDir).length, 1);
});

test('selection: Google first, then Claude with the context of the sentence', async (t) => {
  const page = await browser.open('/river');
  await sleep(2500); // the host has its processes ready
  await selectText(page, '#idiom');
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.text?.startsWith('Después de la tormenta'), 'Google');
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble()).busy, 'Claude at work');
  const working = await page.view.bubble();
  assert.match(working.text, /^Después de la tormenta/, 'the Google text stays readable');
  assert.equal(working.ai, true);
  await shoot(page, 'bubble-claude-working-light');
  const bubble = await timed(t, 'sentence', () => until(async () => { const b = await page.view.bubble(); return b.busy ? null : b; }, 'Claude', 30_000));
  t.diagnostic(`Claude: ${bubble.text ?? bubble.problem}`);
  assert.ok(bubble.text && bubble.ai);
  await sleep(200);
  await shoot(page, 'bubble-claude-result-light');
  await page.keyboard.press('Escape');

  await browser.ask({ type: 'settings-save', patch: { theme: 'dark' } });
  await selectText(page, '#word');
  await browser.command('translate-selection', page);
  await until(async () => (await page.view.bubble())?.text === 'banco', 'Google');
  await timed(t, 'word', async () => {
    await page.view.click('.bubble .slot');
    await until(async () => { const b = await page.view.bubble(); return !b.busy && b.ai; }, 'Claude', 30_000);
  });
  await page.view.click('.more');
  await sleep(200);
  const word = await page.view.bubble();
  t.diagnostic(`Claude: ${word.text} / ${word.senses}`);
  assert.match(word.text, /orilla|ribera|margen/i, 'the meaning that fits a river');
  await shoot(page, 'bubble-claude-word-popover-dark');
  await browser.ask({ type: 'settings-save', patch: { theme: 'auto' } });
  await page.close();
});

test('page: redo with Claude keeps links and code, then restore', async (t) => {
  const page = await browser.open('/river');
  const before = await page.evaluate(() => document.body.textContent);
  await timed(t, 'page', async () => {
    await browser.startPage(page, { engine: 'ai' });
    await until(async () => { const s = await page.view.status(); return s.error || (s.done >= 4 && s.pending === 0); }, 'page', 40_000);
  });
  assert.equal((await page.view.status()).error, null);
  const rich = await page.evaluate(() => [document.querySelector('#rich').textContent, document.querySelector('#rich a').textContent, document.querySelector('#rich code').textContent]);
  t.diagnostic(`Claude: ${rich.join(' | ')}`);
  assert.equal(rich[2], 'npm install');
  assert.ok(rich[1].trim().length > 0);
  await browser.restorePage(page);
  await until(async () => await page.evaluate(() => document.body.textContent) === before, 'exact original');
  await page.close();
});

test('automatic: Google\'s text first, then Claude\'s, after one press', async (t) => {
  await browser.ask({ type: 'settings-save', patch: { autoAi: true } });
  const page = await browser.open('/river');
  await selectText(page, '#idiom');
  await until(() => page.view.hasIcon(), 'icon');
  await page.view.click('.start');
  const google = await timed(t, 'Google (mock)', () => until(async () => { const b = await page.view.bubble(); return b?.text ? b : null; }, 'Google'));
  assert.match(google.text, /^Después de la tormenta/);
  assert.deepEqual([google.busy, google.ai], [true, true]);
  const claude = await timed(t, 'then Claude', () => until(async () => { const b = await page.view.bubble(); return b.busy ? null : b; }, 'Claude', 30_000));
  t.diagnostic(`Claude: ${claude.text}`);
  assert.deepEqual([claude.ai, claude.aiFailed, claude.problem], [true, false, null]);
  await browser.ask({ type: 'settings-save', patch: { autoAi: false } });
  await page.close();
});

test('a killed host is started again for the next request', async (t) => {
  for (const pid of hostPids(profileDir)) process.kill(Number(pid), 'SIGKILL');
  await sleep(300);
  assert.equal(await timed(t, 'restart', () => browser.ask({ type: 'host-check', provider: 'claude-cli' })), 'OK');
  assert.equal(hostPids(profileDir).length, 1);
});
