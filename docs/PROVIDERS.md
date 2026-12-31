# AI providers (planned for 0.3.0)

The "translate with AI" step (shortcut again, bubble icon, popover, popup, menu) can use Claude,
GPT, Gemini or DeepSeek. Google Translate stays the default first step.

## Behaviour
- Options has one section "AI translation" with six choices, exactly one of them active:
  Claude (CLI), Claude (API key), GPT (Codex CLI), GPT (API key), Gemini (API key), DeepSeek (API key).
  Group them by provider, each with its state, key field where needed, Test, and a toggle.
  Turning one on turns the others off. A choice that is not set up cannot be turned on.
  Claude (CLI) is active at first.
- Never switch silently from a CLI to an API key: that one costs money per use.
- All labels and the bubble icon follow the active provider ("Translate with Gemini").
- CLI choices go through the native host, without a key. API choices are called directly from the service
  worker with the user's own key, so they need no host and also work on Windows.
- Keys follow every rule of the Google key: trusted storage only, never in content scripts, URLs,
  logs, errors or git; each key is only ever sent to its own provider's host.
- Same prompts, untrusted-text rules, batch parts protocol and validation as the host. Keep one
  source for the prompts instead of two copies that drift apart.
- Per-tab budget as for Claude. These APIs cost money: also count characters per provider and month,
  with an adjustable limit.
- Switching the provider never sends anything by itself. Privacy text names the active provider.

## API facts (official docs, read 2026-12-31; check again when building)
| | OpenAI | Gemini | DeepSeek |
| --- | --- | --- | --- |
| Endpoint | `POST api.openai.com/v1/responses` | `POST generativelanguage.googleapis.com/v1beta/interactions` | `POST api.deepseek.com/chat/completions` |
| Auth header | `Authorization: Bearer` | `x-goog-api-key` | `Authorization: Bearer` |
| Default model | `gpt-6-luna` | `gemini-3.5-flash-lite` | `deepseek-flash` |
| $ per 1M tokens in / out | 0.10 / 0.50 | 0.30 / 2.50 (unverified) | 0.15 / 0.60 off-peak, double at peak |
| Least thinking | `reasoning.effort: "none"` | `thinking_level: "minimal"` (default) | `thinking: {type: "disabled"}` |
| Structured output | strict JSON schema | JSON schema | `json_object` only; may return blanks |
| No balance | 429 `credit_balance_exhausted` | 402 | 402 |
| Wrong key | 401 | 401 (a new key may need a minute) | 401 |

- Model IDs live in one place, since models are retired often.
- Gemini's free tier uses the content to improve Google's products; say so next to the key field.
- OpenAI does not train on API data by default. No statement was found for DeepSeek: say "see
  DeepSeek's privacy policy" and do not claim anything.
- Not verified: Gemini `generateContent` status, exact model-list paths, DeepSeek's data terms.

## Claude API
- `POST api.anthropic.com/v1/messages`, header `x-api-key`; default model `claude-haiku-5-5`, $0.10 in / $0.50 out
  per 1M tokens (prompts up to 100,000 tokens), adaptive thinking, so set low effort. Check
  whether calls from an extension need `anthropic-dangerous-direct-browser-access`.

## Codex CLI (measured with codex-cli 0.175.0, model gpt-6-luna, effort none)
- `codex exec` takes about 5 s per sentence. A kept-open `codex app-server` with a new ephemeral thread per
  request takes about 2.1 s (3.6 s for the first). Claude CLI: about 1 s.
- Each request carries 9,500-14,000 input tokens of Codex's own instructions, which count
  against the user's ChatGPT plan.
- SECURITY, must be solved before shipping: Codex is a coding agent. Even with shell_tool, unified_exec, apps,
  plugins, hooks, code_mode_host and others disabled, the model still listed `functions.exec` and
  sub-agent tools, and app-server also loaded the user's own MCP servers (a Node REPL). In one test it
  declined to read a file, but that was the model's answer, not a proven block. Page text is
  untrusted, so a page could try to make it run something.
  Ship only when tests with hostile text prove that no command, file read, MCP call or network
  tool can run: ignore the user's config and MCP servers, read-only sandbox, deny every
  approval, empty working directory, and end the turn on any item that is not a message or reasoning.
  If that cannot be proven, leave this choice out and say why.
