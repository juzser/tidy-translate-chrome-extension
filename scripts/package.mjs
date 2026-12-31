#!/usr/bin/env node
// Builds dist/tidy-translate-<version>.zip, with the extension in one folder, and its SHA-256 file.
// Usage: node scripts/package.mjs [--out <dir>]
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FOLDER = 'tidy-translate';
const DATE = 0x5c21; // 2026-01-01, always the same, so that equal files give an equal ZIP
const UTF8 = 0x0800;

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((name) => !name.split('/').some((part) => part.startsWith('.')))
    .sort();
}

/** `[{ name, data }]` as a ZIP file. */
function zip(entries) {
  const [local, central] = [[], []];
  let offset = 0;
  for (const { name, data } of entries) {
    const [path, packed] = [Buffer.from(name), deflateRawSync(data, { level: 9 })];
    const common = Buffer.alloc(26); // from "version needed" to "extra length", the same in both headers
    [[20, 0], [UTF8, 2], [8, 4], [0, 6], [DATE, 8], [path.length, 22], [0, 24]].forEach(([value, at]) => common.writeUInt16LE(value, at));
    [[crc32(data), 10], [packed.length, 14], [data.length, 18]].forEach(([value, at]) => common.writeUInt32LE(value, at));
    const start = Buffer.from('504b0304', 'hex');
    const entry = Buffer.alloc(46);
    entry.write('504b0102', 0, 'hex');
    entry.writeUInt16LE(20, 4);
    common.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    local.push(start, common, path, packed);
    central.push(entry, path);
    offset += start.length + common.length + path.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('504b0506', 0, 'hex');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const { values } = parseArgs({ options: { out: { type: 'string', default: join(ROOT, 'dist') } } });
const extension = join(ROOT, 'extension');
const { version } = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
if (version !== JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version) throw new Error('package.json and the manifest have different versions');

const archive = zip(filesIn(extension).map((name) => ({ name: `${FOLDER}/${name}`, data: readFileSync(join(extension, name)) })));
const name = `${FOLDER}-${version}.zip`;
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, name), archive);
writeFileSync(join(values.out, `${name}.sha256`), `${createHash('sha256').update(archive).digest('hex')}  ${name}\n`);
console.log(join(values.out, name));
