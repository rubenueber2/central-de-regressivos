'use strict';
// Teste ponta a ponta: sobe o servidor e dois "navegadores" (jsdom) e confere a sincronização.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../server/store');
const { createServer } = require('../server/server');

let JSDOM;
try { ({ JSDOM } = require('jsdom')); } catch (e) { /* jsdom é opcional: só para este teste */ }

const PUB = path.join(__dirname, '..', 'public');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regr-'));
  const store = openStore(path.join(dir, 't.db'));
  const server = createServer(store);
  await new Promise(r => server.listen(0, r));
  return { dir, store, server, base: `http://127.0.0.1:${server.address().port}` };
}

test('API: grava, mescla, exclui e sincroniza', async () => {
  const { server, store, base } = await boot();
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'regr' };
  const put = (p, b) => fetch(`${base}/api/doc?path=${encodeURIComponent(p)}`, { method: 'PUT', headers: H, body: JSON.stringify(b) });
  assert.equal((await put('scenarios/a', { title: 'A' })).status, 200);
  assert.equal((await fetch(`${base}/api/doc?path=scenarios/a`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403, 'exige cabeçalho');
  assert.equal((await put('scenarios', { x: 1 })).status, 400, 'caminho de coleção é inválido');
  assert.equal((await put('../etc/x', { x: 1 })).status, 400);
  await put('results/c1_s0', { items: {} });
  const patch = (p, b) => fetch(`${base}/api/doc?path=${encodeURIComponent(p)}`, { method: 'PATCH', headers: H, body: JSON.stringify(b) });
  assert.equal((await patch('results/c1_s0', { items: { a: { status: 'pass' } } })).status, 200);
  assert.equal((await patch('results/c1_s0', { items: { b: { status: 'fail' } } })).status, 200);
  assert.equal((await patch('results/nao_existe', { items: {} })).status, 404);
  let j = await (await fetch(`${base}/api/sync?since=0`)).json();
  const r = j.docs.find(d => d.path === 'results/c1_s0');
  assert.deepEqual(Object.keys(r.data.items).sort(), ['a', 'b'], 'mescla os dois resultados');
  const mark = j.seq;
  await fetch(`${base}/api/doc?path=scenarios/a`, { method: 'DELETE', headers: H });
  j = await (await fetch(`${base}/api/sync?since=${mark}`)).json();
  assert.deepEqual(j.docs, [{ path: 'scenarios/a', data: null }]);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/..%2fserver%2fserver.js`)).status, 403);
  server.closeAllConnections(); server.close(); store.close();
});

test('Persistência: os dados sobrevivem a reiniciar o servidor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regr-'));
  const f = path.join(dir, 'p.db');
  let s = openStore(f); s.set('scenarios/x', { title: 'X' }); s.close();
  s = openStore(f);
  assert.equal(s.changesSince(0).docs[0].data.title, 'X');
  assert.equal(s.set('scenarios/y', {}), 2, 'a sequência continua de onde parou');
  s.close();
});

test('Dois usuários veem as mudanças um do outro', { skip: !JSDOM && 'jsdom não instalado (npm i --no-save jsdom)' }, async () => {
  const { server, store, base } = await boot();
  const mk = async () => {
    let html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/<script src="[^"]*"><\/script>/g, '');
    const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: base + '/' });
    const w = dom.window;
    w.fetch = (u, o) => fetch(new URL(u, base), o);
    w.scrollTo = () => { };
    const errs = []; w.console.error = (...a) => errs.push(a.join(' '));
    for (const f of ['storage.js', 'report.js', 'app.js']) w.eval(fs.readFileSync(path.join(PUB, f), 'utf8'));
    return { w, errs, $: s => w.document.querySelector(s), all: s => [...w.document.querySelectorAll(s)] };
  };
  const A = await mk(); const B = await mk();
  await sleep(300);
  assert.match(A.$('#list').textContent, /Comece cadastrando/);
  // A carrega o exemplo; B deve ver as linhas no próximo sync (≈3 s)
  A.all('#list button').find(b => b.textContent === 'Carregar exemplo').click();
  await sleep(1200);
  assert.equal(A.all('.row').length, 9);
  await sleep(4000);
  assert.equal(B.all('.row').length, 9, 'B recebeu os cenários de A');
  // B marca um resultado; A deve ver
  B.all('.row')[3].querySelector('.s-pass').click();
  await sleep(500);
  assert.ok(B.all('.row')[3].className.includes('st-'), 'B vê na hora');
  await sleep(4000);
  const sA = A.all('.row').map(r => r.className);
  const sB = B.all('.row').map(r => r.className);
  assert.deepEqual(sA, sB, 'A e B mostram o mesmo estado');
  // relatório baixável
  A.all('#tabs button')[2].click(); await sleep(300);
  assert.match(A.$('#paper').textContent, /Relatório de testes regressivos/);
  assert.deepEqual(A.errs, []); assert.deepEqual(B.errs, []);
  A.w.close(); B.w.close();
  server.closeAllConnections(); server.close(); store.close();
});
