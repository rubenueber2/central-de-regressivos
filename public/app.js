(function () {
  'use strict';
  const R = window.Rep;
  const SL = R.SL;
  const GL = { pass: '✓', fail: '✕', blocked: '!', na: '–' };
  const ACT = ['pass', 'fail', 'blocked', 'na'];
  const PRIOS = ['Alta', 'Média', 'Baixa'];
  const DEFAULT_SYSTEMS = [{ name: 'Sistema 1', prefix: 'S1' }, { name: 'Sistema 2', prefix: 'S2' }, { name: 'Sistema 3', prefix: 'S3' }];

  const $ = (s, r) => (r || document).querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    let value;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'value') value = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'selected') e[k] = true;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      e.append(k.nodeType ? k : document.createTextNode(String(k)));
    }
    if (value !== undefined) e.value = value;
    return e;
  }
  const opt = (v, l) => h('option', { value: v }, l);

  /* ---------- estado ---------- */
  const S = {
    db: null, dl: null, conn: 'connecting',
    systems: DEFAULT_SYSTEMS.map(s => ({ ...s })),
    scenarios: new Map(), cycles: new Map(), results: new Map(),
    ui: { tab: 'exec', cycleId: null, sys: 'all', status: 'all', mod: 'all', q: '', scq: '', scsys: 'all', full: true, tester: '' },
    open: new Set(), editing: false, pendingList: false, gotLive: false
  };
  try { S.ui.tester = localStorage.getItem('regr.tester') || ''; } catch (e) { /* sem armazenamento local */ }
  const persist = () => { try { window.claude?.hot?.snapshot?.(() => ({ ui: { ...S.ui, tester: undefined } })); } catch (e) { /* ignora */ } };

  const sysName = i => (S.systems[i] && S.systems[i].name) || `Sistema ${i + 1}`;
  const scList = () => [...S.scenarios.values()];
  const ctx = () => ({ scenarios: scList(), results: S.results, systems: S.systems, cycles: [...S.cycles.values()] });
  const sortedCycles = () => [...S.cycles.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const curCycle = () => { const l = sortedCycles(); return l.length ? (S.cycles.get(S.ui.cycleId) || l[0]) : null; };

  /* ---------- avisos ---------- */
  function toast(msg, kind) {
    const t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : ''), role: 'status' }, msg);
    $('#toasts').append(t);
    setTimeout(() => t.remove(), kind === 'err' ? 7000 : 3800);
  }
  function fail(e) {
    console.error(e);
    const c = e && e.code;
    toast(c === 'invalid_argument' ? 'Não foi possível salvar. Confira os dados e tente de novo.'
      : c === 'quota_exceeded' ? 'Limite de armazenamento atingido. Remova ciclos ou cenários antigos.'
        : 'Não foi possível salvar agora. Tente de novo em instantes.', 'err');
  }

  /* ---------- gravação ---------- */
  const queues = new Map();
  function enqueue(key, fn) {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.catch(() => { }).then(fn);
    queues.set(key, next);
    next.catch(() => { }).then(() => { if (queues.get(key) === next) queues.delete(key); });
    return next;
  }
  async function withRetry(fn, tries) {
    tries = tries == null ? 4 : tries;
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        const c = e && e.code;
        if (i < tries && (c === 'unavailable' || c === 'resource_exhausted')) { await sleep(400 * 2 ** i + Math.random() * 300); continue; }
        throw e;
      }
    }
  }
  const need = () => { if (!S.db) { toast('Sem conexão com o servidor. Recarregue a página.', 'err'); return false; } return true; };
  const write = (path, fn) => enqueue(path, () => withRetry(() => fn(S.db.doc(path))));

  function writeResults(cycleId, sys, items) {
    if (!need()) return Promise.resolve();
    return write(`results/${cycleId}_s${sys}`, async ref => {
      try { await ref.update({ items }); } catch (e) {
        if (e && e.code === 'invalid_argument') await ref.set({ cycle: cycleId, system: sys, items }); else throw e;
      }
    }).catch(fail);
  }
  const stamp = () => ({ by: S.ui.tester || '', at: Date.now() });
  function setResult(sc, cy, patch) { return writeResults(cy.id, sc.sys, { [sc.id]: { ...patch, ...stamp() } }); }

  function saveScenario(id, obj) { if (!need()) return Promise.resolve(); return write('scenarios/' + id, ref => ref.set(obj)).catch(fail); }
  function deleteScenario(id) { if (!need()) return Promise.resolve(); return write('scenarios/' + id, ref => ref.delete()).catch(fail); }
  function saveCycle(id, obj) { if (!need()) return Promise.resolve(); return write('cycles/' + id, ref => ref.set(obj)).catch(fail); }
  async function createCycle(f) {
    const id = uid();
    await saveCycle(id, { name: f.name, release: f.release, date: f.date, notes: f.notes, createdAt: Date.now(), ...(f.scope ? { scope: f.scope, from: f.from } : {}), ...(f.demo ? { demo: true } : {}) });
    for (let i = 0; i < 3; i++) await write(`results/${id}_s${i}`, ref => ref.set({ cycle: id, system: i, items: {} })).catch(fail);
    S.ui.cycleId = id; persist();
    return id;
  }
  async function deleteCycle(id) {
    if (!need()) return;
    await write('cycles/' + id, ref => ref.delete()).catch(fail);
    for (let i = 0; i < 3; i++) await write(`results/${id}_s${i}`, ref => ref.delete()).catch(fail);
    if (S.ui.cycleId === id) S.ui.cycleId = null;
  }

  /* ---------- conexão ---------- */
  async function connect() {
    try { S.dl = await window.claude?.use?.('downloads'); } catch (e) { S.dl = null; }
    try { S.db = await window.claude?.use?.('db'); } catch (e) { S.db = null; }
    try {
      const me = window.claude && window.claude.me ? await window.claude.me() : null;
      if (me && !S.ui.tester) { S.ui.tester = me; const inp = $('#tester'); if (inp) inp.value = me; }
    } catch (e) { /* sem SSO */ }
    if (!S.db) { S.conn = 'off'; renderAll(); return; }
    const timer = setTimeout(() => { if (!S.gotLive) { S.conn = 'slow'; renderAll(); } }, 10000);
    const live = snap => { if (snap.metadata && snap.metadata.fromCache === false) { S.gotLive = true; clearTimeout(timer); if (S.conn !== 'live') { S.conn = 'live'; } } };
    const onErr = e => { console.error(e); S.conn = e && e.code === 'revoked' ? 'off' : 'slow'; renderAll(); };
    const loadMap = (map, snap) => { map.clear(); snap.docs.forEach(d => map.set(d.id, { ...d.data(), id: d.id })); };
    S.db.doc('config/main').onSnapshot(snap => {
      live(snap);
      const d = snap.exists ? snap.data() : null;
      if (d && Array.isArray(d.systems) && d.systems.length === 3) S.systems = d.systems.map((s, i) => ({ name: String(s.name || `Sistema ${i + 1}`), prefix: String(s.prefix || `S${i + 1}`) }));
      renderAll();
    }, onErr);
    S.db.collection('scenarios').onSnapshot(snap => { live(snap); loadMap(S.scenarios, snap); renderAll(); }, onErr);
    S.db.collection('cycles').onSnapshot(snap => { live(snap); loadMap(S.cycles, snap); renderAll(); }, onErr);
    S.db.collection('results').onSnapshot(snap => { live(snap); loadMap(S.results, snap); renderAll(); }, onErr);
    renderAll();
  }

  /* ---------- modal ---------- */
  function modal(title, content, buttons, cls) {
    const prev = document.activeElement;
    const back = h('div', { class: 'backdrop' });
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); if (prev && prev.focus) prev.focus(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    const acts = h('div', { class: 'acts' }, (buttons || []).map(b => h('button', {
      type: 'button', class: 'btn ' + (b.kind || ''), id: b.id,
      onclick: async ev => { if (b.run) { const keep = await b.run(close, ev.currentTarget); if (keep === true) return; } if (!b.stay) close(); }
    }, b.label)));
    const dlg = h('div', { class: 'modal ' + (cls || ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h2', {}, title), content, acts);
    back.append(dlg);
    back.addEventListener('mousedown', e => { if (e.target === back) close(); });
    document.addEventListener('keydown', onKey);
    $('#modal-root').append(back);
    const first = dlg.querySelector('input,textarea,select,button.primary');
    if (first) first.focus();
    return { close, el: dlg };
  }
  function confirmBox(title, text, okLabel, danger) {
    return new Promise(res => {
      let done = false;
      const m = modal(title, h('p', { class: 'muted', style: 'margin:0' }, text), [
        { label: 'Cancelar', run: () => { if (!done) { done = true; res(false); } } },
        { label: okLabel || 'Confirmar', kind: danger ? 'danger' : 'primary', run: () => { done = true; res(true); } }
      ]);
      void m;
    });
  }

  /* ---------- formulários ---------- */
  function field(label, input, cls) { return h('label', { class: 'field ' + (cls || '') }, h('span', {}, label), input); }

  function scenarioModal(sc) {
    const sysSel = h('select', { id: 'f-sys', value: String(sc ? sc.sys : (S.ui.scsys !== 'all' ? S.ui.scsys : 0)) }, S.systems.map((s, i) => opt(i, s.name)));
    const code = h('input', { type: 'text', id: 'f-code', value: sc ? sc.code : '', placeholder: 'Automático' });
    const mod = h('input', { type: 'text', id: 'f-mod', value: sc ? sc.module || '' : '', list: 'modlist' });
    const prio = h('select', { id: 'f-prio', value: sc ? sc.prio || 'Média' : 'Média' }, PRIOS.map(p => opt(p, p)));
    const title = h('input', { type: 'text', id: 'f-title', value: sc ? sc.title : '', maxlength: '300' });
    const steps = h('textarea', { id: 'f-steps' }, sc ? sc.steps || '' : '');
    const exp = h('textarea', { id: 'f-exp' }, sc ? sc.expected || '' : '');
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('div', { class: 'grid2' }, field('Sistema', sysSel), field('Código', code)),
      h('div', { class: 'grid2' }, field('Módulo ou funcionalidade *', mod), field('Prioridade', prio)),
      field('Cenário', title), field('Passos (opcional)', steps), field('Resultado esperado (opcional)', exp));
    modal(sc ? 'Editar cenário' : 'Novo cenário', body, [
      { label: 'Cancelar' },
      {
        label: 'Salvar', kind: 'primary', stay: true, run: async (close) => {
          if (!title.value.trim()) { title.focus(); toast('Escreva o cenário.', 'err'); return true; }
          if (!mod.value.trim()) { mod.focus(); toast('Informe o módulo do cenário.', 'err'); return true; }
          const sys = +sysSel.value;
          const obj = {
            sys, code: code.value.trim() || nextCode(sys), module: mod.value.trim(), prio: prio.value, title: title.value.trim(),
            steps: steps.value.trim(), expected: exp.value.trim(), createdAt: sc ? sc.createdAt || Date.now() : Date.now(), ...(sc && sc.demo ? { demo: true } : {})
          };
          close();
          await saveScenario(sc ? sc.id : uid(), obj);
        }
      }
    ]);
  }

  const lastCode = {};
  function nextCode(sys) {
    const pre = (S.systems[sys] && S.systems[sys].prefix) || `S${sys + 1}`;
    let max = lastCode[sys] || 0;
    for (const sc of S.scenarios.values()) if (sc.sys === sys) { const m = /(\d+)\s*$/.exec(sc.code || ''); if (m) max = Math.max(max, +m[1]); }
    lastCode[sys] = max + 1;
    return `${pre}-${String(max + 1).padStart(3, '0')}`;
  }

  function cycleModal(cy) {
    const d = new Date();
    const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const name = h('input', { type: 'text', id: 'c-name', value: cy ? cy.name : `Regressivo ${meses[d.getMonth()]}/${d.getFullYear()}`, maxlength: '80' });
    const rel = h('input', { type: 'text', id: 'c-rel', value: cy ? cy.release || '' : '', placeholder: 'Ex.: Release 2026.12', maxlength: '80' });
    const date = h('input', { type: 'date', id: 'c-date', value: cy ? cy.date || '' : iso });
    const notes = h('textarea', { id: 'c-notes', placeholder: 'Escopo, ambiente, riscos conhecidos. Aparece no relatório.' }, cy ? cy.notes || '' : '');
    modal(cy ? 'Editar ciclo' : 'Novo ciclo de regressão',
      h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, field('Nome do ciclo', name), h('div', { class: 'grid2' }, field('Release ou versão', rel), field('Data', date)), field('Observações do ciclo', notes)),
      [{ label: 'Cancelar' }, {
        label: cy ? 'Salvar' : 'Criar ciclo', kind: 'primary', stay: true, run: async (close) => {
          if (!name.value.trim()) { name.focus(); return true; }
          const f = { name: name.value.trim(), release: rel.value.trim(), date: date.value, notes: notes.value.trim() };
          close();
          if (cy) await saveCycle(cy.id, { ...stripId(cy), ...f }); else await createCycle(f);
          renderAll();
        }
      }]);
  }
  const stripId = o => { const c = { ...o }; delete c.id; return c; };

  function systemsModal() {
    const rows = S.systems.map((s, i) => ({ n: h('input', { type: 'text', id: 'sy-n' + i, value: s.name, maxlength: '40' }), p: h('input', { type: 'text', id: 'sy-p' + i, value: s.prefix, maxlength: '6' }) }));
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { class: 'muted', style: 'margin:0' }, 'Digite o nome de cada sistema. O prefixo vira o início do código dos cenários novos (ex.: S1-001).'),
      rows.map((r, i) => h('div', { class: 'grid2', style: 'grid-template-columns:1fr 110px' }, field(`Nome do sistema ${i + 1}`, r.n), field('Prefixo', r.p))));
    modal('Sistemas', body, [{ label: 'Cancelar' }, {
      label: 'Salvar', kind: 'primary', stay: true, run: async (close) => {
        if (!need()) return true;
        const systems = rows.map((r, i) => ({ name: r.n.value.trim() || `Sistema ${i + 1}`, prefix: (r.p.value.trim() || `S${i + 1}`).toUpperCase() }));
        close();
        await write('config/main', ref => ref.set({ systems })).catch(fail);
      }
    }]);
  }

  /* ---------- cabeçalho ---------- */
  function buildApp() {
    const root = $('#app');
    root.replaceChildren(
      h('header', { class: 'appbar' }, h('div', { class: 'appbar-in' },
        h('div', { class: 'brand' }, 'Central de regressivos'),
        h('div', { class: 'tabs', role: 'tablist', id: 'tabs' }, [['exec', 'Execução'], ['sc', 'Cenários'], ['rep', 'Relatório']].map(([k, l]) =>
          h('button', { type: 'button', role: 'tab', 'data-tab': k, onclick: () => setTab(k) }, l))),
        h('div', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn sm', id: 'btn-systems', title: 'Digitar o nome dos sistemas', onclick: systemsModal }, 'Nomear sistemas'),
        h('span', { class: 'live', id: 'live' }),
        h('label', { class: 'who' }, 'Seu nome', h('input', {
          type: 'text', id: 'tester', value: S.ui.tester, maxlength: '40', placeholder: 'Quem executa',
          onchange: e => { S.ui.tester = e.target.value.trim(); try { localStorage.setItem('regr.tester', S.ui.tester); } catch (x) { /* ignora */ } }
        })))),
      h('main', { id: 'main' }, h('div', { id: 'banner' }), h('div', { id: 'view' })));
  }
  function setTab(k) { S.ui.tab = k; persist(); renderAll(); window.scrollTo(0, 0); }

  function renderChrome() {
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === S.ui.tab)));
    const live = $('#live');
    const label = { live: 'Ao vivo', connecting: 'Conectando…', slow: 'Sem resposta', off: 'Sem conexão' }[S.conn];
    live.replaceChildren(h('span', { class: 'dot ' + (S.conn === 'live' ? 'on' : S.conn === 'connecting' ? '' : 'warn') }), label);
    const b = $('#banner');
    const msg = S.conn === 'off' ? 'Não foi possível conectar ao servidor. Recarregue a página ou avise o responsável pelo app. Nada será salvo enquanto isso.'
      : S.conn === 'slow' ? 'O servidor demora a responder. O que você vê pode estar desatualizado.' : '';
    b.replaceChildren(msg ? h('div', { class: 'banner', role: 'alert' }, msg) : '');
  }

  let raf = 0;
  function renderAll() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; try { doRender(); } catch (e) { console.error(e); } }); }
  function doRender() {
    renderChrome();
    const view = $('#view');
    if (view.dataset.tab !== S.ui.tab) {
      view.dataset.tab = S.ui.tab;
      view.replaceChildren(S.ui.tab === 'exec' ? shellExec() : S.ui.tab === 'sc' ? shellScen() : shellRep());
    }
    if (S.ui.tab === 'exec') fillExec(); else if (S.ui.tab === 'sc') fillScen(); else fillRep();
    updateDatalists();
  }
  function updateDatalists() {
    let dl = $('#modlist');
    if (!dl) { dl = h('datalist', { id: 'modlist' }); document.body.append(dl); }
    const mods = [...new Set(scList().map(s => s.module).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    if (dl.dataset.k !== mods.join('|')) { dl.dataset.k = mods.join('|'); dl.replaceChildren(...mods.map(m => opt(m, ''))); }
  }

  /* ---------- execução ---------- */
  function shellExec() {
    return h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
      h('div', { class: 'bar-row', id: 'cyclebar' }),
      h('div', { id: 'summary', style: 'display:flex;flex-direction:column;gap:10px' }),
      h('div', { class: 'bar-row', id: 'toolbar' },
        h('input', { type: 'search', id: 'q', class: 'grow', placeholder: 'Buscar por código, módulo ou cenário', value: S.ui.q, 'aria-label': 'Buscar', oninput: e => { S.ui.q = e.target.value; persist(); fillList(); } }),
        h('select', { id: 'modsel', style: 'width:auto;max-width:200px', 'aria-label': 'Módulo', onchange: e => { S.ui.mod = e.target.value; persist(); fillList(); } }),
        h('button', { type: 'button', class: 'btn', id: 'bulk', onclick: bulkMark }, 'Marcar em lote…')),
      h('div', { class: 'muted', style: 'font-size:12px' }, 'Atalhos: clique numa linha (ou use Tab) e tecle P Passou · F Falhou · B Bloqueado · N N/A · ↑ ↓ para navegar · / para buscar.'),
      h('div', {
        id: 'list',
        onkeydown: onListKey,
        onfocusin: e => { if (e.target.classList && e.target.classList.contains('note-input')) S.editing = true; },
        onfocusout: e => { if (e.target.classList && e.target.classList.contains('note-input')) { S.editing = false; if (S.pendingList) { S.pendingList = false; setTimeout(fillList, 0); } } }
      }));
  }

  function fillExec() { fillCycleBar(); fillSummary(); fillList(); }

  function fillCycleBar() {
    const bar = $('#cyclebar'); if (!bar) return;
    const cy = curCycle();
    const list = sortedCycles();
    const sel = h('select', {
      id: 'cyclesel', 'aria-label': 'Ciclo', class: 'grow', style: 'max-width:420px', value: cy ? cy.id : '',
      onchange: e => { S.ui.cycleId = e.target.value; persist(); renderAll(); }
    }, list.map(c => opt(c.id, `${c.name}${c.release ? ' · ' + c.release : ''}${c.closedAt ? ' (encerrado)' : ''}`)));
    bar.replaceChildren(...[
      list.length ? h('label', { class: 'field grow', style: 'flex-direction:row;align-items:center;gap:8px;max-width:520px' }, h('span', {}, 'Ciclo'), sel) : h('span', { class: 'muted grow' }, 'Nenhum ciclo ainda'),
      cy ? h('button', { type: 'button', class: 'btn', onclick: () => cycleModal(cy) }, 'Editar') : null,
      cy ? h('button', { type: 'button', class: 'btn', onclick: () => toggleClose(cy) }, cy.closedAt ? 'Reabrir' : 'Encerrar ciclo') : null,
      cy ? h('button', { type: 'button', class: 'btn danger', onclick: () => delCycle(cy) }, 'Excluir') : null,
      h('button', { type: 'button', class: 'btn primary', onclick: () => cycleModal(null) }, 'Novo ciclo'),
      cy ? h('button', { type: 'button', class: 'btn', onclick: () => retestModal(cy) }, 'Criar reteste') : null,
      cy ? h('button', { type: 'button', class: 'btn', onclick: () => setTab('rep') }, 'Ver relatório') : null].filter(Boolean));
  }
  function retestModal(cy) {
    const rows = R.cycleRows(ctx(), cy);
    const nFail = rows.filter(x => x.st === 'fail').length, nBlk = rows.filter(x => x.st === 'blocked').length, nPen = rows.filter(x => x.st === 'pending').length;
    if (!nFail && !nBlk && !nPen) { toast('Este ciclo não tem falhas, bloqueios nem pendentes para retestar.'); return; }
    const cb = (id, label, n, on) => h('label', { class: 'bar-row', style: 'gap:8px' }, h('input', { type: 'checkbox', id, checked: on && n > 0, disabled: !n }), `${label} (${n})`);
    const cFail = cb('rt-fail', 'Falharam', nFail, true), cBlk = cb('rt-blk', 'Bloqueados', nBlk, true), cPen = cb('rt-pen', 'Pendentes', nPen, false);
    const name = h('input', { type: 'text', id: 'rt-name', value: `${cy.name} - reteste`, maxlength: '80' });
    modal('Criar ciclo de reteste', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { class: 'muted', style: 'margin:0' }, 'Cria um novo ciclo só com os cenários que você escolher, todos como pendentes. Os resultados do ciclo atual não mudam.'),
      field('Nome do ciclo', name), cFail, cBlk, cPen),
    [{ label: 'Cancelar' }, {
      label: 'Criar reteste', kind: 'primary', stay: true, run: async close => {
        const want = new Set([cFail.querySelector('input').checked && 'fail', cBlk.querySelector('input').checked && 'blocked', cPen.querySelector('input').checked && 'pending'].filter(Boolean));
        const scope = rows.filter(x => want.has(x.st)).map(x => x.sc.id);
        if (!scope.length) { toast('Marque ao menos um grupo de cenários.', 'err'); return true; }
        if (!name.value.trim()) { name.focus(); return true; }
        close();
        await createCycle({ name: name.value.trim(), release: cy.release || '', date: new Date().toISOString().slice(0, 10), notes: `Reteste do ciclo "${cy.name}".`, scope, from: cy.id });
        toast(`Ciclo de reteste criado com ${scope.length} cenários.`);
        renderAll();
      }
    }]);
  }
  async function toggleClose(cy) {
    const o = stripId(cy);
    if (cy.closedAt) delete o.closedAt; else o.closedAt = Date.now();
    await saveCycle(cy.id, o);
    toast(cy.closedAt ? 'Ciclo reaberto.' : 'Ciclo encerrado. Cenários criados depois não entram nele.');
  }
  async function delCycle(cy) {
    if (await confirmBox('Excluir ciclo', `Excluir "${cy.name}" e todos os resultados dele? Os cenários continuam cadastrados.`, 'Excluir', true)) { await deleteCycle(cy.id); renderAll(); }
  }

  function stackBar(t) {
    return h('div', { class: 'stack', role: 'img', 'aria-label': 'Distribuição dos resultados' },
      t.total ? R.KEYS.map(k => t[k] ? h('i', { class: 'k-' + k, style: `width:${t[k] / t.total * 100}%` }) : null) : null);
  }

  function fillSummary() {
    const box = $('#summary'); if (!box) return;
    const cy = curCycle();
    if (!cy) { box.replaceChildren(); return; }
    const rows = R.cycleRows(ctx(), cy);
    const t = R.tally(rows);
    const v = R.verdict(t, rows);
    const legend = h('div', { class: 'legend' }, R.KEYS.map(k => h('button', {
      type: 'button', class: 's-' + k + ' chip', 'aria-pressed': String(S.ui.status === k),
      onclick: () => { S.ui.status = S.ui.status === k ? 'all' : k; persist(); fillSummary(); fillList(); }
    }, h('b', {}, t[k]), h('span', {}, SL[k]))));
    const cards = [{ i: 'all', name: 'Todos os sistemas', t }].concat(S.systems.map((s, i) => ({ i, name: s.name, t: R.tally(rows.filter(x => x.sc.sys === i)) })));
    const sc = h('div', { class: 'syscards' }, cards.map(c => h('button', {
      type: 'button', class: 'syscard', 'aria-pressed': String(String(S.ui.sys) === String(c.i)),
      onclick: () => { S.ui.sys = String(S.ui.sys) === String(c.i) ? 'all' : c.i; persist(); fillSummary(); fillList(); }
    }, h('span', { class: 'nm' }, c.name), h('span', { class: 'big' }, R.pct(c.t.rate)),
      h('span', { class: 'tot' }, h('b', {}, c.t.total), ` ${c.t.total === 1 ? 'cenário' : 'cenários'} no total`),
      stackBar(c.t), h('span', { class: 'sub' }, `${c.t.pass} de ${c.t.total - c.t.na} passaram · ${c.t.fail} falhas · ${c.t.pending} pend.`))));
    box.replaceChildren(
      h('div', { class: 'bar-row' }, h('b', {}, `Progresso ${R.pct(t.progress)}`), h('span', { class: 'muted' }, `Parecer parcial: ${v.label}`)),
      stackBar(t), legend, sc);
  }

  function filteredRows() {
    const cy = curCycle(); if (!cy) return [];
    const q = norm(S.ui.q);
    return R.cycleRows(ctx(), cy).filter(x => {
      if (S.ui.sys !== 'all' && x.sc.sys !== +S.ui.sys) return false;
      if (S.ui.status !== 'all' && x.st !== S.ui.status) return false;
      if (S.ui.mod !== 'all' && (x.sc.module || '') !== S.ui.mod) return false;
      if (q && !norm(`${x.sc.code} ${x.sc.module} ${x.sc.title}`).includes(q)) return false;
      return true;
    });
  }

  function fillList() {
    const box = $('#list'); if (!box) return;
    if (S.editing) { S.pendingList = true; return; }
    const cy = curCycle();
    // opções de módulo
    const ms = $('#modsel');
    if (ms) {
      const mods = [...new Set(scList().filter(s => S.ui.sys === 'all' || s.sys === +S.ui.sys).map(s => s.module).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      if (S.ui.mod !== 'all' && !mods.includes(S.ui.mod)) S.ui.mod = 'all';
      ms.replaceChildren(opt('all', 'Todos os módulos'), ...mods.map(m => opt(m, m)));
      ms.value = S.ui.mod;
    }
    const tb = $('#toolbar'); if (tb) tb.style.display = cy ? '' : 'none';
    if (!cy) {
      box.replaceChildren(scList().length ? emptyBox('Crie o primeiro ciclo de regressão', 'Um ciclo é uma rodada de testes. Os cenários cadastrados entram nele como pendentes e você marca o resultado de cada um.', [['Novo ciclo', () => cycleModal(null), true]])
        : emptyBox('Comece cadastrando os cenários', 'Cole os cenários que hoje estão no Excel ou adicione um a um. Depois crie um ciclo e registre os resultados.', [['Importar do Excel', () => importModal(), true], ['Adicionar cenário', () => setTab('sc')], ['Carregar exemplo', loadDemo]]));
      return;
    }
    const rows = filteredRows();
    const bulk = $('#bulk');
    if (bulk) { bulk.disabled = !rows.length; bulk.textContent = rows.length ? `Marcar ${rows.length} em lote…` : 'Marcar em lote…'; }
    if (!scList().length) { box.replaceChildren(emptyBox('Nenhum cenário cadastrado', 'Importe do Excel ou adicione cenários na aba Cenários.', [['Importar do Excel', () => importModal(), true], ['Adicionar cenário', () => setTab('sc')]])); return; }
    if (!rows.length) { box.replaceChildren(h('div', { class: 'card muted', style: 'text-align:center' }, 'Nenhum cenário com esses filtros.')); return; }
    const out = [];
    let lastSys = -1, lastMod = null;
    let wrap = null;
    rows.forEach(x => {
      if (x.sc.sys !== lastSys) {
        lastSys = x.sc.sys; lastMod = null;
        out.push(h('div', { class: 'group' }, `${sysName(x.sc.sys)} · ${rows.filter(y => y.sc.sys === lastSys).length} cenários`));
        wrap = h('div', { class: 'rows' }); out.push(wrap);
      }
      const m = R.modOf(x.sc);
      if (m !== lastMod) { lastMod = m; wrap.append(h('div', { class: 'modhead' }, `Módulo: ${m}`, h('span', {}, ` · ${rows.filter(y => y.sc.sys === lastSys && R.modOf(y.sc) === m).length}`))); }
      wrap.append(execRow(x, cy));
    });
    // mantém o foco na linha atual (ou na próxima, após marcar) quando a lista é redesenhada
    const ae = document.activeElement;
    const keep = S.focusId || (ae && box.contains(ae) && ae.closest && ae.closest('.row') ? ae.closest('.row').dataset.id : null);
    S.focusId = null;
    box.replaceChildren(...out);
    if (keep) { const el = box.querySelector(`.row[data-id="${CSS.escape(keep)}"]`); if (el) el.focus({ preventScroll: !S.scrollFocus }); }
    S.scrollFocus = false;
  }

  // atalhos: ↑/↓ navegam; P, F, B, N marcam Passou, Falhou, Bloqueado, N/A e avançam; / busca
  function onListKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const row = e.target.closest && e.target.closest('.row');
    if (!row || e.target !== row) return; // não interfere em campos de texto e botões
    const rows = [...$('#list').querySelectorAll('.row')];
    const i = rows.indexOf(row);
    const go = j => { const t = rows[Math.max(0, Math.min(rows.length - 1, j))]; if (t) { t.focus(); } };
    const k = e.key.toLowerCase();
    if (e.key === 'ArrowDown' || k === 'j') { e.preventDefault(); go(i + 1); return; }
    if (e.key === 'ArrowUp' || k === 'k') { e.preventDefault(); go(i - 1); return; }
    const map = { p: 'pass', f: 'fail', b: 'blocked', n: 'na' };
    if (!map[k]) return;
    const cy = curCycle(); if (!cy) return;
    const sc = S.scenarios.get(row.dataset.id); if (!sc) return;
    e.preventDefault();
    const cur = (R.cycleRows(ctx(), cy).find(x => x.sc.id === sc.id) || {}).st;
    const next = cur === map[k] ? 'pending' : map[k];
    // Falhou: vai direto para a observação, que é obrigatória na prática
    if (next === 'fail') { S.focusId = null; setResult(sc, cy, { status: next }); setTimeout(() => { const n = document.getElementById('n-' + sc.id); if (n) n.focus(); }, 60); return; }
    const nx = rows[i + 1]; S.focusId = nx ? nx.dataset.id : sc.id; S.scrollFocus = true;
    setResult(sc, cy, { status: next });
  }

  function emptyBox(title, text, btns) {
    return h('div', { class: 'card empty' }, h('h2', {}, title), h('p', {}, text),
      h('div', { class: 'bar-row', style: 'justify-content:center' }, btns.map(([l, fn, primary]) => h('button', { type: 'button', class: 'btn' + (primary ? ' primary' : ''), onclick: fn }, l))));
  }

  function execRow(x, cy) {
    const { sc, r, st } = x;
    const seg = h('div', { class: 'seg res', role: 'group', 'aria-label': 'Resultado de ' + sc.code }, ACT.map(k => h('button', {
      type: 'button', class: 's-' + k, 'aria-pressed': String(st === k), title: SL[k],
      onclick: () => setResult(sc, cy, { status: st === k ? 'pending' : k })
    }, `${GL[k]} ${k === 'blocked' ? 'Bloq.' : SL[k]}`)));
    const open = S.open.has(sc.id);
    const detail = open && (sc.steps || sc.expected) ? h('div', { class: 'detail' },
      sc.steps ? [h('b', {}, 'Passos'), sc.steps] : null, sc.expected ? [h('b', {}, 'Resultado esperado'), sc.expected] : null) : null;
    const note = h('input', {
      type: 'text', id: 'n-' + sc.id, class: 'note-input' + (st === 'fail' && !(r && r.note) ? ' need' : ''), maxlength: '500', value: (r && r.note) || '',
      placeholder: st === 'fail' ? 'Descreva a falha ou cole o link do bug' : 'Observação', 'aria-label': 'Observação de ' + sc.code,
      onchange: e => setResult(sc, cy, { note: e.target.value.trim() })
    });
    return h('div', { class: 'row st-' + st, tabindex: '0', 'data-id': sc.id, 'aria-label': `${sc.code} ${sc.title}. P passou, F falhou, B bloqueado, N não se aplica.` },
      h('div', { class: 'code' }, sc.code),
      h('div', {},
        h('button', { type: 'button', class: 'ttl', 'aria-expanded': String(open), onclick: () => { if (S.open.has(sc.id)) S.open.delete(sc.id); else S.open.add(sc.id); fillList(); } }, sc.title),
        h('div', { class: 'meta' }, h('span', { class: 'modtag' }, R.modOf(sc)), h('span', { class: 'prio ' + (sc.prio === 'Alta' ? 'alta' : '') }, sc.prio || 'Média')),
        detail),
      h('div', { class: 'res' }, seg, r && r.at ? h('div', { class: 'stamp' }, `${r.by ? r.by + ' · ' : ''}${R.fmtDT(r.at)}`) : null),
      h('div', { class: 'obs' }, note));
  }

  // marca vários cenários de uma vez (os que aparecem com os filtros atuais): Passou, Falhou, Bloqueado ou N/A
  function bulkMark() {
    const cy = curCycle(); if (!cy) return;
    const rows = filteredRows();
    if (!rows.length) { toast('Nenhum cenário nos filtros atuais.'); return; }
    const nPen = rows.filter(x => x.st === 'pending').length;
    const opts = [['pass', 'Passou'], ['fail', 'Falhou'], ['blocked', 'Bloqueado'], ['na', 'N/A'], ['pending', 'Desmarcar (voltar a Pendente)']];
    let status = 'pass';
    const radios = opts.map(([k, l]) => h('label', { class: 'bar-row s-' + k, style: 'gap:6px' },
      h('input', { type: 'radio', name: 'bulk-st', value: k, checked: k === 'pass', onchange: () => { status = k; refresh(); } }), l));
    const clearing = () => status === 'pending';
    const onlyPen = h('input', { type: 'checkbox', id: 'bulk-pen', checked: true, onchange: () => refresh() });
    const note = h('input', { type: 'text', id: 'bulk-note', maxlength: '500', placeholder: 'Opcional. Ex.: link do bug ou motivo do bloqueio' });
    const info = h('p', { class: 'muted', style: 'margin:0' });
    const targets = () => rows.filter(x => clearing() ? x.st !== 'pending' : (!onlyPen.checked || x.st === 'pending'));
    function refresh() {
      const n = targets().length, label = (opts.find(o => o[0] === status) || [])[1];
      onlyPen.disabled = clearing(); note.disabled = clearing();
      info.textContent = clearing() ? (n ? `${n} cenários com resultado voltarão a Pendente. As observações são mantidas.` : 'Nenhum cenário com resultado para desmarcar.')
        : n ? `${n} cenários serão marcados como ${label}. Você pode desfazer um a um.` : 'Nenhum cenário para marcar com essa opção.';
      const go = $('#bulk-go'); if (go) { go.disabled = !n; go.textContent = n ? (clearing() ? `Desmarcar ${n}` : `Marcar ${n} como ${label}`) : (clearing() ? 'Desmarcar' : 'Marcar'); }
    }
    modal('Marcar em lote', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { class: 'muted', style: 'margin:0' }, `Vale para os ${rows.length} cenários que aparecem com os filtros atuais (${nPen} pendentes).`),
      h('div', { class: 'bar-row', style: 'gap:14px;flex-wrap:wrap' }, radios),
      h('label', { class: 'bar-row', style: 'gap:8px' }, onlyPen, 'Só os pendentes (mantém os que já têm resultado)'),
      field('Observação para todos (opcional)', note), info),
    [{ label: 'Cancelar' }, {
      id: 'bulk-go', label: 'Marcar', kind: 'primary', stay: true, run: async (close, btn) => {
        const list = targets(); if (!list.length) return true;
        btn.disabled = true;
        const nt = clearing() ? '' : note.value.trim(), by = {};
        list.forEach(x => { (by[x.sc.sys] = by[x.sc.sys] || {})[x.sc.id] = { status, ...(nt ? { note: nt } : {}), ...stamp() }; });
        close();
        for (const [sys, items] of Object.entries(by)) await writeResults(cy.id, +sys, items);
        toast(clearing() ? `${list.length} cenários voltaram a Pendente.` : `${list.length} cenários marcados como ${(opts.find(o => o[0] === status) || [])[1]}.`);
      }
    }]);
    refresh();
  }

  /* ---------- cenários ---------- */
  function shellScen() {
    const sysSel = h('select', { id: 'q-sys', 'aria-label': 'Sistema' }, S.systems.map((s, i) => opt(i, s.name)));
    sysSel.value = String(S.ui.scsys !== 'all' ? S.ui.scsys : 0);
    const mod = h('input', { type: 'text', id: 'q-mod', list: 'modlist', placeholder: 'Módulo', 'aria-label': 'Módulo' });
    const title = h('input', { type: 'text', id: 'q-title', placeholder: 'Descreva o cenário e tecle Enter', maxlength: '300', 'aria-label': 'Cenário' });
    const prio = h('select', { id: 'q-prio', 'aria-label': 'Prioridade' }, PRIOS.map(p => opt(p, p))); prio.value = 'Média';
    const add = async () => {
      if (!title.value.trim()) { title.focus(); return; }
      if (!mod.value.trim()) { mod.focus(); toast('Informe o módulo do cenário.', 'err'); return; }
      const sys = +sysSel.value;
      const obj = { sys, code: nextCode(sys), module: mod.value.trim(), prio: prio.value, title: title.value.trim(), steps: '', expected: '', createdAt: Date.now() };
      title.value = ''; title.focus();
      await saveScenario(uid(), obj);
    };
    title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    return h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
      h('div', { class: 'card' }, h('div', { class: 'quick' },
        field('Sistema', sysSel), field('Módulo *', mod), field('Novo cenário', title, 'wide2'), field('Prioridade', prio),
        h('button', { type: 'button', class: 'btn primary', onclick: add }, 'Adicionar'))),
      h('div', { class: 'bar-row' },
        h('input', { type: 'search', id: 'scq', class: 'grow', placeholder: 'Buscar cenários', value: S.ui.scq, 'aria-label': 'Buscar cenários', oninput: e => { S.ui.scq = e.target.value; persist(); fillScenList(); } }),
        h('select', { id: 'scsys', style: 'width:auto', 'aria-label': 'Filtrar sistema', onchange: e => { S.ui.scsys = e.target.value === 'all' ? 'all' : +e.target.value; persist(); fillScenList(); } }),
        h('button', { type: 'button', class: 'btn', onclick: systemsModal }, 'Sistemas'),
        h('button', { type: 'button', class: 'btn', onclick: () => importModal() }, 'Importar do Excel'),
        h('button', { type: 'button', class: 'btn danger', id: 'sc-delall', onclick: deleteAllScenarios }, 'Excluir todos…'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => scenarioModal(null) }, 'Novo com detalhes')),
      h('div', { id: 'sclist' }));
  }
  function fillScen() {
    const sel = $('#scsys');
    if (sel) { sel.replaceChildren(opt('all', 'Todos os sistemas'), ...S.systems.map((s, i) => opt(i, s.name))); sel.value = String(S.ui.scsys); }
    const q = $('#q-sys');
    if (q && q.options.length === 3) S.systems.forEach((s, i) => { q.options[i].textContent = s.name; });
    fillScenList();
  }
  const shownScenarios = () => {
    const q = norm(S.ui.scq);
    return scList().filter(s => (S.ui.scsys === 'all' || s.sys === +S.ui.scsys) && (!q || norm(`${s.code} ${s.module} ${s.title}`).includes(q))).sort(R.cmpSc);
  };
  // exclui os cenários que aparecem com o filtro atual (sem filtro = todos); exige digitar EXCLUIR
  function deleteAllScenarios() {
    if (!need()) return;
    const list = shownScenarios();
    if (!list.length) { toast('Não há cenários para excluir.'); return; }
    const filtered = list.length !== scList().length;
    const word = h('input', { type: 'text', id: 'del-word', placeholder: 'EXCLUIR', autocomplete: 'off' });
    const go = () => word.value.trim().toUpperCase() === 'EXCLUIR';
    modal('Excluir cenários', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { style: 'margin:0' }, filtered ? `Excluir os ${list.length} cenários que aparecem com o filtro atual (de ${scList().length} cadastrados)?` : `Excluir TODOS os ${list.length} cenários cadastrados?`),
      h('p', { class: 'muted', style: 'margin:0' }, 'Os resultados já registrados nos ciclos deixam de aparecer no app e nos relatórios. Os ciclos continuam. Não dá para desfazer.'),
      field('Para confirmar, digite EXCLUIR', word)),
    [{ label: 'Cancelar' }, {
      id: 'del-go', label: `Excluir ${list.length}`, kind: 'danger', stay: true, run: async (close, btn) => {
        if (!go()) { word.focus(); toast('Digite EXCLUIR para confirmar.', 'err'); return true; }
        btn.disabled = true;
        let i = 0, done = 0;
        const worker = async () => { while (i < list.length) { const sc = list[i++]; await deleteScenario(sc.id); done++; btn.textContent = `Excluindo ${done}/${list.length}…`; } };
        await Promise.all([worker(), worker(), worker(), worker()]);
        close();
        toast(`${list.length} cenários excluídos.`);
        renderAll();
      }
    }]);
  }
  function fillScenList() {
    const box = $('#sclist'); if (!box) return;
    const list = shownScenarios();
    if (!list.length) {
      box.replaceChildren(scList().length ? h('div', { class: 'card muted', style: 'text-align:center' }, 'Nenhum cenário encontrado.')
        : emptyBox('Nenhum cenário ainda', 'Use o campo acima para adicionar o primeiro, ou importe a planilha que você já tem.', [['Importar do Excel', () => importModal(), true], ['Carregar exemplo', loadDemo]]));
      return;
    }
    const demo = list.some(s => s.demo) || [...S.cycles.values()].some(c => c.demo);
    const out = [];
    let wrap = null, last = -1, lastMod = null;
    list.forEach(sc => {
      if (sc.sys !== last) { last = sc.sys; lastMod = null; out.push(h('div', { class: 'group' }, `${sysName(sc.sys)} · ${list.filter(y => y.sys === last).length} cenários`)); wrap = h('div', { class: 'rows' }); out.push(wrap); }
      const m = R.modOf(sc);
      if (m !== lastMod) { lastMod = m; wrap.append(h('div', { class: 'modhead' }, `Módulo: ${m}`, h('span', {}, ` · ${list.filter(y => y.sys === last && R.modOf(y) === m).length}`))); }
      wrap.append(h('div', { class: 'srow' },
        h('div', { class: 'code' }, sc.code),
        h('div', {}, h('div', {}, sc.title), h('div', { class: 'muted', style: 'font-size:12px' }, R.modOf(sc))),
        h('div', { class: 'sys muted' }, sysName(sc.sys)),
        h('div', { class: 'pr' }, h('span', { class: 'prio ' + (sc.prio === 'Alta' ? 'alta' : '') }, sc.prio || 'Média')),
        h('div', { class: 'acts' },
          h('button', { type: 'button', class: 'btn sm', onclick: () => scenarioModal(sc) }, 'Editar'),
          h('button', { type: 'button', class: 'btn sm danger', onclick: async () => { if (await confirmBox('Excluir cenário', `Excluir "${sc.code} ${sc.title}"?`, 'Excluir', true)) deleteScenario(sc.id); } }, 'Excluir'))));
    });
    if (demo) out.push(h('div', { class: 'bar-row', style: 'margin-top:10px' }, h('span', { class: 'muted grow' }, 'Há dados de exemplo cadastrados.'), h('button', { type: 'button', class: 'btn', onclick: removeDemo }, 'Remover exemplos')));
    box.replaceChildren(...out);
  }

  /* ---------- exemplo ---------- */
  async function loadDemo() {
    if (!need()) return;
    const ex = [
      [0, 'Acesso', 'Alta', 'Login com credenciais válidas'], [0, 'Acesso', 'Alta', 'Login com senha incorreta exibe mensagem de erro'], [0, 'Acesso', 'Média', 'Recuperação de senha por e-mail'],
      [1, 'Reservas', 'Alta', 'Criar nova reserva'], [1, 'Reservas', 'Média', 'Cancelar reserva dentro do prazo'], [1, 'Reservas', 'Média', 'Alterar data de retirada'],
      [2, 'Faturamento', 'Alta', 'Emitir fatura mensal'], [2, 'Faturamento', 'Baixa', 'Reemitir segunda via de boleto'], [2, 'Relatórios', 'Baixa', 'Exportar relatório de faturamento']
    ];
    const ids = [];
    for (const [sys, module, prio, title] of ex) {
      const id = uid(); ids.push(id);
      const code = nextCode(sys);
      await saveScenario(id, { sys, code, module, prio, title, steps: '', expected: '', createdAt: Date.now() - 1000, demo: true });
    }
    const cid = await createCycle({ name: 'Exemplo - Regressivo', release: 'Release de exemplo', date: new Date().toISOString().slice(0, 10), notes: 'Ciclo de exemplo para conhecer o app. Pode remover em Cenários.', demo: true });
    const by = { 0: {}, 1: {}, 2: {} };
    ex.forEach(([sys], i) => {
      const st = i === 4 ? 'fail' : i === 7 ? 'blocked' : i === 8 ? 'pending' : 'pass';
      if (st !== 'pending') by[sys][ids[i]] = { status: st, note: st === 'fail' ? 'Cancelamento não libera o valor pré-autorizado (BUG-1234)' : st === 'blocked' ? 'Ambiente de boletos indisponível' : '', by: 'Exemplo', at: Date.now() };
    });
    for (const sys of [0, 1, 2]) await writeResults(cid, sys, by[sys]);
    toast('Exemplo carregado.');
  }
  async function removeDemo() {
    if (!(await confirmBox('Remover exemplos', 'Remover os cenários e ciclos de exemplo?', 'Remover', true))) return;
    for (const sc of scList().filter(s => s.demo)) await deleteScenario(sc.id);
    for (const c of [...S.cycles.values()].filter(c => c.demo)) await deleteCycle(c.id);
    toast('Exemplos removidos.');
    renderAll();
  }

  /* ---------- relatório ---------- */
  function shellRep() {
    return h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
      h('div', { class: 'card bar-row', id: 'repbar' }),
      h('div', { class: 'paper', id: 'paper' }));
  }
  function fillRep() {
    const bar = $('#repbar'), paper = $('#paper'); if (!bar) return;
    const cy = curCycle();
    if (!cy) { bar.replaceChildren(); paper.replaceChildren(emptyBox('Sem ciclo para reportar', 'Crie um ciclo e registre os resultados para gerar o relatório.', [['Ir para Execução', () => setTab('exec'), true]])); return; }
    const sel = h('select', { id: 'repcy', 'aria-label': 'Ciclo', onchange: e => { S.ui.cycleId = e.target.value; persist(); renderAll(); }, value: cy.id }, sortedCycles().map(c => opt(c.id, `${c.name}${c.release ? ' · ' + c.release : ''}`)));
    const full = h('label', { class: 'bar-row', style: 'gap:6px;font-size:13px' }, h('input', { type: 'checkbox', id: 'repfull', checked: S.ui.full, onchange: e => { S.ui.full = e.target.checked; persist(); fillRep(); } }), 'Incluir anexo com todos os cenários');
    const hasX = !!window.XLSX;
    bar.replaceChildren(...[
      h('label', { class: 'field grow', style: 'flex-direction:row;align-items:center;gap:8px;max-width:420px' }, h('span', {}, 'Ciclo'), sel), full, h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn', onclick: copySummary }, 'Copiar resumo'),
      hasX ? h('button', { type: 'button', class: 'btn', onclick: () => dlXlsx(cy) }, 'Baixar Excel') : null,
      h('button', { type: 'button', class: 'btn primary', onclick: () => dlHtml(cy) }, 'Baixar relatório')].filter(Boolean));
    paper.innerHTML = R.reportBody(ctx(), cy, { full: S.ui.full });
  }
  const safeName = s => String(s).replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  async function saveFile(filename, data) {
    if (!S.dl) { toast('Download indisponível neste navegador. Use "Copiar resumo".', 'err'); return; }
    try { await S.dl.save({ filename, data }); toast('Arquivo pronto: ' + filename); } catch (e) { if (!e || e.code !== 'declined') toast('Não foi possível baixar o arquivo.', 'err'); }
  }
  const dlHtml = cy => saveFile(`Relatorio regressivo ${safeName(cy.name)} ${new Date().toISOString().slice(0, 10)}.html`, R.reportDocument(ctx(), cy, { full: S.ui.full }));
  function dlXlsx(cy) {
    const wb = R.xlsxBook(ctx(), cy); if (!wb) { toast('Biblioteca de Excel indisponível.', 'err'); return; }
    const data = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    return saveFile(`Relatorio regressivo ${safeName(cy.name)} ${new Date().toISOString().slice(0, 10)}.xlsx`, data);
  }
  async function copySummary() {
    const cy = curCycle(); if (!cy) return;
    const text = R.textSummary(ctx(), cy);
    try { await navigator.clipboard.writeText(text); toast('Resumo copiado. Cole no e-mail ou no chat.'); } catch (e) {
      const ta = h('textarea', { rows: '12', readonly: true, style: 'font-family:var(--font-mono);font-size:12px' }, text);
      modal('Copie o resumo', ta, [{ label: 'Fechar', kind: 'primary' }]); ta.select();
    }
  }

  /* ---------- importação do Excel ---------- */
  function parseDelimited(text, d) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"' && cur === '') q = true;
      else if (c === d) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    row.push(cur); if (row.some(x => x !== '') || row.length > 1) rows.push(row);
    return rows;
  }
  function detectDelim(text) {
    const first = text.split('\n')[0] || '';
    if (first.includes('\t')) return '\t';
    return (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  }
  async function readText(f) {
    const buf = await f.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
  }
  function headerKey(c) {
    const n = norm(c).replace(/[^a-z0-9/# ]/g, '').trim();
    if (!n) return null;
    if (/esperad/.test(n)) return 'expected';
    if (/^(sistema|system|aplicacao|app|produto)$/.test(n)) return 'system';
    if (n === 'id' || n === '#' || n === 'numero' || n === 'n' || n.startsWith('cod') || /^id /.test(n) || n === 'ct') return 'code';
    if (/^(modul|funcionalidade|area|fluxo|tela|feature)/.test(n)) return 'module';
    if (/^(passo|step|procedimento)/.test(n)) return 'steps';
    if (/^(prior|criticidade|severidade)/.test(n)) return 'prio';
    if (/^(resultado|status|situacao|execucao)/.test(n)) return 'status';
    if (/^(respons|testador|executado|analista|tester)/.test(n)) return 'by';
    if (/^(obs|bug|evidenc|coment|defeito|jira|link)/.test(n)) return 'note';
    if (/^(cenario|titulo|caso|descricao|teste|nome|objetivo|scenario)/.test(n)) return 'title';
    return null;
  }
  function parseStatus(v) {
    const n = norm(v);
    if (!n) return 'pending';
    if (/^(nao (conforme|passou|ok)|fail|falh|reprov|erro|nok|✕|x$)/.test(n)) return 'fail';
    if (/^(ok|pass|passou|aprov|sucesso|conforme|✓|sim)/.test(n)) return 'pass';
    if (/^(bloq|blocked|impedid)/.test(n)) return 'blocked';
    if (/^(n\/a|na|n a|nao se aplica|nao aplicavel)$/.test(n)) return 'na';
    return 'pending';
  }
  function parsePrio(v) {
    const n = norm(v);
    if (/alt|crit|p0|p1|^1$/.test(n)) return 'Alta';
    if (/baix|p3|^3$/.test(n)) return 'Baixa';
    return 'Média';
  }
  function matchSystem(raw) {
    const n = norm(raw); if (!n) return -1;
    for (let i = 0; i < 3; i++) if (norm(S.systems[i].name) === n || norm(S.systems[i].prefix) === n || n === String(i + 1)) return i;
    for (let i = 0; i < 3; i++) { const sn = norm(S.systems[i].name); if (sn && (n.includes(sn) || sn.includes(n))) return i; }
    return -1;
  }
  function makeBlock(name, grid) {
    const b = { name, rows: [], cols: {}, error: '', hasSys: false, hasStatus: false };
    let hi = -1;
    for (let i = 0; i < Math.min(grid.length, 40); i++) {
      const keys = grid[i].map(headerKey);
      const filled = grid[i].filter(c => String(c == null ? '' : c).trim()).length;
      // cabeçalho de verdade: "Cenário" mais outra coluna reconhecida (ou planilha de uma coluna só)
      if (keys.includes('title') && (keys.filter(Boolean).length >= 2 || filled === 1)) { hi = i; keys.forEach((k, j) => { if (k && !(k in b.cols)) b.cols[k] = j; }); break; }
    }
    if (hi < 0) { b.error = 'Não encontrei a coluna "Cenário" (ou Título, Caso de teste) na linha de cabeçalho.'; return b; }
    const get = (r, k) => (k in b.cols ? String(r[b.cols[k]] == null ? '' : r[b.cols[k]]).trim() : '');
    // coluna de ID sem título (primeira coluna, com números): vira o código
    if (!('code' in b.cols) && !String(grid[hi][0] == null ? '' : grid[hi][0]).trim()) {
      const vals = grid.slice(hi + 1).map(r => String(r[0] == null ? '' : r[0]).trim()).filter(Boolean);
      if (vals.length && vals.filter(v => /^[A-Za-z]{0,6}[-_ ]?\d{1,8}$/.test(v)).length / vals.length >= 0.8) b.cols.code = 0;
    }
    let lastMod = '';
    for (let i = hi + 1; i < grid.length; i++) {
      const r = grid[i]; const title = get(r, 'title'); if (!title) continue;
      // células mescladas: a linha sem módulo herda o da linha de cima
      const mod = get(r, 'module') || lastMod; lastMod = mod;
      b.rows.push({ title, code: get(r, 'code'), module: mod, steps: get(r, 'steps'), expected: get(r, 'expected'), prio: get(r, 'prio') ? parsePrio(get(r, 'prio')) : '', sysRaw: get(r, 'system'), statusRaw: get(r, 'status'), status: parseStatus(get(r, 'status')), note: get(r, 'note'), by: get(r, 'by') });
    }
    // "Sistema" só vale se os valores forem os sistemas do app (em planilhas de QA costuma ser o sistema integrado: Email, TopDesk…)
    b.hasSys = 'system' in b.cols && b.rows.some(x => matchSystem(x.sysRaw) >= 0); b.hasStatus = 'status' in b.cols;
    b.sysSel = b.hasSys ? 'col' : (() => { const m = matchSystem(name); return m >= 0 ? m : (S.ui.scsys !== 'all' ? +S.ui.scsys : 0); })();
    return b;
  }

  const PW_STATUS = { passed: ['pass', ''], failed: ['fail', 'Falhou na execução automatizada (Playwright)'], flaky: ['pass', 'Flaky no Playwright (passou após retentativa)'], skipped: ['na', 'Ignorado (skipped) no Playwright'] };
  function applyPdfStatus(b, st, filterKey) {
    const [status, note] = filterKey && PW_STATUS[filterKey] ? PW_STATUS[filterKey] : [st, st === 'fail' ? 'Falhou na execução automatizada (Playwright)' : ''];
    b.resultSel = filterKey ? status : st; b.hasStatus = !!status;
    b.rows.forEach(r => { r.status = status || 'pending'; r.note = status ? note : ''; });
  }
  function makePdfBlock(name, text) {
    const b = { name, rows: [], cols: {}, error: '', hasSys: false, hasStatus: false, pdf: true, createNew: true, newSys: S.ui.scsys !== 'all' ? +S.ui.scsys : 0, sysSel: 'col' };
    const rep = window.PdfImp.parseReport(text);
    if (!rep.tests.length) { b.error = text.trim().length < 20 ? 'Este PDF não tem texto (é uma imagem). Gere o PDF a partir do relatório HTML do Playwright: Imprimir, Salvar como PDF.' : 'Não encontrei testes do Playwright neste PDF (esperava nomes como 001_NOME_DO_TESTE).'; return b; }
    const scs = scList();
    b.summary = rep.summary; b.filter = rep.filter; b.nApprox = 0;
    rep.tests.forEach(t => {
      const l = window.PdfImp.link(t, scs);
      if (l && l.approx) b.nApprox++;
      b.rows.push(l
        ? { title: l.sc.title, code: l.sc.code, module: '', steps: '', expected: '', prio: '', sysIdx: l.sc.sys, statusRaw: '', status: 'pending', note: '', by: 'Playwright', linked: true }
        : { title: t.title, code: '', module: t.module, steps: '', expected: '', prio: '', statusRaw: '', status: 'pending', note: '', by: 'Playwright', linked: false });
    });
    const auto = rep.filter || (rep.summary && !rep.summary.failed && !rep.summary.skipped && !rep.summary.flaky ? 'passed' : '');
    if (auto) applyPdfStatus(b, '', auto);
    return b;
  }

  function importModal() {
    let blocks = [];
    const ta = h('textarea', { id: 'imp-paste', rows: '6', placeholder: 'Cole aqui as células copiadas do Excel, com a linha de cabeçalho (Cenário, Código, Módulo, Resultado…)' });
    const file = h('input', { type: 'file', id: 'imp-file', accept: '.xlsx,.xls,.csv,.txt,.pdf' });
    const cySel = h('select', { id: 'imp-cy', 'aria-label': 'Ciclo dos resultados' });
    const out = h('div', { class: 'imp-out' });
    let ignored = [];
    const info = h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'Aceita planilha .xlsx ou .csv (uma aba por sistema funciona), colagem direta do Excel e relatório do Playwright em PDF (imprima o relatório HTML filtrando por Passed ou Failed). Reconheço as colunas Sistema, Código, Módulo, Cenário, Passos, Resultado esperado, Prioridade, Resultado, Observação e Responsável.');

    const plan = () => {
      const exist = new Map();
      for (const sc of S.scenarios.values()) { if (sc.code) exist.set(`${sc.sys}|c|${norm(sc.code)}`, sc.id); exist.set(`${sc.sys}|t|${norm(sc.title)}`, sc.id); }
      const items = []; let skipped = 0, dups = 0;
      const seen = new Map();
      blocks.forEach(b => { if (b.error) return; b.rows.forEach(r => {
        if (b.pdf && !r.linked && !b.createNew) return;
        const sys = b.pdf ? (r.linked ? r.sysIdx : b.newSys) : b.sysSel === 'col' ? matchSystem(r.sysRaw) : +b.sysSel;
        if (sys < 0) { skipped++; return; }
        const kc = r.code ? `${sys}|c|${norm(r.code)}` : null, kt = `${sys}|t|${norm(r.title)}`;
        // com código, só o código identifica o cenário (títulos iguais com IDs diferentes são cenários distintos)
        const prev = kc ? seen.get(kc) : seen.get(kt);
        if (prev) { // mesmo cenário em outra aba: completa só os campos que estavam vazios
          for (const k of ['code', 'module', 'steps', 'expected', 'prio', 'note', 'by']) if (!prev.r[k] && r[k]) prev.r[k] = r[k];
          if (prev.r.status === 'pending' && r.status !== 'pending') prev.r.status = r.status;
          dups++; return;
        }
        const eid = r.code ? (exist.get(`${sys}|c|${norm(r.code)}`) || null) : (exist.get(kt) || null);
        const it = { sys, r, existingId: eid, b };
        items.push(it); if (kc) seen.set(kc, it); else seen.set(kt, it);
      }); });
      return { items, skipped, dups };
    };
    const pdfBlockView = b => {
      const nl = b.rows.filter(r => r.linked).length, nn = b.rows.length - nl;
      const sm = b.summary;
      const resSel = h('select', { id: 'imp-pdf-res', 'aria-label': 'Resultado dos testes do PDF', onchange: e => { applyPdfStatus(b, e.target.value, ''); renderOut(); } },
        opt('', 'Escolha o resultado…'), opt('pass', 'Passou'), opt('fail', 'Falhou'), opt('blocked', 'Bloqueado'), opt('na', 'N/A'));
      resSel.value = b.filter ? '' : (b.resultSel || '');
      const newSys = h('select', { 'aria-label': 'Sistema dos cenários novos', onchange: e => { b.newSys = +e.target.value; renderOut(); } }, S.systems.map((s, i) => opt(i, s.name)));
      newSys.value = String(b.newSys);
      const cb = h('input', { type: 'checkbox', id: 'imp-pdf-new', checked: b.createNew, onchange: e => { b.createNew = e.target.checked; renderOut(); } });
      const label = b.filter ? { passed: 'Passou', failed: 'Falhou', flaky: 'Passou (flaky)', skipped: 'N/A (ignorado)' }[b.filter] : '';
      return h('div', { class: 'imp-block' }, h('b', {}, b.name),
        h('span', { class: 'muted' }, `${b.rows.length} testes no PDF${sm ? ` (relatório: ${sm.all} no total, ${sm.passed} passaram, ${sm.failed} falharam, ${sm.skipped} ignorados)` : ''}. ${nl} vinculados a cenários cadastrados${b.nApprox ? ` (${b.nApprox} por nome parecido)` : ''}, ${nn} sem cenário correspondente.`),
        b.filter ? h('div', { class: 'bar-row' }, h('span', {}, 'Resultado:'), h('b', {}, label), h('span', { class: 'muted' }, `(pelo filtro "${b.filter}" do relatório)`))
          : h('div', { class: 'bar-row' }, h('span', {}, 'Resultado dos testes:'), resSel),
        !b.filter && !b.hasStatus ? h('span', { class: 'muted', style: 'font-size:12px' }, 'Este PDF não diz o resultado de cada teste (foi impresso sem filtro). Imprima o relatório filtrando por Passed e por Failed e importe um de cada vez, ou escolha o resultado aqui.') : null,
        nn ? h('div', { class: 'bar-row' }, h('label', { class: 'bar-row', style: 'gap:6px' }, cb, `Cadastrar os ${nn} sem cenário como novos, no sistema`), newSys) : null);
    };
    const renderOut = () => {
      const p = plan();
      cySel.replaceChildren(opt('', 'Não importar resultados'), ...sortedCycles().map(c => opt(c.id, c.name)));
      const anyStatus = blocks.some(b => b.hasStatus);
      const cy = curCycle(); if (cy && anyStatus && !cySel.dataset.touched) cySel.value = cy.id;
      cySel.disabled = !anyStatus;
      out.replaceChildren(...blocks.map(b => {
        if (b.error) return h('div', { class: 'imp-block bad' }, h('b', {}, b.name), b.error);
        if (b.pdf) return pdfBlockView(b);
        const mine = p.items.filter(x => x.b === b);
        const sel = h('select', { 'aria-label': 'Sistema da aba ' + b.name, style: 'max-width:240px', onchange: e => { b.sysSel = e.target.value === 'col' ? 'col' : +e.target.value; renderOut(); } },
          b.hasSys ? opt('col', 'Pela coluna Sistema') : null, ...S.systems.map((s, i) => opt(i, s.name)));
        sel.value = String(b.sysSel);
        return h('div', { class: 'imp-block' }, h('b', {}, b.name),
          h('div', { class: 'bar-row' }, h('span', {}, 'Sistema:'), sel),
          h('span', { class: 'muted' }, `${mine.length} cenários (${mine.filter(x => !x.existingId).length} novos, ${mine.filter(x => x.existingId).length} atualizados)${b.hasStatus ? `, ${mine.filter(x => x.r.status !== 'pending' || x.r.note).length} com resultado` : ''}.`));
      }));
      if (ignored.length) out.append(h('div', { class: 'muted', style: 'font-size:12px' }, `${ignored.length} ${ignored.length === 1 ? 'aba sem a coluna Cenário foi ignorada' : 'abas sem a coluna Cenário foram ignoradas'} (resumos e gráficos).`));
      if (p.dups) out.append(h('div', { class: 'muted', style: 'font-size:12px' }, `${p.dups} cenários repetidos foram unificados.`));
      if (p.skipped) out.append(h('div', { class: 'imp-block bad' }, `${p.skipped} linhas ignoradas: o valor da coluna Sistema não corresponde a nenhum dos 3 sistemas.`));
      const go = $('#imp-go'); if (go) go.disabled = !p.items.length;
    };
    cySel.addEventListener('change', () => { cySel.dataset.touched = '1'; });
    ta.addEventListener('input', () => { ignored = []; blocks = ta.value.trim() ? [makeBlock('Colagem', parseDelimited(ta.value, detectDelim(ta.value)))] : []; renderOut(); });
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0]; if (!f) return;
      try {
        if (/\.pdf$/i.test(f.name)) {
          if (!window.PdfImp) { toast('Leitura de PDF indisponível.', 'err'); return; }
          const text = await window.PdfImp.extractTextBrowser(await f.arrayBuffer());
          blocks = [makePdfBlock(f.name, text)]; ignored = [];
        } else if (/\.(xlsx|xls)$/i.test(f.name)) {
          if (!window.XLSX) { toast('Biblioteca de Excel indisponível. Cole as células ou use .csv.', 'err'); return; }
          const wb = window.XLSX.read(await f.arrayBuffer(), { type: 'array' });
          const all = wb.SheetNames.map(n => makeBlock(n, window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }))).filter(b => b.rows.length || b.error);
          const good = all.filter(b => b.rows.length);
          blocks = good.length ? good : all;
          ignored = good.length ? all.filter(b => b.error).map(b => b.name) : [];
        } else {
          const text = await readText(f);
          blocks = [makeBlock(f.name, parseDelimited(text, detectDelim(text)))]; ignored = [];
        }
        ta.value = ''; renderOut();
      } catch (e) { console.error(e); toast('Não consegui ler o arquivo' + (e && e.message ? ': ' + String(e.message).slice(0, 120) : '.'), 'err'); }
    });

    const body = h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, info, field('Escolher arquivo', file), field('Ou colar do Excel', ta), out,
      field('Registrar os resultados no ciclo', cySel));
    modal('Importar do Excel', body, [{ label: 'Cancelar' }, {
      id: 'imp-go', label: 'Importar', kind: 'primary', stay: true, run: async (close, btn) => {
        if (!need()) return true;
        const p = plan(); if (!p.items.length) return true;
        btn.disabled = true;
        const prepared = p.items.map(it => {
          const old = it.existingId ? S.scenarios.get(it.existingId) : null;
          const code = it.r.code || (old && old.code) || nextCode(it.sys);
          const obj = {
            ...(old ? stripId(old) : {}), sys: it.sys, code, title: it.r.title, module: it.r.module || (old && old.module) || '', prio: it.r.prio || (old && old.prio) || 'Média',
            steps: it.r.steps || (old && old.steps) || '', expected: it.r.expected || (old && old.expected) || '', createdAt: (old && old.createdAt) || Date.now()
          };
          return { id: it.existingId || uid(), obj, it };
        });
        let done = 0; const total = prepared.length; let idx = 0;
        const worker = async () => { while (idx < total) { const p2 = prepared[idx++]; await saveScenario(p2.id, p2.obj); done++; btn.textContent = `Importando ${done}/${total}…`; } };
        await Promise.all([worker(), worker(), worker()]);
        const cid = cySel.value;
        if (cid) {
          const by = {};
          prepared.forEach(x => { const r = x.it.r; if (r.status !== 'pending' || r.note) (by[x.it.sys] = by[x.it.sys] || {})[x.id] = { status: r.status, ...(r.note ? { note: r.note } : {}), by: r.by || S.ui.tester || '', at: Date.now() }; });
          for (const [sys, items] of Object.entries(by)) await writeResults(cid, +sys, items);
        }
        close();
        toast(`${total} cenários importados.`);
        renderAll();
      }
    }], 'wide');
    renderOut();
  }

  /* ---------- início ---------- */
  function start(saved) {
    const u = saved && saved.ui;
    if (u) for (const k of ['tab', 'cycleId', 'sys', 'status', 'mod', 'q', 'scq', 'scsys', 'full']) if (u[k] !== undefined) S.ui[k] = u[k];
    document.head.append(h('style', {}, '.paper .rep{margin:0 auto}' + R.REPORT_CSS));
    buildApp();
    renderAll();
    connect();
  }
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || S.ui.tab !== 'exec') return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    const q = $('#q'); if (q) { e.preventDefault(); q.focus(); }
  });
  const hot = window.claude && window.claude.hot;
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
})();
