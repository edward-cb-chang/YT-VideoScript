#!/bin/bash
# 安裝「VideoScript」的本機 SQLite 與 ant 橋接程式（macOS）。行為對照 install-host.ps1。
#
#   bash native-host/install-host.sh --extension-id <32 碼> [選項]
#
#   --extension-id ID   插件 ID（32 個 a～p 的小寫字母），在 chrome://extensions 的 VideoScript 卡片上
#   --ant-path P        ant 的完整路徑；省略時自動尋找
#   --node-path P       node 的完整路徑；省略時自動尋找
#   --install-dir D     安裝位置，預設 ~/Library/Application Support/YTTSubtitleTranslator/ant-bridge
#   --manifest-dir D    瀏覽器讀取 host manifest 的資料夾，預設依 --browser 決定
#   --browser B         chrome（預設）、chromium 或 edge
#   --learning-only     只用本機 SQLite，略過 ant
#   --dry-run           只列出會做哪些事，不做任何變更
#
# 不會修改插件本身，不會動其他程式的 host manifest，也不會讀取或複製 ant 的登入憑證。
# 要能在 macOS 內建的 bash 3.2 執行。變數一律寫 ${X}：bash 3.2 會把緊接在後面的中文當成變數名稱的一部分。
set -u
export LC_ALL=C   # [a-p] 只比對小寫，不受語系影響
HOST_NAME='com.ytt.ant_bridge'
SYSTEM_PATH='/usr/bin:/bin:/usr/sbin:/sbin'

fail() { printf '%s\n' "$1" >&2; exit 1; }
step() { if [ -n "${DRY_RUN}" ]; then printf '[DryRun] %s\n' "$1"; else printf '%s\n' "$1"; fi; }
# 從 Chrome 啟動時只有系統的 PATH；檢查時用同樣的環境，才不會裝好了卻跑不起來
as_chrome() { env -i HOME="${HOME}" PATH="${SYSTEM_PATH}" "$@" </dev/null; }
is_program() { case "$1" in *$'\n'*|*$'\r'*) return 1 ;; /*) [ -f "$1" ] && [ -x "$1" ] ;; *) return 1 ;; esac; }
# 往上找到第一個已存在的資料夾，看能不能寫入
can_write() { local d="$1"; while [ ! -e "${d}" ]; do d="$(dirname "${d}")"; done; [ -d "${d}" ] && [ -w "${d}" ]; }
# Homebrew 的 Apache Ant 也叫 ant；它的 --version 會寫 Apache Ant，沒有 Java 時則會失敗
is_claude_ant() {
  local v
  is_program "$1" && v="$(as_chrome "$1" --version 2>&1)" || return 1
  case "${v}" in *'Apache Ant'*) return 1 ;; esac
}

EXTENSION_ID='' ANT_PATH='' NODE_PATH_ARG='' INSTALL_DIR='' MANIFEST_DIR='' BROWSER='chrome' LEARNING_ONLY='' DRY_RUN=''
while [ $# -gt 0 ]; do
  case "$1" in
    --learning-only) LEARNING_ONLY=1; shift; continue ;;
    --dry-run) DRY_RUN=1; shift; continue ;;
    -h|--help) sed -n '2,/^# 不會修改/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --extension-id|--ant-path|--node-path|--install-dir|--manifest-dir|--browser) ;;
    *) fail "不認得的選項：$1（用 --help 看說明）" ;;
  esac
  [ $# -ge 2 ] && [ -n "$2" ] || fail "$1 後面要接一個值"
  case "$1" in
    --extension-id) EXTENSION_ID="$2" ;;
    --ant-path) ANT_PATH="$2" ;;
    --node-path) NODE_PATH_ARG="$2" ;;
    --install-dir) INSTALL_DIR="$2" ;;
    --manifest-dir) MANIFEST_DIR="$2" ;;
    --browser) BROWSER="$2" ;;
  esac
  shift 2
done

# ---- 檢查（全部通過才開始寫檔）----
[ "$(id -u)" != 0 ] || fail '請不要用 sudo 或 root 執行：檔案會變成系統管理員的，之後無法更新。'
case "${HOME:-}" in /*) ;; *) fail '找不到使用者資料夾（HOME）。' ;; esac
[[ "${EXTENSION_ID}" =~ ^[a-p]{32}$ ]] || fail '插件 ID 不對：應該是 32 個 a～p 的小寫英文字母，請從 chrome://extensions 的 VideoScript 卡片複製。'

HERE="$(cd "$(dirname "$0")" && pwd -P)" || fail '找不到安裝程式所在的資料夾。'
ROOT="$(dirname "${HERE}")"
SUPPORT="${HOME}/Library/Application Support"
case "${BROWSER}" in
  chrome)   BROWSER_DIR='Google/Chrome' ;;
  chromium) BROWSER_DIR='Chromium' ;;
  edge)     BROWSER_DIR='Microsoft Edge' ;;
  *) fail "不支援的瀏覽器：${BROWSER}（可用 chrome、chromium、edge）" ;;
esac
[ -n "${INSTALL_DIR}" ] || INSTALL_DIR="${SUPPORT}/YTTSubtitleTranslator/ant-bridge"
[ -n "${MANIFEST_DIR}" ] || MANIFEST_DIR="${SUPPORT}/${BROWSER_DIR}/NativeMessagingHosts"
for d in "${INSTALL_DIR}" "${MANIFEST_DIR}"; do
  case "${d}" in *$'\n'*|*$'\r'*) fail '資料夾路徑不能含有換行。' ;; /*) ;; *) fail "請用完整路徑：${d}" ;; esac
done
for d in / "${HOME}" "${ROOT}"; do
  [ ! "${INSTALL_DIR}" -ef "${d}" ] || fail "安裝位置不能是 ${d}，請指定一個專用的資料夾。"
done

# 檢查一個 node 能不能用；不能用時把原因放進 NODE_PROBLEM（保留第一個）
NODE='' NODE_VERSION='' NODE_PROBLEM=''
try_node() {
  local problem='' next='請安裝 Node.js 22.13 以上，或用 --node-path 指定合格的 node 的完整路徑。'
  is_program "$1" || return 1
  NODE_VERSION="$(as_chrome "$1" --version 2>/dev/null)"
  if ! [[ "${NODE_VERSION}" =~ ^v([0-9]+)\.([0-9]+) ]]; then
    problem="無法執行 Node.js（$1）"
  elif [ "${BASH_REMATCH[1]}" -lt 22 ] || { [ "${BASH_REMATCH[1]}" -eq 22 ] && [ "${BASH_REMATCH[2]}" -lt 13 ]; }; then
    problem="Node.js 版本太舊（${NODE_VERSION}，$1）"
  elif ! as_chrome "$1" --no-warnings -e "require('node:sqlite')" 2>/dev/null; then
    problem="這個 Node.js 沒有內建 node:sqlite（${NODE_VERSION}，$1）"
  else
    NODE="$1"   # 保留捷徑路徑：brew upgrade 之後仍然有效
    return 0
  fi
  NODE_PROBLEM="${NODE_PROBLEM:-${problem}，${next}}"
  return 1
}
if [ -n "${NODE_PATH_ARG}" ]; then
  try_node "${NODE_PATH_ARG}"   # 使用者指定的不換成別的
else
  while IFS= read -r p; do
    try_node "${p}" && break
  done <<< "$(type -aP node)
/opt/homebrew/bin/node
/usr/local/bin/node"
fi
[ -n "${NODE}" ] || fail "${NODE_PROBLEM:-找不到 Node.js。請先安裝 Node.js 22.13 以上，或用 --node-path 指定完整路徑。}"

SOURCES=(native-host/learning-db.js lib/learning.js lib/lemma.js lib/pattern-core.js lib/pattern-claude.js
  native-host/host.js native-host/host-core.js lib/translate-core.js)
for f in "${SOURCES[@]}"; do [ -f "${ROOT}/${f}" ] && [ -r "${ROOT}/${f}" ] || fail "缺少檔案：${ROOT}/${f}"; done

if [ -n "${LEARNING_ONLY}" ]; then
  ANT=''
else
  ANT="${ANT_PATH}"
  if [ -z "${ANT}" ]; then
    for p in "$(type -P ant)" /opt/homebrew/bin/ant /usr/local/bin/ant "${HOME}/.local/bin/ant"; do
      if is_claude_ant "${p}"; then ANT="${p}"; break; fi
    done
  fi
  [ -n "${ANT}" ] || fail '找不到 ant CLI。請先安裝 ant，或用 --ant-path 指定完整路徑。'
  is_claude_ant "${ANT}" || fail "找不到 ant CLI，或這不是 Anthropic 的 ant：${ANT}（請用 --ant-path 指定完整路徑）"
  # 和橋接程式用同一個檢查，否則裝得起來卻會被 host.js 拒絕
  "${NODE}" -e 'process.exit(require(process.argv[1]).validAntPath(process.argv[2]) ? 0 : 1)' "${HERE}/host-core.js" "${ANT}" ||
    fail "ant 的路徑不能用：${ANT}（檔名要是 ant，路徑不能含有 \" < > | * ?）"
fi

HOST_DIR="${INSTALL_DIR:?}/native-host"
LIB_DIR="${INSTALL_DIR:?}/lib"
for d in "${HOST_DIR}" "${LIB_DIR}" "${MANIFEST_DIR}"; do can_write "${d}" || fail "沒有寫入權限：${d}"; done

LAUNCHER="${HOST_DIR}/ytt_ant_host.sh"
CONFIG="${HOST_DIR}/host-config.json"
MANIFEST="${MANIFEST_DIR}/${HOST_NAME}.json"
printf '插件 ID      ：%s\n' "${EXTENSION_ID}"
printf 'ant          ：%s\n' "${ANT:-（略過）}"
printf 'Node.js      ：%s (%s)\n' "${NODE}" "${NODE_VERSION}"
printf '安裝位置     ：%s\n' "${INSTALL_DIR}"
printf 'host manifest：%s\n\n' "${MANIFEST}"

# ---- 安裝 ----
incomplete() { fail "$1。沒有裝好，請排除問題後再執行一次。"; }
make_dir() { step "建立資料夾 $1"; [ -n "${DRY_RUN}" ] || mkdir -p "$1" || incomplete "無法建立 $1"; }
# write_file <config|launcher|manifest> <目的檔>：先寫暫存檔再改名，不會留下寫到一半的檔案
write_file() {
  step "寫入 $2"
  [ -z "${DRY_RUN}" ] || return 0
  "${NODE}" - "$1" "$2" "${EXTENSION_ID}" "${ANT}" "${NODE}" "${LAUNCHER}" "${HOST_DIR}/host.js" "${HOST_NAME}" <<'JS' || incomplete "無法寫入 $2"
const fs = require('node:fs');
const [kind, file, extensionId, antPath, node, launcher, host, name] = process.argv.slice(2);
const json = (x) => JSON.stringify(x, null, 2) + '\n';
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const text = {
  config: () => json({ antPath, extensionId }),
  // 固定用安裝時找到的 node 絕對路徑（不依賴 PATH），Chrome 傳來的參數原樣交給 host.js
  launcher: () => `#!/bin/sh\nexec ${quote(node)} ${quote(host)} "$@"\n`,
  manifest: () => json({ name, description: 'VideoScript：本機 ant CLI 橋接程式', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`] })
}[kind]();
const tmp = file + '.tmp';
try {
  fs.writeFileSync(tmp, text);
  fs.chmodSync(tmp, kind === 'launcher' ? 0o755 : 0o644);
  fs.renameSync(tmp, file);
} catch (e) {
  fs.rmSync(tmp, { force: true });
  console.error(e.message);
  process.exit(1);
}
JS
}

make_dir "${HOST_DIR}"
make_dir "${LIB_DIR}"
write_file config "${CONFIG}"      # 最先寫：移除程式靠它認出這是自己裝的資料夾
# 先全部寫成暫存檔，再逐一改名：中途被打斷時，每個檔案不是舊的就是新的，不會是空的
for f in "${SOURCES[@]}"; do
  step "複製 ${ROOT}/${f} -> ${INSTALL_DIR}/${f}"
  # 用 cat 而不是 cp：不帶走下載檔的隔離標記和唯讀屬性
  [ -n "${DRY_RUN}" ] || cat "${ROOT}/${f}" > "${INSTALL_DIR:?}/${f}.tmp" || incomplete "無法複製 ${f}"
done
for f in "${SOURCES[@]}"; do
  [ -n "${DRY_RUN}" ] || mv -f "${INSTALL_DIR:?}/${f}.tmp" "${INSTALL_DIR:?}/${f}" || incomplete "無法寫入 ${INSTALL_DIR}/${f}"
done
write_file launcher "${LAUNCHER}"
make_dir "${MANIFEST_DIR}"
write_file manifest "${MANIFEST}"  # 最後寫：前面都成功了，瀏覽器才看得到這個橋接程式

printf '\n'
if [ -n "${DRY_RUN}" ]; then
  printf '以上是預計的動作，沒有做任何變更。確認後拿掉 --dry-run 再執行。\n'
  exit 0
fi
if [ -n "${LEARNING_ONLY}" ]; then
  printf '安裝完成。請到 chrome://extensions 重新載入 VideoScript，再到設定頁的「學習資料」→「同步到本機 SQLite」按「啟用同步」。\n'
  exit 0
fi
printf '安裝完成。請到 chrome://extensions 重新載入 VideoScript，再到設定頁選「Claude（本機 ant）」並按「測試連線」。\n'

# 只問 ant 有沒有登入；用橋接程式的環境來問，它的輸出不顯示
"${NODE}" - "${HERE}/host-core.js" "${ANT}" "${HOME}" "${SYSTEM_PATH}" <<'JS'
const [core, ant, HOME, PATH] = process.argv.slice(2);
const r = require('node:child_process').spawnSync(ant, ['auth', 'status', '--format', 'json'],
  { env: require(core).childEnv({ HOME, PATH }), encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
let status = null;
try { status = JSON.parse(r.stdout); } catch (e) { /* 看不懂就當作無法確認 */ }
console.log(!status || typeof status !== 'object' || !('credential' in status) ? '無法確認 ant 是否已登入。若「測試連線」說尚未登入，請在終端機執行：ant auth login'
  : status.credential ? 'ant 登入狀態：已登入。' : 'ant 尚未登入。請在終端機執行：ant auth login');
JS
exit 0
