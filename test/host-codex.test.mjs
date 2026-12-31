import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCodex } from '../host/codex-check.mjs';
import { CATALOG, codexArgs } from '../host/codex-config.mjs';
import { codexPaths } from '../host/codex.mjs';
import { findProgram, rememberCodex } from '../host/install.mjs';
import { HostServer } from '../host/server.mjs';

const FAKE = fileURLToPath(new URL('host-fake-codex.mjs', import.meta.url));

function fixture(t, behaviour = 'good') {
  const dir = mkdtempSync(join(tmpdir(), "cte codex it's "));
  const [codexPath, logFile] = [join(dir, 'codex'), join(dir, 'log.jsonl')];
  const quote = (path) => `'${path.replaceAll("'", `'\\''`)}'`;
  const write = (name) => {
    writeFileSync(codexPath, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(FAKE)} ${name} ${quote(logFile)} "$@"\n`);
    chmodSync(codexPath, 0o755);
  };
  write(behaviour);
  writeFileSync(logFile, '');
  const codexDir = join(dir, 'host codex');
  rememberCodex(codexDir, codexPath);
  const stops = [];
  t.after(async () => {
    for (const stop of stops) await stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const log = (event) => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.event === event);
  const paths = codexPaths(codexDir);
  return { dir, codexPath, codexDir, paths, log, stops, write, login: () => writeFileSync(join(paths.home, 'auth.json'), 'dummy') };
}

function start(t, behaviour) {
  const fx = fixture(t, behaviour);
  const waiting = new Map();
  const deltas = [];
  const host = new HostServer({ claudePath: '/nonexistent/claude', workDir: join(fx.dir, 'work'), codexDir: fx.codexDir, send: (m) => (m.type === 'delta' ? deltas.push(m) : waiting.get(m.id)?.(m)) });
  fx.stops.push(() => host.shutdown());
  let id = 0;
  const ask = (message) => new Promise((resolve) => { waiting.set(++id, resolve); host.handle({ id, provider: 'gpt', ...message }); });
  const text = (mode = 'ok') => ask({ type: 'text', text: `FAKE:${mode} $skill @file`, primary: 'es', secondary: 'en' });
  return { ...fx, host, ask, text, deltas };
}
const codeOf = ({ type, code }) => (type === 'error' ? code : type);

test('the settings: no shell, no network tool, no saved thread, and a catalog without tools', () => {
  const args = codexArgs('/x/catalog.json');
  for (const part of ['model_catalog_json="/x/catalog.json"', 'approval_policy="never"', 'sandbox_mode="read-only"', 'web_search="disabled"', 'notify=[]', 'agents.enabled=false', 'shell_tool', 'code_mode', 'apps', 'plugins', 'hooks']) assert.ok(args.includes(part), part);
  assert.deepEqual([args[0], args.at(-1)], ['--strict-config', 'app-server']);
  const [model, ...others] = CATALOG.models;
  assert.deepEqual([others.length, model.shell_type, model.apply_patch_tool_type, model.supports_search_tool, model.experimental_supported_tools], [0, 'disabled', null, false, []]);
});

test('translates text and batches, streamed, each in a thread of its own', async (t) => {
  const { login, ask, text, deltas, log, paths } = start(t);
  login();
  assert.deepEqual(await text(), { id: 1, type: 'done', detected: 'en', target: 'es', text: 'Buenos días' });
  assert.equal(deltas.map((delta) => delta.text).join(''), 'Buenos días');
  const batch = await ask({ type: 'batch', target: 'es', segments: [{ id: 's', parts: ['a', 'b'] }] });
  assert.deepEqual(batch.segments, [{ id: 's', parts: ['C(a)', 'C(b)'] }]);
  const { params } = log('thread').at(-1);
  assert.deepEqual([params.ephemeral, params.approvalPolicy, params.sandbox, params.environments, params.cwd], [true, 'never', 'read-only', [], paths.cwd]);
  assert.deepEqual(readdirSync(paths.cwd), []);
  const { env } = log('start').at(-1);
  assert.deepEqual([env.HOME, env.CODEX_HOME, env.PATH, env.OPENAI_API_KEY], [paths.user, paths.home, '/usr/bin:/bin', undefined]);
  assert.equal(statSync(paths.home).mode & 0o777, 0o700);
  assert.ok(!log('request')[0].content.includes('@'), 'escaped as for Claude');
});

test('the check runs once for a program, again for another one, and its result decides', async (t) => {
  const { login, text, paths, codexPath, host, codexDir, dir, write } = start(t);
  login();
  await text();
  const first = readFileSync(paths.checked, 'utf8');
  assert.equal(JSON.parse(first).passed, true);
  assert.ok(!first.includes('dummy'));
  const again = async () => {
    const answers = [];
    const other = new HostServer({ claudePath: '/nonexistent/claude', workDir: join(dir, 'work'), codexDir, send: (m) => answers.push(m) });
    other.handle({ id: 1, type: 'ping', provider: 'gpt' });
    while (answers.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    await other.shutdown();
    return codeOf(answers[0]);
  };
  await host.shutdown();
  const time = statSync(paths.checked).mtimeMs;
  assert.equal(await again(), 'pong');
  assert.equal(statSync(paths.checked).mtimeMs, time, 'not checked again');
  utimesSync(codexPath, new Date(), new Date(Date.now() - 60_000));
  assert.equal(await again(), 'pong');
  assert.ok(statSync(paths.checked).mtimeMs > time, 'the program changed');
  write('offers-tool');
  assert.equal(await again(), 'CODEX_UNSAFE');
  assert.equal(await again(), 'CODEX_UNSAFE', 'and stays refused');
});

test('every Codex that misbehaves in the check is refused, and nothing is sent', async (t) => {
  for (const behaviour of ['offers-tool', 'additional-tools', 'runs-command', 'runs-silently', 'reaches-out', 'new-item', 'approval', 'mcp', 'finds-tool', 'other-answer', 'exits']) {
    const { login, text, log, paths } = start(t, behaviour);
    login();
    assert.equal(codeOf(await text()), 'CODEX_UNSAFE', behaviour);
    assert.equal(log('request').length, 0, behaviour);
    const { passed, reason } = JSON.parse(readFileSync(paths.checked, 'utf8'));
    assert.deepEqual([passed, typeof reason], [false, 'string'], behaviour);
  }
});

test('in use, anything but a translation ends the process with an error', async (t) => {
  const { login, text } = start(t);
  login();
  for (const mode of ['tool', 'unknown-item', 'approval']) {
    const [hanging, answer] = [text('hang'), await text(mode)];
    assert.equal(codeOf(answer), 'CODEX_STOPPED', mode);
    assert.equal(codeOf(await hanging), 'CODEX_STOPPED', 'the whole process is gone');
    assert.equal(codeOf(await text()), 'done', 'a new one answers');
  }
  for (const behaviour of ['mcp-later', 'agents-file']) {
    const other = start(t, behaviour);
    other.login();
    assert.equal(codeOf(await other.text()), 'CODEX_STOPPED', behaviour);
    assert.equal(other.log('request').length, 0, behaviour);
  }
});

test('missing, not logged in, limits and other failures have their own codes', async (t) => {
  const { login, text, ask, paths, codexPath } = start(t);
  assert.equal(codeOf(await ask({ type: 'ping' })), 'CODEX_NOT_LOGGED_IN');
  assert.equal(codeOf(await text()), 'CODEX_NOT_LOGGED_IN');
  login();
  const pong = await ask({ type: 'ping' });
  assert.deepEqual(pong.providers, { claude: false, gpt: true });
  for (const [mode, code] of [['limit', 'RATE_LIMITED'], ['expired', 'CODEX_NOT_LOGGED_IN'], ['garbage', 'BAD_OUTPUT'], ['exit', 'INTERNAL'], ['ok', 'done']]) assert.equal(codeOf(await text(mode)), code, mode);
  const paid = start(t, 'api-key');
  assert.equal(codeOf(await paid.text()), 'CODEX_NOT_LOGGED_IN', 'an API key would cost money');
  const missing = start(t);
  rmSync(missing.codexPath);
  assert.equal(codeOf(await missing.text()), 'CODEX_NOT_FOUND');
  rmSync(missing.paths.where);
  assert.equal(codeOf(await missing.ask({ type: 'ping' })), 'CODEX_NOT_FOUND');
  assert.ok(existsSync(paths.home) && existsSync(codexPath));
});

test('cancelling interrupts the turn', async (t) => {
  const { login, text, host, log } = start(t);
  login();
  await text();
  text('hang');
  while (log('request').length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
  host.handle({ id: 2, type: 'cancel' });
  while (log('interrupt').length < 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(codeOf(await text()), 'done');
});

/** Needs no login and no network: the check talks to a service on this computer only. */
const real = findProgram('codex');
test('the installed Codex passes the check', { skip: real ? false : 'no Codex CLI on this computer' }, async (t) => {
  const { dir } = fixture(t);
  const catalogPath = join(dir, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify(CATALOG));
  t.diagnostic(execFileSync(real, ['--version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: dir, CODEX_HOME: dir } }).trim());
  assert.equal(await checkCodex({ codexPath: real, catalogPath, version: '0.0.0', instructions: 'x' }), null);
});
