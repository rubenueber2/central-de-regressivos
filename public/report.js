/* Funções puras de cálculo e geração de relatório. Recebem ctx = {scenarios[], results:Map, systems[], cycles[]} */
(function (root) {
  'use strict';

  const SL = { pass: 'Passou', fail: 'Falhou', blocked: 'Bloqueado', na: 'N/A', pending: 'Pendente' };
  const KEYS = ['pass', 'fail', 'blocked', 'na', 'pending'];

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = x => (x == null ? '—' : Math.round(x * 100) + '%');
  const pad = n => String(n).padStart(2, '0');

  function fmtDate(s) {
    if (!s) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(s);
  }
  function fmtDT(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const cmpCode = (a, b) => String(a || '').localeCompare(String(b || ''), 'pt-BR', { numeric: true });
  const NO_MOD = 'Sem módulo';
  const modOf = sc => String((sc && sc.module) || '').trim() || NO_MOD;
  // sem módulo vai para o fim do sistema
  const cmpMod = (a, b) => (a === NO_MOD) - (b === NO_MOD) || a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
  const cmpSc = (a, b) => (a.sys - b.sys) || cmpMod(modOf(a), modOf(b)) || cmpCode(a.code, b.code);

  function resultOf(ctx, cycleId, sys, scId) {
    const d = ctx.results.get(`${cycleId}_s${sys}`);
    return d && d.items ? d.items[scId] : undefined;
  }
  const scopeSets = new WeakMap();
  function inCycle(ctx, sc, cy) {
    if (resultOf(ctx, cy.id, sc.sys, sc.id)) return true;
    // ciclo de reteste: só entram os cenários escolhidos na criação
    if (Array.isArray(cy.scope)) {
      let s = scopeSets.get(cy);
      if (!s) { s = new Set(cy.scope); scopeSets.set(cy, s); }
      return s.has(sc.id);
    }
    return (sc.createdAt || 0) <= (cy.closedAt || Infinity);
  }
  function cycleRows(ctx, cy) {
    return ctx.scenarios
      .filter(sc => inCycle(ctx, sc, cy))
      .sort(cmpSc)
      .map(sc => {
        const r = resultOf(ctx, cy.id, sc.sys, sc.id);
        const st = r && KEYS.includes(r.status) ? r.status : 'pending';
        return { sc, r, st };
      });
  }
  function tally(rows) {
    const t = { total: rows.length, pass: 0, fail: 0, blocked: 0, na: 0, pending: 0 };
    rows.forEach(x => { t[x.st]++; });
    const app = t.total - t.na;
    t.rate = app > 0 ? t.pass / app : null;
    t.progress = t.total ? (t.total - t.pending) / t.total : null;
    return t;
  }
  function verdict(t, rows) {
    if (!t.total) return { k: 'none', label: 'Sem cenários' };
    if (rows.some(x => x.st === 'fail' && x.sc.prio === 'Alta')) return { k: 'fail', label: 'Reprovado' };
    if (t.pending > 0) return { k: 'wip', label: 'Em andamento' };
    if (t.fail || t.blocked) return { k: 'warn', label: 'Aprovado com ressalvas' };
    return { k: 'ok', label: 'Aprovado' };
  }
  function sysBreakdown(ctx, rows) {
    return ctx.systems.map((s, i) => ({ s, i, t: tally(rows.filter(x => x.sc.sys === i)) })).filter(x => x.t.total);
  }
  function modBreakdown(ctx, rows) {
    const g = new Map();
    rows.forEach(x => { const k = x.sc.sys + '|' + modOf(x.sc); if (!g.has(k)) g.set(k, { i: x.sc.sys, mod: modOf(x.sc), rows: [] }); g.get(k).rows.push(x); });
    return [...g.values()].sort((a, b) => (a.i - b.i) || cmpMod(a.mod, b.mod))
      .map(x => ({ i: x.i, s: ctx.systems[x.i] || { name: `Sistema ${x.i + 1}` }, mod: x.mod, t: tally(x.rows) }));
  }
  function headline(t, v) {
    const app = t.total - t.na;
    const parts = [`${t.pass} de ${app} cenários aplicáveis passaram (${pct(t.rate)}).`];
    parts.push(`${t.fail} ${t.fail === 1 ? 'falha' : 'falhas'}, ${t.blocked} ${t.blocked === 1 ? 'bloqueio' : 'bloqueios'} e ${t.pending} ${t.pending === 1 ? 'pendente' : 'pendentes'}.`);
    if (v.k === 'fail') parts.push('Há falha em cenário de prioridade alta.');
    return parts.join(' ');
  }

  const REPORT_CSS = `
.rep{font:14px/1.45 'IBM Plex Sans',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#17202c;background:#fff;max-width:980px;padding:28px 32px}
.rep *{box-sizing:border-box}
.rep h1{font-size:24px;margin:0 0 2px;letter-spacing:-.01em}
.rep h2{font-size:15px;margin:26px 0 8px;padding-bottom:5px;border-bottom:2px solid #17202c;text-transform:uppercase;letter-spacing:.05em}
.rep .sub{color:#57647a;font-size:13px}
.rep .head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;flex-wrap:wrap}
.rep .pill{display:inline-block;padding:6px 14px;border-radius:999px;font-weight:600;font-size:14px}
.rep .v-ok{background:#dcf2e5;color:#157544}.rep .v-warn{background:#faedcc;color:#955b05}
.rep .v-fail{background:#fbe2df;color:#bf2f28}.rep .v-wip{background:#e6e9ee;color:#3d4757}.rep .v-none{background:#e6e9ee;color:#3d4757}
.rep .lead{margin:12px 0 0;font-size:15px}
.rep .kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin-top:14px}
.rep .kpi{border:1px solid #d7dde6;border-radius:8px;padding:8px 10px}
.rep .kpi b{display:block;font-size:22px;line-height:1.1;font-variant-numeric:tabular-nums}
.rep .kpi span{font-size:12px;color:#57647a}
.rep .kpi.pass b{color:#157544}.rep .kpi.fail b{color:#bf2f28}.rep .kpi.blocked b{color:#955b05}
.rep .r-stack{display:flex;height:12px;border-radius:6px;overflow:hidden;background:#e6e9ee;margin-top:12px}
.rep .r-stack i{display:block;height:100%}
.rep .r-pass{background:#157544}.rep .r-fail{background:#bf2f28}.rep .r-blocked{background:#c98a1a}.rep .r-na{background:#8a95a6}.rep .r-pending{background:#c7ced9}
.rep table{width:100%;border-collapse:collapse;font-size:13px}
.rep th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:#57647a;border-bottom:1px solid #d7dde6;padding:6px 8px}
.rep td{border-bottom:1px solid #e6e9ee;padding:6px 8px;vertical-align:top}
.rep td.n,.rep th.n{text-align:right;font-variant-numeric:tabular-nums}
.rep .code{font-family:'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace;font-size:12px;white-space:nowrap}
.rep .st{font-weight:600;white-space:nowrap}
.rep .st.pass{color:#157544}.rep .st.fail{color:#bf2f28}.rep .st.blocked{color:#955b05}.rep .st.na{color:#57647a}.rep .st.pending{color:#7b8696}
.rep .mini{display:inline-block;width:70px;height:8px;background:#e6e9ee;border-radius:4px;overflow:hidden;vertical-align:middle;margin-right:6px}
.rep .mini i{display:block;height:100%;background:#157544}
.rep .none{color:#57647a;font-style:italic}
.rep tr.sysfirst td{border-top:1px solid #b9c2cf}
.rep tr.modrow td{background:#f2f4f7;font-weight:600;font-size:12px;padding:5px 8px}
.rep .notes{white-space:pre-wrap;background:#f2f4f7;border-radius:8px;padding:10px 12px}
.rep .foot{margin-top:24px;font-size:11.5px;color:#57647a;border-top:1px solid #d7dde6;padding-top:8px}
.rep .noprint button{font:inherit;padding:6px 14px;border-radius:7px;border:1px solid #17202c;background:#17202c;color:#fff;cursor:pointer}
@media (max-width:700px){.rep{padding:18px 14px}.rep .kpis{grid-template-columns:repeat(3,1fr)}.rep table{display:block;overflow-x:auto}}
@media print{.rep{padding:0;max-width:none}.rep .noprint{display:none}.rep h2{break-after:avoid}.rep tr{break-inside:avoid}}
`;

  function barStack(t) {
    if (!t.total) return '';
    return '<div class="r-stack">' + KEYS.map(k => t[k] ? `<i class="r-${k}" style="width:${(t[k] / t.total * 100).toFixed(2)}%"></i>` : '').join('') + '</div>';
  }

  function reportBody(ctx, cy, opts) {
    opts = opts || {};
    const rows = cycleRows(ctx, cy);
    const t = tally(rows);
    const v = verdict(t, rows);
    const bySys = sysBreakdown(ctx, rows);
    const issues = rows.filter(x => x.st === 'fail' || x.st === 'blocked');
    const testers = [...new Set(rows.map(x => x.r && x.r.by).filter(Boolean))];
    const sysName = i => (ctx.systems[i] && ctx.systems[i].name) || `Sistema ${i + 1}`;

    let h = '';
    h += `<div class="head"><div><h1>Relatório de testes regressivos</h1>
<div class="sub">${esc(cy.name)}${cy.release ? ' · ' + esc(cy.release) : ''}${cy.date ? ' · ' + esc(fmtDate(cy.date)) : ''}${cy.closedAt ? ' · ciclo encerrado' : ''}</div>
<div class="sub">${testers.length ? 'Responsáveis: ' + esc(testers.join(', ')) + ' · ' : ''}Gerado em ${esc(fmtDT(Date.now()))}</div></div>
<div><span class="pill v-${v.k}">${esc(v.label)}</span></div></div>`;
    h += `<p class="lead">${esc(headline(t, v))}</p>`;
    h += `<div class="kpis">
<div class="kpi"><b>${t.total}</b><span>Cenários</span></div>
<div class="kpi pass"><b>${t.pass}</b><span>Passaram</span></div>
<div class="kpi fail"><b>${t.fail}</b><span>Falharam</span></div>
<div class="kpi blocked"><b>${t.blocked}</b><span>Bloqueados</span></div>
<div class="kpi"><b>${t.pending}</b><span>Pendentes</span></div>
<div class="kpi"><b>${pct(t.rate)}</b><span>Aprovação</span></div></div>`;
    h += barStack(t);

    h += '<h2>Resultado por sistema</h2>';
    if (bySys.length) {
      h += '<table><thead><tr><th>Sistema</th><th class="n">Total</th><th class="n">Passou</th><th class="n">Falhou</th><th class="n">Bloq.</th><th class="n">N/A</th><th class="n">Pend.</th><th>Aprovação</th></tr></thead><tbody>';
      bySys.forEach(x => {
        h += `<tr><td><b>${esc(x.s.name)}</b></td><td class="n">${x.t.total}</td><td class="n">${x.t.pass}</td><td class="n">${x.t.fail}</td><td class="n">${x.t.blocked}</td><td class="n">${x.t.na}</td><td class="n">${x.t.pending}</td>
<td><span class="mini"><i style="width:${Math.round((x.t.rate || 0) * 100)}%"></i></span>${pct(x.t.rate)}</td></tr>`;
      });
      h += '</tbody></table>';
    } else h += '<p class="none">Nenhum cenário cadastrado.</p>';

    const byMod = modBreakdown(ctx, rows);
    if (byMod.length) {
      h += `<h2>Resultado por módulo (${byMod.length})</h2>`;
      h += '<table><thead><tr><th>Sistema</th><th>Módulo</th><th class="n">Total</th><th class="n">Passou</th><th class="n">Falhou</th><th class="n">Bloq.</th><th class="n">N/A</th><th class="n">Pend.</th><th>Aprovação</th></tr></thead><tbody>';
      let lastSys = -1;
      byMod.forEach(x => {
        const first = x.i !== lastSys; lastSys = x.i;
        h += `<tr${first ? ' class="sysfirst"' : ''}><td>${first ? '<b>' + esc(x.s.name) + '</b>' : ''}</td><td${x.mod === NO_MOD ? ' class="none"' : ''}>${esc(x.mod)}</td><td class="n">${x.t.total}</td><td class="n">${x.t.pass}</td><td class="n${x.t.fail ? ' st fail' : ''}">${x.t.fail}</td><td class="n${x.t.blocked ? ' st blocked' : ''}">${x.t.blocked}</td><td class="n">${x.t.na}</td><td class="n">${x.t.pending}</td>
<td><span class="mini"><i style="width:${Math.round((x.t.rate || 0) * 100)}%"></i></span>${pct(x.t.rate)}</td></tr>`;
      });
      h += '</tbody></table>';
    }

    h += `<h2>Falhas e bloqueios (${issues.length})</h2>`;
    if (issues.length) {
      h += '<table><thead><tr><th>Código</th><th>Sistema</th><th>Módulo</th><th>Cenário</th><th>Prio.</th><th>Situação</th><th>Observação / bug</th><th>Resp.</th></tr></thead><tbody>';
      issues.sort((a, b) => (a.st === b.st ? cmpSc(a.sc, b.sc) : a.st === 'fail' ? -1 : 1)).forEach(x => {
        h += `<tr><td class="code">${esc(x.sc.code)}</td><td>${esc(sysName(x.sc.sys))}</td><td>${esc(modOf(x.sc))}</td>
<td>${esc(x.sc.title)}</td><td>${esc(x.sc.prio || '')}</td><td class="st ${x.st}">${SL[x.st]}</td><td>${esc((x.r && x.r.note) || '')}</td><td>${esc((x.r && x.r.by) || '')}</td></tr>`;
      });
      h += '</tbody></table>';
    } else h += '<p class="none">Nenhuma falha ou bloqueio registrado.</p>';

    if (cy.notes) h += `<h2>Observações do ciclo</h2><div class="notes">${esc(cy.notes)}</div>`;

    const hist = ctx.cycles.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).slice(-6);
    if (hist.length >= 2) {
      h += '<h2>Evolução dos últimos ciclos</h2><table><thead><tr><th>Ciclo</th><th>Release</th><th class="n">Cenários</th><th class="n">Falhas</th><th>Aprovação</th></tr></thead><tbody>';
      hist.forEach(c => {
        const ct = tally(cycleRows(ctx, c));
        h += `<tr><td>${c.id === cy.id ? '<b>' + esc(c.name) + '</b>' : esc(c.name)}</td><td>${esc(c.release || '')}</td><td class="n">${ct.total}</td><td class="n">${ct.fail}</td>
<td><span class="mini"><i style="width:${Math.round((ct.rate || 0) * 100)}%"></i></span>${pct(ct.rate)}</td></tr>`;
      });
      h += '</tbody></table>';
    }

    if (opts.full) {
      h += '<h2>Anexo: todos os cenários</h2>';
      ctx.systems.forEach((s, i) => {
        const rs = rows.filter(x => x.sc.sys === i);
        if (!rs.length) return;
        h += `<p><b>${esc(s.name)}</b> <span class="sub">(${rs.length} cenários)</span></p>
<table><thead><tr><th>Código</th><th>Cenário</th><th>Prio.</th><th>Resultado</th><th>Observação</th></tr></thead><tbody>`;
        let lastMod = null;
        rs.forEach(x => {
          const m = modOf(x.sc);
          if (m !== lastMod) { lastMod = m; h += `<tr class="modrow"><td colspan="5">Módulo: ${esc(m)} <span class="sub">(${rs.filter(y => modOf(y.sc) === m).length})</span></td></tr>`; }
          h += `<tr><td class="code">${esc(x.sc.code)}</td><td>${esc(x.sc.title)}</td><td>${esc(x.sc.prio || '')}</td><td class="st ${x.st}">${SL[x.st]}</td><td>${esc((x.r && x.r.note) || '')}</td></tr>`;
        });
        h += '</tbody></table>';
      });
    }

    h += '<div class="foot">Taxa de aprovação = cenários que passaram ÷ (total − N/A). Pendentes e bloqueados contam como não aprovados. Parecer: Reprovado se houver falha em cenário de prioridade alta; Em andamento se ainda houver pendentes; Aprovado com ressalvas se houver falhas ou bloqueios; Aprovado nos demais casos.</div>';
    return `<div class="rep">${h}</div>`;
  }

  function reportDocument(ctx, cy, opts) {
    const body = reportBody(ctx, cy, opts).replace('<div class="head">', '<div class="noprint" style="text-align:right;margin-bottom:8px"><button onclick="window.print()">Imprimir ou salvar em PDF</button></div><div class="head">');
    return `<!DOCTYPE html>\n<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Relatório regressivo - ${esc(cy.name)}</title><style>body{margin:0;background:#f2f4f7}${REPORT_CSS}</style></head><body>${body}</body></html>`;
  }

  function textSummary(ctx, cy) {
    const rows = cycleRows(ctx, cy);
    const t = tally(rows);
    const v = verdict(t, rows);
    const sysName = i => (ctx.systems[i] && ctx.systems[i].name) || `Sistema ${i + 1}`;
    const L = [];
    L.push(`Relatório de testes regressivos - ${cy.name}${cy.release ? ' (' + cy.release + ')' : ''}${cy.date ? ' - ' + fmtDate(cy.date) : ''}`);
    L.push(`Parecer: ${v.label}`);
    L.push(`Total ${t.total} | Passou ${t.pass} | Falhou ${t.fail} | Bloqueado ${t.blocked} | N/A ${t.na} | Pendente ${t.pending} | Aprovação ${pct(t.rate)}`);
    L.push('');
    L.push('Por sistema:');
    sysBreakdown(ctx, rows).forEach(x => L.push(`- ${x.s.name}: ${x.t.pass}/${x.t.total - x.t.na} passaram (${pct(x.t.rate)}), ${x.t.fail} falhas, ${x.t.blocked} bloqueios, ${x.t.pending} pendentes`));
    L.push('');
    L.push('Por módulo:');
    modBreakdown(ctx, rows).forEach(x => L.push(`- ${x.s.name} / ${x.mod}: ${x.t.pass}/${x.t.total - x.t.na} passaram (${pct(x.t.rate)}), ${x.t.fail} falhas, ${x.t.blocked} bloqueios, ${x.t.pending} pendentes`));
    const issues = rows.filter(x => x.st === 'fail' || x.st === 'blocked');
    L.push('');
    if (issues.length) {
      L.push(`Falhas e bloqueios (${issues.length}):`);
      issues.forEach(x => L.push(`- [${x.sc.code}] ${sysName(x.sc.sys)} / ${modOf(x.sc)}: ${x.sc.title} (${SL[x.st]})${x.r && x.r.note ? ' - ' + x.r.note : ''}`));
    } else L.push('Nenhuma falha ou bloqueio registrado.');
    return L.join('\n');
  }

  function xlsxBook(ctx, cy) {
    const X = root.XLSX;
    if (!X) return null;
    const rows = cycleRows(ctx, cy);
    const t = tally(rows);
    const v = verdict(t, rows);
    const sysName = i => (ctx.systems[i] && ctx.systems[i].name) || `Sistema ${i + 1}`;
    const wb = X.utils.book_new();

    const resumo = [
      ['Relatório de testes regressivos'],
      ['Ciclo', cy.name], ['Release / versão', cy.release || ''], ['Data', fmtDate(cy.date)], ['Parecer', v.label], ['Gerado em', fmtDT(Date.now())], [],
      ['Sistema', 'Total', 'Passou', 'Falhou', 'Bloqueado', 'N/A', 'Pendente', 'Aprovação']
    ];
    sysBreakdown(ctx, rows).forEach(x => resumo.push([x.s.name, x.t.total, x.t.pass, x.t.fail, x.t.blocked, x.t.na, x.t.pending, pct(x.t.rate)]));
    resumo.push(['Total geral', t.total, t.pass, t.fail, t.blocked, t.na, t.pending, pct(t.rate)]);
    resumo.push([], ['Sistema', 'Módulo', 'Total', 'Passou', 'Falhou', 'Bloqueado', 'N/A', 'Pendente', 'Aprovação']);
    modBreakdown(ctx, rows).forEach(x => resumo.push([x.s.name, x.mod, x.t.total, x.t.pass, x.t.fail, x.t.blocked, x.t.na, x.t.pending, pct(x.t.rate)]));
    if (cy.notes) { resumo.push([], ['Observações do ciclo', cy.notes]); }
    const ws1 = X.utils.aoa_to_sheet(resumo);
    ws1['!cols'] = [{ wch: 26 }, { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 11 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 11 }];
    X.utils.book_append_sheet(wb, ws1, 'Resumo');

    const head = ['Sistema', 'Código', 'Módulo', 'Cenário', 'Prioridade', 'Resultado', 'Observação / bug', 'Responsável', 'Atualizado em', 'Passos', 'Resultado esperado'];
    const line = x => [sysName(x.sc.sys), x.sc.code, modOf(x.sc), x.sc.title, x.sc.prio || '', SL[x.st], (x.r && x.r.note) || '', (x.r && x.r.by) || '', x.r ? fmtDT(x.r.at) : '', x.sc.steps || '', x.sc.expected || ''];
    const widths = [{ wch: 14 }, { wch: 10 }, { wch: 18 }, { wch: 50 }, { wch: 11 }, { wch: 12 }, { wch: 44 }, { wch: 16 }, { wch: 16 }, { wch: 40 }, { wch: 40 }];
    const ws2 = X.utils.aoa_to_sheet([head, ...rows.map(line)]);
    ws2['!cols'] = widths;
    X.utils.book_append_sheet(wb, ws2, 'Resultados');
    const ws3 = X.utils.aoa_to_sheet([head, ...rows.filter(x => x.st === 'fail' || x.st === 'blocked').map(line)]);
    ws3['!cols'] = widths;
    X.utils.book_append_sheet(wb, ws3, 'Falhas e bloqueios');
    return wb;
  }

  root.Rep = { SL, KEYS, NO_MOD, modOf, cmpMod, modBreakdown, esc, pct, fmtDate, fmtDT, cmpSc, cmpCode, resultOf, inCycle, cycleRows, tally, verdict, sysBreakdown, reportBody, reportDocument, textSummary, xlsxBook, REPORT_CSS, barStack };
  if (typeof module !== 'undefined') module.exports = root.Rep;
})(typeof window !== 'undefined' ? window : globalThis);
