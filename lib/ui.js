// 字幕列、面板、單字庫頁面共用的小元件：建立元素、圖示、三個狀態按鈕。樣式在 ui.css。
globalThis.YTTUi = (() => {
  const W = globalThis.YTTWordList;
  // h('button', { class, text, title, onclick, 'aria-label': … }, ...子節點)：含 '-' 的鍵與 role 設成屬性，其他設成 property
  function h(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.includes('-') || k === 'role') node.setAttribute(k, v);
      else node[k] = v;
    }
    node.append(...kids);
    return node;
  }

  // 圖示：每行一個圖形（d= 放最後）。狀態圖示的形狀各不相同，不靠顏色也分得出來
  const LINE = 'fill=none stroke=currentColor stroke-width=1.8 stroke-linecap=round stroke-linejoin=round';
  const ICONS = {
    no: ['circle cx=12 cy=12 r=9.2 fill=currentColor', 'path class=ytt-hole fill=none stroke-width=2 stroke-linecap=round d=M9.4 9.6a2.7 2.7 0 1 1 3.9 2.4c-.9.5-1.3.9-1.3 1.9', 'circle class=ytt-hole-fill cx=12 cy=17 r=1.3'],
    mid: ['circle cx=12 cy=12 r=8.4 fill=none stroke=currentColor stroke-width=2', 'path fill=currentColor d=M12 3.6a8.4 8.4 0 0 1 0 16.8z'],
    ok: ['path fill=none stroke=currentColor stroke-width=2.8 stroke-linecap=round stroke-linejoin=round d=M4.5 12.8l5 5L19.8 7'],
    new: ['circle cx=12 cy=12 r=8.4 fill=none stroke=currentColor stroke-width=2 stroke-dasharray=2.6,3'],
    say: ['path fill=currentColor d=M4 9.5v5h3.6L12 18.6V5.4L7.6 9.5z', `path ${LINE} d=M15 9a4.2 4.2 0 0 1 0 6M17.6 6.6a7.8 7.8 0 0 1 0 10.8`],
    mic: ['rect x=9 y=3.5 width=6 height=11 rx=3 fill=currentColor', `path ${LINE} d=M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.8V21`],
    play: ['path fill=currentColor d=M7 4.8v14.4L19 12z'],
    x: ['path fill=none stroke=currentColor stroke-width=2.2 stroke-linecap=round d=M6 6l12 12M18 6L6 18'],
    find: ['circle cx=10.5 cy=10.5 r=6 fill=none stroke=currentColor stroke-width=2', 'path fill=none stroke=currentColor stroke-width=2.2 stroke-linecap=round d=M15 15l5 5'],
    book: [`path ${LINE} d=M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z M5 16.5a3 3 0 0 1 3-3h11`],
    rev: [`rect x=3.5 y=7 width=13 height=12 rx=2 ${LINE}`, `path ${LINE} d=M7.5 4h11a2 2 0 0 1 2 2v10`],
    fam: [`path ${LINE} d=M12 4v5M12 9L6 14.5M12 9l6 5.5`, 'circle cx=12 cy=4.5 r=2.2 fill=currentColor', 'circle cx=6 cy=17 r=2.6 fill=currentColor', 'circle cx=18 cy=17 r=2.6 fill=currentColor'],
    vid: [`rect x=3.5 y=6 width=17 height=12 rx=2.5 ${LINE}`, 'path fill=currentColor d=M10.4 9.3v5.4l4.4-2.7z'],
    want: [`path ${LINE} d=M6.5 4h11v16.5L12 16.3l-5.5 4.2z`],
    pat: [`path ${LINE} d=M4 6.5h16M4 17h3.5M16.5 17H20`, `rect x=10 y=13.5 width=4 height=7 rx=1 ${LINE}`],
    tag: [`path ${LINE} d=M4 4.5h7.5l8 8-7 7-8.5-8.5z`, 'circle cx=8.3 cy=8.6 r=1.4 fill=currentColor'],
    pick: [`path ${LINE} d=M4 6.8l2 2 3.6-4M4 16.8l2 2 3.6-4M13 7h7M13 17h7`],
    pen: [`path ${LINE} d=M4.5 19.5l1-4.2L16.2 4.6a2 2 0 0 1 2.9 0l.3.3a2 2 0 0 1 0 2.9L8.7 18.5zM14.5 6.5l3 3`]
  };
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ytt-ico' + (W.NAMES[name] ? ' ytt-s-' + name : ''));
    for (const shape of ICONS[name]) {
      const [head, d] = shape.split(' d=');
      const [tag, ...attrs] = head.split(' ');
      const el = document.createElementNS(NS, tag);
      for (const a of attrs) el.setAttribute(...a.split(/=(.*)/).slice(0, 2));
      if (d) el.setAttribute('d', d);
      svg.append(el);
    }
    return svg;
  }

  // 三個狀態按鈕。set(state)：按目前的狀態等於取消，收到 'new'。keys：顯示快捷鍵 1、2、3
  function states(name, current, set, { keys = true } = {}) {
    return h('div', { class: 'ytt-st3', role: 'group', 'aria-label': name + ' 的狀態' }, ...W.STATES.map((s, i) =>
      h('button', { type: 'button', 'data-s': s, 'data-f': 'st-' + s, 'aria-pressed': String(current === s), title: current === s ? '再按一次取消標記' : `標為${W.NAMES[s]}（${i + 1}）`,
        onclick: (e) => { e.stopPropagation(); set(current === s ? 'new' : s); } }, icon(s), W.NAMES[s], keys ? h('kbd', { text: String(i + 1) }) : '')));
  }
  // 清單每一列的小圖示版
  function quick(name, current, set) {
    return h('span', { class: 'ytt-quick', role: 'group', 'aria-label': name + ' 的狀態' }, ...W.STATES.map((s, i) =>
      h('button', { type: 'button', 'data-s': s, 'data-f': 'st-' + s, 'aria-pressed': String(current === s), title: `${W.NAMES[s]}（${i + 1}）`, 'aria-label': `${name}：標為${W.NAMES[s]}`,
        onclick: (e) => { e.stopPropagation(); set(current === s ? 'new' : s); } }, icon(s))));
  }
  // 字詞本身：單字畫線、片語畫框，粗細分狀態
  const term = (w, state) => h('span', { class: 'ytt-t', text: w, 'data-st': state, 'data-kind': w.includes(' ') ? 'phrase' : 'word' });

  // 句型：固定的字照寫，可以換的地方畫成標了詞類的空格
  const SLOTS = { verb: '動詞', ving: '動詞-ing', done: '過去分詞', noun: '名詞', adj: '形容詞', clause: '主詞＋動詞' };
  const pattern = (frame) => h('span', { class: 'ytt-f' }, ...String(frame).split(/(\{[a-z]+\})/).filter(Boolean).map((x) => (/^\{[a-z]+\}$/.test(x) ? h('i', { text: SLOTS[x.slice(1, -1)] || '…' }) : x)));
  // 例句：把填進空格的部分標出來
  function sentence(text, fills = []) {
    const out = [];
    let at = 0;
    for (const f of fills) {
      const i = f ? text.indexOf(f, at) : -1;
      if (i < 0) continue;
      out.push(text.slice(at, i), h('u', { text: f }));
      at = i + f.length;
    }
    return h('span', { class: 'ytt-sen' }, ...out, text.slice(at));
  }

  return { h, icon, states, quick, term, pattern, sentence };
})();
