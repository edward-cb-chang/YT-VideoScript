// 頁面一開始載入就請 page-hook 要「字幕記錄」（整份字幕）：主要的內容腳本（document_idle）載入時字幕多半已經到了。
// 只在插件開啟、整句模式開啟時才要；換到別部影片時由 content.js 處理。
(() => {
  const videoId = new URLSearchParams(location.search).get('v');
  if (location.pathname !== '/watch' || !videoId) return;
  chrome.storage.sync.get({ enabled: true, sentenceMode: true }, (cfg) => {
    if (cfg?.enabled && cfg.sentenceMode) window.postMessage({ source: 'ytt-content', type: 'transcript', videoId }, location.origin);
  });
})();
