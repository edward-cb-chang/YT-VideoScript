// 內建的常用職場句型：不需要 AI，一拿到字幕就能在本機找出來；Claude 只補這裡沒有的。
// 每一項：[框架, 用途, 中文, 什麼時候用, 難度 1～3]。用途見 pattern-core.js 的 PURPOSES
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./pattern-core.js') : root.YTTPattern);
  if (node) module.exports = api;
  else root.YTTPatternList = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, (P) => {
  const RAW = [
    ['What if we {verb}?', 'suggest', '如果我們…呢？', '提出一個想法請大家考慮', 1],
    ['What if we {verb} instead of {ving}?', 'suggest', '如果我們改成…，而不是…呢？', '提議換一種做法', 2],
    ['How about we {verb}?', 'suggest', '不如我們…？', '輕鬆地提出下一步', 1],
    ['Maybe we should {verb}', 'suggest', '也許我們應該…', '語氣保留地建議', 1],
    ['I would suggest {ving}', 'suggest', '我會建議…', '正式給建議', 2],
    ['It might be worth {ving}', 'suggest', '也許值得…', '建議先試或先查一件事', 2],
    ['It makes sense to {verb}', 'suggest', '…是合理的做法', '說明為什麼選這個做法', 1],
    ['We\'re better off {ving}', 'suggest', '我們…會比較好', '比較後建議其中一種做法', 3],
    ['The reason {clause} is that {clause}', 'cause', '之所以…，是因為…', '說明決定或問題的原因', 2],
    ['That\'s why {clause}', 'cause', '這就是為什麼…', '把前面說的連到結論', 1],
    ['It turns out that {clause}', 'cause', '結果發現…', '回報查出來的事實', 2],
    ['It has to do with {noun}', 'cause', '這和…有關', '指出問題大概出在哪', 2],
    ['The problem with {noun} is that {clause}', 'cause', '…的問題在於…', '指出一個做法的缺點', 2],
    ['The problem is that {clause}', 'cause', '問題在於…', '點出卡住的地方', 1],
    ['It\'s more important to {verb} than to {verb}', 'compare', '…比…更重要', '排優先順序', 2],
    ['The more {clause}, the more {clause}', 'compare', '越…就越…', '說明兩件事一起變化', 3],
    ['I\'d rather {verb} than {verb}', 'compare', '我寧可…，也不要…', '在兩個做法裡表態', 2],
    ['It\'s easier to {verb} than to {verb}', 'compare', '…比…容易', '說明選擇的理由', 2],
    ['The difference between {noun} and {noun} is {clause}', 'compare', '…和…的差別在於…', '解釋兩個容易搞混的東西', 2],
    ['It\'s not so much {noun} as {noun}', 'compare', '與其說是…，不如說是…', '修正問題的焦點', 3],
    ['I\'m not sure if {clause}', 'disagree', '我不確定是不是…', '委婉表達懷疑', 1],
    ['I\'m not sure that {clause}', 'disagree', '我不太確定…', '委婉表達不同意', 1],
    ['I wouldn\'t say {clause}', 'disagree', '我不會說…', '修正太絕對的說法', 2],
    ['I see your point, but {clause}', 'disagree', '我懂你的意思，但是…', '先認同再提不同看法', 1],
    ['I\'m reluctant to {verb}', 'disagree', '我不太想…', '委婉反對一個提議', 3],
    ['I don\'t think we should {verb}', 'disagree', '我認為我們不該…', '直接但有禮貌地反對', 1],
    ['It sounds like {clause}', 'clarify', '聽起來…', '重述對方的意思來確認', 1],
    ['So what you\'re saying is {clause}', 'clarify', '所以你的意思是…', '確認自己理解正確', 2],
    ['Does that mean {clause}?', 'clarify', '這表示…嗎？', '確認影響或結論', 1],
    ['What do you mean by {noun}?', 'clarify', '你說的…是什麼意思？', '請對方解釋一個詞', 1],
    ['Can I ask {noun} about {noun}?', 'clarify', '我可以問一個關於…的問題嗎？', '禮貌地提問', 1],
    ['Just to make sure {clause}', 'clarify', '只是確認一下…', '再次確認', 2],
    ['Can you walk me through {noun}?', 'clarify', '可以帶我看一遍…嗎？', '請對方一步一步說明', 2],
    ['The way {clause} is that {clause}', 'explain', '…的方式是…', '說明系統或流程怎麼運作', 2],
    ['The way I see it, {clause}', 'opinion', '在我看來…', '表達個人看法', 2],
    ['The way I look at it is {clause}', 'opinion', '我的看法是…', '表達個人看法', 2],
    ['The idea is that {clause}', 'explain', '構想是…', '一句話說明設計的用意', 1],
    ['The idea is to {verb}', 'explain', '目的是…', '一句話說明目標', 1],
    ['This allows us to {verb}', 'explain', '這讓我們能…', '說明一個功能的好處', 1],
    ['What this does is {verb}', 'explain', '它做的事是…', '介紹功能', 2],
    ['All you have to do is {verb}', 'explain', '你只需要…', '說明步驟很簡單', 2],
    ['Instead of {ving}, we {verb}', 'explain', '我們不…，而是…', '說明改用的做法', 2],
    ['There\'s nothing stopping us from {ving}', 'explain', '沒有什麼能阻止我們…', '說明沒有限制', 3],
    ['What matters is that {clause}', 'opinion', '重要的是…', '把討論拉回重點', 2],
    ['I think it depends on {noun}', 'opinion', '我覺得要看…', '還不能給單一答案時', 1],
    ['It depends on {noun}', 'opinion', '這要看…', '還不能給單一答案時', 1],
    ['I feel like {clause}', 'opinion', '我覺得…', '口語地表達感受', 1],
    ['What I like about {noun} is that {clause}', 'opinion', '我喜歡…的地方是…', '具體稱讚一個方案', 2],
    ['It\'s hard to {verb} without {ving}', 'opinion', '不…就很難…', '說明前提不可少', 2],
    ['As long as {clause}, {clause}', 'condition', '只要…，就…', '說明成立的條件', 2],
    ['If we were to {verb}', 'condition', '假如我們要…', '假設一個做法來討論', 3],
    ['Even if {clause}, {clause}', 'condition', '就算…，也…', '說明條件不影響結論', 2],
    ['Unless {clause}, {clause}', 'condition', '除非…，否則…', '說明例外', 2],
    ['I would be fine if {clause}', 'condition', '如果…，我可以接受', '有條件地同意', 2],
    ['Do you mind {ving}?', 'request', '可以麻煩你…嗎？', '禮貌地請人幫忙', 1],
    ['Would you be able to {verb}?', 'request', '你方便…嗎？', '禮貌地請人幫忙', 2],
    ['We need a way to {verb}', 'request', '我們需要一個方法來…', '提出需求', 1],
    ['I\'d love to be able to {verb}', 'request', '我很希望能…', '描述想要的功能', 2],
    ['I was wondering if {clause}', 'request', '我在想能不能…', '很客氣地提出請求', 2],
    ['We have to make sure that {clause}', 'risk', '我們必須確保…', '提出必要條件', 1],
    ['I want to make sure that {clause}', 'risk', '我想確保…', '提出必要條件', 1],
    ['I\'m worried that {clause}', 'risk', '我擔心…', '提出風險', 1],
    ['My concern is that {clause}', 'risk', '我擔心的是…', '正式提出顧慮', 2],
    ['We can\'t afford to {verb}', 'risk', '我們承擔不起…', '強調代價太高', 2],
    ['We run the risk of {ving}', 'risk', '我們有…的風險', '提醒可能的後果', 3],
    ['The next step is to {verb}', 'plan', '下一步是…', '說明接下來做什麼', 1],
    ['We\'re planning to {verb}', 'plan', '我們打算…', '說明計畫', 1],
    ['I\'m trying to figure out {clause}', 'plan', '我正在弄清楚…', '說明手上在查的事', 2],
    ['It takes {noun} to {verb}', 'plan', '…需要…', '估時間或人力', 1],
    ['What I\'m trying to say is {clause}', 'summary', '我想說的是…', '重講一次重點', 2],
    ['At the end of the day, {clause}', 'summary', '說到底，…', '收尾時講最重要的事', 2],
    ['The point is that {clause}', 'summary', '重點是…', '把話說回重點', 1]
  ];
  const PATTERNS = RAW.map(([frame, purpose, zh, when, level]) => {
    const p = P.parse(frame);
    return { key: p.key, frame: p.frame, slots: p.slots, purpose, zh, when, level };
  });
  return { PATTERNS };
});
