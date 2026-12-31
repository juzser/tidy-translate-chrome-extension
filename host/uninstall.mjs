#!/usr/bin/env node
// Removes what install.mjs wrote.
// Usage: node host/uninstall.mjs [--user-data-dir <dir>]
import { existsSync, readFileSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { HOST_NAME, RUNTIME_FILES, installPaths, isMain } from './paths.mjs';

/** Only empty directories are removed, so nothing unknown is deleted. Returns whether it is gone. */
function removeIfEmpty(dir) {
  if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  return !existsSync(dir);
}

/** Removes the copied host. Another version may have had other files, so it lists its own. */
export function removeApp(app) {
  const description = join(app, 'package.json');
  let files;
  try {
    ({ files } = JSON.parse(readFileSync(description, 'utf8')));
  } catch { /* not there, or damaged: the known names are left */ }
  const names = [...RUNTIME_FILES, ...(Array.isArray(files) ? files : [])].filter((name) => /^[\w-]+\.mjs$/.test(name));
  for (const name of names) rmSync(join(app, 'host', name), { force: true });
  rmSync(description, { force: true });
  removeIfEmpty(join(app, 'host'));
  removeIfEmpty(app);
}

export function uninstall(args) {
  const { values } = parseArgs({ args, options: { 'user-data-dir': { type: 'string' } } });
  const paths = installPaths(values['user-data-dir']);
  if (existsSync(paths.manifest) && JSON.parse(readFileSync(paths.manifest, 'utf8')).name !== HOST_NAME) {
    throw new Error(`${paths.manifest} was not written by this installer`);
  }
  const found = existsSync(paths.manifest) || existsSync(paths.dir);
  rmSync(paths.manifest, { force: true });
  rmSync(paths.wrapper, { force: true });
  removeApp(paths.app);
  removeIfEmpty(paths.workDir);
  const isGone = removeIfEmpty(paths.dir);
  console.log(!found ? 'Nothing to remove' : isGone ? 'Removed the connection to Claude.' : `Removed the connection to Claude. Other files were left in ${paths.dir}`);
}

if (isMain(import.meta.url)) {
  try {
    uninstall(process.argv.slice(2));
  } catch (error) {
    console.error(`Uninstall failed: ${error.message}`);
    process.exitCode = 1;
  }
}
