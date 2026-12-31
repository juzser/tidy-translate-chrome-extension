#!/usr/bin/env node
// Logs the Codex CLI in for this extension alone. Codex keeps the login in a folder of its own next to
// the host; the one the user has in ~/.codex is neither used nor changed. Nothing here reads the login.
// Usage: node host/codex-login.mjs [--user-data-dir <dir>] [--codex <path>]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { codexPaths, codexProgram } from './codex.mjs';
import { findProgram, isExecutable, rememberCodex } from './install.mjs';
import { installPaths, isMain } from './paths.mjs';

export function codexLogin(args) {
  const { values } = parseArgs({ args, options: { 'user-data-dir': { type: 'string' }, codex: { type: 'string' } } });
  const paths = installPaths(values['user-data-dir']);
  if (!existsSync(paths.wrapper)) throw new Error('install the connection first: run the same command without "codex-login"');
  const codex = values.codex ? resolve(values.codex) : findProgram('codex');
  if (!codex || !isExecutable(codex)) throw new Error('the Codex CLI was not found; install it (https://developers.openai.com/codex/cli) or pass its path with --codex <path>');
  rememberCodex(paths.codex, codex);
  const { OPENAI_API_KEY: _, CODEX_API_KEY: __, ...env } = process.env; // the login is for the ChatGPT plan
  const { status, error } = spawnSync(codexProgram(codex).path, ['login'], { stdio: 'inherit', env: { ...env, CODEX_HOME: codexPaths(paths.codex).home } });
  if (error || status !== 0) throw new Error('codex login did not finish');
  console.log('Done. Go back to the extension\'s settings and click "Check connection" under GPT.');
}

if (isMain(import.meta.url)) {
  try {
    codexLogin(process.argv.slice(2));
  } catch (error) {
    console.error(`Login failed: ${error.message}`);
    process.exitCode = 1;
  }
}
