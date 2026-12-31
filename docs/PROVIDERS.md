# AI providers

Since 0.3.0 the "translate with AI" step (shortcut again, bubble icon, popover, popup, menu, automatic
translation) uses one provider out of six. Google Cloud Translation stays the first step.

| Id | Shown as | How | Default model |
| --- | --- | --- | --- |
| `claude-cli` (active at first) | Claude (CLI) | native host, Claude plan | `sonnet` |
| `claude-api` | Claude (API key) | service worker | `claude-haiku-5-5` |
| `gpt-cli` | GPT (Codex CLI) | native host, ChatGPT plan | `gpt-6-luna` |
| `gpt-api` | GPT (API key) | service worker | `gpt-6-luna` |
| `gemini-api` | Gemini (API key) | service worker | `gemini-3.5-flash-lite` |
| `deepseek-api` | DeepSeek (API key) | service worker | `deepseek-flash` |

## Rules
- Exactly one is active. One that is not set up cannot be switched on. The extension never switches by
  itself, above all not from a CLI to a paid key: when the active one fails or loses its key, it says so.
- Every AI request of a page carries the id of the provider the user saw. If another one is active by then, the worker sends
  nothing and answers `PROVIDER_CHANGED`. A switch also closes open bubbles and stops pages translated by the AI.
- Names, menus, errors and the privacy text follow the active provider. Its mark is the letters "AI", nobody's logo.
- Every rule of the Google key applies to each key: trusted storage only (`key:<id>`), never in a content script, URL,
  log or error. A key only goes to its own provider's host, in a header. A key with another service's
  prefix is refused (`KEY_OTHER`), and so are admin keys (`KEY_ADMIN`). Plain `sk-` keys of OpenAI and DeepSeek look
  the same, which is said next to their fields. An answer that repeats the key is thrown away.
- Same prompts, checks, errors, cancelling, timeout (60 s) and budget per tab for all.
- API providers have their own monthly character count (`usage:<id>`) and limit (300,000 at first), counted before
  sending: text plus context, and at least 500 per request, since the instructions cost something too. Characters
  are given back only when the service refused the request itself, never after an answer has begun. The CLIs have no such limit; their plan has one.

## Parts
- `extension/shared/providers.js`: names, links, and whether a provider is `api` or `host`.
- `extension/worker/providers/*.js`: the only files with a service's address, model, headers, events and error codes.
- `extension/worker/ai-api.js`: the request, the event stream, the checks. `worker/ai.js`: picks the provider.
- `host/protocol.mjs` and `host/languages.mjs` hold the prompts and the parsing. The extension cannot load files from
  outside its folder, so `extension/shared/ai/` has copies; a test fails if they differ.
- Host protocol: `provider: "claude" | "gpt"` on `ping`, `text` and `batch`, Claude if missing. `pong` lists
  `providers`. A host before 0.3.0 ignores the name and would answer with Claude, so the extension pings
  first and says "Update the connection" if the name is not in the list.
- A provider answers in plain text: `en>es` and the translation, or one JSON row per segment. No JSON mode is used:
  DeepSeek's can return only blanks, and one format needs one parser. A blank answer is asked for once more.

## Facts about the services
Read in the official documentation on 2026-12-31. **None of it was tried with a real key yet**: run
`node test/real/providers.mjs <id>` for that.

| | Claude | GPT | Gemini | DeepSeek |
| --- | --- | --- | --- | --- |
| `POST` | `api.anthropic.com/v1/messages` | `api.openai.com/v1/responses` | `generativelanguage.googleapis.com/v1beta/interactions` | `api.deepseek.com/chat/completions` |
| Key header | `x-api-key` | `Authorization: Bearer` | `x-goog-api-key` | `Authorization: Bearer` |
| $ per 1M tokens in / out | 0.10 / 0.50 | 0.10 / 0.50 | 0.30 / 2.50 | 0.15 / 0.60, double at peak |
| Least thinking | `thinking: disabled` | `reasoning.effort: none` | `thinking_level: minimal`, never fully off | `thinking: disabled` |
| No balance | 402 | 429 `credit_balance_exhausted` | 402 | 402 |
| Wrong key | 401 | 401 | 401 or 400, the pages differ | 401 |
| Overloaded | 529 | 503 | 503 | 503, or `insufficient_system_resource` |

- Claude: requests from an extension carry an `Origin`, so `anthropic-dangerous-direct-browser-access: true` is
  needed. Organizations with some data settings refuse such requests (`AI_BROWSER_BLOCKED`).
- GPT: `store: false`. API data is not used for training by default; abuse logs are kept up to 30 days.
- Gemini: storing is on by default and switched off by us. The free tier uses the content to improve Google's
  products, which is said next to the key field.
- DeepSeek: we link to its privacy policy and claim nothing about it. Comments keep the stream alive.
- Not sure: the exact shape of some OpenAI stream events and the exact forms of keys.

## GPT through the Codex CLI
Codex is a coding agent, and page text is untrusted: with usual settings a page could try to make it run a
command. A control run confirmed that a forced call then reads files, writes files and reaches the network.
So Codex is set up to have no tools at all, and each version has to prove it.

- **Settings** (`host/codex-config.mjs`): a model catalog with one model that has no shell, patch, search or other
  tool; flags that switch off every feature that adds one; read-only sandbox; no approvals; threads that are
  not saved; an empty working folder; a minimal environment without any API key of the user.
- **Own home**: `CODEX_HOME` is a folder next to the host (mode 0700), never `~/.codex`, whose configuration, MCP
  servers and `AGENTS.md` would get in. Hence the separate login: `codex-login` runs `codex login` for that
  folder. Nothing of ours opens the login. A login with an API key is refused, because it is paid by use.
- **Safety check** (`host/codex-check.mjs`): before any text is sent, the same command line runs with a made-up login
  against a model service on this computer, over WebSocket and HTTP. It passes only if no request offers a tool and
  each of about 65 forced calls (shell, patch, files, MCP, web, sub-agents) is refused, with no effect on test files, commands
  or a local address. Without a pass Codex is not used (`CODEX_UNSAFE`). The result is kept for that program (path,
  size, date, version) and these settings; there is no list of allowed versions. It takes 3-6 s.
- **Which program**: npm installs a launcher and, in another package, the native program. The host runs the native one
  directly, since an update leaves the launcher unchanged. Any other script (a version manager, for example) hides what it
  starts, so it is checked again at every start of the host.
- **Stopping**: Codex gets its own process group, and the whole group is stopped, also when the host ends. If the host is
  killed, Codex ends because its input closes.
- **In use** (`host/codex-rpc.mjs`): the process is killed and an error shown (`CODEX_STOPPED`) on any item other than a
  user message, answer or reasoning, on any question to the client, and if any MCP server is listed.
- Page text is put into the thread with `thread/inject_items`, because Codex searches typed text for `$skill` names.
  The turn is then started with an empty input. With a closing sentence of ours ("Do that for the JSON above") the model translated
  that sentence instead of a short page text in 6 of 16 real requests; with an empty input, in none of 16.
- One thread of each kind is started ahead. Measured with 0.175.0 before the set-up had its own login: median 0.97 s per sentence,
  1.94 s without a thread ahead. `codex exec` needs over 3 s and always reads the user's `AGENTS.md`.
- The check passed with codex-cli 0.175.0, as a single program and as installed by npm. With the separate login, real
  sentences took about 1 s, and text with hidden commands was translated, not obeyed.

## Tested against the real services
- Google Cloud Translation, Claude (CLI) and GPT (Codex CLI): yes.
- Claude, GPT, Gemini and DeepSeek with an API key: not yet, only against mocks written from the official documentation.
  `node test/real/providers.mjs <provider>` runs the real checks.
