# Installation guide

There are three parts. Part 1 is required. After that you need at least one engine: Google (part 2) or Claude (part 3).

| | For | Needs |
| --- | --- | --- |
| 1. Extension | everything | Chrome 120 or later |
| 2. Google key | the default, fast translation | a Google Cloud account with billing |
| 3. Claude | "Translate with Claude" | macOS or Linux, Node 22 or later, Git, a logged-in Claude CLI |

## 1. Install the extension

1. Download `tidy-translate-<version>.zip` from the [latest release](https://github.com/juzser/tidy-translate-chrome-extension/releases/latest) and unzip it into a permanent folder. Chrome runs the extension from there, so do not move or delete it.
2. Open `chrome://extensions` and turn on **Developer mode** at the top right.
3. Click **Load unpacked** and choose the unzipped `tidy-translate` folder.
4. The settings page opens by itself. Keep it open for part 2.
5. Choose your **Primary language** and **Secondary language**. At first the primary one follows your browser.

To check the download, compare its SHA-256 with the `.sha256` file in the release: `shasum -a 256 tidy-translate-<version>.zip`.

## 2. Create a Google API key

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
- Each tab pauses page translation after 60,000 characters to Google or 30,000 to Claude, until you click **Continue translating** in the popup.
- Set a daily character limit in [Quotas](https://console.cloud.google.com/apis/api/translate.googleapis.com/quotas). It works even if the key leaks.
- Google's budget alerts only send email. They do not stop anything.

### Keep the key safe

- Never put the key in source code, an issue, a screenshot or a chat.
- The key is in the extension's storage on this computer and is not encrypted. Web pages cannot read it, but other people using the same computer account, or malware, could. That is why step 5 and a quota matter.
- Before you publish changes to the code, run `npm test`. One test fails if something in the project looks like a real key.
- If the key leaks, delete it under **Credentials** and create a new one.

## 3. Connect Claude (optional)

Chrome does not let extensions run programs. The command below registers a small local program as a bridge to the Claude CLI already on your computer; it does not install Claude. Chrome starts it when needed, and only this extension may call it. Each translation uses the quota of the logged-in Claude account.

1. Install [Claude Code](https://code.claude.com) and log in. To check, `claude -p "hi"` must answer.
2. Open a terminal and run this from any folder:

   ```sh
   npx --yes github:juzser/tidy-translate-chrome-extension#v0.2.0
   ```

   Add ` --model haiku` for a smaller model, or ` --claude <path>` if the Claude CLI is not found. In a copy of the source code, `node host/install.mjs` does the same.
3. In the extension's settings, click **Check connection**.

Run the command again if you change the Node version or move the Claude CLI, or when the extension asks for it after an update.

## Try it

1. Open a page in a foreign language and select a sentence.
2. Press `Alt+T` (`⌥T` on Mac). The translation appears next to the selection.
3. Press it again for Claude's version, if you did part 3.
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
| The Claude connection is not installed | Run the command from part 3 again, then click **Check connection**. If that does not help, quit and reopen Chrome. |
| Claude is not logged in | Run `claude` in a terminal and log in. |

## Update

The extension checks GitHub every 5 days and shows a notice in its popup when a new version is out. You can turn this off in settings. An extension installed from a ZIP cannot replace itself, so:

1. Download the new ZIP and replace the contents of the same folder.
2. Click the extension's reload button at `chrome://extensions`.
3. If the extension says the Claude connection is older, run the command it shows.

Your key and settings are kept. When updating from 0.1.0, also reload the tabs that are open.

## Remove

1. If you did part 3, run `npx --yes github:juzser/tidy-translate-chrome-extension#v0.2.0 uninstall`.
2. Click **Remove** at `chrome://extensions`, then delete the folder.
3. Delete the key in Google Cloud.
