import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFrame, FrameDecoder } from '../host/framing.mjs';
import { EXTENSION_IDS, extensionIdFromKey, installPaths } from '../host/paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const VERSION = readJson('package.json').version;

const script = (name) => fileURLToPath(new URL(`../host/${name}`, import.meta.url));
const run = (name, args, env = {}) => spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const HOST = 'com.chrome_translate_ext.host';

/** Starts the installed wrapper as Chrome does and returns its answer to a ping. */
async function ping(hosts, stops) {
  const { path } = JSON.parse(readFileSync(join(hosts, `${HOST}.json`), 'utf8'));
  const child = spawn(path, ['chrome-extension://x/'], { cwd: '/', env: { PATH: '/usr/bin:/bin' } });
  stops.push(() => child.kill('SIGKILL'));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const decoder = new FrameDecoder();
  child.stdin.write(encodeFrame({ id: 1, type: 'ping' }));
  const answer = await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => { const [message] = decoder.push(chunk); if (message) resolve(message); });
    exited.then((code) => reject(new Error(`the host ended with ${code}`)));
  });
  child.stdin.end();
  await exited;
  delete answer.providers?.gpt; // depends on whether this computer has the Codex CLI
  return answer;
}
const PONG = { id: 1, type: 'pong', version: VERSION, claude: true, providers: { claude: true } };

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "cte it's a dir "));
  const stops = [];
  t.after(() => {
    for (const stop of stops) stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const claude = join(root, 'my claude');
  writeFileSync(claude, '#!/bin/sh\ncat >/dev/null\n');
  chmodSync(claude, 0o755);
  const profile = join(root, 'User Data');
  mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
  writeFileSync(join(profile, 'NativeMessagingHosts', 'com.other.json'), '{}');
  return { root, stops, claude, profile, hosts: join(profile, 'NativeMessagingHosts') };
}

test('the extension ID is derived from the key as Chrome does it', () => {
  const { key } = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url)));
  assert.match(extensionIdFromKey(key), /^[a-p]{32}$/);
  assert.equal(extensionIdFromKey(Buffer.from('').toString('base64')), 'odlameecjipmbmbejkplpemijjgpljce');
});

test('install writes a working wrapper and manifest; uninstall removes exactly those', async (t) => {
  const { stops, claude, profile, hosts } = setup(t);
  for (let i = 0; i < 2; i++) {
    const result = run('install.mjs', ['--user-data-dir', profile, '--claude', claude]);
    assert.equal(result.status, 0, result.stderr);
  }
  const manifest = JSON.parse(readFileSync(join(hosts, `${HOST}.json`), 'utf8'));
  const { key } = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url)));
  assert.equal(manifest.name, HOST);
  assert.equal(manifest.type, 'stdio');
  assert.equal(EXTENSION_IDS[0], extensionIdFromKey(key));
  assert.deepEqual(manifest.allowed_origins, EXTENSION_IDS.map((id) => `chrome-extension://${id}/`));
  assert.ok(statSync(manifest.path).mode & 0o100);

  assert.deepEqual(await ping(hosts, stops), PONG);

  const removed = run('uninstall.mjs', ['--user-data-dir', profile]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(readdirSync(hosts), ['com.other.json']);
  assert.equal(run('uninstall.mjs', ['--user-data-dir', profile]).status, 0);
});

test('install refuses a bad model, an unknown option and a missing claude, and writes nothing', (t) => {
  const { claude, profile, hosts, root } = setup(t);
  for (const args of [['--claude', claude, '--model', 'opus'], ['--claude', claude, '--bogus'], ['--claude', join(root, 'none')]]) {
    const result = run('install.mjs', ['--user-data-dir', profile, ...args]);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.length > 0);
  }
  assert.deepEqual(readdirSync(hosts), ['com.other.json']);
});

test('claude is found on PATH and the chosen model reaches the wrapper', (t) => {
  const { claude, profile, hosts, root } = setup(t);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), readFileSync(claude));
  chmodSync(join(bin, 'claude'), 0o755);
  assert.equal(run('install.mjs', ['--user-data-dir', profile, '--model', 'haiku'], { PATH: bin }).status, 0);
  const wrapper = readFileSync(JSON.parse(readFileSync(join(hosts, `${HOST}.json`), 'utf8')).path, 'utf8');
  assert.match(wrapper, /haiku/);
  assert.ok(wrapper.includes('/bin/claude'));
});

test('a claude inside a project, which npx puts first on PATH, is not used', (t) => {
  const { root, profile, hosts } = setup(t);
  const fake = (dir) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'claude'), '#!/bin/sh\n');
    chmodSync(join(root, dir, 'claude'), 0o755);
    return join(root, dir);
  };
  const planted = fake('project/node_modules/.bin');
  fake('here');
  const real = fake('real bin');
  const result = spawnSync(process.execPath, [script('install.mjs'), '--user-data-dir', profile], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: [planted, 'here', real].join(':') } });
  assert.equal(result.status, 0, result.stderr);
  const { path } = JSON.parse(readFileSync(join(hosts, `${HOST}.json`), 'utf8'));
  const wrapper = readFileSync(path, 'utf8');
  assert.ok(wrapper.includes('/real bin/claude'));
  assert.ok(!wrapper.includes('node_modules') && !wrapper.includes('/here'));
});

test('codex-login uses a folder of its own, and uninstall logs out of it and leaves what Codex wrote', async (t) => {
  const { root, claude, profile, stops } = setup(t);
  const [codex, logFile] = [join(root, 'my codex'), join(root, 'log.jsonl')];
  const fake = fileURLToPath(new URL('host-fake-codex.mjs', import.meta.url));
  const quote = (path) => `'${path.replaceAll("'", `'\\''`)}'`;
  writeFileSync(codex, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fake)} good ${quote(logFile)} "$@"\n`);
  chmodSync(codex, 0o755);
  const args = ['--user-data-dir', profile, '--codex', codex];
  assert.match(run('codex-login.mjs', args).stderr, /install the connection first/);
  assert.equal(run('install.mjs', [...args, '--claude', claude]).status, 0);
  const result = run('codex-login.mjs', args, { OPENAI_API_KEY: 'x' });
  assert.equal(result.status, 0, result.stderr);
  const folder = join(installPaths(profile).dir, 'codex');
  const calls = () => readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual([calls()[0].args, calls()[0].env.CODEX_HOME, calls()[0].env.OPENAI_API_KEY], [['login'], join(folder, 'home'), undefined]);
  assert.equal(statSync(join(folder, 'home')).mode & 0o777, 0o700);
  assert.ok(!result.stdout.includes('dummy'), 'the login is not shown');
  const removed = run('uninstall.mjs', ['--user-data-dir', profile]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /Logged Codex out/);
  assert.match(removed.stdout, /Files that Codex wrote for itself were left/);
  assert.deepEqual([calls().at(-1).args, calls().at(-1).env.CODEX_HOME], [['logout'], join(folder, 'home')]);
  assert.deepEqual(readdirSync(folder), ['home']);
  assert.equal(stops.length, 0);
});

test('uninstall leaves a manifest that belongs to something else', (t) => {
  const { profile, hosts } = setup(t);
  writeFileSync(join(hosts, `${HOST}.json`), '{"name":"other"}');
  assert.notEqual(run('uninstall.mjs', ['--user-data-dir', profile]).status, 0);
  assert.ok(existsSync(join(hosts, `${HOST}.json`)));
});

test('the extension, the host and the package have the same version', () => {
  assert.equal(readJson('extension/manifest.json').version, VERSION);
});

/** A copy of the project that can be deleted. */
function copyProject(root) {
  const project = join(root, 'project');
  mkdirSync(project);
  for (const name of ['host', 'package.json', 'LICENSE', 'README.md']) cpSync(join(ROOT, name), join(project, name), { recursive: true });
  return project;
}

test('the installed host works after the project folder is gone, and can be updated and removed', async (t) => {
  const { root, stops, claude, profile, hosts } = setup(t);
  const project = copyProject(root);
  const args = ['--user-data-dir', profile, '--claude', claude];
  writeFileSync(join(project, 'package.json'), JSON.stringify({ ...readJson('package.json'), version: '0.0.9' }));
  writeFileSync(join(project, 'host', 'languages.mjs'), `${readFileSync(join(ROOT, 'host', 'languages.mjs'), 'utf8')}\n// old`);
  const first = spawnSync(process.execPath, [join(project, 'host', 'install.mjs'), ...args], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  rmSync(project, { recursive: true });
  assert.deepEqual(await ping(hosts, stops), { ...PONG, version: '0.0.9' });
  assert.equal(run('install.mjs', args).status, 0);
  assert.deepEqual(await ping(hosts, stops), PONG);
  assert.equal(run('uninstall.mjs', ['--user-data-dir', profile]).status, 0);
  assert.deepEqual(readdirSync(hosts), ['com.other.json']);
});

test('uninstall and update handle an installation of version 0.1.0, whose wrapper points at the project', async (t) => {
  const { stops, claude, profile, hosts } = setup(t);
  const old = () => {
    const dir = join(hosts, HOST);
    mkdirSync(join(dir, 'work'), { recursive: true });
    writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\nexec node /old/project/host/main.mjs\n', { mode: 0o755 });
    writeFileSync(join(hosts, `${HOST}.json`), JSON.stringify({ name: HOST, path: join(dir, 'run.sh') }));
  };
  old();
  assert.equal(run('uninstall.mjs', ['--user-data-dir', profile]).status, 0);
  assert.deepEqual(readdirSync(hosts), ['com.other.json']);
  old();
  assert.equal(run('install.mjs', ['--user-data-dir', profile, '--claude', claude]).status, 0);
  assert.deepEqual(await ping(hosts, stops), PONG);
});

test('uninstall keeps a file it does not know', (t) => {
  const { claude, profile, hosts } = setup(t);
  run('install.mjs', ['--user-data-dir', profile, '--claude', claude]);
  writeFileSync(join(hosts, HOST, 'app', 'mine.txt'), 'x');
  run('uninstall.mjs', ['--user-data-dir', profile]);
  assert.equal(readFileSync(join(hosts, HOST, 'app', 'mine.txt'), 'utf8'), 'x');
  assert.ok(!existsSync(join(hosts, `${HOST}.json`)));
});

test('one npx command installs from a package and removes, and needs neither the package nor the npm cache later', async (t) => {
  const { root, stops, claude, profile, hosts } = setup(t);
  const project = copyProject(root);
  const cache = join(root, 'npm cache');
  const env = { ...process.env, npm_config_cache: cache, npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_userconfig: join(root, 'npmrc') };
  const npm = (command, args, cwd) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const [{ filename, files }] = JSON.parse(npm('npm', ['pack', '--json'], project));
  assert.ok(files.every(({ path }) => /^(host\/|LICENSE$|README\.md$|package\.json$)/.test(path)), files.map(({ path }) => path).join());
  const tarball = join(root, basename(filename));
  cpSync(join(project, filename), tarball);
  const npx = (...args) => npm('npx', ['--yes', `file:${tarball}`, ...args, '--user-data-dir', profile], root);
  assert.match(npx('--claude', claude, '--model', 'haiku'), /Installed/);
  rmSync(cache, { recursive: true });
  rmSync(project, { recursive: true });
  const wrapper = readFileSync(join(hosts, HOST, 'run.sh'), 'utf8');
  assert.match(wrapper, /haiku/);
  assert.ok(!wrapper.includes('npm cache') && !wrapper.includes('_npx'));
  assert.deepEqual(await ping(hosts, stops), PONG);
  assert.match(npx('uninstall'), /Removed/);
  assert.deepEqual(readdirSync(hosts), ['com.other.json']);
});

test('the command line tool refuses an unknown action', () => {
  const result = run('cli.mjs', ['remove-everything']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /install.*uninstall/);
});
