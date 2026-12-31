#!/usr/bin/env node
// Registers the native host with Chrome and copies it to a place of its own, so the folder
// this file is in (a download, the cache of npx) can be moved or deleted afterwards.
// Usage: node host/install.mjs [--user-data-dir <dir>] [--claude <path>] [--model sonnet|haiku]
import { accessSync, chmodSync, constants, copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MODELS } from './claude.mjs';
import { EXTENSION_IDS, HOST_NAME, RUNTIME_FILES, installPaths, isMain } from './paths.mjs';
import { removeApp } from './uninstall.mjs';

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Links are not resolved: the CLI's own link stays valid when it updates itself. `npx` puts the
 * `node_modules/.bin` of the current folder first on PATH; a program from there is never used,
 * because any project could have placed it.
 */
function findClaude() {
  const isTrusted = (dir) => isAbsolute(dir) && !dir.split(sep).includes('node_modules');
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(isTrusted), join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return dirs.map((dir) => join(dir, 'claude')).find(isExecutable);
}

const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

function wrapperScript({ claude, model, workDir, main }) {
  const path = [...new Set([dirname(process.execPath), dirname(claude), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(delimiter);
  return `#!/bin/sh
# Written by install.mjs of ${HOST_NAME}
export PATH=${quote(path)}
export CTE_CLAUDE=${quote(claude)}
export CTE_MODEL=${quote(model)}
export CTE_WORK_DIR=${quote(workDir)}
exec ${quote(process.execPath)} ${quote(main)} "$@"
`;
}

/** Copies the host with a small package.json, which has its version and lists the files for the uninstaller. */
function copyApp(app) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const code = join(app, 'host');
  removeApp(app);
  mkdirSync(code, { recursive: true });
  for (const name of RUNTIME_FILES) copyFileSync(fileURLToPath(new URL(name, import.meta.url)), join(code, name));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: HOST_NAME, version, type: 'module', files: RUNTIME_FILES }, null, 2) + '\n');
  return join(code, 'main.mjs');
}

export function install(args) {
  const { values } = parseArgs({
    args,
    options: { 'user-data-dir': { type: 'string' }, claude: { type: 'string' }, model: { type: 'string', default: MODELS[0] } },
  });
  if (!MODELS.includes(values.model)) throw new Error(`unknown model, use one of: ${MODELS.join(', ')}`);
  const claude = values.claude ? resolve(values.claude) : findClaude();
  if (!claude || !isExecutable(claude)) throw new Error('the Claude CLI was not found; install Claude Code (https://code.claude.com) or pass its path with --claude <path>');

  const paths = installPaths(values['user-data-dir']);
  mkdirSync(paths.workDir, { recursive: true, mode: 0o700 });
  const main = copyApp(paths.app);
  writeFileSync(paths.wrapper, wrapperScript({ claude, model: values.model, workDir: paths.workDir, main }));
  chmodSync(paths.wrapper, 0o755);
  writeFileSync(paths.manifest, JSON.stringify({
    name: HOST_NAME,
    description: 'Translates text with the local Claude CLI',
    path: paths.wrapper,
    type: 'stdio',
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  }, null, 2) + '\n');
  console.log(`Installed. Go back to the extension's settings and click "Check connection".\n  folder: ${paths.dir}\n  claude: ${claude}\n  node:   ${process.execPath}`);
}

if (isMain(import.meta.url)) {
  try {
    install(process.argv.slice(2));
  } catch (error) {
    console.error(`Install failed: ${error.message}`);
    process.exitCode = 1;
  }
}
