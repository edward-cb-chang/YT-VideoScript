// 常見片語清單：字幕裡出現時會自動標成建議，並列到面板的「片語」。比對規則見 lib/phrase-match.js。
// 動詞片語（第一個字是動詞，會自動比對各種時態，中間可夾 it / them 等代名詞）
const YTT_PHRASAL = [
  'turn on', 'turn off', 'figure out', 'come up with', 'look forward to', 'run out of', 'carry out', 'point out', 'find out',
  'end up', 'turn out', 'give up', 'bring up', 'deal with', 'go through', 'get rid of', 'catch up',
  'keep up with', 'look into', 'come across', 'break down', 'build on', 'scale up', 'roll out',
  'phase out', 'rule out', 'sort out', 'work out', 'wrap up', 'follow up', 'reach out', 'lay off',
  'take over', 'take on', 'take off', 'take advantage of', 'take into account', 'take for granted',
  'pay off', 'back up', 'cut down on', 'rely on', 'account for', 'stand out', 'step back', 'step up',
  'push back', 'hold back', 'drop out', 'opt out', 'sign up', 'kick off', 'lay out', 'map out',
  'narrow down', 'weigh in', 'double down', 'crack down', 'ramp up', 'wind down', 'show up',
  'pick up', 'put off', 'put up with', 'call off', 'call for', 'bring about', 'come down to',
  'boil down to', 'get along with', 'get away with', 'look up to', 'look down on', 'run into',
  'turn down', 'turn into', 'make up for', 'make sense of', 'live up to', 'stick to', 'lean into',
  'play out', 'pan out', 'spell out', 'flesh out', 'iron out', 'stem from', 'hinge on', 'bank on',
  'shy away from', 'bear in mind', 'keep in mind', 'play a role', 'raise the bar', 'move the needle',
  'cut corners', 'touch base', 'set up', 'grow out of', 'pull off', 'break through', 'fall behind',
  'fall apart', 'give rise to', 'come to terms with', 'lose track of', 'keep track of', 'pay attention to'
];

// 固定片語與慣用語
const YTT_IDIOMS = [
  'at the end of the day', 'on the other hand', 'in the long run', 'in terms of', 'as a matter of fact',
  'by and large', 'for the sake of', 'in light of', 'on behalf of', 'with respect to', 'in a nutshell',
  'the bottom line', 'a piece of cake', 'once in a while', 'from scratch', 'so far so good',
  'more or less', 'sooner or later', 'all of a sudden', 'on top of that', 'in charge of', 'at stake',
  'on track', 'up to date', 'state of the art', 'cutting edge', 'game changer', 'low hanging fruit',
  'trade off', 'rule of thumb', 'big picture', 'level playing field', 'double edged sword',
  'tip of the iceberg', 'elephant in the room', 'back to square one', 'on the same page',
  'outside the box', 'benefit of the doubt', 'wake up call', 'red flag', 'worst case scenario',
  'best case scenario', 'in the wake of', 'at the expense of', 'in favor of', 'for the time being',
  'out of the blue', 'when it comes to', 'to some extent', 'to a certain extent', 'at odds with',
  'in the first place', 'across the board', 'around the corner', 'hand in hand',
  'hit the ground running', 'get the ball rolling', 'in the loop', 'off the table', 'on the table',
  'up in the air', 'as opposed to', 'by no means', 'in the meantime', 'on the verge of',
  'in the midst of', 'at the forefront of', 'a matter of time', 'second nature', 'the status quo',
  'rule of law', 'checks and balances', 'arms race', 'race to the bottom', 'race to the top',
  'silver bullet', 'tipping point', 'turning point', 'gray area', 'grey area', 'common ground',
  'last resort', 'first and foremost', 'time and again', 'easier said than done'
];

// 看影片常遇到的說法。SEPARABLE：中間可夾 1～3 個字（turn the model off）；VERB_FIRST：動詞可變化、要連在一起；FIXED：照原樣
// 太基本的（look at、a lot of…）不列。
const YTT_SEPARABLE = `pick up|set up|turn on|turn off|turn down|turn up|figure out|work out|sort out|point out|find out|carry out|roll out|lay out|map out|
spell out|flesh out|iron out|rule out|phase out|put off|put together|put up|take on|take off|take over|take away|take back|bring up|
bring down|bring back|bring together|break down|break up|break apart|build up|build out|call off|call out|check out|clean up|clear up|
close down|cut off|cut down|cut out|divide up|draw up|fill in|fill out|give away|give back|give up|hand over|hand off|hold back|hold up|
keep up|kick off|knock out|lay off|let down|line up|lock in|look up|make up|mix up|open up|pass on|pay back|pay off|phase in|play back|
pull off|pull out|pull up|push back|push out|put down|put forward|put out|ramp up|read out|scale up|scale down|send out|set aside|set off|
shut down|sign up|slow down|speed up|spin up|spin off|split up|spread out|start up|step up|sum up|swap out|switch off|switch on|take apart|
talk through|tear down|tease out|think through|throw away|throw out|track down|try out|turn around|use up|wake up|walk through|warm up|
wear out|wind down|wipe out|wrap up|write down|write off|write up|zoom in|zoom out|dial in|dig up|double check|drag out|drive up|drop off|
dumb down|even out|factor in|free up|hash out|head off|keep in mind|leave out|leave behind|narrow down|nail down|piece together|pin down|
plug in|print out|reach out|scrape together|settle down|size up|stretch out|strip away|tie in|tie together|top up|trace back|trade off|
water down|weed out|weigh in|win over|take for granted|take into account|take seriously|put in place|put to use|bring to life|
bring to the table`.replace(/\n/g, '').split('|');
const YTT_VERB_FIRST = `come up|come along|come to mind|come into play|come true|go over|go ahead|go away|go wrong|go live|go along with|go viral|go public|
get in touch|get over|get started|get used to|get along|get through|get to know|get better at|get stuck|get in the way|get a sense of|
look back|start out|start off|start over|stick with|stand for|step in|step into|run through|run on|depend on|move on|hold on|hang on|
hang out|sign off|keep going|keep in touch|keep an eye on|care about|consist of|contribute to|count on|cope with|catch on|fall into|
fall short|fall in love with|fall back on|break into|bump into|dive into|dive in|dig into|drill down|drill into|embark on|engage with|
figure in|lean on|lose sight of|make sense|make sure|make a difference|make a decision|make progress|make use of|make the most of|
make a living|make a mistake|make it work|make room for|make do with|make the case|opt in|part with|pay attention|play around with|
point to|result in|rule over|save up|scale back|settle for|settle in|shift gears|sleep on|speak up|stay on top of|stay away from|step down|
strike a balance|struggle with|take a look|take a step back|take a break|take care of|take part in|take place|take responsibility for|
take risks|take the lead|take time|take notes|take action|tap into|tend to|throw in|touch on|trade up|tune in|tune out|walk away|
walk away from|watch out|work around|zero in on|be about to|be supposed to|be aware of|be in charge of|be prone to|be up to|
have a hard time|have in mind|have access to|do the trick|do a good job|raise money|raise awareness|apply for|agree with|add up|act on|
brush up on|bet on|blow up|burn out|buy into|check in|circle back|close the gap|close the deal|cut costs|cut through|draw on|draw from|
drive growth|face the challenge|follow through|get buy in|gain traction|hit the market|hit a wall|hold accountable|land a job|
launch a product|let go of|meet the deadline|meet expectations|move forward|open the door to|pass away|pay the price|push for|push through|
reach a point|run a business|ship a product|solve a problem|stay tuned|take a chance|take shape|weigh the pros and cons`.replace(/\n/g, '').split('|');
const YTT_FIXED = `a bunch of|a handful of|a great deal of|a variety of|a wide range of|a matter of|a bit of|a series of|a sense of|a good chunk of|above all|
after all|ahead of time|all at once|all kinds of|all over the place|all the way|along the lines of|along the way|and so on|and so forth|
apart from|around the clock|as a result|as a whole|as far as|as of now|aside from|at a high level|at all costs|at any given time|
at first glance|at scale|at the same time|at this point|back and forth|behind the scenes|best practice|best practices|beyond the scope of|
big deal|black box|bottom line|by default|by definition|by design|by far|by hand|by virtue of|case in point|chain of thought|common sense|
deep dive|down the line|down the road|early on|economies of scale|end to end|ever since|every now and then|every single day|fair enough|
fine tuning|for a while|for good|for instance|for real|for the first time|for the most part|from the ground up|from time to time|
given that|hands on|if anything|in a row|in a sense|in a way|in addition to|in advance|in depth|in good shape|in line with|in other words|
in particular|in person|in practice|in principle|in real time|in response to|in search of|in some sense|in spite of|in the background|
in the end|in the long term|in the making|in the middle of|in the process of|in the same way|in the short term|in the wild|in theory|
in touch with|just in case|last minute|learning curve|let alone|let's say|like crazy|long story short|market share|more than ever|
needless to say|no longer|no matter how|no matter what|no wonder|not to mention|now and then|off the shelf|off the top of my head|
on a daily basis|on a regular basis|on average|on board|on demand|on my own|on purpose|on the fly|on the ground|on the horizon|
on the one hand|on the other side|on their own|on top of|on your own|once again|one of a kind|open ended|open source|out of the box|
out of nowhere|over and over|over time|pain point|pain points|per se|plenty of|pros and cons|quite a bit|quite a few|regardless of|
relative to|right away|side by side|side effect|single point of failure|so to speak|some sort of|something like that|step by step|
supply chain|take it or leave it|thanks to|that being said|that said|the other way around|the whole point|to be fair|to be honest|
to begin with|to the point where|track record|trial and error|under the hood|under the radar|up and running|up to speed|use case|use cases|
value proposition|well known|win win|with regard to|word of mouth|work in progress|worst case|would rather|year over year|you name it|
hard to come by|in the ballpark|a no brainer|bells and whistles|connect the dots|the elephant in the room|food for thought|
the tip of the iceberg|play it safe|think outside the box|the devil is in the details|at the core of|at the heart of|subject to|
with that in mind|by trial and error|at the bottom of|in a position to|to the extent that|in the context of|in the form of|on the basis of|
the vast majority of|a wealth of|a fraction of|head start|proof of concept|rule based|return on investment|long tail|trade offs|
mental model|attack surface|cat and mouse|sweet spot|building block|building blocks|dead end|food chain|blind spot|loose ends|edge case|
edge cases`.replace(/\n/g, '').split('|');
// 全部片語 → [{ w, kind }]；同一個片語以 SEPARABLE 的規則優先（容許夾比較多字）
const YTT_PHRASE_LIST = [...new Map([
  ...YTT_FIXED.concat(YTT_IDIOMS).map((w) => [w, { w, kind: 'fix' }]),
  ...YTT_VERB_FIRST.map((w) => [w, { w, kind: 'verb' }]),
  ...YTT_PHRASAL.map((w) => [w, { w, kind: 'pron' }]),
  ...YTT_SEPARABLE.map((w) => [w, { w, kind: 'sep' }])
]).values()];
