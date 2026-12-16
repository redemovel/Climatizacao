// PDF da proposta (formato «arp»), gerado no browser com jsPDF + AutoTable (lib/, MIT), com o mesmo conteúdo da página do cliente.
// Usado para anexar ao email (Orçamentos › Enviar) e para descarregar (Master e página pública). Letra Helvetica (acentos e € ok).
let libPdf = null;
function carregarLibPdf() {
  if (window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable) return Promise.resolve(window.jspdf.jsPDF);
  if (!libPdf) {
    const js = (src) => new Promise((ok, falha) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => falha(new Error('Não foi possível carregar ' + src)); document.head.appendChild(s); });
    libPdf = js(new URL('lib/jspdf.umd.min.js', location.href).href).then(() => js(new URL('lib/jspdf.plugin.autotable.min.js', location.href).href)).then(() => window.jspdf.jsPDF)
      .catch((e) => { libPdf = null; throw e; });
  }
  return libPdf;
}
let logoPdf;
async function logoDataUrl() {
  if (logoPdf !== undefined) return logoPdf;
  try {
    const r = await fetch(new URL('img/logo-arpuro.png', location.href).href);
    const b = await r.blob();
    logoPdf = await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => ok(null); f.readAsDataURL(b); });
  } catch (e) { logoPdf = null; }
  return logoPdf;
}
// → jsPDF (doc.output('blob') / doc.save(nome) / doc.output('datauristring'))
async function pdfProposta(p) {
  const JsPDF = await carregarLibPdf();
  const logo = await logoDataUrl();
  const d = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 210, H = 297, M = 15, LW = W - 2 * M, TOPO = 15, FUNDO = 285;
  const T = [0, 134, 137], CINZA = [100, 116, 139], ESC = [30, 41, 59];
  const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const q = (v) => (Number(v) || 0).toLocaleString('pt-PT', { maximumFractionDigits: 3 });
  const limpa = (t) => String(t ?? '').replace(/[→≥≤−]/g, (c) => ({ '→': '->', '≥': '>=', '≤': '<=', '−': '-' }[c])).replace(/\r/g, '');
  const tip = TIPOLOGIAS_ORC[p.tipologia] || TIPOLOGIAS_ORC.INS;
  const autoliq = p.ivaRegime === 'autoliq';
  const t = totaisARP(p);
  const eq = (p.linhas || []).filter((l) => !grupoInst(l)), inst = (p.linhas || []).filter(grupoInst);
  let y = TOPO, n = 0;
  const precisa = (h) => { if (y + h > FUNDO) { d.addPage(); y = TOPO; } };
  const texto = (txt, { tam = 9.5, cor = ESC, negrito = false, x = M, larg = LW, entre = 4.4 } = {}) => {
    d.setFont('helvetica', negrito ? 'bold' : 'normal'); d.setFontSize(tam); d.setTextColor(...cor);
    for (const par of limpa(txt).split('\n')) {
      const linhas = par.trim() === '' ? [''] : d.splitTextToSize(par, larg);
      for (const l of linhas) { precisa(entre); d.text(l, x, y + 3.2); y += entre; }
    }
  };
  const secao = (titulo) => {
    precisa(16);
    y += 3;
    d.setFillColor(...T); d.rect(M, y, LW, 6.5, 'F');
    d.setFont('helvetica', 'bold'); d.setFontSize(8.5); d.setTextColor(255, 255, 255);
    d.text(`${++n}. ${limpa(titulo).toUpperCase()}`, M + 3, y + 4.4);
    y += 8.5;
  };
  const bloco = (titulo, txt) => { if (!txt) return; secao(titulo); texto(txt, { x: M + 2, larg: LW - 4 }); y += 1; };
  const tabela = (opts) => {
    d.autoTable({ startY: y, margin: { left: M, right: M, top: TOPO, bottom: H - FUNDO }, theme: 'plain',
      styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 1.6, textColor: ESC, lineColor: [226, 232, 240], lineWidth: { bottom: 0.2 } },
      headStyles: { fontStyle: 'bold', textColor: CINZA, fillColor: [240, 248, 248], fontSize: 8 },
      footStyles: { fontStyle: 'bold', textColor: T, fillColor: [230, 244, 244] }, ...opts });
    y = d.lastAutoTable.finalY + 3;
  };
  // cabeçalho
  if (logo) { try { d.addImage(logo, 'PNG', M, y, 48, 48 * 149 / 454); } catch (e) { /* sem logo */ } }
  else { d.setFont('helvetica', 'bold'); d.setFontSize(18); d.setTextColor(...T); d.text('ARPURO', M, y + 9); }
  const cab = (p.cabecalho && p.cabecalho.length ? p.cabecalho : ['Arpuro & Redemóvel, Lda', 'Av. Liberdade, 261B — 3700-153 S. João da Madeira', 'Tel: 256 833 111']);
  d.setFont('helvetica', 'bold'); d.setFontSize(9.5); d.setTextColor(...ESC); d.text(limpa(cab[0]), W - M, y + 3, { align: 'right' });
  d.setFont('helvetica', 'normal'); d.setFontSize(8.5); d.setTextColor(...CINZA);
  cab.slice(1).forEach((l, i) => d.text(limpa(l), W - M, y + 7.5 + i * 4, { align: 'right' }));
  d.setFont('helvetica', 'bold'); d.setTextColor(...T); d.text(`S. João da Madeira, ${fmtData(p.data || new Date())}`, W - M, y + 7.5 + (cab.length - 1) * 4 + 1, { align: 'right' });
  y += 20;
  d.setDrawColor(...T); d.setLineWidth(0.7); d.line(M, y, W - M, y); y += 6;
  // referência e cliente
  const yb = y;
  d.setFont('helvetica', 'bold'); d.setFontSize(7.5); d.setTextColor(150, 150, 150); d.text('REFERÊNCIA', M, y + 2);
  d.setFont('helvetica', 'bold'); d.setFontSize(11); d.setTextColor(...T); d.text(limpa(p.referencia || p.numero || ''), M, y + 7.5);
  d.setFont('helvetica', 'normal'); d.setFontSize(8); d.setTextColor(...CINZA); d.text(limpa(tip.label), M, y + 11.5);
  let yc = y + 2;
  d.setFont('helvetica', 'bold'); d.setFontSize(7.5); d.setTextColor(150, 150, 150); d.text('EXMOS. SENHORES', W - M, yc, { align: 'right' }); yc += 5.5;
  d.setFontSize(10.5); d.setTextColor(...ESC);
  for (const l of d.splitTextToSize(limpa(p.clienteNome), 95)) { d.text(l, W - M, yc, { align: 'right' }); yc += 4.6; }
  d.setFont('helvetica', 'normal'); d.setFontSize(8.5); d.setTextColor(...CINZA);
  for (const l of [p.morada, [p.codigoPostal, p.localidade].filter(Boolean).join(' '), p.clienteNif ? 'NIF: ' + p.clienteNif : '', p.clienteTelefone ? 'Tel: ' + p.clienteTelefone : '', p.clienteEmail].filter(Boolean)) {
    d.text(limpa(l), W - M, yc, { align: 'right' }); yc += 4;
  }
  y = Math.max(yb + 15, yc) + 3;
  if (p.assunto) {
    d.setFont('helvetica', 'bold'); d.setFontSize(7.5); d.setTextColor(150, 150, 150); d.text('PROJETO', M, y + 2); y += 4;
    const y0 = y;
    texto(p.assunto, { x: M + 4, larg: LW - 6 });
    d.setFillColor(...T); d.rect(M, y0, 1, y - y0, 'F');
    y += 2;
  }
  // 1. equipamentos
  if (eq.length) {
    secao('Equipamentos');
    const corpo = eq.map((l) => {
      const ds = Number(l.desconto) || 0, liq = Math.round((Number(l.preco) || 0) * (1 - ds / 100) * 100) / 100, op = !Number(l.qtd);
      return [op ? 'OPÇÃO' : q(l.qtd) + (l.unidade && l.unidade !== 'un' ? ' ' + l.unidade : 'x'), limpa(l.ref || '—'), limpa(l.descricao), eur(l.preco), ds ? q(ds) + '%' : '—', eur(liq), op ? '—' : eur(totalLinha(l))];
    });
    const pe = [];
    if (t.desconto > 0) { pe.push([{ content: 'PVP total tabela s/IVA', colSpan: 6, styles: { halign: 'right', textColor: CINZA, fontStyle: 'normal' } }, { content: eur(t.pvp), styles: { textColor: CINZA, fontStyle: 'normal', halign: 'right' } }]);
      pe.push([{ content: 'Desconto s/IVA', colSpan: 6, styles: { halign: 'right', textColor: CINZA, fontStyle: 'normal' } }, { content: '- ' + eur(t.desconto), styles: { textColor: CINZA, fontStyle: 'normal', halign: 'right' } }]); }
    pe.push([{ content: `Subtotal equipamentos${t.desconto > 0 ? ' c/desconto' : ''}`, colSpan: 6, styles: { halign: 'right' } }, { content: eur(t.equip), styles: { halign: 'right' } }]);
    tabela({ head: [['Qtd.', 'Referência', 'Descrição', 'PVP/un', 'Desc.', 'Líq./un', 'Total s/IVA']], body: corpo, foot: pe, showFoot: 'lastPage',
      columnStyles: { 0: { cellWidth: 13 }, 1: { cellWidth: 26, fontStyle: 'bold', textColor: T }, 3: { halign: 'right', cellWidth: 21 }, 4: { halign: 'right', cellWidth: 13 }, 5: { halign: 'right', cellWidth: 21 }, 6: { halign: 'right', cellWidth: 24, fontStyle: 'bold' } } });
  }
  // 2. instalação
  if (p.textoInstalacao || inst.length) {
    secao(p.tituloInstalacao || 'Instalação');
    if (p.textoInstalacao) { texto(p.textoInstalacao, { x: M + 2, larg: LW - 4, tam: 9 }); y += 1; }
    tabela({ body: inst.map((l) => [limpa(l.descricao) + (Number(l.qtd) !== 1 ? ` (${q(l.qtd)} ${l.unidade || ''} x ${eur(l.preco)})` : ''), eur(totalLinha(l))]),
      foot: [['Valor da proposta (instalação) s/IVA', { content: eur(t.instal), styles: { halign: 'right' } }]], showFoot: 'lastPage', columnStyles: { 1: { halign: 'right', cellWidth: 32, fontStyle: 'bold' } } });
  }
  // resumo financeiro
  secao('Resumo financeiro');
  const res = [];
  if (eq.length) res.push([`Total equipamentos${t.desconto > 0 ? ' c/desconto' : ''} s/IVA`, eur(t.equip)]);
  if (p.textoInstalacao || inst.length) res.push(['Total instalação s/IVA', eur(t.instal)]);
  res.push([{ content: 'Total s/IVA', styles: { fontStyle: 'bold', textColor: T } }, { content: eur(t.base), styles: { fontStyle: 'bold', textColor: T } }]);
  res.push([autoliq ? 'IVA (Autoliquidação)' : `IVA ${q(p.ivaTaxa)}%`, eur(t.iva)]);
  tabela({ body: res, foot: [[autoliq ? 'TOTAL (c/Autoliquidação de IVA)' : 'TOTAL c/IVA', { content: eur(t.total), styles: { halign: 'right' } }]], footStyles: { fillColor: T, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 11 },
    columnStyles: { 1: { halign: 'right', cellWidth: 40 } } });
  bloco('Garantia', p.garantia); bloco('Nota — Exclusões', p.exclusoes); bloco('IVA', IVA_TEXTO[autoliq ? 'autoliq' : 'normal']);
  bloco('Condições de pagamento', p.pagamento); bloco('Validade da proposta', p.validadeTexto || (p.validadeDias ? p.validadeDias + ' Dias.' : '')); bloco('Condições', p.condicoes);
  if (p.textoFinal) { y += 3; precisa(10); d.setDrawColor(...T); d.setLineWidth(0.5); d.line(M, y, W - M, y); y += 3; texto(p.textoFinal, { tam: 8.5, cor: [70, 70, 70], entre: 4 }); }
  // rodapé em todas as páginas
  const np = d.getNumberOfPages();
  for (let i = 1; i <= np; i++) {
    d.setPage(i); d.setFont('helvetica', 'normal'); d.setFontSize(7.5); d.setTextColor(...CINZA);
    d.text(`ARPURO & REDEMÓVEL, LDA · NIF 503198749 · ${limpa(p.referencia || p.numero || '')}`, M, 292);
    d.text(`Página ${i} de ${np}`, W - M, 292, { align: 'right' });
  }
  return d;
}
const nomePdfProposta = (p) => `Proposta ${String(p.referencia || p.numero || '').replace(/[^\w.\-]+/g, '_')}.pdf`;
