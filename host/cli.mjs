#!/usr/bin/env node
// What `npx` runs: npx --yes github:juzser/tidy-translate-chrome-extension#v<version> [install|codex-login|uninstall] [options]
import { codexLogin } from './codex-login.mjs';
import { install } from './install.mjs';
import { uninstall } from './uninstall.mjs';

const ACTIONS = { install, 'codex-login': codexLogin, uninstall };
const args = process.argv.slice(2);
const action = args.length === 0 || args[0].startsWith('-') ? 'install' : args.shift();

try {
  if (!Object.hasOwn(ACTIONS, action)) throw new Error(`unknown action "${action}", use install, codex-login or uninstall`);
  ACTIONS[action](args);
} catch (error) {
  console.error(`Failed: ${error.message}`);
  process.exitCode = 1;
}
