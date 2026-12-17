// ---------- Importar da ferramenta antiga (Arpuro Orçamentos, Google Drive) — só o Master ----------
// 1) Obrigatório: o índice (folha Google exportada em CSV: Timestamp, Referência, Cliente, Projeto, NIF, Tipologia, Total s/IVA,
//    Total c/IVA, Estado, Pagamento, Validade, Link Drive, Notas) → um orçamento por linha, com o resumo e o link do Drive.
// 2) Opcional: a pasta «Arpuro Orçamentos» descarregada do Drive (descompactada) → as propostas .html que trazem
//    <!--ORCAMENTO_DATA:{…}:ORCAMENTO_DATA--> ficam completas (linhas, textos, condições): dá para abrir, duplicar e gerar PDF.
// Os dados ficam só na base de dados (nunca no repositório). Id fixo «imp-<referência>»: repetir não duplica (os já importados
// são saltados).
function dataPt(t) {
  const s = String(t || '').trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0));
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0));
  return null;
}
function numPt(v) {
  let s = String(v ?? '').replace(/[€\s\u00a0]/g, '');
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  return Number(s) || 0;
}
const ESTADO_ANTIGO = { rascunho: 'Rascunho', enviado: 'Enviado', aprovado: 'Aceite', aceite: 'Aceite', faturado: 'Aceite', rejeitado: 'Rejeitado', recusado: 'Rejeitado', anulado: 'Anulado' };
function tipologiaDe(ref, texto) {
  const m = /^ARP-(INS|MAN|AT|PAC)\b/i.exec(ref || '');
  if (m) return m[1].toUpperCase();
  const t = normalizar(texto || '');
  return t.includes('manut') ? 'MAN' : t.includes('assist') ? 'AT' : t.includes('autoriz') || t.includes('compra') ? 'PAC' : 'INS';
}
// proposta .html da ferramenta antiga → dados completos (ou null)
function lerPropostaAntiga(html, escaloes) {
  const m = /<!--ORCAMENTO_DATA:([\s\S]*?):ORCAMENTO_DATA-->/.exec(html);
  if (!m) return null;
  let d;
  try { d = JSON.parse(m[1].replace(/-- >/g, '-->')); } catch (e) { return null; }
  const id = () => Math.random().toString(36).slice(2, 10);
  const linhas = [
    ...(d.cart || []).map((i) => ({ id: id(), grupo: 'eq', tipo: 'catalogo', ref: String(i.ref || ''), descricao: String(i.desc || i.ref || ''), qtd: Number(i.qty) || 0, unidade: 'un',
      preco: Number(i.price) || 0, desconto: i.discOverride != null ? Number(i.discOverride) || 0 : descontoEscalao(Number(i.price) || 0, escaloes), custo: null })),
    ...(d.customEquips || []).map((r) => ({ id: id(), grupo: 'eq', tipo: 'livre', ref: String(r.ref || ''), descricao: String(r.desc || ''), qtd: Number(r.qty) || 0, unidade: 'un', preco: Number(r.price) || 0, desconto: Number(r.disc) || 0, custo: null })),
    ...(d.instRows || []).map((r) => ({ id: id(), grupo: 'inst', tipo: 'livre', ref: '', descricao: String(r.label || ''), qtd: 1, unidade: 'vg', preco: Number(r.price) || 0, desconto: 0, custo: null })),
  ];
  const autoliq = d.condIva === 'autoliq';
  return {
    referencia: String(d.ref || ''), data: d.dataOrcamento ? dataPt(d.dataOrcamento) : null, tipologia: tipologiaDe(d.ref, d.tipologia),
    clienteNome: String(d.cliente || ''), morada: String(d.morada || ''), clienteNif: String(d.nif || ''), clienteTelefone: String(d.telefone || d.tel || ''), clienteEmail: String(d.email || ''),
    assunto: String(d.descricao || d.desc || ''), textoInstalacao: String(d.condInstText || d.instText || ''), garantia: String(d.condGarantia || d.garantia || ''), exclusoes: String(d.condExclusoes || d.exclusoes || ''),
    ivaRegime: autoliq ? 'autoliq' : 'normal', ivaTaxa: autoliq ? 0 : 23, pagamento: String(d.condPagamento || d.pagamento || ''),
    validadeDias: parseInt(String(d.condValidade || d.validade || ''), 10) || 0, textoFinal: String(d.condFinal || d.footer || ''), linhas,
  };
}
async function importarAntigos(csvFich, htmlFichs, aviso) {
  const ls = lerCSV((await csvFich.text()).replace(/^\uFEFF/, ''));
  const cab = (ls.shift() || []).map((h) => normalizar(h).replace(/[^a-z0-9/]+/g, ' ').trim());
  const col = (...nomes) => cab.findIndex((h) => nomes.some((n) => h === n || h.startsWith(n)));
  const ci = { data: col('timestamp', 'data'), ref: col('referencia'), cli: col('cliente'), proj: col('projeto'), nif: col('nif'), tip: col('tipologia', 'tipo'), base: col('total s/iva'),
    total: col('total c/iva'), est: col('estado'), pag: col('pagamento'), val: col('validade'), link: col('link drive', 'link'), notas: col('notas') };
  if (ci.ref < 0 || ci.cli < 0) throw new Error('O CSV não tem as colunas «Referência» e «Cliente» (exporte o separador do índice da ferramenta antiga).');
  const cf = await lerCfgOrc();
  const completos = new Map();
  let lidos = 0;
  for (const f of htmlFichs || []) {
    if (!/\.html?$/i.test(f.name)) continue;
    lidos++;
    const c = lerPropostaAntiga(await f.text(), escaloesCfg(cf));
    if (c && c.referencia) completos.set(c.referencia, c);
  }
  aviso(`A importar ${ls.length} orçamentos${lidos ? ` (${completos.size} de ${lidos} propostas do Drive com o detalhe)` : ''}…`);
  // clientes da plataforma pelo NIF (uma leitura por NIF)
  const porNif = {};
  const nifs = [...new Set(ls.map((l) => String(l[ci.nif] || '').replace(/\D/g, '')).filter((x) => x.length >= 9))];
  for (const n of nifs) {
    try { const s = await getDocs(query(collection(db, 'clientes'), where('nif', '==', n), limit(1))); if (!s.empty) porNif[n] = { id: s.docs[0].id, ...s.docs[0].data() }; } catch (e) { /* sem cliente */ }
  }
  let novos = 0, saltados = 0, comDetalhe = 0;
  const docs = [];
  for (const l of ls) {
    const ref = String(l[ci.ref] || '').trim();
    if (!ref) continue;
    const idDoc = 'imp-' + ref.replace(/[^\w-]+/g, '_').slice(0, 120);
    try { if ((await getDoc(doc(db, 'orcamentos', idDoc))).exists()) { saltados++; continue; } } catch (e) { /* segue */ }
    const c = completos.get(ref);
    const nif = String((c && c.clienteNif) || l[ci.nif] || '').replace(/\D/g, '');
    const cli = porNif[nif];
    const data = (c && c.data) || dataPt(l[ci.data]) || new Date();
    const estado = ESTADO_ANTIGO[normalizar(l[ci.est] || '').trim()] || 'Rascunho';
    const base = numPt(l[ci.base]), total = numPt(l[ci.total]);
    const d = {
      formato: 'arp', importado: true, linkDrive: ci.link >= 0 ? String(l[ci.link] || '') : '', estadoAntigo: String(l[ci.est] || ''),
      referencia: ref, numero: ref, tipologia: (c && c.tipologia) || tipologiaDe(ref, l[ci.tip]),
      clienteId: cli ? cli.id : '', clienteNome: (cli && cli.nome) || (c && c.clienteNome) || String(l[ci.cli] || ''), clienteNif: nif || String(l[ci.nif] || ''),
      clienteEmail: (c && c.clienteEmail) || (cli && cli.email) || '', clienteTelefone: (c && c.clienteTelefone) || '', morada: (c && c.morada) || (cli && cli.morada) || '',
      codigoPostal: (cli && cli.codigoPostal) || '', localidade: (cli && cli.localidade) || '',
      assunto: (c && c.assunto) || String(l[ci.proj] || ''), introducao: '', textoInstalacao: c ? c.textoInstalacao : '', linhas: c ? c.linhas : [],
      ivaRegime: c ? c.ivaRegime : (base && Math.abs(total - base) < 0.01 ? 'autoliq' : 'normal'), ivaTaxa: c ? c.ivaTaxa : (base && Math.abs(total - base) < 0.01 ? 0 : 23),
      totalBase: base, total: c ? totaisProposta(c.linhas, c.ivaTaxa).total : total,
      validadeDias: (c && c.validadeDias) || parseInt(String(l[ci.val] || ''), 10) || 0, validade: Timestamp.fromDate(addDias(inicioDia(data), (c && c.validadeDias) || parseInt(String(l[ci.val] || ''), 10) || 30)),
      pagamento: (c && c.pagamento) || String(l[ci.pag] || ''), garantia: c ? c.garantia : '', exclusoes: c ? c.exclusoes : '', condicoes: '', textoFinal: c ? c.textoFinal : '',
      notasInternas: ci.notas >= 0 ? String(l[ci.notas] || '') : '', estado, codigo: '', folhaId: '', folhaNumero: '',
      pesquisa: tokensPesquisa(ref, (cli && cli.nome) || String(l[ci.cli] || ''), nif, (c && c.assunto) || String(l[ci.proj] || '')).slice(0, 200),
      criadoEm: Timestamp.fromDate(data), criadoPor: sessao.uid, criadoPorNome: 'Importado da ferramenta antiga', atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
    };
    if (c) comDetalhe++;
    docs.push([idDoc, d]);
    novos++;
  }
  for (let i = 0; i < docs.length; i += 200) {
    const b = writeBatch(db);
    docs.slice(i, i + 200).forEach(([idDoc, d]) => b.set(doc(db, 'orcamentos', idDoc), d));
    await b.commit();
  }
  return { novos, saltados, comDetalhe };
}
