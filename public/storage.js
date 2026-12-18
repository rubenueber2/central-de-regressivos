/*
 * Adaptador de armazenamento.
 *
 * O app (app.js) foi escrito para uma API de banco de documentos e de download
 * (db.doc(path).set/update/delete/onSnapshot, db.collection(c).onSnapshot,
 * downloads.save). Este arquivo implementa essa mesma API em cima do servidor
 * deste projeto (server/server.js), então o app.js roda sem alterações.
 *
 * Sincronização: consulta /api/sync a cada poucos segundos e notifica quem
 * assinou os documentos que mudaram. Gravações aparecem na hora (otimista) e
 * são enviadas ao servidor em seguida.
 */
(function () {
  'use strict';
  const POLL_MS = 3000;
  const POLL_HIDDEN_MS = 15000;

  const cache = new Map();      // path -> dados
  const pending = new Map();    // path -> gravações em andamento (ignora respostas antigas do sync)
  const subs = new Set();
  let since = 0;
  let ready = false;
  let offline = false;

  const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const parent = p => p.slice(0, p.lastIndexOf('/'));
  const last = p => p.slice(p.lastIndexOf('/') + 1);

  function checkPath(path, kind) {
    const parts = String(path).split('/');
    if (parts.some(s => !/^[A-Za-z0-9_.~:@+-]{1,200}$/.test(s) || s === '.' || s === '..')) throw new TypeError('Caminho inválido: ' + path);
    if (kind === 'doc' && parts.length % 2) throw new TypeError('Documento precisa de um número par de segmentos: ' + path);
    if (kind === 'col' && !(parts.length % 2)) throw new TypeError('Coleção precisa de um número ímpar de segmentos: ' + path);
  }

  function deepMerge(a, b) {
    for (const [k, v] of Object.entries(b)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) { a[k] = a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) ? a[k] : {}; deepMerge(a[k], v); }
      else a[k] = v;
    }
    return a;
  }

  const meta = () => ({ fromCache: !ready, hasPendingWrites: pending.size > 0 });
  const docSnap = path => { const d = cache.get(path); return { id: last(path), exists: d !== undefined, data: () => clone(d), metadata: meta() }; };
  function colSnap(col) {
    const docs = [];
    for (const p of cache.keys()) if (parent(p) === col) docs.push(docSnap(p));
    docs.sort((a, b) => (a.id < b.id ? -1 : 1));
    return { docs, size: docs.length, empty: !docs.length, metadata: meta() };
  }

  function deliver(s) {
    s.first = false;
    try { s.next(s.kind === 'doc' ? docSnap(s.path) : colSnap(s.path)); } catch (e) { console.error(e); }
  }
  function notify(changed) {
    if (!ready) return;
    for (const s of [...subs]) {
      const hit = s.first || !changed || [...changed].some(p => (s.kind === 'doc' ? p === s.path : parent(p) === s.path));
      if (hit) deliver(s);
    }
  }

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method, credentials: 'same-origin',
        headers: { 'X-Requested-With': 'regr', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    } catch (e) { throw err('unavailable', 'Servidor inacessível'); }
    if (res.ok) return res.json();
    const code = res.status === 429 ? 'resource_exhausted' : res.status >= 500 ? 'unavailable' : res.status === 401 || res.status === 403 ? 'revoked' : 'invalid_argument';
    throw err(code, 'HTTP ' + res.status);
  }

  async function poll(full) {
    try {
      const j = await api('GET', '/api/sync?since=' + (full ? 0 : since));
      const changed = new Set();
      if (full) { for (const p of [...cache.keys()]) if (!pending.get(p)) { cache.delete(p); changed.add(p); } }
      for (const d of j.docs) {
        if (pending.get(d.path)) continue;
        if (d.data === null) { if (cache.delete(d.path)) changed.add(d.path); }
        else { cache.set(d.path, d.data); changed.add(d.path); }
      }
      since = j.seq;
      const wasOffline = offline; offline = false;
      const first = !ready; ready = true;
      if (first || wasOffline || changed.size) notify(first || wasOffline ? null : changed);
    } catch (e) {
      if (e.code === 'revoked') { location.reload(); return; }
      offline = true;
    } finally {
      setTimeout(() => poll(false), document.hidden ? POLL_HIDDEN_MS : POLL_MS);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ready) poll(false); });

  async function write(path, run, apply) {
    const prev = cache.get(path);
    apply();
    pending.set(path, (pending.get(path) || 0) + 1);
    notify(new Set([path]));
    try { return await run(); }
    catch (e) {
      if (prev === undefined) cache.delete(path); else cache.set(path, prev);
      notify(new Set([path]));
      throw e;
    } finally {
      const n = (pending.get(path) || 1) - 1;
      if (n) pending.set(path, n); else pending.delete(path);
    }
  }

  function docRef(path) {
    checkPath(path, 'doc');
    const url = '/api/doc?path=' + encodeURIComponent(path);
    return {
      id: last(path), path,
      get: async () => docSnap(path),
      set: data => write(path, () => api('PUT', url, data), () => cache.set(path, clone(data))),
      update: async data => {
        if (!cache.has(path)) throw err('invalid_argument', 'O documento não existe');
        return write(path, () => api('PATCH', url, data), () => cache.set(path, deepMerge(clone(cache.get(path)), clone(data))));
      },
      delete: () => write(path, () => api('DELETE', url), () => cache.delete(path)),
      onSnapshot(next) { const s = { kind: 'doc', path, next, first: true }; subs.add(s); if (ready) setTimeout(() => { if (subs.has(s)) deliver(s); }, 0); return () => subs.delete(s); }
    };
  }
  function colRef(path) {
    checkPath(path, 'col');
    return {
      path,
      doc: id => docRef(path + '/' + id),
      onSnapshot(next) { const s = { kind: 'col', path, next, first: true }; subs.add(s); if (ready) setTimeout(() => { if (subs.has(s)) deliver(s); }, 0); return () => subs.delete(s); }
    };
  }
  const db = { doc: docRef, collection: colRef };

  const MIME = { html: 'text/html', csv: 'text/csv', txt: 'text/plain', json: 'application/json', md: 'text/markdown', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  const downloads = {
    async save({ filename, data }) {
      const ext = String(filename).split('.').pop().toLowerCase();
      const blob = data instanceof Blob ? data : new Blob([data], { type: (MIME[ext] || 'application/octet-stream') + (ext === 'html' || ext === 'csv' || ext === 'txt' ? ';charset=utf-8' : '') });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.style.display = 'none';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return { status: 'saved' };
    }
  };

  window.claude = {
    use: async name => (name === 'db' ? db : name === 'downloads' ? downloads : null),
    me: async () => { try { const j = await api('GET', '/api/me'); return j.name || null; } catch (e) { return null; } }
  };
  poll(true);
})();
