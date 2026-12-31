import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('the release ZIP has one folder with exactly the files of the extension', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'cte-package-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const name = `tidy-translate-${version}.zip`;
  const run = (command, ...args) => {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  };
  run(process.execPath, join(ROOT, 'scripts', 'package.mjs'), '--out', out);
  assert.deepEqual(readdirSync(out).sort(), [name, `${name}.sha256`]);
  const zip = readFileSync(join(out, name));
  assert.equal(readFileSync(join(out, `${name}.sha256`), 'utf8'), `${createHash('sha256').update(zip).digest('hex')}  ${name}\n`);

  run('unzip', '-q', join(out, name), '-d', join(out, 'x')); // checks the CRCs too
  assert.deepEqual(readdirSync(join(out, 'x')), ['tidy-translate']);
  const files = (dir) => readdirSync(dir, { recursive: true }).filter((path) => statSync(join(dir, path)).isFile() && !path.endsWith('.DS_Store')).sort();
  const [packed, source] = [join(out, 'x', 'tidy-translate'), join(ROOT, 'extension')];
  assert.deepEqual(files(packed), files(source));
  for (const path of files(source)) assert.ok(readFileSync(join(packed, path)).equals(readFileSync(join(source, path))), path);
  assert.equal(JSON.parse(readFileSync(join(packed, 'manifest.json'), 'utf8')).version, version);

  run(process.execPath, join(ROOT, 'scripts', 'package.mjs'), '--out', out);
  assert.ok(readFileSync(join(out, name)).equals(zip), 'the same files give the same ZIP');
});
