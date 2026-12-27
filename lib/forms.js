// 詞形修復（1.7 升級時合併過頭的詞形分回來）與「詞形整理」的分開／合成。純邏輯，不碰資料庫；背景程式與 Node 測試共用。
// 併掉的詞形還留著原本那一筆（只加了刪除標記），所以修復只是把該獨立的那幾筆恢復，再逐筆核對。
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./learning.js') : root.YTTLearning);
  if (node) module.exports = api;
  else root.YTTForms = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, (M) => {
  const RANK = ['1', '2', '3', '4', 'known', 'ignore'];
  const stands = (t) => (M.alone(t) ? t : { ...t, forms: [...t.forms, t.w].slice(-40) });

  // 合併過的條目：[{ main, olds }]，olds 是併掉的那幾筆（有刪除標記）
  function merged(terms) {
    const all = new Map(terms.map((t) => [t.w, t]));
    return terms.filter((t) => t.deletedAt < 0 && t.forms.length).flatMap((main) => {
      const olds = main.forms.map((f) => all.get(f)).filter((o) => o && o.w !== main.w && o.deletedAt >= 0);
      return olds.length ? [{ main, olds }] : [];
    });
  }

  // terms：整張表。original：1.6 的單字庫（字 → { m }），沒有就用內容判斷原形是不是合併時造出來的。
  // 回傳 { rows, restored, removed, kept }：rows 是要寫的整筆資料；不必修就是空的
  function planRepair(terms, base, original = null, now = Date.now()) {
    const rows = [], restored = [], removed = [];
    let kept = 0;
    for (const { main, olds } of merged(terms)) {
      const mergedAt = Math.max(...olds.map((o) => o.deletedAt));
      // 原形自己存過：以前的單字庫裡有，或這一筆的例句和加入時間都不是從某個詞形抄來的
      const own = original ? original.get(main.w) : !olds.some((o) => o.ctx === main.ctx && o.src.some((s) => main.src.some((x) => x.v === s.v))) && main;
      const ref = own ? own.m : main.m;
      const wrong = (o) => !/s$/.test(o.w) && base(o.w) !== main.w && base(main.w) !== base(o.w); // 還原錯字：fed 不是 fee
      const out = olds.filter((o) => wrong(o) || M.distinct(o.w, o.m, own ? own.m : '') || (own && !M.sameGloss(ref, o.m)) || (!own && !M.sameGloss(main.m, o.m)));
      kept += olds.length - out.length;
      if (!out.length) continue;
      // 合併後才改過的狀態比較新，以它為準
      const later = main.levelAt > mergedAt ? { level: main.level, levelAt: main.levelAt } : {};
      for (const o of out) { rows.push({ ...stands(o), ...later, updatedAt: now, deletedAt: -1 }); restored.push(o.w); }
      const gone = new Set(out.map((o) => o.w));
      const stay = olds.filter((o) => !gone.has(o.w));
      const seen = main.forms.some((f) => f !== main.w && !olds.some((o) => o.w === f)); // 合併後又看過別的寫法：這一筆還有人用
      if (!own && !stay.length && !seen) { rows.push({ ...main, updatedAt: now, deletedAt: now }); removed.push(main.w); }
      else rows.push({ ...main, forms: main.forms.filter((f) => !gone.has(f)), m: M.gloss(own ? own.m : stay[0]?.m) || main.m, updatedAt: now });
    }
    return { rows, restored, removed, kept };
  }

  // 核對：修復前每一個有標過或收藏的字（含併掉的詞形），修復後都還找得到，而且不會變熟。任何一筆不對就丟出錯誤，呼叫端不寫入
  function verify(before, rows) {
    const after = new Map(before.map((t) => [t.w, t]));
    for (const r of rows) { M.check(M.put('terms', r)); after.set(r.w, r); }
    const cover = new Map();
    const live = [...after.values()].filter((t) => t.deletedAt < 0);
    for (const t of live) for (const f of t.forms) if (!cover.has(f)) cover.set(f, t);
    for (const t of live) cover.set(t.w, t);
    const known = new Set(rows.map((r) => r.w));
    for (const { main, olds } of merged(before)) {
      for (const o of olds) {
        const now = cover.get(o.w);
        if (!now) throw Error('核對不符，沒有修改任何資料：找不到 ' + o.w);
        if (RANK.includes(o.level) && RANK.indexOf(now.level) > RANK.indexOf(main.level) && RANK.indexOf(now.level) > RANK.indexOf(o.level)) throw Error('核對不符，沒有修改任何資料：' + o.w + ' 的狀態變了');
      }
      if (!cover.has(main.w) && !known.has(main.w)) throw Error('核對不符，沒有修改任何資料：找不到 ' + main.w);
    }
    return true;
  }

  // 分開：把 form 從 main 拿出來自成一筆。old：以前那一筆（沒有就照 main 做一筆，意思由呼叫端給）
  function split(main, form, old, m, now = Date.now()) {
    const row = old || { ...M.newTerm(form), saved: main.saved, ctx: main.ctx, at: main.at, src: main.src };
    return [{ ...stands({ ...row, forms: row.forms.filter((f) => f !== form) }), level: main.level, levelAt: main.levelAt, m: M.gloss(m) || M.gloss(row.m), updatedAt: now, deletedAt: -1 },
      { ...main, forms: main.forms.filter((f) => f !== form), updatedAt: now }];
  }
  // 合成一個：併進 main，狀態取較不熟的，被併的那筆留著內容、加上刪除標記
  function join(main, other, now = Date.now()) {
    const said = [main, other].filter((t) => RANK.includes(t.level)).sort((a, b) => RANK.indexOf(a.level) - RANK.indexOf(b.level))[0] || main;
    return [{ ...main, level: said.level, levelAt: Math.max(main.levelAt, other.levelAt), saved: main.saved || other.saved ? 1 : 0, m: M.gloss(main.m) || M.gloss(other.m), ctx: main.ctx || other.ctx,
      at: Math.max(main.at, other.at), tags: [...new Set([...main.tags, ...other.tags])].slice(0, 20), src: M.unionSources(main.src, other.src),
      forms: [...new Set([...main.forms, ...other.forms.filter((f) => f !== other.w), other.w])].slice(-40), updatedAt: now },
    { ...other, forms: other.forms.filter((f) => f !== other.w), updatedAt: now, deletedAt: now }];
  }
  return { merged, planRepair, verify, split, join };
});
