'use strict';
/*
 * Servidor da Central de regressivos.
 * Sem dependências externas: usa apenas módulos nativos do Node (http e node:sqlite).
 *
 * Variáveis de ambiente:
 *   PORT                 porta HTTP (padrão 3000)
 *   DATA_DIR             pasta do banco SQLite (padrão ./data)
 *   BASIC_AUTH_USER/PASS se definidas, exige usuário e senha (opcional)
 *   TRUST_PROXY_USER     "1" para ler o usuário logado dos cabeçalhos do proxy de SSO
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openStore } = require('./store');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_BODY = 256 * 1024;
const AUTH_USER = process.env.BASIC_AUTH_USER || '';
const AUTH_PASS = process.env.BASIC_AUTH_PASS || '';
const TRUST_PROXY_USER = process.env.TRUST_PROXY_USER === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

function createServer(store) {
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  };

  function authorized(req) {
    if (!AUTH_USER) return true;
    const h = req.headers.authorization || '';
    if (!h.startsWith('Basic ')) return false;
    const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
    const a = Buffer.from(u), b = Buffer.from(AUTH_USER), c = Buffer.from(p.join(':')), d = Buffer.from(AUTH_PASS);
    return a.length === b.length && c.length === d.length && crypto.timingSafeEqual(a, b) && crypto.timingSafeEqual(c, d);
  }

  function who(req) {
    if (TRUST_PROXY_USER) {
      for (const k of ['x-ms-client-principal-name', 'x-forwarded-preferred-username', 'x-auth-request-email', 'x-forwarded-email', 'x-forwarded-user']) {
        const v = req.headers[k]; if (v) return String(v).split('@')[0].replace(/[._]/g, ' ').slice(0, 60);
      }
    }
    if (AUTH_USER) return AUTH_USER;
    return null;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('grande'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); resolve(v); } catch (e) { reject(Object.assign(new Error('JSON inválido'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  async function api(req, res, url) {
    if (url.pathname === '/api/health') return send(res, 200, { ok: true });
    if (url.pathname === '/api/me') return send(res, 200, { name: who(req) });
    if (url.pathname === '/api/sync' && req.method === 'GET') {
      const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
      return send(res, 200, store.changesSince(since));
    }
    if (url.pathname === '/api/doc') {
      if (req.headers['x-requested-with'] !== 'regr') return send(res, 403, { error: 'cabeçalho ausente' });
      const p = url.searchParams.get('path') || '';
      if (!store.validPath(p)) return send(res, 400, { error: 'caminho inválido' });
      if (req.method === 'DELETE') return send(res, 200, { seq: store.remove(p) });
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'o corpo precisa ser um objeto' });
        if (req.method === 'PUT') return send(res, 200, { seq: store.set(p, body) });
        const seq = store.merge(p, body);
        return seq === null ? send(res, 404, { error: 'documento não existe' }) : send(res, 200, { seq });
      }
      return send(res, 405, { error: 'método não permitido' });
    }
    return send(res, 404, { error: 'não encontrado' });
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    fs.stat(file, (e, st) => {
      if (e || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': rel.startsWith('/fonts/') || rel.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin'
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    });
  }

  return http.createServer(async (req, res) => {
    try {
      if (!authorized(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Central de regressivos", charset="UTF-8"' }); return res.end('Autenticação necessária'); }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      return serveStatic(req, res, url);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'erro interno' : e.message });
      else res.end();
    }
  });
}

if (require.main === module) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const store = openStore(path.join(DATA_DIR, 'regressivos.db'));
  const server = createServer(store);
  server.listen(PORT, () => console.log(`Central de regressivos em http://localhost:${PORT} (dados em ${DATA_DIR})`));
  const stop = () => { server.close(() => { store.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = { createServer };
