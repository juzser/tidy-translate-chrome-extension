<div align="center">

<img src="extension/icons/128.png" width="80" alt="Tidy Translate icon">

# Tidy Translate

**Chrome extension to translate selected text and whole web pages with the Google Translate API and AI: Claude, GPT, Gemini or DeepSeek.**

An open-source alternative to the Google Translate extension: automatic language detection, a one-line translation bubble, and page translation that keeps the page intact.

![License: MIT](https://img.shields.io/badge/license-MIT-0b7261) ![Manifest V3](https://img.shields.io/badge/manifest-v3-0b7261) ![No runtime dependencies](https://img.shields.io/badge/dependencies-0-0b7261)

[Installation guide](INSTALLATION.md)

<img src="docs/images/bubble.png" width="720" alt="A translation shown in a small bubble under the selected sentence">

</div>

## Features

- **Translate selected text:** press `Alt+T` (`⌥T` on Mac), click the icon beside the selection, or right-click.
- **Automatic language detection, both ways:** choose a primary and a secondary language once. Text in your primary language goes to the secondary one, and everything else goes to your primary language.
- **Translate the whole page:** links, buttons, form hints, iframes, shadow DOM and content that loads later.
- **Pages keep working:** only the text changes. No element is added, removed or moved, so React and similar apps do not break. One click brings the original back.
- **Google first, AI on demand:** Google answers in a fraction of a second. Press the shortcut again and an AI rewrites the translation, using the surrounding text for context. Or turn on **Translate with AI automatically** in settings: Google's text appears first and the AI's replaces it, without another press.
- **Choose the AI:** Claude or GPT with the plan you already have (through the Claude CLI or the Codex CLI), or Claude, GPT, Gemini or DeepSeek with your own API key.
- **Find a language by typing:** its English name, its own name or its code.
- **Cost control:** a monthly character limit for Google and for each AI key, and a pause for pages that never stop producing text.
- **Update notice:** the toolbar popup tells you when a new version is out.
- **Light and dark themes.**

| More options behind the three dots | Whole-page translation |
| --- | --- |
| <img src="docs/images/popover.png" width="480" alt="Popover with the original text, language choices, copy and Translate with Claude"> | <img src="docs/images/popup.png" width="240" alt="Toolbar popup of a translated page with monthly usage"> |

## Install

Tidy Translate is not in the Chrome Web Store yet. Install the ZIP in about two minutes:

1. Download `tidy-translate-<version>.zip` from the [latest release](https://github.com/juzser/tidy-translate-chrome-extension/releases/latest) and unzip it into a folder you will keep.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the unzipped `tidy-translate` folder.
3. In the settings page that opens, choose how to translate. You need one of the two, and can use both:
   - **Google Translate API:** fast. Paste your Google Cloud Translation API key, then click **Save** and **Test key**.
   - **AI only:** no Google key needed, but slower. Continue with step 4.
4. For AI, choose a service under **AI translation** in settings. With an API key, paste the key there. To use your Claude or ChatGPT plan instead, paste this into a terminal, from any folder. It connects the [Claude Code](https://code.claude.com) or [Codex](https://developers.openai.com/codex/cli) CLI on your computer. It needs macOS or Linux, Node 22+ and Git.
   ```sh
   npx --yes github:juzser/tidy-translate-chrome-extension#v0.3.1
   ```

The [installation guide](INSTALLATION.md) covers creating the key, the AI services, costs, key safety, updating and troubleshooting.

## Shortcuts

| Action | Windows, Linux | Mac |
| --- | --- | --- |
| Translate the selection | `Alt+T` | `⌥T` |
| Translate it again with AI | `Alt+T` again | `⌥T` again |
| Translate the page, or show the original | `Alt+Shift+T` | `⌥⇧T` |
| Close the bubble | `Esc` | `Esc` |

Change them at `chrome://extensions/shortcuts`.

## Privacy

- **No page text is sent until you ask for a translation.** There is no tracking and no server of ours.
- **Google** receives the text you translate, if you added a Google key. For a page, that is the part you are viewing and what comes near as you scroll.
- **The AI service you chose** (Anthropic, OpenAI, Google or DeepSeek) receives text only when you ask for AI, for every selection you translate once you turn on automatic translation with AI (off by default), or for everything you translate if you have no Google key: the text, plus up to 1,000 characters around a selection or the page title.
- **Your API keys** stay in the extension's storage on your computer, where web pages cannot read them. Each is only sent to its own service. Chrome does not encrypt that storage.
- **Translations are not stored.** They are gone when you close or reload the page.
- **GitHub** is asked every 2 weeks whether a new version is out. The request carries nothing about you or your pages beyond what any web request shows, such as your IP address. You can turn it off in settings.

## FAQ

**Is it free?** The extension is. Google includes 500,000 characters a month and charges after that ([pricing](https://cloud.google.com/translate/pricing)). The extension stops at 450,000 by default. An AI uses your Claude or ChatGPT plan, or is billed to your API key, and automatic translation uses it for every selection you translate. With a key, the extension stops at 300,000 characters a month by default.

**Can I use it without a Google key?** Yes. Set up an AI under **AI translation** in settings and leave the Google key empty. The icon, the shortcuts and the page button then use the AI, and nothing goes to Google Translate. It is slower, and whole pages use much more of your plan or API key, so the extension asks once before the first page. If you do have a Google key and it fails, you see the error: the extension does not turn to the AI by itself.

**Why does it ask to read data on all websites?** It has to read the text you select or translate, on any page. The text is only sent when you ask.

**Why do the Claude and Codex CLIs need a separate step?** Chrome does not let extensions run programs. A small local program passes the text to the CLI. Chrome starts it when needed, and only this extension may call it.

**What does it not translate?** `chrome://` pages, the Chrome Web Store, PDFs, and text inside images, canvas or video. Code blocks are left alone on purpose.

**Why did bold text lose its style?** Languages order words differently and page elements never move, so bold or italic can be lost. Links keep their own words.

**It detected the wrong language.** Very short words are ambiguous. Open the three dots and correct the source language.

## Contributing

Issues and pull requests are welcome. It is plain JavaScript with no build step.

```sh
git clone https://github.com/juzser/tidy-translate-chrome-extension.git
cd tidy-translate-chrome-extension
npm test           # Node 22+, no network, nothing to install
npm run package    # builds the ZIP into dist/
```

To run your copy, load its `extension/` folder as an unpacked extension.

The browser tests need `playwright`, `react@18` and `react-dom@18` in a separate folder:

```sh
export CTE_E2E_MODULES=/path/to/node_modules
npm run test:e2e          # mocks of Google and the AI services
npm run test:e2e:claude   # calls your real Claude CLI a few times
npm run test:perf         # run alone
```

Read [docs/DESIGN.md](docs/DESIGN.md) and [docs/PROVIDERS.md](docs/PROVIDERS.md) for how it works. Never put a real API key in an issue, a screenshot or a commit.

## License

[MIT](LICENSE). Not affiliated with Google, Anthropic, OpenAI or DeepSeek.
