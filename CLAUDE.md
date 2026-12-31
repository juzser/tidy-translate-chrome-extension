# CLAUDE.md

Chrome MV3 extension ("Tidy Translate") that translates selections and whole
pages. Google Cloud Translation is the default engine; Claude runs only when the user asks,
or for every translated selection if `autoClaude` is on, through a native messaging host that starts the
local Claude CLI.

Read `docs/DESIGN.md` before changing behaviour. Later sections override earlier ones. Record
new decisions and findings about the real Google API there.

## Layout
- `extension/worker/`: service worker. `google.js` holds every assumption about the Google API;
  `markers.js` maps tagged translations back to text nodes; `translator.js`, `flow.js`,
  `store.js`, `native.js`, `update.js` cover orchestration, pacing, settings and usage, host, update check.
- `extension/content/`: classic scripts (no imports) sharing `globalThis.CTE`; order is set in the manifest.
- `extension/popup/`, `options/`, `shared/`, `_locales/en`
- `host/`: native host, `install.mjs`, `uninstall.mjs`, and `cli.mjs` for `npx`. The installer copies the host
  next to its wrapper, so rerun it after changing host code.
- `scripts/package.mjs`: builds the release ZIP into `dist/`
- `test/`: unit tests; `test/e2e/`: real browser tests

## Commands
- `npm test`: unit and host tests, no network
- `npm run test:e2e`: browser with a mock Google and a stand-in for the Claude CLI; needs `CTE_E2E_MODULES` (see README.md)
- `npm run test:e2e:claude`: calls the real Claude CLI and uses the account's quota
- `npm run package`: release ZIP and SHA-256
- `npm run test:perf`: run alone on an idle machine

## Rules
- Plain JavaScript, no build step, no runtime dependencies. Node >= 22.
- Write the failing test first. Changes to page translation also need the browser tests.
- Page translation only changes the `data` of existing text nodes and a few attributes. Never add,
  remove or move page nodes: that breaks React and similar frameworks.
- Page text and translations are untrusted. Use `textContent`/`data`, never `innerHTML`.
- The Google key stays in the service worker and extension pages. Never pass it to content scripts,
  URLs, logs or error messages. Never commit a key; tests use fake ones.
- Reserve characters in the monthly guard before each Google request.
- Page translation has a budget per tab (60,000 characters to Google, 30,000 to Claude) that only a user
  action resets. If storage access cannot be restricted, the key must not be read or saved.
- Actions that cost money must come from a real user action (`event.isTrusted`) or be limited.
- Google: put many strings in one call and pace the calls; bursts get 403 `userRateLimitExceeded`.
  Tag inline elements only, never the plain text around them (it ruins the translation).
- Host: spawn the CLI with an argument array, never a shell. Keep `@` escaped in prompts: the CLI
  replaces `@path` with that file's content even with all tools off. One process per request.
- Never log page text. Never write translations to storage.
- Do not change `key` in `extension/manifest.json`: it fixes the extension ID the host allows.
- UI text goes in `_locales/en`. Keep README.md and INSTALLATION.md in step. Docs, comments and commits are in English.

## Release
1. Set the same version in `package.json` and `extension/manifest.json`, and in the `npx` commands of README.md
   and INSTALLATION.md. Update the docs before releasing.
2. Run all suites, then `npm run package`.
3. Tag `v<version>` and attach `tidy-translate-<version>.zip` and its SHA-256 file. The update notice links
   to exactly that name.
