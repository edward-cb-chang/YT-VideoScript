// 橋接程式要哪些檔案：直接讀安裝程式 install-host.ps1 的清單，漏列了測試就跑不起來。
const fs = require('node:fs');
const path = require('node:path');
const hostFiles = (root) => [...fs.readFileSync(path.join(root, 'native-host/install-host.ps1'), 'utf8').matchAll(/To = '([^']+)'/g)].map((m) => m[1].replace(/\\/g, '/'));
function copyHost(root, dir) {
  for (const f of hostFiles(root)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(root, f), path.join(dir, f));
  }
}
module.exports = { hostFiles, copyHost };
