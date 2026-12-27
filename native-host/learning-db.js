'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const M = require('../lib/learning.js');

const SCHEMA = 2;
const JSON_TYPES = ['sources','words','tags','examples','practice','tasks'];
const columns = table => Object.keys(M.tables[table][1]);
const placeholders = arr => arr.map(() => '?').join(',');
const decode = (table,row,schema = M.tables) => Object.fromEntries(Object.entries(schema[table][1]).map(([k,type]) =>
  [k, JSON_TYPES.includes(type) ? JSON.parse(row[k]) : row[k]]));
const operations = {
  info: ['token'], backup: [], stage: ['token','part','changes'], migrate: ['token','parts','count'],
  apply: ['changes','token'], read: ['table','after','revision']
};
function validate(msg) {
  const { op, changes, table, token } = msg;
  // 舊版插件（v1）：連資料庫都不開，才不會被它觸發升版
  if (msg.v === 1 && msg.type === 'learning') throw Error('old_extension');
  if (msg.v !== SCHEMA || msg.type !== 'learning' || !Object.hasOwn(operations,op) ||
      Object.keys(msg).some(k => !['type','v','op',...operations[op]].includes(k))) throw Error('bad_request');
  if ((['stage','migrate'].includes(op) || token !== undefined) && (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token))) throw Error('bad_request');
  for (const k of ['part','parts','count','after']) if (operations[op].includes(k) && (!Number.isSafeInteger(msg[k]) || msg[k] < 0)) throw Error('bad_request');
  if (op === 'read' && (!M.remote.includes(table) || typeof msg.revision !== 'string')) throw Error('bad_request');
  if (op === 'stage' || op === 'apply') {
    if (!Array.isArray(changes) || changes.length > 500) throw Error('bad_request');
    changes.forEach(c => M.check(c,op === 'stage'));
  }
}
// 1 → 2：先另存整份備份，再在同一個 transaction 裡把舊的兩張表轉成 terms 並核對；任何一步不對就整個退回，檔案維持結構 1。
// 舊的 vocabulary、familiarity 兩張表留著不動。
function upgrade(db) {
  const old = Object.fromEntries(Object.keys(M.v1).map(t => [t, db.prepare('SELECT * FROM ' + t).all().map(r => decode(t,r,M.v1))]));
  const write = writer(db,false);
  const terms = M.upgradeTables(old);
  for (const row of terms) write(M.put('terms',row));
  if (db.prepare('SELECT count(*) AS n FROM terms').get().n !== terms.length) throw Error('incomplete');
  for (const row of M.DEFAULT_TAGS) write(M.put('tags',row));
  db.prepare('UPDATE metadata SET revision=?').run(randomUUID()); // 插件會發現內容變了，整份重新讀回
}
function createTables(db) {
  for (const [name,[keys,fields]] of Object.entries(M.tables)) {
    const defs = Object.entries(fields).map(([k,type]) => k + (['number','flag'].includes(type) ? ' REAL' : ' TEXT') + ' NOT NULL');
    db.exec('CREATE TABLE IF NOT EXISTS ' + name + '(' + defs.join(',') + ', PRIMARY KEY(' + keys.join(',') + ')) STRICT');
  }
}
// 1.10 加的 patterns 表、之後的 practice 表：只多表，其他的不動，結構版本也不變（舊版橋接程式與插件照樣能用）。先另存整份備份，再在一個 transaction 裡建立
function addTables(db,dir) {
  const missing = () => M.side.find(t => !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t));
  const first = missing();
  if (!first) return;
  db.prepare('VACUUM INTO ?').run(path.join(dir,'before-' + first + '-' + randomUUID() + '.db'));
  db.exec('BEGIN IMMEDIATE');
  if (missing()) createTables(db); // 另一個行程可能剛建好
  db.exec('COMMIT');
}
function init(db,dir) {
  db.exec('PRAGMA busy_timeout=5000');
  const userVersion = () => db.prepare('PRAGMA user_version').get().user_version;
  const before = userVersion();
  if (before === SCHEMA) return addTables(db,dir);
  if (before !== 0 && before !== 1) throw Error('unsupported_schema');
  if (before === 1) db.prepare('VACUUM INTO ?').run(path.join(dir,'before-schema2-' + randomUUID() + '.db'));
  db.exec('BEGIN IMMEDIATE');
  const version = userVersion();
  if (version === SCHEMA) { db.exec('COMMIT'); return addTables(db,dir); } // 另一個行程剛升好
  createTables(db);
  db.exec(`CREATE INDEX IF NOT EXISTS by_video ON occurrences(videoId,t);
    CREATE TABLE IF NOT EXISTS metadata (revision TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS staging (token TEXT, part INTEGER, payload TEXT, PRIMARY KEY(token,part));
    CREATE TABLE IF NOT EXISTS migrations (token TEXT PRIMARY KEY, imported INTEGER);`);
  db.prepare('INSERT INTO metadata SELECT ? WHERE NOT EXISTS (SELECT 1 FROM metadata)').run(randomUUID());
  if (version === 1) upgrade(db);
  db.exec('PRAGMA user_version=' + SCHEMA);
  db.exec('COMMIT');
}
function writer(db, importing) {
  const statements = new Map();
  return ({op,table,row}) => {
    const id = op + table;
    const fields = op === 'put' ? columns(table) : M.tables[table][0];
    if (!statements.has(id)) {
      const sql = op === 'put' ? 'INSERT OR ' + (importing ? 'IGNORE' : 'REPLACE') + ' INTO ' + table +
        '(' + fields.join(',') + ') VALUES (' + placeholders(fields) + ')' :
        'DELETE FROM ' + table + (op === 'clear' ? '' : ' WHERE ' + fields.map(k => k + '=?').join(' AND '));
      statements.set(id,db.prepare(sql));
    }
    const args = op === 'clear' ? [] : fields.map(k => Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k]);
    return statements.get(id).run(...args).changes;
  };
}
function run(dir,msg) {
  validate(msg);
  fs.mkdirSync(dir,{recursive:true});
  const filename = path.join(dir,'learning.db');
  const requireExisting = ['info','apply'].includes(msg.op) && msg.token;
  if (requireExisting && !fs.existsSync(filename)) throw Error('missing_database');
  const db = new DatabaseSync(filename);
  try {
    init(db,dir);
    const revision = () => db.prepare('SELECT revision FROM metadata').get().revision;
    const { op, table, token } = msg;
    if (op === 'backup') {
      const token = randomUUID();
      const file = 'before-' + token + '.db';
      db.prepare('VACUUM INTO ?').run(path.join(dir,file));
      return { token, file };
    }
    db.exec(['read','info'].includes(op) ? 'BEGIN' : 'BEGIN IMMEDIATE');
    if (requireExisting && !db.prepare('SELECT 1 FROM migrations WHERE token=?').get(token))
      throw Error('missing_database');
    const result = { schema: SCHEMA };
    if (op === 'read') {
      if (revision() !== msg.revision) throw Error('stale');
      let bytes = 0;
      result.rows = [];
      result.next = 0;
      for (const record of db.prepare('SELECT rowid AS cursor,* FROM ' + table + ' WHERE rowid>? ORDER BY rowid').iterate(msg.after)) {
        const { cursor, ...fields } = record;
        const row = decode(table,fields);
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (bytes > 800000) { result.next = result.last; break; }
        result.rows.push(row);
        result.last = cursor;
      }
    }
    if (op === 'stage') {
      db.prepare('INSERT OR REPLACE INTO staging VALUES (?,?,?)').run(token,msg.part,JSON.stringify(msg.changes));
    }
    if (op === 'migrate') {
      const done = db.prepare('SELECT imported FROM migrations WHERE token=?').get(token);
      result.imported = done?.imported || 0;
      if (!done) {
        const write = writer(db,true);
        let count = 0, parts = 0;
        for (const batch of db.prepare('SELECT part,payload FROM staging WHERE token=? ORDER BY part').iterate(token)) {
          if (batch.part !== parts++) throw Error('incomplete');
          for (const c of JSON.parse(batch.payload)) {
            M.check(c,true);
            result.imported += write(c);
            count++;
          }
        }
        if (parts !== msg.parts || count !== msg.count) throw Error('incomplete');
        db.prepare('INSERT INTO migrations VALUES (?,?)').run(token,result.imported);
        db.prepare('DELETE FROM staging WHERE token=?').run(token);
      }
    }
    if (op === 'apply') {
      result.previous = revision();
      msg.changes.forEach(writer(db,false));
    }
    if (op === 'apply' || op === 'migrate') db.prepare('UPDATE metadata SET revision=?').run(randomUUID());
    if (op === 'info' || op === 'migrate') {
      result.counts = Object.fromEntries(M.remote.map(t => [t, db.prepare('SELECT count(*) AS n FROM ' + t).get().n]));
    }
    result.revision = revision();
    db.exec('COMMIT');
    return result;
  } finally { db.close(); } // SQLite rolls back any unfinished transaction.
}
module.exports = { run, SCHEMA };
