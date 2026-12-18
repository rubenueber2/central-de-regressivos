'use strict';
/* Armazenamento de documentos em SQLite. Cada gravação recebe um número de sequência crescente,
 * que o front usa para pedir só o que mudou (/api/sync?since=N). Exclusões ficam como marcadores. */
const { DatabaseSync } = require('node:sqlite');

const SEG = /^[A-Za-z0-9_.~:@+-]{1,200}$/;

function deepMerge(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      a[k] = a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) ? a[k] : {};
      deepMerge(a[k], v);
    } else a[k] = v;
  }
  return a;
}

function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(`CREATE TABLE IF NOT EXISTS docs (
    path TEXT PRIMARY KEY, data TEXT, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS docs_seq ON docs(seq);`);

  let seq = (db.prepare('SELECT COALESCE(MAX(seq),0) AS m FROM docs').get()).m;
  const qGet = db.prepare('SELECT data FROM docs WHERE path = ? AND deleted = 0');
  const qPut = db.prepare('INSERT INTO docs(path,data,deleted,seq) VALUES(?,?,0,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data, deleted=0, seq=excluded.seq');
  const qDel = db.prepare('INSERT INTO docs(path,data,deleted,seq) VALUES(?,NULL,1,?) ON CONFLICT(path) DO UPDATE SET data=NULL, deleted=1, seq=excluded.seq');
  const qSince = db.prepare('SELECT path, data, deleted, seq FROM docs WHERE seq > ? ORDER BY seq');

  const validPath = p => {
    const parts = String(p).split('/');
    return parts.length % 2 === 0 && parts.length <= 6 && parts.every(s => SEG.test(s) && s !== '.' && s !== '..');
  };
  const read = p => { const r = qGet.get(p); return r ? JSON.parse(r.data) : null; };

  return {
    validPath,
    set(p, obj) { seq += 1; qPut.run(p, JSON.stringify(obj), seq); return seq; },
    merge(p, obj) {
      const cur = read(p); if (cur === null) return null;
      seq += 1; qPut.run(p, JSON.stringify(deepMerge(cur, obj)), seq); return seq;
    },
    remove(p) { seq += 1; qDel.run(p, seq); return seq; },
    changesSince(since) {
      const rows = qSince.all(since);
      return { seq, docs: rows.filter(r => since > 0 || !r.deleted).map(r => ({ path: r.path, data: r.deleted ? null : JSON.parse(r.data) })) };
    },
    close() { db.close(); }
  };
}
module.exports = { openStore, deepMerge };
