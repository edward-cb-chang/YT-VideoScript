#!/bin/bash
# 雙擊執行：交給 native-host/uninstall-host.sh。參數（例如 --dry-run、--browser edge）原樣傳過去。
cd "$(dirname "$0")" || exit 1
/bin/bash native-host/uninstall-host.sh "$@"
result=$?
printf '\n'
read -r -p '按 Enter 結束。' _
exit "${result}"
