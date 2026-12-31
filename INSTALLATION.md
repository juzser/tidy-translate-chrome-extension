# Installation guide

There are three parts. Part 1 is required. After that you need Google (part 2), an AI (part 3), or both. **Without a Google key, skip part 2.**

| | For | Needs |
| --- | --- | --- |
| 1. Extension | everything | Chrome 120 or later |
| 2. Google key (optional with an AI) | the default, fast translation | a Google Cloud account with billing |
| 3. AI | "Translate with AI" | an API key; or macOS or Linux with Node 22 or later, Git, and the Claude CLI or the Codex CLI |

## 1. Install the extension

1. Download `tidy-translate-<version>.zip` from the [latest release](https://github.com/juzser/tidy-translate-chrome-extension/releases/latest) and unzip it into a permanent folder. Chrome runs the extension from there, so do not move or delete it.
2. Open `chrome://extensions` and turn on **Developer mode** at the top right.
3. Click **Load unpacked** and choose the unzipped `tidy-translate` folder.
4. The settings page opens by itself and asks how you want to translate: with the **Google Translate API** (part 2) or with **AI only** (part 3). Keep it open.
5. Choose your **Primary language** and **Secondary language**. At first the primary one follows your browser.

To check the download, compare its SHA-256 with the `.sha256` file in the release: `shasum -a 256 tidy-translate-<version>.zip`.

## 2. Create a Google API key (optional with an AI)

Google is faster, and it is used first whenever there is a key. To use an AI alone, go on to part 3.

Button names in Google Cloud may change over time.

1. Open the [Google Cloud Console](https://console.cloud.google.com) and create a new project just for this extension.
2. Open [Billing](https://console.cloud.google.com/billing) and link a billing account to the project. Without one, Google may refuse every request even if the key is right.
3. Open the [Cloud Translation API](https://console.cloud.google.com/apis/library/translate.googleapis.com), check that the right project is selected and click **Enable**.
4. Open [Credentials](https://console.cloud.google.com/apis/credentials) and choose **Create credentials**, then **API key**.
5. Open the new key. Under **API restrictions**, allow only the **Cloud Translation API**. Leave **Application restrictions** at **None**: a website restriction stops the extension from working.
6. In the extension's settings, paste the key, then click **Save** and **Test key**.

### Costs

According to [Google's pricing](https://cloud.google.com/translate/pricing) (seen December 2026), the first 500,000 characters each month are covered by a $10 credit, then it is $20 per million characters. Check the current prices first.

To avoid surprises:

- The extension stops at 450,000 characters a month. You can change this in settings. It counts only what it sends itself on this computer.
- Each tab pauses page translation after 60,000 characters to Google or 30,000 to an AI, until you click **Continue translating** in the popup.
- Set a daily character limit in [Quotas](https://console.cloud.google.com/apis/api/translate.googleapis.com/quotas). It works even if the key leaks.
- Google's budget alerts only send email. They do not stop anything.

### Keep the key safe

- Never put the key in source code, an issue, a screenshot or a chat.
- The key is in the extension's storage on this computer and is not encrypted. Web pages cannot read it, but other people using the same computer account, or malware, could. That is why step 5 and a quota matter.
- Before you publish changes to the code, run `npm test`. One test fails if something in the project looks like a real key.
- If the key leaks, delete it under **Credentials** and create a new one.

## 3. Choose an AI (optional with a Google key)

Without a Google key, the AI does everything: the icon, the shortcuts and whole pages. Before the first whole page the extension asks once for each service, because a page uses much more of your plan or API key than a selection.

Open **AI translation** in the settings. Click a service to see its steps, then switch it on. Only one is active, and the extension never changes it by itself.

| Service | Paid by | Works on |
| --- | --- | --- |
| Claude (CLI) | your Claude plan | macOS, Linux |
| GPT (Codex CLI) | your ChatGPT plan | macOS, Linux |
| Claude, GPT, Gemini or DeepSeek (API key) | use, billed to your key | everywhere |

### With an API key

1. Click the service, then **Create a key**, and create one just for this extension. Use a normal key, not an admin key. The account may need credit first.
2. Paste the key, then click **Save** and **Test key**.
3. Switch the service on.

- Each key has its own monthly limit in the extension, 300,000 characters at first. Every request counts as at least 500, because the instructions sent with it cost something too. Set a spending limit in the service's own console as well: it works even if the key leaks.
- With Gemini's free tier, Google may use your text to improve its products. With billing turned on, it does not.
- Read the service's privacy policy before you send it private text.

### With the Claude CLI or the Codex CLI

Chrome does not let extensions run programs. The command below registers a small local program as a bridge to the CLI already on your computer; it does not install the CLI. Chrome starts it when needed, and only this extension may call it.

1. Install [Claude Code](https://code.claude.com) or the [Codex CLI](https://developers.openai.com/codex/cli), or both. For Claude, log in; to check, `claude -p "hi"` must answer.
2. Open a terminal and run this from any folder:

   ```sh
   npx --yes github:juzser/tidy-translate-chrome-extension#v0.3.1
   ```

   Add ` --model haiku` for a smaller Claude model, or ` --claude <path>` or ` --codex <path>` if a CLI is not found. In a copy of the source code, `node host/install.mjs` does the same.
3. For Codex only, log in with ChatGPT once more, for this extension alone:

   ```sh
   npx --yes github:juzser/tidy-translate-chrome-extension#v0.3.1 codex-login
   ```

   Your usual Codex login and settings are neither used nor changed.
4. In the extension's settings, click **Check connection** under the service, then switch it on.

Codex is a coding agent that can normally run commands. The extension takes all its tools away, and tests this on your computer for each Codex version before it sends any text. That takes a few seconds the first time. A version that fails is not used.

Run the first command again if you change the Node version or move a CLI, or when the extension asks for it after an update.

## Try it

1. Open a page in a foreign language and select a sentence.
2. Press `Alt+T` (`⌥T` on Mac). The translation appears next to the selection.
3. Press it again for the AI's version, if you did part 3.
4. Press `Alt+Shift+T` (`⌥⇧T` on Mac) to translate the page, and again to show the original.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| The shortcut does nothing | Reload the tab. Check at `chrome://extensions/shortcuts` whether another extension uses the key. |
| Google reports a quota problem on the first try (`userRateLimitExceeded`) | Check billing and Quotas of the right project, then wait a few minutes. |
| Google reports a quota problem while translating | The extension waits and continues by itself. |
| The toolbar icon shows `!` | Open the popup for the reason. If the page is paused, click **Continue translating**. |
| The key cannot be kept private | Restart Chrome. The extension does not use the key unless Chrome can hide it from web pages. |
| Wrong key, or API not enabled | Check steps 3 to 5 of part 2, and that the key belongs to the right project. |
| The connection to a CLI is not installed | Run the command from part 3 again, then click **Check connection**. If that does not help, quit and reopen Chrome. |
| Claude is not logged in | Run `claude` in a terminal and log in. |
| Codex is not logged in | Run the `codex-login` command from part 3. A login in Codex itself does not count here. |
| This Codex version is not used | It did not pass the safety check. Update the Codex CLI and click **Check connection**, or choose another service. |
| An API key works elsewhere but not here | Check that it was pasted under the right service, and that the account has credit. Some Anthropic organizations do not allow requests from a browser. |

## Update

The extension checks GitHub every 2 weeks and shows a notice in its popup when a new version is out. You can turn this off in settings. An extension installed from a ZIP cannot replace itself, so:

1. Download the new ZIP and replace the contents of the same folder.
2. Click the extension's reload button at `chrome://extensions`.
3. If the extension says the connection to a CLI is older, run the command it shows.

Your keys and settings are kept. When updating from 0.1.0, also reload the tabs that are open.

## Remove

1. If you did part 3, run `npx --yes github:juzser/tidy-translate-chrome-extension#v0.3.1 uninstall`. It also logs Codex out of the folder it used for this extension; if Codex left files of its own there, the command says where.
2. Click **Remove** at `chrome://extensions`, then delete the folder.
3. Delete the keys you created, in Google Cloud and at the AI service.
