<p><img src="icons/icon128.png" width="72" height="72" alt="VideoScript 圖示"></p>

# VideoScript

**看 YouTube 影片，順便把英文學起來。**

[English](README.en.md)

VideoScript 是一個 Chrome 擴充功能。它在 YouTube 影片上顯示中英雙語字幕，讓你點字查義、標記生字、練句型和跟讀。介面是繁體中文。

> 這是非官方作品，與 YouTube、Google、Anthropic 沒有任何關係。

![示範頁面上的雙語字幕和本片字詞面板](docs/images/video.png)

*截圖使用自製的示範頁面、虛構的影片和單字。*

## 主要功能

**雙語字幕**

- 英文在上，中文在下。
- 自動產生的字幕會重新整理成完整的句子，一次顯示一句。

**單字標記與單字庫**

- 點字幕上的字或片語看意思。
- 三種狀態：不懂、理解中、熟悉。按 `1`、`2`、`3` 標記。
- 標過的字，在別的影片出現時有同樣的記號。
- 面板列出這部影片的單字和片語。
- 單字庫可以搜尋、篩選、複習，也可以匯出成 CSV 或 JSON。

![單字庫](docs/images/wordbank.png)

**句型**

- 用內建的職場句型比對影片字幕。比對在本機做。
- 設定 Claude 橋接程式後，可以請 Claude 再找句型、出題和檢查你的造句。

**跟讀**

- 播一句，自動暫停，換你念。
- 錄下自己的聲音，和原句接著聽。
- 用 Chrome 的語音辨識逐字比對。它不是發音評分。

![跟讀練習](docs/images/shadowing.png)

**影片與練習紀錄**

- 看過、練過、想練的影片分開列。
- 每部影片顯示單字標記的進度。

![練習紀錄](docs/images/history.png)

## 快速開始

需要桌面版 Chrome 111 以上。要用 Chrome 內建翻譯需要 138 以上。只用字幕和單字功能，不用帳號，也不用安裝其他程式。

1. 取得原始碼。擇一：
   - `git clone https://github.com/edward-cb-chang/YT-VideoScript.git VideoScript`
   - 在 [專案頁面](https://github.com/edward-cb-chang/YT-VideoScript) 按「Code」→「Download ZIP」，解壓縮後把資料夾改名為 `VideoScript`。
2. 把資料夾放在固定的位置。之後不要搬動或改名。
3. 在 Chrome 開 `chrome://extensions`，打開「開發人員模式」。
4. 按「載入未封裝項目」，選 `VideoScript` 資料夾。
5. 打開一部有英文字幕的 YouTube 影片。原本開著的分頁要重新整理。

詳細步驟、更新和解除安裝：

- Windows：[安裝說明.txt](安裝說明.txt)
- Mac：[安裝說明-Mac.txt](安裝說明-Mac.txt)

**更新時不要在 `chrome://extensions` 按「移除」。** 移除會刪掉單字庫和所有紀錄。

本專案沒有上架 Chrome 線上應用程式商店。

## 翻譯來源

點工具列上的 VideoScript 圖示選擇。

| 來源 | 需要什麼 |
| --- | --- |
| 瀏覽器內建翻譯（預設） | Chrome 138 以上。語言模型下載好之前，會先用 Google 翻譯。 |
| Google 翻譯 | 不用設定。使用免金鑰的公開介面。 |
| Claude API | 你自己的 Anthropic API key。 |
| Claude（本機 ant） | `ant` CLI、Node.js 22.13 以上、本機橋接程式。 |

## 使用 Claude（選用）

Claude 的用量另外計費，和 claude.ai 訂閱是分開的。

**API key**：在擴充功能設定選「Claude API」，貼上 key，按「儲存」。可用於翻譯、查字義和找片語。

**本機橋接程式**：請 Claude 找句型、出題、檢查造句，以及跟讀建議，需要這個方式。

1. 安裝 Node.js 22.13 以上。
2. 安裝 [ant CLI](https://github.com/anthropics/anthropic-cli)，執行 `ant auth login`。
3. 在 `chrome://extensions` 複製 VideoScript 的 ID。
4. Windows 雙擊 `安裝Claude橋接.cmd`。Mac 雙擊 `安裝Claude橋接.command`。
5. 重新載入擴充功能，翻譯服務選「Claude（本機 ant）」，按「測試連線」。

逐步指令在上面的安裝說明。

## 隱私與資料去向

| 資料 | 去哪裡 |
| --- | --- |
| 字幕文字、要查的字 | 你選的翻譯服務。Google 翻譯會收到文字。Claude 會收到文字和查字時的原句。瀏覽器內建翻譯在本機處理；模型還沒下載時會先用 Google。 |
| 你的造句、跟讀辨識出的文字 | 只在你按下檢查或建議時送到 Claude。 |
| 跟讀的聲音 | 錄音只放在記憶體。語音辨識由 Chrome 提供，可能把聲音送到 Google。可以選「只錄音，不辨識」。 |
| 單字庫、紀錄、字幕與譯文 | 存在你電腦上的瀏覽器裡。啟用「同步到本機 SQLite」後，另存一份未加密的資料庫檔。 |
| 設定 | 存在 `chrome.storage.sync`，可能隨你的 Chrome 帳號同步。 |
| API key | 只存在本機的 `chrome.storage.local`。 |

練習紀錄頁會向 YouTube 讀影片縮圖和片名。

不想把字幕送給 Google：翻譯服務不要選 Google，並關掉「失敗時改用 Google 翻譯」。

## 已知限制

- 字幕來自 YouTube 網站。YouTube 改版後，字幕功能可能停止運作。
- Google 的免費翻譯可能限制請求次數。被限制時，部分中文會暫時空白。
- 語言：為英文影片設計。單字、片語、單字庫、句型和跟讀只支援英文。翻譯目標固定是繁體中文，介面只有繁體中文。
- 非英文字幕：翻譯服務請改用 Google 或 Claude，因為瀏覽器內建翻譯固定把來源當成英文。目前只用 Google 實測過韓文影片的整句雙語字幕。俄文、波蘭文的翻譯結果和 Claude 都沒有實測。波蘭文這類帶附加符號的文字，字幕上的字會被切成片段，不要拿來點字或標記。
- 語音辨識聽不出不代表發音錯誤。
- Mac 支援由協作者提供，只有該協作者測試過。合併進這個版本後，沒有在 Mac 上重測。
- 公司管理的 Chrome 可能不允許開發人員模式。

## 開發與測試

不需要建置，也不需要安裝套件。單元測試需要 Node.js 22.13 以上，在專案根目錄執行：

```sh
node --test
```

`npm test` 執行同一件事。測試不需要瀏覽器，也不連網路。

| 位置 | 內容 |
| --- | --- |
| `manifest.json`、`background.js`、`content.js` | 擴充功能入口 |
| `popup.*`、`bank.*`、`practice.*` | 設定、單字庫、跟讀頁面 |
| `lib/` | 共用邏輯，測試主要針對這裡 |
| `native-host/` | 本機橋接程式和安裝腳本 |
| `tests/` | 單元測試 |

**新增語言**：目前翻譯目標固定是繁體中文，介面上沒有選語言的地方。可以從 `lib/translate-core.js` 的 `target`、`LANG_NAMES`、`HOST_TARGETS` 看起。`popup.js` 和 `background.js` 有幾處直接寫 `zh-TW`。改到橋接程式用的部分時，要重跑安裝腳本。

只認英文的地方：`content.js` 的 `renderEnglish` 和瀏覽器翻譯的 `sourceLanguage`、`lib/word-list.js` 與 `lib/phrase-match.js` 的 `TOKEN`、`background.js` 的 `handleLookup`、`practice.js` 的語音辨識語言。

圖示原稿在 `icons/*.svg`。改過之後用 `node scripts/make-icons.js` 重做 PNG（需要 playwright-core 和 Chromium）。

## 授權與署名

本專案尚未選定授權條款。`words.js` 是例外，依 CC BY-SA 4.0 授權，來源見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

Mac 支援、部分斷句修正和橋接程式加固由協作者貢獻。
