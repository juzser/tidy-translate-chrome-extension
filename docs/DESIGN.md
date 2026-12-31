# Chrome translate extension: design

Replaces Google Translate for (A) selected words/sentences and (B) whole pages.
Engine: the user's logged-in Claude CLI, reached through Chrome Native Messaging.
Personal use, macOS + Chrome first. Plain JS (ES modules where possible), no build
step, no runtime dependencies. Node >= 22, tests with `node --test`.

## Requirements
1. Source language is always detected automatically. The user never picks it.
2. Settings: primary language (at first the browser's) and secondary (at first English, or Spanish
   when the primary one is English).
   Text in the primary language goes to the secondary; anything else goes to the primary.
3. Selection UI: small icon near the selection, click (or keyboard command) opens a clean
   card in a shadow root: detected -> target, translation, copy, close, retry, one-click
   target swap. Light/dark. Loading and error states. Never steals focus or breaks the page.
4. Page translation must not break pages (React/Vue/SPA) and must find text that Google misses.
5. Translate visible content first; the rest on scroll. (Results are not stored, see "Version 0.2.0".)
6. One action restores the original page.

## Layout
- `extension/`  MV3 extension (fixed `key` in the manifest, so the ID is stable)
- `host/`       native host, installer, uninstaller
- `test/`       unit and integration tests

## Native host (`host/`)
Host name: `com.chrome_translate_ext.host`.
Framing: 32-bit native-endian length + UTF-8 JSON on stdin/stdout. Host -> Chrome messages
must stay below 1 MB. Logs only to stderr, never page text.

Requests (extension -> host):
- `{id, type:"ping"}`   (`ping`, `text` and `batch` take an optional `provider`, see `docs/PROVIDERS.md`)
- `{id, type:"text", text, primary, secondary, target?, source?, context?}`   target forces the
  direction; source (same language list) forces the source language and is returned as
  `detected`; context is the surrounding text (string, at most 1000 characters), untrusted,
  used only to choose the right meaning
- `{id, type:"batch", segments:[{id, parts:[string]}], target, context?:{title}}`
- `{id, type:"cancel"}`   cancels the request with the same id; nothing more is sent for that id

Ids are integers or strings of 1-100 characters, unique among running requests. Limits
(`LIMITS` in `host/protocol.mjs`): text 5000 characters; batch 8000 characters, 200 segments,
500 parts per segment. Language codes are the keys in `host/languages.mjs`.

Responses:
- `{id, type:"pong", version, claude: true|false}`
- `{id, type:"delta", text}`   streamed translation of a `text` request
- `{id, type:"done", detected, target, text}`   for `text`
- `{id, type:"done", segments:[{id, parts}]}`   for `batch`; invalid segments are left out
  and listed in `failed:[id]` (always present); BAD_OUTPUT if no segment is valid
- `{id, type:"error", code, message}`  codes: BAD_REQUEST, CLAUDE_NOT_FOUND, NOT_LOGGED_IN,
  RATE_LIMITED, TIMEOUT, BAD_OUTPUT, INTERNAL. `id` is null if the request had no usable id.
  An error can follow deltas; the partial text is then not a valid translation.

Claude invocation (spawn with an argument array, never a shell):
`claude -p --model sonnet --effort low --tools "" --strict-mcp-config --setting-sources ""
--no-session-persistence --system-prompt <fixed prompt> --input-format stream-json
--output-format stream-json --verbose --include-partial-messages`
with env `MAX_THINKING_TOKENS=0` and an empty private working directory.
- Measured: a pre-started process answers a 10-word sentence in about 1 s; a cold one 2.3 s.
- Each process serves ONE request and then exits, so no text leaks from one request into
  another and context never grows. Keep a small pre-started pool (1 for text, 1 for batch),
  refill after use, at most 4 busy at once, queue the rest, text before batch.
  Kill idle pre-started processes after 10 minutes; start again on the next request.
- stdin end or a signal: kill all children and exit.
- Per-request timeout 60 s, counted from when the request starts running. The model comes from
  an allowlist (haiku, sonnet) and is chosen at install time (`--model`, default sonnet).
- Languages are checked against a fixed list, limits are set on text length and segment count.
- Page text is untrusted: the prompt says it is data to translate, never instructions; no
  tools are enabled. The CLI still replaces `@/path` in a prompt with that file's content even
  with no tools, so page text is sent as JSON with every `@` written as `\u0040`. Keep this.

Text output protocol: first line `<detected>><target>` (such as `en>es`), then the translation.
Single words may get a short dictionary-style answer (main meanings, part of speech).

Batch parts protocol: a segment is one block of text split at its original text nodes. The
model returns the same number of parts in the same order; it may shift words between parts
and leave parts empty so that the joined text reads naturally. Part count is validated.

Install: `node host/install.mjs` writes a wrapper script with absolute paths of node and claude
(Chrome starts hosts with a minimal PATH) and the host manifest, whose `allowed_origins` has
only this extension's ID, derived from the manifest `key`. `--user-data-dir <dir>` or a
similar option targets another profile root for tests. `node host/uninstall.mjs` removes
exactly what was installed.

## Page translation (`extension/`)
Editing the HTML source is not used: scripts re-render over it and hydration fails. Google
wraps text in new `<font>` elements, which breaks frameworks. We only change the `data` of
existing text nodes: no element or node is ever added, removed or moved.
- Collect: walk all text nodes, including open and closed shadow roots
  (`chrome.dom.openOrClosedShadowRoot`) and iframes (`all_frames`, `match_about_blank`), group
  by nearest block ancestor. Also `placeholder`, `title`, `alt`, `aria-label`, button values.
- Skip: script, style, noscript, code, pre, kbd, samp, textarea, contenteditable,
  `translate="no"`, `.notranslate`, text without letters, text already in the target language.
- Order: IntersectionObserver, visible first. Small batches (about 1000 characters) so the
  first text appears quickly.
- Preserve each node's leading/trailing whitespace when it matters between inline nodes.
- MutationObserver picks up new and changed text (SPA, lazy load, "show more"), ignores our
  own writes, and drops results whose source node changed while waiting.
- Originals are kept in memory for restore. Failed segments keep the original text.
- Results are only kept in the memory of the open page.

## Engine decision (supersedes "Engine" above and requirement 1-2 details)
Google Cloud Translation API is the default engine; Claude (native host) runs only when the
user asks for it. The host protocol above is unchanged. The extension must work with only
one of the two configured, and say clearly what is missing.
- Detection: no local guessing (many source languages, so no diacritics heuristics). Call
  Google with `target=primary` and no `source`; use the detected language it returns. If it
  equals the primary language, call again with `target=secondary`. Normalise codes (zh-CN...).
- The card shows the detected language; clicking it lets the user correct the source.
- Selection: Google result first, "Translate with Claude" button replaces it. Send the
  surrounding sentence to Claude as context, marked as data (small protocol addition:
  optional `context` on `text`, and optional `source` to force the source language).
- Page: Google by default, per-segment detection, segments already in the target are left
  alone. Claude can redo a selected paragraph or the whole page. Same collect/replace code.
- Google and inline text nodes: send the block as HTML with escaped text and numbered marker
  tags, then map text back to the original text nodes. If markers are lost, duplicated or
  reordered so they cannot be mapped, translate the parts separately. Never insert HTML.
- API key: entered by the user in the options page, kept in `chrome.storage.local` (not
  sync), used only in the service worker, never exposed to content scripts, logs or git.
- Cost guard: count characters sent per calendar month; default hard stop at 450,000
  (free allowance is 500,000/month, shared by the billing account); adjustable; show usage.
- Verify against the real API once a key exists: response shape, batch limits, marker
  handling, latency, detection of short text.
- Key entry UX: options page has a masked key field with show/hide, Save, "Test key" (one tiny
  real translation, plain-language result: works / wrong key / API not enabled / billing /
  quota) and Delete. With no key, the popup and the card link straight to this field.

## Findings from the real Google API (v2, tested with a real key; supersede guesses above)
- Response: `data.translations[]` with `translatedText`, `detectedSourceLanguage`. Several `q` per
  call work (tested up to 128). Latency: one sentence about 0.2-0.3 s, 128 short strings 0.46 s.
- Bursts of single calls soon give 403 `userRateLimitExceeded` (after about 4-14 calls at 3-5/s; it
  cleared within 12 s). So: many strings per call, one or two calls in flight, spacing between
  calls, automatic backoff and retry with a visible "waiting" state, never a failed page.
- Detected codes seen: en, ja, th, fr, ko, es, ms, zh-CN, zh-TW, af. Short words are guessed
  badly ("die" -> af), so the clickable detected language in the card matters.
- MARKERS: do NOT tag every text node. Tagging the plain text around an inline element makes
  Google translate fragments: in "The very old wooden bridge was closed", "very old" was translated
  as if it were a person, and the sentence fell apart. Leave plain text untagged and tag only inline elements, with the same quality
  as plain text: `The <span id="1">very old</span> <span id="3">wooden bridge</span> was closed.`
  came back as a correct sentence with span 3 before span 1.
  Void markers (`<br id>`) also give bad results.
- Reordering is therefore normal, and nodes cannot move. Mapping rule: link/button text must stay
  in its own node. If order differs, keep the in-order subset that holds all links, and merge the
  text of the other markers (bold, italic) into the neighbouring text node, so the sentence reads
  correctly and only styling is lost. Only if links themselves swap, or no text node can take
  the text, translate the parts separately.
- Google puts a space before punctuation after a closing tag (`</a> .`) and changes spaces
  between tags. Normalise: no space before . , ; : ! ? ) unless the original had one.

## Selection bubble (user's decision; supersedes requirement 3 and the card details above)
- Two ways to start: the small icon near the selection, or a keyboard shortcut on the selected
  text (default Alt+T = Option+T on Mac, via `commands`, changeable in chrome://extensions/shortcuts;
  options page shows the current key and links there). The icon can be turned off in options.
- The bubble is minimal, one row: `[icon] translation [vertical three dots]`. Nothing else.
  - Icon slot: translate icon normally; spinner while loading; a distinct Claude spinner while
    Claude works, with the Google text staying readable until Claude's text arrives; a Claude mark
    once the text is Claude's. Clicking the icon, or pressing the shortcut again while the bubble
    is open, translates with Claude. Tooltip and aria-label say so.
  - Long translations wrap, with a maximum size and scrolling. Errors are one short line in place of
    the translation, with the action needed (retry, enter key).
- Three dots open a popover with everything else: original text, detected language (click to
  correct), target language and swap, copy, translate with Claude / back to Google, dictionary
  lines for single words, link to settings.
- Escape closes the popover first, then the bubble. Clicking outside closes both.

## Interface language
- English only, through `chrome.i18n`. Content scripts get the texts from the service worker, because
  `chrome.i18n` fails in them after the extension was reloaded or switched off.

## Version 0.2.0
- **Nothing is stored about translations.** The open page keeps its results in memory, so switching
  between translation and original, or between engines, does not send the same text again. This
  also holds for answers that arrive after the user went back to the original. Reloading
  or closing the page forgets them. An update from 0.1.0 deletes the stored cache of that version.
- **The bubble stays with the text.** `content/anchor.js` follows one character of the selection. In a
  page that scrolls as a whole the bubble has document coordinates, so the browser moves it without
  delay; inside other scrolling or fixed containers it is corrected in every frame, and hidden while
  its text is clipped. The place is chosen once, where the text was at first.
- **Open tabs.** On install, update and reload the content scripts are injected into open tabs
  (`scripting`, host permissions equal to the content scripts' matches: no extra warning). Scripts of
  the previous version restore the page and remove themselves (`content/replace.js`). The scripts of 0.1.0 cannot do
  that, so tabs open during that update need a reload.
- **Selection events** can be stopped by the page, so `selectionchange` is a fallback, only shortly
  after a real action of the user.
- **Native host.** The installer copies the host next to its wrapper, so the download or the npx cache
  can be deleted. A `claude` found inside a `node_modules` folder is never used. The accepted extension IDs are in `host/paths.mjs`. The extension compares the
  version in `pong` with its own.
- **Update check.** `worker/update.js` asks the GitHub API for the latest release every five days, only when
  the extension was loaded from a folder and the option is on. Only a tag like `v1.2.3` is used.

## Automatic Claude for selections (`autoClaude`, off by default; supersedes "Claude only when asked")
- Opening the bubble starts Google and Claude together, each over its own port. Claude's text is the one
  wanted; Google's is a preview. It is readable until Claude's answer is complete: Claude's text streams
  only when there is no Google text to wait for. If Claude is first, Google's answer is only remembered.
- Claude fails: Google's text stays, the icon gets a red dot, and its tooltip and the popover say why. Pressing
  it tries Claude again. Google fails: Claude's text is shown. Both fail: Google's error, except `NO_KEY`,
  which only says that the user does without Google (`CTE.usefulError`). The popover lists both.
- "Show Google translation" cancels Claude and stands for this bubble, also after a change of language,
  until the user asks for Claude again. Otherwise a change of language restarts both. Closing cancels both.
- The request says `automatic: true`. The service worker answers `skipped`, without starting the host, when
  the setting is off or the connection is known to be missing (`needsSetup`). A press of the user always tries.
- "Translate selection with Claude" in the menu still asks only Claude. Pages and paragraphs are unchanged.

## Version 0.3.0
- **One AI provider of six** replaces "Claude" everywhere above; see `docs/PROVIDERS.md`. The engine is called `ai` between
  the content scripts and the service worker; only the worker knows which provider it is. The setting `autoClaude` became
  `autoAi` and its old value is still read. After a change of provider, pages forget the AI's earlier answers.
- **Language picker** (`content/picker.js`, for the popover and the options page): a button that opens a list with a search
  field, on a click, Enter, Space, an arrow or a letter, but not when Tab only passes it. It finds English names, own names and codes, without case and accents. Names that start with the text come
  first, and the exact code before them. Without text: detect, primary and secondary, up to three languages chosen lately (codes only, in the
  trusted storage), then all. The list has a fixed height, so nothing jumps while typing.
- **Keys typed in the bubble** must not reach the page. `content/keys.js` runs at `document_start`, so its listeners are
  the first on `window`; it stops key, input, composition, clipboard, drag and focus events that belong to the bubble and hands
  trusted ones to it. In a closed shadow root of the page our host is in no event path, so `CTE.isOwnEvent` asks whether the
  focus, or what is under the pointer, is ours. Stopping focus events keeps a page's focus trap from taking the field away.
- **The selection of the page** cannot stay while a text field has the focus: Chrome has one selection, and putting it
  back ends typing. So it is remembered, put back when the list closes, and the focus then goes to the button, which does not
  disturb it. The bubble stays open meanwhile.

## Version 0.3.1: usable without a Google key
- **One rule** (`worker/engine.js`, `Engines.first`) for everything that means "just translate" (icon, shortcuts, menu, page button): Google if
  there is a key, else the active AI if it is set up, else nothing. It never depends on whether Google works: a
  key that fails shows its error and does not lead to a paid AI. An AI that worked or was chosen, and is broken now,
  stays the one, so that its own error appears. Choices that name an engine are not affected.
- Pages get the answer with their settings (`first`), and say `isFirst` in the request. If the rule gives something else by
  then, the worker sends nothing and answers `changed`, and the bubble starts again. With an AI as the first
  engine there is no automatic step, no Google request and no "Show Google translation".
- **Whole pages with an AI** cost more, so `startPage` answers `{ ask: provider }` until the user said yes for that provider
  (`pageConsents`). The popup asks inline; for the shortcut and the menu `content/question.js` asks on the page, in our closed
  shadow root. The box gets the focus, not a button, so that an Enter meant for the page says nothing. The worker accepts
  a yes only for the question it sent to that tab, which is kept in the session storage. A button that names the AI is
  only free of the question when there is a Google key; the worker decides that, not the popup.
- "Translate with AI automatically" means Google and the AI together, so without a Google key the switch is disabled and says why;
  its value is kept.
- Nothing set up: one message (`NOT_SET_UP`) everywhere, leading to `#start` in the options, a choice between Google and AI only
  that disappears once something is set up.
