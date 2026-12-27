// 句型練習：排題目、送 Claude 之前的本機檢查、把批改結果換成一個結論。純邏輯，不連網；頁面與 Node 測試共用。
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./pattern-core.js') : root.YTTPattern);
  if (node) module.exports = api;
  else root.YTTPatternPractice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, (P) => {
  // 一輪：換一換 → 看情境說 → 自己造句。tasks 是 Claude 出的題（沒有就用本機的，仍然練得下去）
  function session(pattern, tasks) {
    const source = tasks?.base || pattern.examples?.[0]?.text || ''; // 自動字幕的原句常有贅字：有修好的範本就用範本
    const swaps = tasks?.swaps?.length ? tasks.swaps.map((s) => ({ type: 'swap', source, cue: s.cue, answer: s.answer })) : source ? localSwaps(pattern).map((cue) => ({ type: 'swap', source, cue })) : [];
    const situations = (tasks?.situations || []).map((s) => ({ type: 'situation', zh: s.zh, answer: s.answer }));
    return [...swaps, ...situations, { type: 'own' }];
  }
  function localSwaps({ slots, frame }) {
    const cues = [];
    if (slots.some((s) => ['verb', 'ving', 'done', 'clause'].includes(s))) cues.push('換一個動詞，其他照舊');
    if (slots.includes('adj')) cues.push('換一個形容詞，其他照舊');
    if (slots.includes('noun')) cues.push('換一個名詞，其他照舊');
    if (/\b(i|we|you|they|he|she)\b|\{clause\}/i.test(frame)) cues.push('把主詞換成 the client 或 they');
    return cues.slice(0, 3);
  }

  const plain = (s) => P.words(s).map((x) => x.t).join(' ');
  // 不必問 Claude 就知道的：沒寫、不是英文、太短、和原句一樣。回傳要顯示的說明，或 null（可以送出）
  function precheck(answer, task) {
    const text = String(answer || '').trim();
    if (!text) return '先寫一句英文。';
    if (text.length > 400) return '太長了，寫一兩句就好。';
    const letters = (text.match(/[A-Za-z]/g) || []).length;
    if (letters < text.replace(/[\s\d\p{P}]/gu, '').length * 0.7) return '請用英文寫。';
    if (P.words(text).length < 4) return '再寫完整一點，要是一個完整的句子。';
    if (task.type === 'swap' && plain(text) === plain(task.source)) return '這和原句一樣，照提示換一個地方。';
    return null;
  }

  // 批改（格式見 pattern-claude.js checkGrade）→ { result: 'good'｜'almost'｜'retry'｜'unsure', tags, fixed, note }
  // 結論由這裡算，不讓模型自己給分數；明顯矛盾的地方以看得到的事實為準
  function verdict(grade, { answer, frame }) {
    const g = { ...grade };
    const pat = P.parse(frame);
    let fixed = g.fixed, note = g.note;
    // 有份量的固定字都在（順序可以調換：What if, instead of…, we…？）就算用到了。
    // 模型只因為語序說沒用到時，它的說明也是在講這件事，不能照樣顯示
    const said = P.words(answer).map((x) => x.t);
    if (g.used === 'no' && !pat.error && P.matches(pat, answer)) g.used = 'yes';
    if (g.used === 'no' && !pat.error && pat.needs.length && pat.needs.every((p) => said.some(p.test))) {
      g.used = 'yes';
      if (g.grammar === 'ok' && g.natural === 'ok' && g.task === 'ok') note = '語序和句型的寫法不同，這樣說也對。';
    }
    const bare = (s) => plain(s).replace(/\bthat\b ?/g, '');
    if (fixed && g.used === 'yes' && bare(fixed) === bare(answer)) {                 // 「改正」只差大小寫、標點、縮寫或可以省略的 that：不算錯
      if (g.grammar !== 'ok' || g.natural === 'odd') note = plain(fixed) === plain(answer) ? '句型用對了。' : '這樣說也對；that 可以加也可以省。';
      fixed = '';
      if (g.grammar !== 'wrong') g.grammar = 'ok';
      if (g.natural === 'odd') g.natural = 'ok';
    }
    // 「改正」用的字完全一樣、只是換了順序，而且不是說文法錯：那是偏好
    const bag = (s) => bare(s).split(' ').sort().join(' ');
    if (fixed && g.used === 'yes' && g.grammar !== 'wrong' && bag(fixed) === bag(answer)) {
      note = '語序和常見的寫法不同，這樣說也對。';
      Object.assign(g, { grammar: 'ok', natural: 'ok' });
      fixed = '';
    }
    const tags = [
      g.used === 'no' && '沒有用到這個句型', g.grammar === 'wrong' && '文法要改', g.grammar === 'minor' && '小地方要改',
      g.natural === 'odd' && '說法不太自然', g.task === 'partial' && '漏了一部分意思', g.task === 'off' && '和題目不符'
    ].filter(Boolean);
    // 說有錯卻自己沒把握，或說有錯卻給不出改法：不當成錯，照實說不確定
    const vague = g.used === 'yes' && g.task === 'ok' && !fixed;
    const result = !tags.length ? 'good' : g.sure === 'no' || vague ? 'unsure' : g.used === 'yes' && g.grammar !== 'wrong' && g.task !== 'off' ? 'almost' : 'retry';
    return { result, tags, fixed: tags.length ? fixed : '', note };
  }

  // 狀態由使用者自己改；這裡只提議。history：[{ type, result, at }]
  // 看情境說對過一次 → 理解中；不同天各對過一次（情境或自己造句）→ 熟悉
  function suggestState(state, history) {
    const days = new Set(history.filter((h) => h.type !== 'swap' && h.result === 'good').map((h) => new Date(h.at).toDateString()));
    if (days.size >= 2 && state !== 'ok') return 'ok';
    return days.size === 1 && state !== 'ok' && state !== 'mid' ? 'mid' : null;
  }

  // 接到既有的跟讀頁面：念自己剛寫好（或改好）的句子。沒有影片時間，原句由電腦語音唸
  const speakingItem = (task, answer, result) => ({ text: result?.fixed || answer, zh: task.zh || '', timed: false, index: 1, total: 1, prev: false, next: false });

  return { session, precheck, verdict, suggestState, speakingItem };
});
