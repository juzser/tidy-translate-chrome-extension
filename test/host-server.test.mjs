import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { encodeFrame, FrameDecoder } from '../host/framing.mjs';
import { HostServer } from '../host/server.mjs';

const FAKE = fileURLToPath(new URL('host-fake-claude.mjs', import.meta.url));
const { version: VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const MAIN = fileURLToPath(new URL('../host/main.mjs', import.meta.url));

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cte host ')));
  const logFile = join(dir, 'log.jsonl');
  const claudePath = join(dir, 'claude');
  writeFileSync(logFile, '');
  writeFileSync(claudePath, `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' '${logFile}' "$@"\n`);
  chmodSync(claudePath, 0o755);
  // One hook, processes first: they write to `dir`, and node skips later hooks once one has failed.
  const stops = [];
  t.after(async () => {
    try {
      for (const stop of stops) await stop();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  const log = (event) => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => !event || e.event === event);
  return { dir, stops, claudePath, workDir: join(dir, 'work'), log };
}

async function until(check, what = 'condition', ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function start(t, options = {}) {
  const fx = fixture(t);
  const sent = [];
  const host = new HostServer({ claudePath: fx.claudePath, workDir: fx.workDir, send: (m) => { encodeFrame(m); sent.push(m); }, ...options });
  fx.stops.push(() => host.shutdown());
  const final = (id) => until(() => sent.find((m) => m.id === id && m.type !== 'delta'), `reply ${id}`);
  return { ...fx, host, sent, final };
}
const text = (id, mode = 'ok', extra = {}) => ({ id, type: 'text', text: `FAKE:${mode}`, primary: 'es', secondary: 'en', ...extra });
const batch = (id, mode = 'ok', segments = [{ id: 's1', parts: [`FAKE:${mode}`, 'b'] }]) => ({ id, type: 'batch', target: 'es', segments });

test('ping reports the version and whether claude is present', async (t) => {
  const { host, final } = start(t);
  host.handle({ id: 1, type: 'ping' });
  assert.deepEqual(await final(1), { id: 1, type: 'pong', version: VERSION, claude: true, providers: { claude: true, gpt: false } });
  const missing = start(t, { claudePath: '/nonexistent/claude' });
  missing.host.handle({ id: 1, type: 'ping' });
  assert.equal((await missing.final(1)).claude, false);
});

test('text is streamed as deltas and then done', async (t) => {
  const { host, sent, final } = start(t);
  host.handle(text(1, 'split'));
  assert.deepEqual(await final(1), { id: 1, type: 'done', detected: 'en', target: 'es', text: 'Buenos días amigos' });
  const deltas = sent.filter((m) => m.type === 'delta');
  assert.ok(deltas.length > 1);
  assert.equal(deltas.map((m) => m.text).join(''), 'Buenos días amigos');
});

test('text works without deltas, inside a fence, and in the other direction', async (t) => {
  const { host, final } = start(t);
  host.handle(text(1, 'nodelta'));
  host.handle(text(2, 'fence'));
  host.handle(text(3, 'from-es'));
  assert.equal((await final(1)).text, 'Buenos días');
  assert.equal((await final(2)).text, 'Buenos días');
  assert.deepEqual(await final(3), { id: 3, type: 'done', detected: 'es', target: 'en', text: 'Hello' });
});

test('batch returns segments and lists the invalid ones', async (t) => {
  const { host, final } = start(t);
  host.handle(batch(1));
  assert.deepEqual(await final(1), { id: 1, type: 'done', segments: [{ id: 's1', parts: ['T(FAKE:ok)', 'T(b)'] }], failed: [] });
  host.handle(batch(2, 'badcount', [{ id: 'x', parts: ['FAKE:badcount'] }, { id: 'y', parts: ['a', 'b'] }, { id: 'z', parts: ['a', 'b'] }]));
  assert.deepEqual(await final(2), { id: 2, type: 'done', segments: [{ id: 'x', parts: ['T(FAKE:badcount)'] }], failed: ['y', 'z'] });
  host.handle(batch(3, 'fence'));
  assert.deepEqual((await final(3)).failed, []);
  host.handle(batch(4, 'wholearray'));
  assert.deepEqual((await final(4)).failed, []);
});

test('failures map to error codes', async (t) => {
  const { host, final } = start(t);
  const expected = { auth: 'NOT_LOGGED_IN', rate: 'RATE_LIMITED', server: 'INTERNAL', crash: 'INTERNAL', noheader: 'BAD_OUTPUT', wrongtarget: 'BAD_OUTPUT', empty: 'BAD_OUTPUT', truncated: 'BAD_OUTPUT', huge: 'BAD_OUTPUT' };
  for (const [mode, code] of Object.entries(expected)) {
    host.handle(text(mode, mode));
    const reply = await final(mode);
    assert.equal(reply.type, 'error', mode);
    assert.equal(reply.code, code, mode);
    assert.equal(typeof reply.message, 'string');
  }
  host.handle(batch('g', 'garbage'));
  assert.equal((await final('g')).code, 'BAD_OUTPUT');
});

test('a missing claude is CLAUDE_NOT_FOUND', async (t) => {
  const { host, final } = start(t, { claudePath: '/nonexistent/claude' });
  host.handle(text(1));
  assert.equal((await final(1)).code, 'CLAUDE_NOT_FOUND');
});

test('bad requests are answered with their id when there is one', async (t) => {
  const { host, sent, log } = start(t);
  host.handle(text(5, 'ok', { primary: 'nope' }));
  host.handle(undefined);
  assert.deepEqual(sent.map((m) => [m.id, m.code]), [[5, 'BAD_REQUEST'], [null, 'BAD_REQUEST']]);
  assert.equal(log().length, 0);
});

test('an id that is still in use is refused', async (t) => {
  const { host, sent } = start(t);
  host.handle(text(1, 'hang'));
  host.handle(text(1));
  assert.equal(sent[0].code, 'BAD_REQUEST');
});

test('claude gets the agreed arguments, a clean environment and an empty directory', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'must-not-leak';
  t.after(() => delete process.env.ANTHROPIC_API_KEY);
  const { host, final, log, workDir } = start(t, { model: 'haiku' });
  host.handle(text(1));
  await final(1);
  const { args, cwd, env } = log('start')[0];
  const value = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(value('--model'), 'haiku');
  assert.equal(value('--effort'), 'low');
  assert.equal(value('--tools'), '');
  assert.equal(value('--setting-sources'), '');
  for (const flag of ['-p', '--strict-mcp-config', '--no-session-persistence', '--include-partial-messages', '--verbose']) assert.ok(args.includes(flag), flag);
  assert.equal(cwd, workDir);
  assert.equal(env.MAX_THINKING_TOKENS, '0');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.throws(() => new HostServer({ claudePath: 'x', workDir, model: 'opus', send() {} }), /model/);
});

test('the pool is pre-started and refilled, and a process serves one request', async (t) => {
  const { host, final, log } = start(t);
  host.warm();
  const warmed = (await until(() => log('start').length === 2 && log('start'), 'warm pool')).map((e) => e.pid);
  host.handle(text(1));
  await final(1);
  host.handle(text(2));
  await final(2);
  host.handle(batch(3));
  await final(3);
  const requests = log('request');
  assert.equal(new Set(requests.map((e) => e.pid)).size, 3);
  assert.ok(requests.every((e) => e.count === 1));
  assert.ok(warmed.includes(requests[0].pid) && warmed.includes(requests[2].pid));
  await until(() => log('start').length === 5, 'refill');
  await sleep(100);
  assert.equal(log('start').length, 5);
});

test('at most 4 run at once and queued text goes before queued batches', async (t) => {
  const { host, final, log } = start(t);
  for (let i = 1; i <= 4; i++) host.handle(batch(i, 'hang'));
  for (const i of [5, 6]) host.handle(batch(i));
  host.handle(text('t'));
  await until(() => log('request').length >= 4, '4 requests');
  await sleep(300);
  assert.equal(log('request').length, 4, 'the others wait, since none of the 4 ends');
  host.handle({ id: 1, type: 'cancel' }); // one place, so the queued ones follow one after the other
  await Promise.all([5, 6, 't'].map(final));
  assert.deepEqual(log('request').slice(4).map((e) => e.content.includes('segments')), [false, true, true]);
});

test('cancel stops a running or queued request and sends nothing for it', async (t) => {
  const { host, sent, final, log } = start(t, { maxBusy: 1 });
  host.handle(text(1, 'partial-then-hang'));
  await until(() => sent.some((m) => m.type === 'delta'), 'delta');
  host.handle(text(2));
  host.handle({ id: 2, type: 'cancel' });
  host.handle(text(3));
  host.handle({ id: 1, type: 'cancel' });
  host.handle({ id: 'unknown', type: 'cancel' });
  await final(3);
  assert.deepEqual([...new Set(sent.filter((m) => m.type !== 'delta').map((m) => m.id))], [3]);
  await until(() => !alive(log('request')[0].pid), 'cancelled child to exit');
  host.handle(text(1));
  assert.equal((await final(1)).type, 'done');
});

test('a request that takes too long is TIMEOUT and frees its slot', async (t) => {
  const { host, final, log } = start(t, { requestTimeoutMs: 400, maxBusy: 1 });
  host.handle(text(1, 'hang'));
  assert.equal((await final(1)).code, 'TIMEOUT');
  await until(() => log('request').every((e) => !alive(e.pid)), 'child exit');
  host.handle({ id: 2, type: 'ping' });
  assert.equal((await final(2)).type, 'pong');
});

test('idle processes stop after the idle time and start again on the next request', async (t) => {
  const { host, final, log } = start(t, { idleMs: 2500 });
  host.warm();
  const pids = (await until(() => log('start').length === 2 && log('start'), 'warm pool')).map((e) => e.pid);
  await until(() => pids.every((pid) => !alive(pid)), 'idle shutdown');
  await sleep(100);
  assert.equal(log('start').length, 2);
  host.handle(text(1));
  assert.equal((await final(1)).type, 'done');
});

test('after a login failure the waiting processes are replaced', async (t) => {
  const { host, final, log } = start(t);
  host.warm();
  const stale = (await until(() => log('start').length === 2 && log('start'), 'warm pool')).map((e) => e.pid);
  host.handle(text(1, 'auth'));
  assert.equal((await final(1)).code, 'NOT_LOGGED_IN');
  await until(() => stale.every((pid) => !alive(pid)), 'stale exit');
});

function spawnMain(t, env = {}) {
  const fx = fixture(t);
  const child = spawn(process.execPath, [MAIN], { env: { CTE_CLAUDE: fx.claudePath, CTE_WORK_DIR: fx.workDir, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  fx.stops.push(() => child.kill('SIGKILL'));
  const got = [];
  let stderr = '';
  const decoder = new FrameDecoder();
  child.stdout.on('data', (chunk) => got.push(...decoder.push(chunk)));
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { ...fx, child, got, exited, stderr: () => stderr };
}

test('the host process speaks frames and kills all children when stdin ends', async (t) => {
  const { child, got, exited, log, stderr } = spawnMain(t);
  child.stdin.write(Buffer.concat([encodeFrame({ id: 1, type: 'ping' }), encodeFrame(text(2)), encodeFrame(text(3, 'hang'))]));
  await until(() => got.some((m) => m.id === 2 && m.type === 'done') && log('request').length === 2, 'replies');
  child.stdin.end();
  assert.equal(await exited, 0);
  assert.ok(log('start').length >= 3);
  assert.ok(log('start').every((e) => !alive(e.pid)));
  assert.ok(!stderr().includes('FAKE'));
});

test('the host process kills all children on SIGTERM', async (t) => {
  const { child, exited, log } = spawnMain(t);
  child.stdin.write(encodeFrame(text(3, 'hang')));
  await until(() => log('request').length === 1 && log('start').length === 3, 'children');
  child.kill('SIGTERM');
  await exited;
  assert.ok(log('start').every((e) => !alive(e.pid)));
});

test('an oversized frame gets an error and ends the host', async (t) => {
  const { child, got, exited } = spawnMain(t);
  child.stdin.write(Buffer.alloc(4, 0xff));
  assert.equal(await exited, 1);
  assert.deepEqual(got.map((m) => [m.id, m.code]), [[null, 'BAD_REQUEST']]);
});

test('without a work directory setting the host uses and removes a temporary one', async (t) => {
  const { child, exited, log } = spawnMain(t, { CTE_WORK_DIR: '' });
  child.stdin.write(encodeFrame({ id: 1, type: 'ping' }));
  await until(() => log('start').length === 2, 'warm pool');
  const { cwd } = log('start')[0];
  assert.ok(existsSync(cwd));
  child.stdin.end();
  await exited;
  assert.ok(!existsSync(cwd));
});
