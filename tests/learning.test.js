const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const M = require('../lib/learning');
const S = require('../lib/vocab-store');
const L = require('../lib/legacy-import');
const H = require('../native-host/host-core');
const {run} = require('../native-host/learning-db');
const root = path.join(__dirname,'..');
const w = 'turn on', id = 'fixture0001', ctx = 'Turn on the lights.';
const source = {
  history: {videos:[],lines:[{videoId:id,provider:'google',src:ctx,zh:'開燈。',start:2,at:4}],occurrences:[]},
  local: {bank:[{w,m:'開啟',ctx,at:3,src:[{v:id,t:2,at:3}]}],known:['cat'],
    ['vw:'+id]:{words:[{w,m:'開啟',ctx,t:2}]},videos:{[id]:{title:'Fixture',at:3}}}
};
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ytt-test-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const msg = (op,data) => ({type:'learning',v:2,op,...data});
test('learning migration validates before commit, reads back and preserves edits across repeated imports', t => {
  const dir = fixture(t);
  const send = (op,args) => run(dir,msg(op,args));
  const changes = L.convert(source,S,M);
  const {token,file} = send('backup');
  const backup = new DatabaseSync(path.join(dir,file),{readOnly:true});
  assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  backup.close();
  send('stage',{token,part:0,changes});
  assert.throws(() => send('migrate',{token,parts:2,count:changes.length}),/incomplete/);
  assert.equal(send('info').counts.terms,0);
  const first = send('migrate',{token,parts:1,count:changes.length});
  assert.equal(first.imported,changes.length);
  assert.equal(first.counts.occurrences,1);
  assert.equal(first.counts.meanings,1);
  const {rows} = send('read',{table:'terms',after:0,revision:first.revision});
  assert.deepEqual(rows.map(r => [r.w,r.kind,r.saved,r.level]).sort(),[['cat','word',0,'known'],['turn on','phrase',1,'new']]);
  send('apply',{changes:[M.term({w:'cat',level:'2',levelAt:7,updatedAt:7})]});
  assert.throws(() => send('read',{table:'videos',after:0,revision:first.revision}),/stale/);
  const repeat = send('backup').token;
  send('stage',{token:repeat,part:0,changes});
  const again = send('migrate',{token:repeat,parts:1,count:changes.length});
  assert.equal(again.imported,0);
  assert.deepEqual(again.counts, first.counts);
  assert.equal(send('read',{table:'terms',after:0,revision:again.revision}).rows.find(r => r.w === 'cat').level,'2');
  assert.throws(() => send('apply',{changes:[M.term({w,level:'5',levelAt:7})]}));
  assert.throws(() => send('apply',{changes:[],sql:'select *'}));
  assert.throws(() => send('read',{table:'sqlite_schema',after:0,revision:'a'}));
});
test('64 KiB batches, provider keys, repeated sentences and timestamps', () => {
  const changes = Array.from({length:401},(_,i) => M.subtitle(id,'啊'.repeat(500),i,i+1));
  const batches = M.batches(changes);
  assert.ok(batches.length > 1);
  for (const batch of batches) assert.ok(H.encodeMessage(msg('apply',{changes:batch})).length < 65536);
  assert.notDeepEqual(M.key('subtitles',changes[0].row),M.key('subtitles',changes[1].row));
});
test('real native messaging framed stdio restarts, origin and SQLite readback without ant or registration', t => {
  const dir = fixture(t);
  const ext = 'a'.repeat(32);
  require('./host-files').copyHost(root,dir);
  fs.writeFileSync(path.join(dir,'native-host/host-config.json'),JSON.stringify({extensionId:ext,antPath:''}));
  function send(op,args,origin=ext) {
    const child = spawnSync(process.execPath,[path.join(dir,'native-host/host.js'),'chrome-extension://'+origin+'/'],{
      input:H.encodeMessage(msg(op,args)),env:{...process.env,LOCALAPPDATA:dir},windowsHide:true
    });
    assert.equal(child.status,0);
    assert.equal(child.stdout.readUInt32LE(),child.stdout.length-4);
    return JSON.parse(child.stdout.subarray(4));
  }
  assert.equal(send('info',{},'b'.repeat(32)).code,'forbidden');
  const changes = L.convert(source,S,M);
  const r = send('apply',{changes});
  assert.equal(r.ok,true);
  const got = send('read',{table:'translations',after:0,revision:r.revision});
  assert.equal(got.rows[0].zh,'開燈。');
  assert.equal(send('apply',{changes}).ok,true);
  assert.equal(send('info').counts.translations,1);
  assert.equal(send('sql',{}).ok,false);
});

test('DB identity mismatch fails closed, a newer schema is not downgraded', t => {
  const dir = fixture(t);
  const token = run(dir,msg('backup')).token;
  assert.throws(() => run(dir,msg('apply',{token,changes:[]})),/missing_database/);
  const db = new DatabaseSync(path.join(dir,'learning.db'));
  db.exec('PRAGMA user_version=7');
  db.close();
  assert.throws(()=>run(dir,msg('info')),/unsupported_schema/);
  const after = new DatabaseSync(path.join(dir,'learning.db'),{readOnly:true});
  assert.equal(after.prepare('PRAGMA user_version').get().user_version,7);
  after.close();
});

test('cleanPlaceholders：只動佔位文字，補得到就補（同一句優先），其他欄位不變，再跑一次沒有變更', () => {
  const v = (w,m,ctx='c') => M.term({w,m,ctx,saved:1,at:7,src:[{v:id,t:2,at:3}]}).row;
  const g = (w,ctx,m,at=1) => ({w,ctx,m,provider:'google',at});
  const data = {
    terms:[v('real','真的…'),v('filled','…'),v('gone','（查不到翻譯）'),v('blank','')],
    videoWords:[{videoId:id,w:'filled',m:'…',ctx:'x',t:1,at:1}],
    meanings:[g('filled','','通用',9),g('filled','c','這一句的',2),g('gone','c','…'),g('real','c','別的')]
  };
  const {changes,counts} = M.cleanPlaceholders(data);
  changes.forEach(c => M.check(c));
  assert.deepEqual(counts,{filled:1,emptied:1,meanings:1,videoWords:1});
  assert.deepEqual(changes.filter(c => c.table === 'terms').map(c => c.row),[v('filled','這一句的'),v('gone','')]);
  assert.deepEqual(changes.filter(c => c.op === 'remove').map(c => c.row),[{w:'gone',ctx:'c',provider:'google'}]);
  const apply = (table) => data[table].filter(r => !changes.some(c => c.op === 'remove' && c.table === table && c.row.w === r.w))
    .map(r => changes.find(c => c.op === 'put' && c.table === table && c.row.w === r.w)?.row || r);
  assert.deepEqual(M.cleanPlaceholders({terms:apply('terms'),videoWords:apply('videoWords'),meanings:apply('meanings')}).changes,[]);
});

test('轉換舊資料：格式不對的那幾筆略過並列出原文，其餘照常；佔位文字不轉成詞義', () => {
  const skipped = [];
  const rows = L.convert({
    history:{videos:[{id,title:'V'}],lines:[{videoId:id,provider:'nope',src:'a',zh:'b',start:1,at:1}],occurrences:[{word:'1',videoId:id,t:1,ctx:'',end:2,at:1}]},
    local:{bank:[{w:'lamp',m:'檯燈',at:1},null,{w:'123',m:'x',at:1},{w:'later',m:'…',at:1}],known:['the','…'],levels:{lamp:'2','???':'1',cat:'9'},
      videos:null,['vw:'+id]:{words:[{w:'bright',m:'明亮的',t:1},{w:'!',m:'x'}]},'vw:broken00000':{}}
  },S,M,skipped);
  const of = t => rows.filter(c => c.table === t).map(c => c.row);
  assert.deepEqual(of('terms').filter(r => r.saved).map(r => [r.w,r.m]),[['lamp','檯燈'],['later','']]);
  assert.deepEqual(of('terms').filter(r => r.levelAt >= 0).map(r => [r.w,r.level]),[['lamp','2'],['the','known']]);
  assert.deepEqual(of('meanings').map(r => r.w),['lamp','bright']);
  assert.deepEqual(skipped.map(s => s.from),['ytt-history videos','ytt-history lines','bank','bank','known','levels','levels','vw:'+id,'vw:broken00000','ytt-history occurrences']);
  assert.match(skipped[3].raw,/"123"/);
});

// ---- 結構 1 → 2 ----
const { baseOf } = require('../lib/lemma');
const v1Rows = {
  vocabulary:[
    {w:'scrutinize',kind:'word',m:'仔細審查',ctx:'c1',at:5,src:[{v:id,t:2,at:3}]},
    {w:'scrutinized',kind:'word',m:'',ctx:'c2',at:9,src:[{v:'fixture0002',t:7,at:8}]},
    {w:'turn on',kind:'phrase',m:'打開',ctx,at:6,src:[]}],
  familiarity:[{w:'scrutinize',level:'3',at:4},{w:'scrutinized',level:'1',at:2},{w:'the',level:'known',at:0},{w:'odd',level:'ignore',at:-1}]
};
// 用結構 1 的格式建一個資料庫（和 1.6 版的 learning-db.js 建的一樣）
function makeV1(dir) {
  const db = new DatabaseSync(path.join(dir,'learning.db'));
  const {terms,tags,patterns,practice,...rest} = M.tables;
  for (const [name,[keys,fields]] of Object.entries({...rest,...M.v1}))
    db.exec('CREATE TABLE ' + name + '(' + Object.entries(fields).map(([k,t]) => k + (t === 'number' ? ' REAL' : ' TEXT') + ' NOT NULL').join(',') + ', PRIMARY KEY(' + keys.join(',') + ')) STRICT');
  db.exec(`CREATE TABLE metadata (revision TEXT NOT NULL); CREATE TABLE staging (token TEXT, part INTEGER, payload TEXT, PRIMARY KEY(token,part));
    CREATE TABLE migrations (token TEXT PRIMARY KEY, imported INTEGER); INSERT INTO metadata VALUES ('old-revision'); PRAGMA user_version=1;`);
  for (const [t,rows] of Object.entries(v1Rows)) for (const r of rows)
    db.prepare(`INSERT INTO ${t}(${Object.keys(r)}) VALUES (${Object.keys(r).map(() => '?')})`).run(...Object.values(r).map(x => Array.isArray(x) ? JSON.stringify(x) : x));
  db.prepare('INSERT INTO subtitles VALUES (?,?,?,?)').run(id,1,2,'A line.');
  db.close();
}
const dump = (file) => {
  const db = new DatabaseSync(file,{readOnly:true});
  const out = {version:db.prepare('PRAGMA user_version').get().user_version};
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) out[name] = db.prepare('SELECT * FROM ' + name).all().map(r => ({...r}));
  db.close();
  return out;
};
test('SQLite 結構 1 → 2：先備份，每一筆都在，舊的兩張表原封不動；舊版插件的請求不會觸發升版', t => {
  const dir = fixture(t);
  makeV1(dir);
  const file = path.join(dir,'learning.db'), before = dump(file);
  assert.throws(() => run(dir,{type:'learning',v:1,op:'info'}),/old_extension/);
  assert.deepEqual(dump(file),before);
  assert.deepEqual(fs.readdirSync(dir),['learning.db']);
  const info = run(dir,msg('info'));
  assert.deepEqual([info.schema,info.counts.terms,info.counts.tags,info.counts.subtitles],[2,5,2,1]);
  assert.notEqual(info.revision,'old-revision');
  const backup = fs.readdirSync(dir).filter(f => f.startsWith('before-schema2-'));
  assert.equal(backup.length,1);
  assert.deepEqual(dump(path.join(dir,backup[0])),before);
  const after = dump(file);
  for (const table of ['vocabulary','familiarity','subtitles']) assert.deepEqual(after[table],before[table]);
  const rows = run(dir,msg('read',{table:'terms',after:0,revision:info.revision})).rows;
  const get = w => rows.find(r => r.w === w);
  assert.deepEqual([get('scrutinized').level,get('scrutinized').src,get('the').level,get('odd').level,get('turn on').levelAt],['1',v1Rows.vocabulary[1].src,'known','ignore',-1]);
  run(dir,msg('info')); // 只升一次
  assert.equal(fs.readdirSync(dir).filter(f => f.startsWith('before-schema2-')).length,1);
});
test('SQLite 升版中途失敗：整個退回，檔案仍是結構 1，內容一樣', t => {
  const dir = fixture(t);
  makeV1(dir);
  const file = path.join(dir,'learning.db');
  const db = new DatabaseSync(file);
  db.prepare("INSERT INTO familiarity VALUES ('BAD WORD','1',1)").run();
  db.close();
  const before = dump(file);
  assert.throws(() => run(dir,msg('info')));
  assert.deepEqual(dump(file),before);
});
test('upgradeTables 一對一不改內容；mergeForms 取最不熟的級數、出處聯集，併掉的留著原本內容，再跑一次沒有變更', () => {
  const terms = M.upgradeTables(v1Rows);
  assert.equal(terms.length,5);
  const base = baseOf(new Map(['the','scrutinize','odd'].map((w,i) => [w,i])));
  const changes = M.mergeForms(terms,base,100);
  changes.forEach(c => M.check(c));
  const [kept,gone] = changes.map(c => c.row);
  assert.deepEqual([kept.w,kept.level,kept.m,kept.at,kept.forms,kept.src.map(s => s.v),kept.deletedAt],['scrutinize','1','仔細審查',9,['scrutinized'],['fixture0002',id],-1]);
  assert.deepEqual(gone,{...terms.find(r => r.w === 'scrutinized'),updatedAt:100,deletedAt:100});
  const next = terms.map(r => changes.find(c => c.row.w === r.w)?.row || r);
  assert.deepEqual(M.mergeForms(next,base),[]);
});

// ---- 1.10：多一張 patterns 表 ----
const pattern = (o = {}) => M.put('patterns',{k:"it turn out _",frame:'It turns out that {clause}',purpose:'cause',zh:'結果發現…',usage:'回報',difficulty:2,origin:'builtin',level:'1',levelAt:5,
  src:[{v:id,t:2,end:4,text:'It turns out it was fine.'}],history:[{type:'own',result:'good',at:4}],tasks:[],at:1,updatedAt:5,deletedAt:-1,...o});
// 1.9 的橋接程式建的資料庫：結構 2，沒有 patterns
function make19(dir) {
  run(dir,msg('apply',{changes:[M.term({w:'lamp',saved:1,m:'檯燈'}),M.subtitle(id,'A line.',1,2)]}));
  const db = new DatabaseSync(path.join(dir,'learning.db'));
  db.exec('DROP TABLE patterns');
  db.close();
}
test('SQLite 加上句型的表：先備份，其他內容、結構版本、revision 都不變；只做一次；句型寫得進去也讀得回來', t => {
  const dir = fixture(t);
  make19(dir);
  const file = path.join(dir,'learning.db'), before = dump(file);
  const info = run(dir,msg('info'));
  assert.deepEqual([info.schema,info.counts.patterns,info.counts.terms,info.revision],[2,0,1,before.metadata[0].revision]);
  const backups = () => fs.readdirSync(dir).filter(f => f.startsWith('before-patterns-'));
  assert.equal(backups().length,1);
  assert.deepEqual(dump(path.join(dir,backups()[0])),before);
  const {patterns,...rest} = dump(file);
  assert.deepEqual([rest,patterns],[before,[]]);
  const r = run(dir,msg('apply',{changes:[pattern()]}));
  assert.deepEqual(run(dir,msg('read',{table:'patterns',after:0,revision:r.revision})).rows,[pattern().row]);
  assert.equal(backups().length,1);
});
test('SQLite 加句型的表時備份不了：不動資料庫，回報錯誤', t => {
  const dir = fixture(t);
  make19(dir);
  const file = path.join(dir,'learning.db'), before = dump(file), real = path.join;
  t.after(() => { path.join = real; });
  path.join = (...a) => real(...a.map(x => String(x).startsWith('before-patterns-') ? 'no-such-folder/x.db' : x));
  assert.throws(() => run(dir,msg('info')));
  path.join = real;
  assert.deepEqual(dump(file),before);
});
test('句型的格式檢查；合併：狀態與內容各看自己的時間，練習紀錄與例句取聯集，移除後不會自己回來', () => {
  M.check(pattern());
  for (const bad of [{level:'9'},{src:[{v:id,t:1}]},{src:'x'},{history:[{type:'own',result:'nice',at:1}]},{tasks:[{base:'x'}]},{difficulty:'2'},{extra:1}]) assert.throws(() => M.check(pattern(bad)),JSON.stringify(bad));
  const a = pattern().row, b = pattern({level:'known',levelAt:9,updatedAt:3,history:[{type:'swap',result:'retry',at:2}],src:[{v:id,t:9,end:10,text:'It turns out we were late.'}],tasks:[{base:'B.',swaps:[],situations:[]}]}).row;
  for (const m of [M.mergePattern(a,b),M.mergePattern(b,a)]) {
    assert.deepEqual([m.level,m.updatedAt,m.history.map(x => x.at),m.src.map(x => x.t),m.tasks.length],['known',5,[2,4],[2,9],1]);
    M.check(M.put('patterns',m));
    assert.deepEqual(M.mergePattern(m,a),m); // 再合併一次不會變
  }
  const gone = pattern({level:'new',deletedAt:20,updatedAt:20,levelAt:20}).row;
  assert.deepEqual([M.mergePattern(gone,b).deletedAt,M.mergePattern(b,gone).level],[20,'new']);
});
