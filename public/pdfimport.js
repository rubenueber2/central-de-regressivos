/* Leitura de relatórios do Playwright salvos em PDF (relatório HTML impresso).
 * Funções puras (parse, vínculo com cenários) + extração de texto com pdf.js.
 * O PDF só informa o status de cada teste pelo filtro usado na impressão (s:passed, s:failed...). */
(function (root) {
  'use strict';

  const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const tokens = s => new Set(norm(s).split(' ').filter(Boolean));
  function jaccard(a, b) {
    const A = tokens(a), B = tokens(b); let i = 0;
    A.forEach(x => { if (B.has(x)) i++; });
    return i / ((A.size + B.size - i) || 1);
  }

  // junta os trechos de texto de cada página em linhas, na ordem de leitura
  function itemsToLines(items) {
    const lines = new Map();
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5]);
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push([it.transform[4], it.str]);
    }
    return [...lines.entries()].sort((a, b) => b[0] - a[0]).map(([, a]) => a.sort((x, z) => x[0] - z[0]).map(x => x[1]).join(' '));
  }

  async function extractText(lib, data) {
    const doc = await lib.getDocument({ data: new Uint8Array(data) }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      out.push(...itemsToLines(tc.items));
    }
    return out.join('\n');
  }
  // no navegador: carrega o pdf.js sob demanda (só quando alguém importa um PDF)
  async function extractTextBrowser(data) {
    const lib = await import(new URL('vendor/pdfjs/pdf.min.js', document.baseURI).href);
    lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', document.baseURI).href;
    return extractText(lib, data);
  }

  const HUMAN = s => { const t = String(s).replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

  /* Lê o texto do relatório. Retorna { tests[], filter, summary } */
  function parseReport(text) {
    const filter = ((text.match(/\bs(?::|%3A)(passed|failed|flaky|skipped)\b/i) || [])[1] || '').toLowerCase();
    const m = text.match(/All\s*\|?\s*(\d+)\s*Passed\s*(\d+)\s*Failed\s*(\d+)\s*Flaky\s*(\d+)\s*Skipped\s*(\d+)/);
    const summary = m ? { all: +m[1], passed: +m[2], failed: +m[3], flaky: +m[4], skipped: +m[5] } : null;
    const re = /\b(\d{3,4})_([A-Z0-9ÀÁÂÃÇÉÊÍÓÔÕÚ_]{4,})/g;
    const seen = new Map();
    let mm;
    while ((mm = re.exec(text))) {
      const after = text.slice(re.lastIndex, re.lastIndex + 600);
      const fm = /([\w\-./]+\.spec\.[jt]s)\s*:?\s*\|?\s*:?\s*(\d+)?/.exec(after);
      const file = fm ? fm[1] : '';
      const key = `${file}|${mm[1]}_${mm[2]}`;
      if (seen.has(key)) continue;
      const folder = file ? (file.includes('/') ? file.split('/')[0] : file.replace(/\.spec\.[jt]s$/, '').replace(/\.[a-z]+$/, '')) : '';
      seen.set(key, { num: mm[1], slug: mm[2], title: HUMAN(mm[2].replace(/_/g, ' ').toLowerCase()), file, module: HUMAN(folder) });
    }
    return { tests: [...seen.values()], filter, summary };
  }

  /* Procura o cenário cadastrado que corresponde ao teste. Retorna { sc, approx } ou null. */
  function link(test, scenarios) {
    const n = norm(test.slug.replace(/_/g, ' '));
    const fileN = norm(test.file);
    const pick = list => list.find(s => s.module && fileN.includes(norm(s.module).replace(/ /g, ''))) || list.find(s => s.module && fileN.includes(norm(s.module))) || list[0];
    const exact = scenarios.filter(s => norm(s.title) === n);
    if (exact.length) return { sc: pick(exact), approx: false };
    let best = null, bs = 0;
    for (const s of scenarios) { const j = jaccard(n, s.title); if (j > bs) { bs = j; best = s; } }
    return best && bs >= 0.7 ? { sc: best, approx: true } : null;
  }

  root.PdfImp = { parseReport, link, extractText, extractTextBrowser, itemsToLines, norm };
  if (typeof module !== 'undefined') module.exports = root.PdfImp;
})(typeof window !== 'undefined' ? window : globalThis);
