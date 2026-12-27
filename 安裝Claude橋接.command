#!/bin/bash
# 雙擊執行：算出插件 ID 請使用者核對，再交給 native-host/install-host.sh。其他參數（例如 --dry-run、--browser edge）原樣傳過去。
cd "$(dirname "$0")" || exit 1

setup() {
  local id input
  # Chrome 用資料夾的實際路徑算出未封裝插件的 ID：SHA-256 的前 32 個十六進位字元，0～f 換成 a～p。
  # 用 /bin/pwd：bash 內建的 pwd 會照輸入的大小寫回答，和磁碟上的名稱不同時 ID 就錯了
  id="$(printf '%s' "$(/bin/pwd -P)" | shasum -a 256 | cut -c 1-32 | tr '0-9a-f' 'a-p')"
  printf '安裝 VideoScript 的 Claude 橋接程式\n\n'
  printf '請打開 chrome://extensions（要先開「開發人員模式」），核對 VideoScript 卡片上的 ID：\n\n    %s\n\n' "${id}"
  read -r -p '相同就按 Enter；不同就貼上卡片上的 ID 再按 Enter：' input || { printf '\n沒有收到輸入，沒有安裝。\n'; return 1; }
  input="$(printf '%s' "${input}" | tr -d '[:space:]')"
  input="${input#ID}"; input="${input#:}"; input="${input#：}"
  printf '\n'
  /bin/bash native-host/install-host.sh --extension-id "${input:-${id}}" "$@" && return 0
  printf '\n沒有裝好。請照上面的說明處理，再執行一次。\n'
  return 1
}

setup "$@"
result=$?
printf '\n'
read -r -p '按 Enter 結束。' _
exit "${result}"
