// 從 icons/*.svg 產生各尺寸的 PNG（四角透明）。改了 SVG 才要跑：node scripts/make-icons.js
// 需要 playwright-core 和 Chromium（可用環境變數 PLAYWRIGHT_CORE、CHROMIUM 指定位置）。小尺寸另有簡化的圖：虛線縮小會糊掉。
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const dir = path.join(__dirname, '../icons');
const SIZES = { 16: 'icon-16.svg', 32: 'icon-32.svg', 48: 'icon.svg', 128: 'icon.svg' };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  for (const [size, file] of Object.entries(SIZES)) {
    const page = await browser.newPage({ viewport: { width: +size, height: +size } });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>` + fs.readFileSync(path.join(dir, file), 'utf8'));
    await page.screenshot({ path: path.join(dir, `icon${size}.png`), omitBackground: true });
    await page.close();
  }
  await browser.close();
})();
