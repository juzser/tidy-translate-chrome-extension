#!/usr/bin/env node
// Registers the native host with Chrome and copies it to a place of its own, so the folder
// this file is in (a download, the cache of npx) can be moved or deleted afterwards.
// Usage: node host/install.mjs [--user-data-dir <dir>] [--claude <path>] [--model sonnet|haiku] [--codex <path>]
// It needs the Claude CLI, the Codex CLI, or both.
import { accessSync, chmodSync, constants, copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MODELS } from './claude.mjs';
import { codexPaths, makeCodexFolders } from './codex.mjs';
import { EXTENSION_IDS, HOST_NAME, RUNTIME_FILES, installPaths, isMain } from './paths.mjs';
import { removeApp } from './uninstall.mjs';

export function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Links are not resolved: a CLI's own link stays valid when it updates itself. `npx` puts the
 * `node_modules/.bin` of the current folder first on PATH; a program from there is never used,
 * because any project could have placed it.
 */
export function findProgram(name) {
  const isTrusted = (dir) => isAbsolute(dir) && !dir.split(sep).includes('node_modules');
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(isTrusted), join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return dirs.map((dir) => join(dir, name)).find(isExecutable);
}

const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

function wrapperScript({ claude, model, workDir, codexDir, main }) {
  const path = [...new Set([dirname(process.execPath), ...(claude ? [dirname(claude)] : []), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(delimiter);
  return `#!/bin/sh
# Written by install.mjs of ${HOST_NAME}
export PATH=${quote(path)}
export CTE_CLAUDE=${quote(claude ?? '/nonexistent/claude')}
export CTE_MODEL=${quote(model)}
export CTE_WORK_DIR=${quote(workDir)}
export CTE_CODEX_DIR=${quote(codexDir)}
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

/** Where Codex is, for the host. Its own folder is only used by this extension, never `~/.codex`. */
export function rememberCodex(dir, codex) {
  const paths = codexPaths(dir);
  makeCodexFolders(paths);
  writeFileSync(paths.where, JSON.stringify({ path: codex }) + '\n');
}

export function install(args) {
  const { values } = parseArgs({
    args,
    options: { 'user-data-dir': { type: 'string' }, claude: { type: 'string' }, codex: { type: 'string' }, model: { type: 'string', default: MODELS[0] } },
  });
  if (!MODELS.includes(values.model)) throw new Error(`unknown model, use one of: ${MODELS.join(', ')}`);
  const pick = (name) => {
    const path = values[name] ? resolve(values[name]) : findProgram(name);
    if (values[name] && !isExecutable(path)) throw new Error(`${path} is not a program`);
    return path;
  };
  const [claude, codex] = [pick('claude'), pick('codex')];
  if (!claude && !codex) throw new Error('neither the Claude CLI nor the Codex CLI was found; install Claude Code (https://code.claude.com) or pass its path with --claude <path>');

  const paths = installPaths(values['user-data-dir']);
  mkdirSync(paths.workDir, { recursive: true, mode: 0o700 });
  const main = copyApp(paths.app);
  writeFileSync(paths.wrapper, wrapperScript({ claude, model: values.model, workDir: paths.workDir, codexDir: paths.codex, main }));
  chmodSync(paths.wrapper, 0o755);
  if (codex) rememberCodex(paths.codex, codex);
  writeFileSync(paths.manifest, JSON.stringify({
    name: HOST_NAME,
    description: 'Translates text with the Claude CLI or the Codex CLI of this computer',
    path: paths.wrapper,
    type: 'stdio',
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  }, null, 2) + '\n');
  console.log(`Installed. Go back to the extension's settings and click "Check connection".\n  folder: ${paths.dir}\n  claude: ${claude ?? 'not found'}\n  codex:  ${codex ?? 'not found'}\n  node:   ${process.execPath}`);
}

if (isMain(import.meta.url)) {
  try {
    install(process.argv.slice(2));
  } catch (error) {
    console.error(`Install failed: ${error.message}`);
    process.exitCode = 1;
  }
}
