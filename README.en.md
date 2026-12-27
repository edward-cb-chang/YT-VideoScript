<p><img src="icons/icon128.png" width="72" height="72" alt="VideoScript icon"></p>

# VideoScript

**Watch YouTube videos and learn English from them.**

[繁體中文](README.md)

VideoScript is a Chrome extension. It shows English and Chinese captions on YouTube videos, and lets you look up words, mark them, practise sentence patterns and shadow lines. The user interface is in Traditional Chinese.

> This is an unofficial project. It is not affiliated with YouTube, Google or Anthropic.

![Bilingual captions and the word panel on a demo page](docs/images/video.png)

*Screenshots use a home-made demo page with made-up videos and words.*

## Main features

**Bilingual captions**

- English on top, Chinese below.
- Auto-generated captions are regrouped into whole sentences, shown one at a time.

**Word marking and word bank**

- Click a word or phrase in the captions to see its meaning.
- Three states: 不懂 (don't know), 理解中 (learning), 熟悉 (know). Press `1`, `2` or `3`.
- A marked word carries the same mark in other videos.
- A side panel lists the words and phrases of the current video.
- The word bank supports search, filters and review, and exports CSV or JSON.

![Word bank](docs/images/wordbank.png)

**Sentence patterns**

- Built-in workplace patterns are matched against the captions, on your computer.
- With the Claude bridge installed, you can ask Claude to find more patterns, write exercises and check your sentences.

**Shadowing**

- Play one line, pause automatically, then say it.
- Record yourself and listen back after the original.
- Chrome speech recognition compares your words with the line. It is not a pronunciation score.

![Shadowing practice](docs/images/shadowing.png)

**Videos and practice records**

- Watched, practised and saved-for-later videos are listed separately.
- Each video shows how far you have got with its words.

![Practice records](docs/images/history.png)

## Quick start

You need desktop Chrome 111 or later. Chrome's built-in translation needs 138 or later. Captions and word features need no account and no other software.

1. Get the source, either way:
   - `git clone https://github.com/edward-cb-chang/YT-VideoScript.git VideoScript`
   - On the [project page](https://github.com/edward-cb-chang/YT-VideoScript), choose "Code" → "Download ZIP", unzip, and rename the folder to `VideoScript`.
2. Keep the folder in a fixed place. Do not move or rename it later.
3. Open `chrome://extensions` and turn on "Developer mode".
4. Click "Load unpacked" and pick the `VideoScript` folder.
5. Open a YouTube video with English captions. Reload tabs that were already open.

Full steps, updating and uninstalling (in Chinese):

- Windows: [安裝說明.txt](安裝說明.txt)
- Mac: [安裝說明-Mac.txt](安裝說明-Mac.txt)

**Do not click "Remove" in `chrome://extensions` when updating.** Removing the extension deletes your word bank and all records.

The extension is not on the Chrome Web Store.

## Translation sources

Choose one from the VideoScript toolbar icon.

| Source | What it needs |
| --- | --- |
| Browser built-in (default) | Chrome 138 or later. Google Translate is used until the language model has downloaded. |
| Google Translate | Nothing. Uses a public endpoint without a key. |
| Claude API | Your own Anthropic API key. |
| Claude (local ant) | The `ant` CLI, Node.js 22.13 or later, and the local bridge. |

## Using Claude (optional)

Claude usage is billed separately. It is not part of a claude.ai subscription.

**API key**: choose "Claude API" in the extension settings, paste your key and save. This covers translation, word meanings and phrase suggestions.

**Local bridge**: needed for finding patterns, exercises, sentence checking and shadowing advice.

1. Install Node.js 22.13 or later.
2. Install the [ant CLI](https://github.com/anthropics/anthropic-cli) and run `ant auth login`.
3. Copy the VideoScript ID from `chrome://extensions`.
4. On Windows, double-click `安裝Claude橋接.cmd`. On Mac, double-click `安裝Claude橋接.command`.
5. Reload the extension, choose "Claude（本機 ant）" as the translation source, and press "測試連線" (test connection).

The install guides above give the exact commands.

## Privacy and where data goes

| Data | Where it goes |
| --- | --- |
| Caption text and looked-up words | The translation source you choose. Google Translate receives the text. Claude receives the text and, for word lookups, the sentence. Built-in translation runs on your computer; Google is used while the model is not yet downloaded. |
| Your sentences and recognised speech text | Sent to Claude only when you press check or ask for advice. |
| Your voice | Recordings stay in memory. Speech recognition is provided by Chrome and may send audio to Google. You can choose to record without recognition. |
| Word bank, records, captions and translations | Stored in the browser on your computer. If you enable local SQLite sync, an unencrypted database file is also written. |
| Settings | Stored in `chrome.storage.sync`, which may sync with your Chrome account. |
| API key | Stored only in `chrome.storage.local` on this computer. |

The practice records page loads video thumbnails and titles from YouTube.

To keep captions away from Google, do not choose Google Translate as the source, and turn off "失敗時改用 Google 翻譯" (fall back to Google).

## Known limits

- Captions come from the YouTube site. When YouTube changes, caption features can stop working.
- Google's free translation can be rate limited. Some Chinese lines then stay blank for a while.
- Languages: designed for English videos. Words, phrases, the word bank, sentence patterns and shadowing work with English only. The translation target is fixed to Traditional Chinese, and so is the interface.
- Non-English captions: choose Google or Claude, because the built-in browser translator always treats the source as English. Only Korean sentence-mode bilingual captions have been tested, with Google. Russian and Polish translation results, and Claude, have not been tested. In Polish and other text with diacritics, caption words are split into fragments, so do not click or mark them.
- A word the speech recognition misses is not necessarily mispronounced.
- Mac support was contributed by a collaborator and tested only by that person. It has not been retested on a Mac since it was merged into this version.
- A company-managed Chrome may not allow developer mode.

## Development and tests

There is no build step and nothing to install. Unit tests need Node.js 22.13 or later. From the project root:

```sh
node --test
```

`npm test` does the same. The tests need no browser and no network.

| Path | Contents |
| --- | --- |
| `manifest.json`, `background.js`, `content.js` | Extension entry points |
| `popup.*`, `bank.*`, `practice.*` | Settings, word bank and shadowing pages |
| `lib/` | Shared logic; most tests target it |
| `native-host/` | Local bridge and install scripts |
| `tests/` | Unit tests |

**Adding a language**: the translation target is currently fixed to Traditional Chinese, and there is no language picker. Start with `target`, `LANG_NAMES` and `HOST_TARGETS` in `lib/translate-core.js`. `popup.js` and `background.js` also write `zh-TW` directly in a few places. Run the install script again if you change code the bridge uses.

English-only places: `renderEnglish` and the browser translator's `sourceLanguage` in `content.js`, `TOKEN` in `lib/word-list.js` and `lib/phrase-match.js`, `handleLookup` in `background.js`, and the speech recognition language in `practice.js`.

Icon sources are in `icons/*.svg`. After editing, run `node scripts/make-icons.js` to rebuild the PNG files (needs playwright-core and Chromium).

## Licence and credits

No licence has been chosen for this project yet. The exception is `words.js`, which is under CC BY-SA 4.0; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Mac support, some sentence-splitting fixes and bridge hardening were contributed by a collaborator.
