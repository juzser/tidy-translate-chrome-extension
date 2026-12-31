# CLAUDE.md

Chrome MV3 extension ("Tidy Translate") that translates selections and whole
pages. Google Cloud Translation is the default engine. One AI provider (Claude, GPT, Gemini or DeepSeek) runs only
when the user asks, or for every translated selection if `autoAi` is on: with the user's API key from the
service worker, or through a native messaging host that starts the local Claude CLI or Codex CLI.

Read `docs/DESIGN.md` before changing behaviour, and `docs/PROVIDERS.md` for anything about the AI. Later sections override earlier ones. Record
new decisions and findings about the real Google API there.

## Layout
- `extension/worker/`: service worker. `google.js` holds every assumption about the Google API;
  `markers.js` maps tagged translations back to text nodes; `translator.js`, `flow.js`,
  `store.js`, `native.js`, `update.js` cover orchestration, pacing, settings and usage, host, update check.
  `engine.js` has the one rule for which engine "just translate" uses. `ai.js` picks the AI provider, `ai-api.js` talks to a service, `providers/` has one file of facts for each.
- `extension/content/`: classic scripts (no imports) sharing `globalThis.CTE`; order is set in the manifest.
  `keys.js` runs first of all and keeps what is typed in the bubble from the page. `picker.js` is also used by the options page.
- `extension/popup/`, `options/`, `shared/`, `_locales/en`. `shared/ai/` holds copies of `host/protocol.mjs` and
  `host/languages.mjs`: change the ones in `host/`, then copy them.
- `host/`: native host, `install.mjs`, `codex-login.mjs`, `uninstall.mjs`, and `cli.mjs` for `npx`. `codex*.mjs`: the Codex CLI and its safety check. The installer copies the host
  next to its wrapper, so rerun it after changing host code.
- `scripts/package.mjs`: builds the release ZIP into `dist/`
- `test/`: unit tests; `test/e2e/`: real browser tests; `test/real/providers.mjs`: real requests, key on standard input

## Commands
- `npm test`: unit and host tests, no network
- `npm run test:e2e`: browser with mocks of Google and the AI services and stand-ins for both CLIs; needs `CTE_E2E_MODULES` (see README.md)
- `npm run test:e2e:claude`: calls the real Claude CLI and uses the account's quota
- `npm run package`: release ZIP and SHA-256
- `npm run test:perf`: run alone on an idle machine

## Rules
- Plain JavaScript, no build step, no runtime dependencies. Node >= 22.
- Write the failing test first. Changes to page translation also need the browser tests.
- Page translation only changes the `data` of existing text nodes and a few attributes. Never add,
  remove or move page nodes: that breaks React and similar frameworks.
- Page text and translations are untrusted. Use `textContent`/`data`, never `innerHTML`.
- API keys stay in the service worker and extension pages. Never pass one to content scripts,
  URLs, logs or error messages. A key only goes to its own provider's host, in a header. Never commit a key; tests use fake ones.
- Reserve characters in the monthly guard before each request to Google or to an AI service with a key.
- Without a Google key the AI is the first engine. A Google key that fails never leads to an AI by itself.
- Never switch the AI provider automatically, above all not from a CLI to a paid key.
- Page translation has a budget per tab (60,000 characters to Google, 30,000 to an AI) that only a user
  action resets. If storage access cannot be restricted, the key must not be read or saved.
- Actions that cost money must come from a real user action (`event.isTrusted`) or be limited.
- Google: put many strings in one call and pace the calls; bursts get 403 `userRateLimitExceeded`.
  Tag inline elements only, never the plain text around them (it ruins the translation).
- Host: spawn the CLI with an argument array, never a shell. Keep `@` escaped in prompts: the CLI
  replaces `@path` with that file's content even with all tools off. One Claude process per request.
- Codex: no page text before `codex-check.mjs` has passed for that program. After a change to `codex-config.mjs` run
  `npm test` with a real Codex CLI installed. Never use or read `~/.codex`, and never open the login file.
- Never log page text. Never write translations to storage.
- Do not change `key` in `extension/manifest.json`: it fixes the extension ID the host allows.
- UI text goes in `_locales/en`. Keep README.md and INSTALLATION.md in step. Docs, comments and commits are in English.

## Release
1. Set the same version in `package.json` and `extension/manifest.json`, and in the `npx` commands of README.md
   and INSTALLATION.md. Update the docs before releasing.
2. Run all suites, then `npm run package`.
3. Tag `v<version>` and attach `tidy-translate-<version>.zip` and its SHA-256 file. The update notice links
   to exactly that name.
