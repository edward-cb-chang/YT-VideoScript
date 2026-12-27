#!/bin/bash
# 移除「VideoScript」的本機 ant 橋接程式（macOS）。行為對照 uninstall-host.ps1。
#
#   bash native-host/uninstall-host.sh [--install-dir D] [--manifest-dir D] [--browser chrome|chromium|edge] [--dry-run]
#
# 只刪除安裝程式放進去的檔案。不會動插件、單字庫、learning.db 或 ant 本身（包括 ant 的登入）。
# 要能在 macOS 內建的 bash 3.2 執行。變數一律寫 ${X}：bash 3.2 會把緊接在後面的中文當成變數名稱的一部分。
set -u
HOST_NAME='com.ytt.ant_bridge'
FILES=(native-host/learning-db.js lib/learning.js lib/lemma.js lib/pattern-core.js lib/pattern-claude.js
  native-host/host.js native-host/host-core.js lib/translate-core.js native-host/ytt_ant_host.sh)

fail() { printf '%s\n' "$1" >&2; exit 1; }
step() { if [ -n "${DRY_RUN}" ]; then printf '[DryRun] %s\n' "$1"; else printf '%s\n' "$1"; fi; }
# 一次只刪一個檔案，不用 -r
remove() { [ -n "${DRY_RUN}" ] || rm -f "${1:?}" || fail "無法刪除 $1"; }

INSTALL_DIR='' MANIFEST_DIR='' BROWSER='chrome' DRY_RUN=''
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift; continue ;;
    -h|--help) sed -n '2,/^# 只刪除/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --install-dir|--manifest-dir|--browser) ;;
    *) fail "不認得的選項：$1（用 --help 看說明）" ;;
  esac
  [ $# -ge 2 ] && [ -n "$2" ] || fail "$1 後面要接一個值"
  case "$1" in
    --install-dir) INSTALL_DIR="$2" ;;
    --manifest-dir) MANIFEST_DIR="$2" ;;
    --browser) BROWSER="$2" ;;
  esac
  shift 2
done

case "${HOME:-}" in /*) ;; *) fail '找不到使用者資料夾（HOME）。' ;; esac
SUPPORT="${HOME}/Library/Application Support"
DATA_DIR="${SUPPORT}/YTTSubtitleTranslator"
case "${BROWSER}" in
  chrome)   BROWSER_DIR='Google/Chrome' ;;
  chromium) BROWSER_DIR='Chromium' ;;
  edge)     BROWSER_DIR='Microsoft Edge' ;;
  *) fail "不支援的瀏覽器：${BROWSER}（可用 chrome、chromium、edge）" ;;
esac
[ -n "${INSTALL_DIR}" ] || INSTALL_DIR="${DATA_DIR}/ant-bridge"
[ -n "${MANIFEST_DIR}" ] || MANIFEST_DIR="${SUPPORT}/${BROWSER_DIR}/NativeMessagingHosts"
for d in "${INSTALL_DIR}" "${MANIFEST_DIR}"; do
  case "${d}" in *$'\n'*|*$'\r'*) fail '資料夾路徑不能含有換行。' ;; /*) ;; *) fail "請用完整路徑：${d}" ;; esac
done
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)" || fail '找不到移除程式所在的資料夾。'
for d in / "${HOME}" "${ROOT}"; do
  [ ! "${INSTALL_DIR}" -ef "${d}" ] || fail "安裝位置不會是 ${d}，沒有刪除任何檔案。"
done

MANIFEST="${MANIFEST_DIR:?}/${HOST_NAME:?}.json"
if [ -e "${MANIFEST}" ] || [ -L "${MANIFEST}" ]; then
  step "刪除 ${MANIFEST}"
  remove "${MANIFEST}"
else
  printf 'host manifest 不存在：%s\n' "${MANIFEST}"
fi

remove "${MANIFEST}.tmp"   # 安裝中斷時可能留下的暫存檔，下面的 .tmp 也是

# 安全檢查：只處理確定是本程式安裝的資料夾（裡面要有安裝程式寫的 host-config.json）。
# 逐一刪除自己的檔案，資料夾空了才刪；host-config.json 最後刪，中途失敗時還能再執行一次
CONFIG="${INSTALL_DIR:?}/native-host/host-config.json"
if [ -f "${CONFIG}" ] || [ -f "${CONFIG}.tmp" ]; then
  step "刪除 ${INSTALL_DIR} 裡的橋接程式"
  for f in "${FILES[@]}"; do remove "${INSTALL_DIR:?}/${f:?}"; remove "${INSTALL_DIR:?}/${f:?}.tmp"; done
  remove "${CONFIG}.tmp"
  remove "${CONFIG}"
  if [ -z "${DRY_RUN}" ]; then
    # rmdir 只刪得掉空的資料夾
    rmdir "${INSTALL_DIR:?}/native-host" "${INSTALL_DIR:?}/lib" "${INSTALL_DIR:?}" 2>/dev/null
    [ ! -d "${INSTALL_DIR}" ] || printf '%s 裡還有其他檔案，資料夾保留。\n' "${INSTALL_DIR}"
    rmdir "${DATA_DIR:?}" 2>/dev/null
  fi
elif [ -e "${INSTALL_DIR}" ]; then
  printf '%s 裡沒有 host-config.json，看起來不是本程式的安裝資料夾，未刪除。\n' "${INSTALL_DIR}" >&2
else
  printf '安裝資料夾不存在：%s\n' "${INSTALL_DIR}"
fi

for db in "${DATA_DIR}"/*/learning.db; do
  [ ! -f "${db}" ] || printf '學習資料保留在：%s\n（不要了再自己刪）\n' "${db}"
done

if [ -n "${DRY_RUN}" ]; then printf '以上是預計的動作，沒有做任何變更。\n'; else printf '移除完成。\n'; fi
exit 0
