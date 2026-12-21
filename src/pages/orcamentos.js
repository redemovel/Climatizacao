// Orçamentos (só o Master: têm preços e custos). Fluxo: Rascunho → Enviado (email com link para a página pública) →
// Aceite / Rejeitado (resposta do cliente na página, ou registada à mão) → folha de obra. Anulado: retirado.
// orcamentos/{id}: documento interno (com custos). propostas/{código}: cópia congelada para o cliente (sem custos).
const sessao = await iniciarPagina({ perfis: ['master'] });

let sep = new URLSearchParams(location.search).get('s') || 'Enviado';
let lista = [];
let cursor = null;
let atual = null;

$$('#sep button').forEach((b) => b.onclick = () => { sep = b.dataset.s; history.replaceState({}, '', pagina('orcamentos', { s: sep })); carregarLista(); });
$('#btnNovo').onclick = () => abrirEditor(null);
$('#btnCfg').onclick = () => configurarOrc();
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarLista(true));

// número a mostrar: a referência no formato da ferramenta Arpuro Orçamentos (ARP-PAC-ssMM-DDmm); ORC-AAAA-NNNN fica só interno
// totais: das linhas; importados só com o resumo (sem linhas) usam os totais do índice da ferramenta antiga
function totaisOrc(o) {
  if ((o.linhas || []).length || !o.importado) return totaisProposta(o.linhas, o.ivaTaxa);
  const base = Number(o.totalBase) || 0, total = Number(o.total) || base;
  return { base, iva: Math.round((total - base) * 100) / 100, total };
}
const numOrc = (o) => (o && (o.referencia || o.numero)) || '';

function codigoAleatorio() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => a[x % a.length]).join('');
}
function linkProposta(codigo) { return new URL('proposta' + (ENV === 'dev' ? '-dev' : '') + '.html?c=' + codigo, location.href).href; }
function estadoVisivel(o) { return o.estado === 'Enviado' && o.validade && paraData(o.validade) < inicioDia(new Date()) ? 'Expirado' : o.estado; }
function badgeOrc(o) {
  const e = estadoVisivel(o);
  const cls = { Rascunho: 'estado-por-agendar', Enviado: 'estado-agendada', Aceite: 'estado-concluida', Rejeitado: 'estado-pendente', Anulado: 'estado-anulada', Expirado: 'estado-pendente' }[e] || '';
  return `<span class="badge ${cls}" id="detEstado">${esc(e)}</span>`;
}

// ---------- Lista ----------
async function carregarLista(mais = false) {
  $$('#sep button').forEach((b) => b.classList.toggle('ativo', b.dataset.s === sep));
  contarPedidos();
  $('#arquivo').classList.toggle('oculto', sep !== 'arquivo');
  if (sep === 'arquivo') { $('#maisWrap').classList.add('oculto'); return carregarArquivo(); }
  if (sep === 'pedidos') { $('#maisWrap').classList.add('oculto'); return listarPedidos(); }
  if (!mais) { lista = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  try {
    const c = [where('estado', '==', sep), orderBy('criadoEm', 'desc')];
    if (cursor) c.push(startAfter(cursor));
    c.push(limit(PAGINA_TAM));
    const snap = await getDocs(query(collection(db, 'orcamentos'), ...c));
    let novos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (sep === 'Enviado') novos = await sincronizarRespostas(novos);
    lista = lista.concat(novos);
    cursor = snap.docs[snap.docs.length - 1] || cursor;
    $('#maisWrap').classList.toggle('oculto', snap.docs.length < PAGINA_TAM);
    $('#lista').innerHTML = lista.length ? lista.map((o) => `
      <a class="lista-item" href="${pagina('orcamentos', { id: o.id })}" data-id="${esc(o.id)}">
        <div class="li-topo"><span class="li-titulo">${esc(o.referencia || o.numero)} · ${esc(o.clienteNome)}</span>${badgeOrc(o).replace(' id="detEstado"', '')}</div>
        <div class="li-sub">${esc(o.assunto || '')}</div>
        <div class="li-meta"><b>${esc(eurP(totaisOrc(o).total))}</b> ${o.ivaRegime === 'autoliq' ? 'autoliq.' : 'c/IVA'}${o.folhaNumero ? ' · ' + esc(nFO(o.folhaNumero)) : ''}
          ${o.estado === 'Enviado' ? ` · ${o.vistoEm ? 'visto ' + esc(fmtDataHora(o.vistoEm)) : 'ainda não visto'}` : ''}
          ${o.envio && o.envio.estado === 'Erro' ? ' · <span class="txt-erro">email não enviado</span>' : ''}</div>
      </a>`).join('') : '<div class="vazio">Nada neste estado.</div>';
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
// ---------- Arquivo: todos os orçamentos do ano, com pesquisa, totais, estado, duplicar e PDF ----------
let arq = { ano: null, lista: [], fim: true, ult: null };
const ANO_ATUAL = new Date().getFullYear();
let arqIniciado = false;
function iniciarArquivo() {
  if (arqIniciado) return;
  arqIniciado = true;
  const anos = [];
  for (let a = ANO_ATUAL; a >= 2024; a--) anos.push(a);
  $('#fAno').innerHTML = anos.map((a) => `<option value="${a}">${a}</option>`).join('');
  $('#fTip').innerHTML = '<option value="">Todas</option>' + Object.entries(TIPOLOGIAS_ORC).map(([k, t]) => `<option value="${k}">${esc(k === 'PAC' ? 'Autorização de compra' : t.label)}</option>`).join('');
  ['#fCli', '#fProj'].forEach((k) => $(k).oninput = () => renderArquivo());
  ['#fTip', '#fEst'].forEach((k) => $(k).onchange = () => renderArquivo());
  $('#fAno').onchange = () => carregarArquivo();
  $('#fLimpar').onclick = () => { $('#fCli').value = ''; $('#fProj').value = ''; $('#fTip').value = ''; $('#fEst').value = ''; renderArquivo(); };
}
async function carregarArquivo(mais = false) {
  iniciarArquivo();
  const ano = Number($('#fAno').value) || ANO_ATUAL;
  if (!mais || arq.ano !== ano) { arq = { ano, lista: [], fim: false, ult: null }; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  try {
    const c = [where('criadoEm', '>=', Timestamp.fromDate(new Date(ano, 0, 1))), where('criadoEm', '<', Timestamp.fromDate(new Date(ano + 1, 0, 1))), orderBy('criadoEm', 'desc')];
    if (arq.ult) c.push(startAfter(arq.ult));
    c.push(limit(200));
    const snap = await getDocs(query(collection(db, 'orcamentos'), ...c));
    arq.lista = arq.lista.concat(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    arq.ult = snap.docs[snap.docs.length - 1] || arq.ult;
    arq.fim = snap.docs.length < 200;
    renderArquivo();
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
function filtrosArquivo() {
  const cli = normalizar($('#fCli').value), proj = normalizar($('#fProj').value), tip = $('#fTip').value, est = $('#fEst').value;
  return arq.lista.filter((o) => (!cli || normalizar(`${o.clienteNome} ${o.clienteNif || ''}`).includes(cli))
    && (!proj || normalizar(`${o.assunto || ''} ${o.referencia || ''} ${o.numero || ''}`).includes(proj))
    && (!tip || o.tipologia === tip) && (!est || estadoVisivel(o) === est));
}
function renderArquivo() {
  const l = filtrosArquivo();
  const val = l.filter((o) => o.estado !== 'Anulado');
  const base = val.reduce((s, o) => s + totaisOrc(o).base, 0);
  $('#arqTiles').innerHTML = `<div class="arq-tile"><small>Orçamentos</small><b id="arqTotal">${l.length}${arq.fim ? '' : '+'}</b></div>
    <div class="arq-tile"><small>Aceites</small><b>${l.filter((o) => o.estado === 'Aceite').length}</b></div>
    <div class="arq-tile"><small>Pendentes</small><b>${l.filter((o) => ['Rascunho', 'Enviado'].includes(o.estado)).length}</b></div>
    <div class="arq-tile"><small>Valor s/IVA (sem anulados)</small><b id="arqValor">${esc(eurP(base))}</b></div>`;
  const opcoesEstado = (o) => {
    const e = estadoVisivel(o);
    const prox = o.estado === 'Rascunho' ? ['Anulado'] : o.estado === 'Enviado' ? ['Aceite', 'Rejeitado', 'Anulado'] : [];
    const nome = (x) => (x === 'Rejeitado' ? 'Não aceite' : x);
    return `<select data-est="${esc(o.id)}" ${prox.length ? '' : 'disabled'} aria-label="Estado"><option value="">${esc(nome(e))}</option>${prox.map((x) => `<option value="${x}">→ ${esc(nome(x))}</option>`).join('')}</select>`;
  };
  $('#lista').innerHTML = (l.length ? `<div style="overflow-x:auto"><table class="arq-tab"><thead><tr><th>Data</th><th>Referência</th><th>Cliente</th><th>Projeto</th><th>Tipo</th><th class="num">Total s/IVA</th><th class="num">Total c/IVA</th><th>Estado</th><th>Ações</th></tr></thead><tbody>
    ${l.map((o) => { const t = totaisOrc(o); const tp = TIPOLOGIAS_ORC[o.tipologia]; return `<tr data-o="${esc(o.id)}">
      <td data-l="Data">${esc(fmtData(o.criadoEm))}</td>
      <td data-l="Referência"><a class="arq-ref" href="${pagina('orcamentos', { id: o.id })}" data-id="${esc(o.id)}">${esc(numOrc(o))}</a></td>
      <td data-l="Cliente">${esc(o.clienteNome)}${o.clienteNif ? `<br><span class="muted" style="font-size:.78rem">NIF ${esc(o.clienteNif)}</span>` : ''}</td>
      <td data-l="Projeto"><div class="arq-proj" title="${esc(o.assunto || '')}">${esc(o.assunto || '')}</div></td>
      <td data-l="Tipo">${tp ? `<span class="arq-chip t-${esc(o.tipologia)}">${esc(o.tipologia === 'PAC' ? 'Autorização de compra' : tp.label)}</span>` : '—'}</td>
      <td data-l="Total s/IVA" class="num">${esc(eurP(t.base))}</td>
      <td data-l="Total c/IVA" class="num">${esc(eurP(t.total))}${o.ivaRegime === 'autoliq' ? ' <span class="muted">(autoliq.)</span>' : ''}</td>
      <td data-l="Estado">${opcoesEstado(o)}</td>
      <td data-l="Ações"><div class="arq-bts">${o.importado && !(o.linhas || []).length ? (o.linkDrive && /^https:\/\//.test(o.linkDrive) ? `<a class="btn btn-peq" href="${esc(o.linkDrive)}" target="_blank" rel="noopener" title="Abrir no Drive">Drive</a>` : '') : `<button class="btn btn-peq" data-dup="${esc(o.id)}" title="Duplicar" aria-label="Duplicar">⧉</button><button class="btn btn-peq" data-pdf="${esc(o.id)}" title="Imprimir / PDF">PDF</button>`}</div></td>
    </tr>`; }).join('')}</tbody></table></div>` : '<div class="vazio">Nenhum orçamento com estes filtros.</div>')
    + (arq.fim ? '' : '<div class="mais"><button class="btn" id="arqMais">Carregar mais</button></div>');
  const porId = (id) => arq.lista.find((o) => o.id === id);
  $$('[data-dup]').forEach((b) => b.onclick = () => duplicar(porId(b.dataset.dup)));
  $$('[data-pdf]').forEach((b) => b.onclick = () => { atual = porId(b.dataset.pdf); if (atual.formato === 'arp') descarregarPdf(b); else imprimir(); });
  $$('[data-est]').forEach((sel) => sel.onchange = () => {
    const o = porId(sel.dataset.est), v = sel.value;
    sel.value = '';
    if (!v) return;
    atual = o;
    const depois = () => carregarArquivo();
    if (v === 'Aceite') respostaManual(true, depois);
    else if (v === 'Rejeitado') respostaManual(false, depois);
    else if (v === 'Anulado') anular(null, depois);
  });
  if ($('#arqMais')) $('#arqMais').onclick = () => comBotao($('#arqMais'), () => carregarArquivo(true));
}
// Duplicar: para o mesmo cliente (nova versão da referência: …_V1, _V2…) ou para outro cliente (referência nova)
async function duplicar(o) {
  const base = (o.referencia || '').replace(/_V\d+$/, '');
  const c = abrirModal('Duplicar ' + numOrc(o), `
    <div class="acoes" style="flex-direction:column;align-items:stretch">
      ${base ? `<button class="btn btn-primario" id="dMesmo">Mesmo cliente — nova versão (${esc(base)}_V…)</button>` : ''}
      <button class="btn" id="dOutro">Outro cliente — referência nova</button></div>
    <div class="msg-erro" id="dErro"></div>`);
  const copia = (extra) => ({ ...o, id: null, numero: '', estado: 'Rascunho', codigo: '', envio: null, enviadoPara: '', vistoEm: null, respostaNome: '', respostaNota: '', respostaNE: '', respondidoEm: null, folhaId: '', folhaNumero: '', ...extra });
  if ($('#dMesmo', c)) $('#dMesmo', c).onclick = () => comBotao($('#dMesmo', c), async () => {
    try {
      const snap = await getDocs(query(collection(db, 'orcamentos'), where('referencia', '>=', base), where('referencia', '<=', base + '_V\uf8ff'), limit(100)));
      let v = 0;
      for (const d of snap.docs) { const m = /_V(\d+)$/.exec(d.data().referencia || ''); if (m) v = Math.max(v, Number(m[1])); }
      fecharModal();
      abrirEditor(copia({ referencia: `${base}_V${v + 1}`, versaoDe: o.id }));
    } catch (e) { $('#dErro', c).textContent = erroFirebase(e); }
  });
  $('#dOutro', c).onclick = () => { fecharModal(); abrirEditor(copia({ referencia: '', clienteId: '', clienteNome: '', clienteNif: '', clienteEmail: '', clienteTelefone: '', morada: '', codigoPostal: '', localidade: '', folhaId: '', folhaNumero: '' })); };
}

// a resposta do cliente fica na proposta pública: traz para o orçamento (a PontePHC também o faz e avisa por email)
async function sincronizarRespostas(l) {
  return Promise.all(l.map(async (o) => {
    if (!o.codigo) return o;
    try {
      const s = await getDoc(doc(db, 'propostas', o.codigo));
      if (!s.exists()) return o;
      const p = s.data();
      const alt = {};
      if (p.vistoEm && !o.vistoEm) alt.vistoEm = p.vistoEm;
      if (['Aceite', 'Rejeitado'].includes(p.estado) && o.estado === 'Enviado') Object.assign(alt, { estado: p.estado, respostaNome: p.respostaNome || '', respostaNota: p.respostaNota || '', respostaNE: p.respostaNE || '', respondidoEm: p.respondidoEm || Timestamp.now() });
      if (Object.keys(alt).length) { await updateDoc(doc(db, 'orcamentos', o.id), alt); return { ...o, ...alt }; }
    } catch (e) { /* mantém */ }
    return o;
  }));
}
// pedidos de orçamento: folhas pendentes com motivo «Orçamento» ainda sem orçamento
let pedidos = null;
async function lerPedidos() {
  if (!pedidos) {
    const snap = await getDocs(query(collection(db, 'folhas'), where('estado', '==', 'Pendente'), orderBy('criadoEm', 'desc'), limit(50)));
    pedidos = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((f) => f.pendencia && f.pendencia.motivo === 'Orçamento' && !f.orcamentoId);
  }
  return pedidos;
}
async function contarPedidos() { try { $('#nPedidos').textContent = (await lerPedidos()).length; } catch (e) { $('#nPedidos').textContent = '?'; } }
async function listarPedidos() {
  try {
    const l = await lerPedidos();
    $('#lista').innerHTML = '<p class="muted" style="margin-top:0">Folhas pendentes à espera de orçamento (pedido do técnico ou do backoffice).</p>' + (l.length ? l.map((f) => `
      <div class="lista-item b-pendente"><div class="li-topo"><a class="li-titulo" href="${pagina('folhas', { id: f.id })}">${esc(nFO(f.numero))} · ${esc(f.clienteNome)}</a>
        <button class="btn btn-peq btn-primario" data-pedido="${esc(f.id)}">Criar orçamento</button></div>
        <div class="li-sub">${esc(f.descricao || '')}</div>
        ${f.pendencia.nota ? `<div class="li-meta">Nota: ${esc(f.pendencia.nota)} — ${esc(f.pendencia.nome || '')}</div>` : ''}</div>`).join('') : '<div class="vazio">Sem pedidos de orçamento.</div>');
    $$('[data-pedido]').forEach((b) => b.onclick = () => abrirEditor(null, l.find((f) => f.id === b.dataset.pedido)));
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
$('#lista').addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-id]');
  if (!a || ev.metaKey || ev.ctrlKey) return;
  ev.preventDefault();
  irPara({ id: a.dataset.id });
});
function irPara(params) { history.pushState({}, '', pagina('orcamentos', params)); rota(); }
window.addEventListener('popstate', rota);
function rota() {
  const p = new URLSearchParams(location.search);
  fecharModal();
  if (p.get('id')) { abrirDetalhe(p.get('id')); return; }
  // novo orçamento a partir de uma folha de obra (botão «+ Orçamento» na folha)
  if (p.get('folha')) {
    getDoc(doc(db, 'folhas', p.get('folha'))).then((s) => {
      if (!s.exists()) { toast('Folha não encontrada.', 'erro'); irPara({}); return; }
      abrirEditor(null, { id: s.id, ...s.data() });
    }).catch((e) => toast(erroFirebase(e), 'erro'));
    return;
  }
  $('#vDetalhe').classList.add('oculto');
  $('#vLista').classList.remove('oculto');
  carregarLista();
}

// ---------- Detalhe ----------
async function abrirDetalhe(id) {
  $('#vLista').classList.add('oculto');
  const v = $('#vDetalhe');
  v.classList.remove('oculto');
  v.innerHTML = '<div class="vazio">A carregar…</div>';
  try {
    const s = await getDoc(doc(db, 'orcamentos', id));
    if (!s.exists()) { v.innerHTML = '<div class="vazio">Orçamento não encontrado.</div>'; return; }
    atual = (await sincronizarRespostas([{ id: s.id, ...s.data() }]))[0];
    renderDetalhe();
  } catch (e) { v.innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
function margem(o) {
  const linhas = o.linhas || [];
  if (!linhas.some((l) => l.custo != null && l.custo !== '')) return null;
  const venda = linhas.reduce((s, l) => s + totalLinha(l), 0);
  const custo = linhas.reduce((s, l) => s + (Number(l.custo) || 0) * (Number(l.qtd) || 0), 0);
  return { venda, custo, margem: venda - custo, pct: venda ? ((venda - custo) / venda) * 100 : 0 };
}
function renderDetalhe() {
  const o = atual;
  const e = estadoVisivel(o);
  const t = totaisOrc(o);
  const m = margem(o);
  const v = $('#vDetalhe');
  v.innerHTML = `
    <button class="voltar" id="btnVoltar">‹ Orçamentos</button>
    <div class="cartao">
      <div class="det-cab"><div><h1 id="detNumero">${esc(numOrc(o))}</h1>${o.referencia ? `<span class="muted" id="detRef">${esc(o.numero)}</span> · ` : ''}<span class="muted">${esc(o.assunto || '')}</span></div><div>${badgeOrc(o)}</div></div>
      <dl class="dl">
        <div><dt>Cliente</dt><dd>${esc(o.clienteNome)}${!o.clienteId ? ' <span class="badge" id="detSemFicha">sem ficha</span>' : ''}${o.clienteNif ? `<br><span class="muted">NIF ${esc(o.clienteNif)}</span>` : ''}</dd></div>
        <div><dt>Total</dt><dd><b>${esc(eurP(t.total))}</b> <span class="muted">(${esc(eurP(t.base))} s/IVA · ${esc(notaIva(o))})</span>
          ${m ? `<br><span class="muted" id="detMargem">Custo ${esc(eurP(m.custo))} · margem ${esc(eurP(m.margem))} (${esc(m.pct.toFixed(0))}%)</span>` : ''}</dd></div>
        <div><dt>Validade</dt><dd>${esc(o.validade ? fmtData(o.validade) : '—')}</dd></div>
        ${o.folhaId ? `<div><dt>Folha de obra</dt><dd><a href="${pagina('folhas', { id: o.folhaId })}" id="detFolha">${esc(nFO(o.folhaNumero))}</a></dd></div>` : ''}
        ${o.envio ? `<div><dt>Email</dt><dd>${o.envio.estado === 'Enviado' ? `Enviado para ${esc(o.envio.para)} em ${esc(fmtDataHora(o.envio.em))}` : o.envio.estado === 'Erro' ? `<span class="txt-erro">Não enviado: ${esc(o.envio.erro || '')}</span>` : esc(o.envio.estado)}</dd></div>`
          : o.enviadoPara ? `<div><dt>Email</dt><dd>A enviar para ${esc(o.enviadoPara)}…</dd></div>` : ''}
        ${o.estado === 'Enviado' ? `<div><dt>Cliente abriu</dt><dd>${o.vistoEm ? esc(fmtDataHora(o.vistoEm)) : 'Ainda não'}</dd></div>` : ''}
        ${o.respostaNome ? `<div class="desc-destaque"><dt>Resposta</dt><dd id="detResposta">${esc(o.estado)} por <b>${esc(o.respostaNome)}</b>${o.respondidoEm ? ' em ' + esc(fmtDataHora(o.respondidoEm)) : ''}
          ${o.respostaNE ? `<br>Nota de encomenda: <b>${esc(o.respostaNE)}</b>` : ''}${o.respostaNota ? `<br>«${esc(o.respostaNota)}»` : ''}</dd></div>` : ''}
        ${o.notasInternas ? `<div><dt>Notas internas</dt><dd style="white-space:pre-wrap">${esc(o.notasInternas)}</dd></div>` : ''}
      </dl>
      <div class="acoes" style="flex-wrap:wrap">
        ${['Rascunho', 'Enviado'].includes(o.estado) && (!o.importado || (o.linhas || []).length) ? '<button class="btn" id="btnEditar">Editar</button>' : ''}
        ${['Rascunho', 'Enviado'].includes(o.estado) && (!o.importado || (o.linhas || []).length) ? `<button class="btn btn-primario" id="btnEnviar">${o.estado === 'Rascunho' ? 'Enviar ao cliente' : 'Reenviar'}</button>` : ''}
        ${o.codigo ? '<button class="btn" id="btnLink">Copiar link</button>' : ''}
        ${o.formato === 'arp' && (o.linhas || []).length ? '<button class="btn" id="btnPdf">Descarregar PDF</button>' : ''}
        ${(o.linhas || []).length || !o.importado ? '<button class="btn" id="btnImprimir">Imprimir</button>' : ''}
        ${o.estado === 'Enviado' ? '<button class="btn" id="btnAceiteManual">Aceite (por telefone/email)</button><button class="btn" id="btnRejeitadoManual">Não aceite</button>' : ''}
        ${!o.folhaId && !['Anulado', 'Rejeitado'].includes(o.estado) ? `<button class="btn ${o.estado === 'Aceite' ? 'btn-primario' : ''}" id="btnCriarFolha">Criar folha de obra</button><button class="btn" id="btnAssociarFolha">Associar a uma FO</button>` : ''}
        ${o.estado === 'Aceite' && o.folhaId ? '<button class="btn btn-primario" id="btnRetomar">Retomar a folha</button>' : ''}
        ${!o.importado || (o.linhas || []).length ? '<button class="btn" id="btnDuplicar">Duplicar</button>' : ''}
        ${['Rascunho', 'Enviado'].includes(o.estado) ? '<button class="btn btn-perigo" id="btnAnular">Anular</button>' : ''}
      </div>
    </div>
    ${o.importado ? `<div class="aviso-concl" id="detImportado">Importado da ferramenta antiga${o.estadoAntigo ? ` (estado lá: ${esc(o.estadoAntigo)})` : ''}.${(o.linhas || []).length ? '' : ' Só o resumo: a proposta completa está no Drive.'}
      ${o.linkDrive && /^https:\/\//.test(o.linkDrive) ? ` <a href="${esc(o.linkDrive)}" target="_blank" rel="noopener">Abrir no Drive</a>` : ''}</div>` : ''}
    ${(o.linhas || []).length || !o.importado ? `<div class="cartao" style="padding:0;overflow-x:auto">${htmlProposta({ ...o, data: o.enviadoEm || o.criadoEm })}</div>` : ''}`;
  $('#btnVoltar').onclick = () => { if (history.length > 1) history.back(); else irPara({}); };
  const on = (id, fn) => { const b = $('#' + id); if (b) b.onclick = () => fn(b); };
  on('btnEditar', () => abrirEditor(atual));
  on('btnEnviar', () => enviar());
  on('btnLink', async () => { try { await navigator.clipboard.writeText(linkProposta(atual.codigo)); toast('Link copiado.', 'ok'); } catch (e) { prompt('Link da proposta:', linkProposta(atual.codigo)); } });
  on('btnAceiteManual', () => respostaManual(true));
  on('btnRejeitadoManual', () => respostaManual(false));
  on('btnCriarFolha', () => criarFolhaDoOrcamento());
  on('btnAssociarFolha', () => associarFolha());
  on('btnRetomar', (b) => retomarFolha(b));
  on('btnImprimir', () => imprimir());
  on('btnPdf', (b) => descarregarPdf(b));
  on('btnDuplicar', () => duplicar(atual));
  on('btnAnular', (b) => anular(b));
  window.scrollTo(0, 0);
}

// ---------- Editor ----------
let precos = null;
async function tabelaPrecos() { if (!precos) { try { const s = await getDoc(doc(db, 'config', 'precosHora')); precos = s.exists() ? s.data() : { linhas: [] }; } catch (e) { precos = { linhas: [] }; } } return precos; }

// configuração das propostas (só o Master; fica em config/orcamentos, fora do código público): texto final/assinatura
let cfgOrc = null;
async function lerCfgOrc() { if (!cfgOrc) { try { const s = await getDoc(doc(db, 'config', 'orcamentos')); cfgOrc = s.exists() ? s.data() : {}; } catch (e) { cfgOrc = {}; } } return cfgOrc; }
async function configurarOrc() {
  const [cf, cat] = await Promise.all([lerCfgOrc(), lerCatalogo()]);
  const c = abrirModal('Configuração das propostas', `
    <label class="campo"><span>Texto final / assinatura (vai no fim de todas as propostas novas)</span><textarea id="cfFinal" rows="12">${esc(cf.textoFinal || '')}</textarea></label>
    <label class="campo"><span>Escalões de desconto do catálogo (PVP até : %)</span><input id="cfEsc" value="${esc(escaloesTexto(escaloesCfg(cf)))}" placeholder="1000:5; 1200:6; resto:15"></label>
    <div class="campo"><span>Tabela de equipamentos</span>
      <p class="muted" style="margin:0 0 6px" id="cfCat">${cat.produtos.length ? `${esc(String(cat.produtos.length))} produtos (${esc((cat.separadores || []).join(', '))})${cat.atualizadoEm ? ' · importada em ' + esc(fmtDataHora(cat.atualizadoEm)) : ''}` : 'Ainda não importada.'}</p>
      <input type="file" id="cfFich" accept=".json,.csv,text/csv,application/json">
      <p class="muted" style="font-size:.8rem;margin:4px 0 0">JSON preparado pelo Claude ou CSV exportado da folha (colunas Tab, Subcategoria, Referência, Descrição, Preço). Substitui a tabela toda.</p></div>
    <div class="campo"><span>Importar orçamentos da ferramenta antiga (Drive)</span>
      <label class="muted" style="font-size:.85rem">1. Índice em CSV (obrigatório)<input type="file" id="impCsv" accept=".csv,text/csv"></label>
      <label class="muted" style="font-size:.85rem;display:block;margin-top:6px">2. Pasta «Arpuro Orçamentos» descarregada do Drive e descompactada (opcional: traz as linhas completas)<input type="file" id="impPasta" webkitdirectory multiple></label>
      <div class="acoes" style="justify-content:flex-start;margin-top:6px"><button class="btn" id="impOk">Importar</button></div>
      <p class="muted" id="impMsg" style="font-size:.85rem;margin:4px 0 0">Os já importados são saltados: pode repetir.</p></div>
    <div class="msg-erro" id="cfErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="cfOk">Guardar</button></div>`);
  $('#cfOk', c).onclick = () => comBotao($('#cfOk', c), async () => {
    try {
      const d = { textoFinal: $('#cfFinal', c).value.trim(), escaloes: lerEscaloesTexto($('#cfEsc', c).value).map(([l, p]) => ({ limite: l, pct: p })), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid };
      await setDoc(doc(db, 'config', 'orcamentos'), d, { merge: true });
      cfgOrc = { ...cf, ...d };
      fecharModal(); toast('Configuração guardada.', 'ok');
    } catch (e) { $('#cfErro', c).textContent = e.message && !e.code ? e.message : erroFirebase(e); }
  });
  $('#impOk', c).onclick = () => {
    const csv = $('#impCsv', c).files[0];
    if (!csv) { $('#impMsg', c).textContent = 'Escolha o CSV do índice.'; return; }
    comBotao($('#impOk', c), async () => {
      try {
        const r = await importarAntigos(csv, [...$('#impPasta', c).files], (m) => { $('#impMsg', c).textContent = m; });
        $('#impMsg', c).textContent = `${r.novos} orçamentos importados (${r.comDetalhe} com as linhas completas)${r.saltados ? `, ${r.saltados} já existiam` : ''}.`;
        toast(`${r.novos} orçamentos importados.`, 'ok');
      } catch (e) { $('#impMsg', c).textContent = e.code ? erroFirebase(e) : e.message; }
    });
  };
  $('#cfFich', c).onchange = async () => {
    const f = $('#cfFich', c).files[0];
    if (!f) return;
    $('#cfErro', c).textContent = '';
    $('#cfCat', c).textContent = 'A importar…';
    try {
      const n = await importarCatalogo(f);
      const cf2 = await lerCfgOrc();
      $('#cfEsc', c).value = escaloesTexto(escaloesCfg(cf2));
      $('#cfCat', c).textContent = n + ' produtos importados.';
      toast(n + ' produtos importados.', 'ok');
    } catch (e) { $('#cfCat', c).textContent = 'Não importada.'; $('#cfErro', c).textContent = e.code ? erroFirebase(e) : e.message; }
  };
}

async function abrirEditor(o, folhaPedido = null) {
  const ed = !!(o && o.id);
  const cf = await lerCfgOrc();
  let cliente = o && o.clienteId ? { id: o.clienteId, nome: o.clienteNome, nif: o.clienteNif, email: o.clienteEmail, telefone: o.clienteTelefone, morada: o.morada, codigoPostal: o.codigoPostal, localidade: o.localidade } : null;
  // cliente sem ficha (potencial): o orçamento guarda os dados; a ficha cria-se se o negócio avançar (ao criar a folha)
  if (!cliente && o && o.clienteNome && !o.clienteId && o.estado !== undefined) cliente = { id: '', provisorio: true, nome: o.clienteNome, nif: o.clienteNif || '', email: o.clienteEmail || '', telefone: o.clienteTelefone || '', morada: o.morada || '', codigoPostal: o.codigoPostal || '', localidade: o.localidade || '' };
  if (!cliente && folhaPedido) {
    try { const s = await getDoc(doc(db, 'clientes', folhaPedido.clienteId)); cliente = s.exists() ? { id: s.id, ...s.data() } : { id: folhaPedido.clienteId, nome: folhaPedido.clienteNome, nif: folhaPedido.clienteNif }; } catch (e) { cliente = { id: folhaPedido.clienteId, nome: folhaPedido.clienteNome }; }
  }
  const linhas = ((o && o.linhas) || []).map((l) => ({ ...l, grupo: l.grupo || (l.tipo === 'mo' ? 'inst' : 'eq') }));
  const folha = folhaPedido ? { id: folhaPedido.id, numero: folhaPedido.numero } : (o && o.folhaId ? { id: o.folhaId, numero: o.folhaNumero } : null);
  let tip = (o && o.tipologia) || (folhaPedido ? 'PAC' : 'INS');
  const T = () => TIPOLOGIAS_ORC[tip];
  const novo = !(o && o.formato === 'arp');
  const v0 = {
    textoInstalacao: novo ? T().texto : (o.textoInstalacao || ''), garantia: novo ? T().garantia : (o.garantia || ''), exclusoes: novo ? T().exclusoes : (o.exclusoes || ''),
    pagamento: (o && o.pagamento) || PAGAMENTOS_ORC[0], dias: (o && o.validadeDias) || T().dias, regime: (o && o.ivaRegime) || (o && o.ivaTaxa === 0 ? 'autoliq' : 'normal'),
  };
  const projeto = (o && o.assunto) || (folhaPedido ? `${nFO(folhaPedido.numero)} — ${(folhaPedido.descricao || '').split('\n')[0].slice(0, 150)}` : '');
  const opts = (l, v) => [...new Set([...l, v].filter(Boolean))].map((x) => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const c = abrirModal(ed ? 'Editar ' + numOrc(o) : 'Novo orçamento', `
    <div class="campo"><span>Tipologia *</span><div class="chips" id="oTip">${Object.entries(TIPOLOGIAS_ORC).map(([k, t]) => `<label><input type="radio" name="tip" value="${k}" ${k === tip ? 'checked' : ''}><span>${esc(k === 'PAC' ? 'Autorização de compra' : t.label)}</span></label>`).join('')}</div></div>
    ${o && o.referencia ? `<p class="muted" style="margin:-4px 0 10px">Referência <b id="oRef">${esc(o.referencia)}</b>${ed ? '' : ' (nova versão)'}</p>` : ''}
    <div class="campo"><span>Cliente *</span><div id="oCli"></div></div>
    ${folha ? `<p class="muted" style="margin:-4px 0 10px">Ligado à folha <b>${esc(nFO(folha.numero))}</b></p>` : ''}
    <label class="campo"><span>Projeto *</span><textarea id="oAssunto" maxlength="600" rows="2">${esc(projeto)}</textarea></label>
    <div class="campo"><span>1. Equipamentos / peças</span><div id="oLinhasEq"></div>
      <div class="acoes" style="justify-content:flex-start;flex-wrap:wrap;margin-top:6px">
        <button type="button" class="btn btn-peq" id="oMaisCat">+ Equipamento do catálogo</button>
        <button type="button" class="btn btn-peq" id="oMaisArt">+ Artigo do stock</button>
        <button type="button" class="btn btn-peq" id="oMaisLivre">+ Linha livre</button></div></div>
    <div class="campo"><span>2. Instalação / serviços</span>
      <textarea id="oTxtInst" rows="5" placeholder="Texto da instalação (pode ficar vazio)">${esc(v0.textoInstalacao)}</textarea>
      <div id="oLinhasInst" style="margin-top:6px"></div>
      <div class="acoes" style="justify-content:flex-start;flex-wrap:wrap;margin-top:6px">
        <button type="button" class="btn btn-peq" id="oMaisMO">+ Mão de obra</button>
        <button type="button" class="btn btn-peq" id="oMaisInst">+ Linha</button></div></div>
    <div id="oTotais" class="ok-at" style="margin:6px 0 12px"></div>
    <div class="linha2">
      <label class="campo"><span>IVA</span><select id="oIva"><option value="normal" ${v0.regime === 'normal' ? 'selected' : ''}>IVA 23%</option><option value="autoliq" ${v0.regime === 'autoliq' ? 'selected' : ''}>Autoliquidação</option></select></label>
      <label class="campo"><span>Validade</span><select id="oVal">${VALIDADES_ORC.concat(VALIDADES_ORC.includes(v0.dias) ? [] : [v0.dias]).map((d) => `<option value="${d}" ${d === v0.dias ? 'selected' : ''}>${d} dias</option>`).join('')}</select></label>
    </div>
    <label class="campo"><span>Condições de pagamento</span><select id="oPag">${opts(PAGAMENTOS_ORC, v0.pagamento)}</select></label>
    <label class="campo"><span>Garantia</span><textarea id="oGar" rows="2">${esc(v0.garantia)}</textarea></label>
    <label class="campo"><span>Nota — Exclusões</span><textarea id="oExc" rows="2">${esc(v0.exclusoes)}</textarea></label>
    <label class="campo"><span>Outras condições (opcional)</span><textarea id="oCond" rows="2">${esc((o && o.formato === 'arp' && o.condicoes) || '')}</textarea></label>
    <label class="campo"><span>Texto final / assinatura</span><textarea id="oFinal" rows="5">${esc((o && o.formato === 'arp' && o.textoFinal) || cf.textoFinal || '')}</textarea></label>
    <label class="campo"><span>Notas internas (não vão para o cliente)</span><textarea id="oNotas">${esc((o && o.notasInternas) || (folhaPedido && folhaPedido.pendencia && folhaPedido.pendencia.nota ? 'Pedido do técnico: ' + folhaPedido.pendencia.nota : ''))}</textarea></label>
    <div class="msg-erro" id="oErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="oGuardar">Guardar</button></div>`);
  c.closest('.modal').classList.add('modal-largo');

  // trocar a tipologia troca os textos que ainda estão iguais aos de origem
  $$('input[name=tip]', c).forEach((r) => r.onchange = () => {
    const ant = T(); tip = r.value; const nv = T();
    for (const [id, k] of [['#oTxtInst', 'texto'], ['#oGar', 'garantia'], ['#oExc', 'exclusoes']]) { const el = $(id, c); if (!el.value.trim() || el.value === ant[k]) el.value = nv[k]; }
    const sv = $('#oVal', c); if (Number(sv.value) === ant.dias) sv.value = String(nv.dias);
  });

  let editarProv = false;
  const desenharCliente = () => {
    const cp = cliente && cliente.provisorio;
    $('#oCli', c).innerHTML = cliente && (!cp || !editarProv)
      ? `<div class="cliente-escolhido"><b>${esc(cliente.nome)}</b> <span class="muted">${esc(cliente.nif || '')}</span>${cp ? ' <span class="badge" id="oSemFicha">sem ficha</span> <button type="button" class="btn btn-peq" id="oEditProv">Alterar dados</button>' : ''}${(ed && !cp) || folhaPedido ? '' : ' <button type="button" class="btn btn-peq" id="oTrocar">Trocar</button>'}</div>`
      : cp ? `<div class="cartao" style="margin:0;padding:10px">
          <label class="campo"><span>Nome *</span><input id="pNome" maxlength="200" value="${esc(cliente.nome || '')}"></label>
          <div class="linha2"><label class="campo"><span>NIF (se souber)</span><input id="pNif" maxlength="20" value="${esc(cliente.nif || '')}"></label>
            <label class="campo"><span>Telefone</span><input id="pTel" maxlength="40" value="${esc(cliente.telefone || '')}"></label></div>
          <label class="campo"><span>Email</span><input id="pEmail" type="text" inputmode="email" maxlength="200" value="${esc(cliente.email || '')}"></label>
          <label class="campo"><span>Morada</span><input id="pMorada" maxlength="200" value="${esc(cliente.morada || '')}"></label>
          <div class="linha2"><label class="campo"><span>Código postal</span><input id="pCp" maxlength="20" value="${esc(cliente.codigoPostal || '')}"></label>
            <label class="campo"><span>Localidade</span><input id="pLoc" maxlength="100" value="${esc(cliente.localidade || '')}"></label></div>
          <div class="msg-erro" id="pErro"></div>
          <div class="acoes" style="justify-content:flex-start"><button type="button" class="btn btn-peq btn-primario" id="pOk">Usar estes dados</button><button type="button" class="btn btn-peq" id="pCancelar">Procurar cliente com ficha</button></div></div>`
      : '<div style="display:flex;gap:8px"><input id="oCliQ" placeholder="Nome, sigla ou NIF" autocomplete="off"><button type="button" class="btn" id="oCliBtn">Procurar</button></div><div id="oCliRes"></div><button type="button" class="btn btn-peq" id="oSemFichaBtn" style="margin-top:6px">+ Cliente sem ficha (potencial)</button>';
    if ($('#oTrocar', c)) $('#oTrocar', c).onclick = () => { cliente = null; editarProv = false; desenharCliente(); };
    if ($('#oEditProv', c)) $('#oEditProv', c).onclick = () => { editarProv = true; desenharCliente(); };
    if ($('#oSemFichaBtn', c)) $('#oSemFichaBtn', c).onclick = () => { cliente = { id: '', provisorio: true, nome: ($('#oCliQ', c).value || '').trim() }; editarProv = true; desenharCliente(); $('#pNome', c).focus(); };
    if ($('#pCancelar', c)) $('#pCancelar', c).onclick = () => { cliente = null; editarProv = false; desenharCliente(); };
    if ($('#pOk', c)) $('#pOk', c).onclick = () => {
      const nome = $('#pNome', c).value.trim(), nifT = $('#pNif', c).value.trim(), email = $('#pEmail', c).value.trim();
      if (nome.length < 2) { $('#pErro', c).textContent = 'Indique o nome.'; return; }
      let nif = '';
      if (nifT) { const v = validarNIF(nifT); if (!v.ok) { $('#pErro', c).textContent = v.erro; return; } nif = v.nif; }
      if (email && !emailValido(email)) { $('#pErro', c).textContent = 'Email inválido (vários: separe com «;»).'; return; }
      cliente = { id: '', provisorio: true, nome, nif, email: normalizarEmails(email), telefone: $('#pTel', c).value.trim(), morada: $('#pMorada', c).value.trim(), codigoPostal: $('#pCp', c).value.trim(), localidade: $('#pLoc', c).value.trim() };
      editarProv = false; desenharCliente();
    };
    if ($('#oCliBtn', c)) $('#oCliBtn', c).onclick = () => comBotao($('#oCliBtn', c), async () => {
      const l = await pesquisarClientes($('#oCliQ', c).value, { soAtivos: true }).catch(() => []);
      $('#oCliRes', c).innerHTML = l.map((x, i) => `<button type="button" class="artigo-op" data-c="${i}"><b>${esc(x.nome)}</b>${etiquetaEstab(x)} <span class="muted">${esc(x.localidade || '')}</span></button>`).join('') || '<p class="muted">Nenhum cliente.</p>';
      $$('[data-c]', c).forEach((b) => b.onclick = () => { cliente = l[+b.dataset.c]; desenharCliente(); });
    });
  };
  desenharCliente();

  const regime = () => $('#oIva', c).value;
  const lerLinhas = () => $$('[data-l]', c).forEach((row) => {
    const l = linhas[+row.dataset.l];
    l.descricao = $('[data-k=descricao]', row).value.trim();
    for (const k of ['qtd', 'preco', 'desconto', 'custo']) { const i = $(`[data-k=${k}]`, row); if (i) l[k] = i.value === '' ? (k === 'custo' ? null : 0) : Number(String(i.value).replace(',', '.')); }
    l.unidade = $('[data-k=unidade]', row).value.trim();
  });
  const desenharTotais = () => {
    lerLinhas();
    const t = totaisProposta(linhas, regime() === 'autoliq' ? 0 : 23);
    const m = margem({ linhas });
    $('#oTotais', c).innerHTML = `Total s/IVA <b>${esc(eurP(t.base))}</b> · ${regime() === 'autoliq' ? 'c/autoliquidação' : 'c/IVA'} <b id="oTotal">${esc(eurP(t.total))}</b>${m ? ` <span class="muted">· margem ${esc(eurP(m.margem))} (${esc(m.pct.toFixed(0))}%)</span>` : ''}`;
  };
  const linhaHtml = (l, i) => `<div class="orc-linha" data-l="${i}">
      <div style="display:flex;gap:6px"><input data-k="descricao" placeholder="Descrição *" value="${esc(l.descricao || '')}"><button type="button" class="lixo" data-x="${i}" aria-label="Tirar">✕</button></div>
      ${l.ref ? `<div class="muted" style="font-size:.78rem">${esc(l.ref)}</div>` : ''}
      <div class="orc-num">
        <label>Qtd.<input data-k="qtd" type="number" step="any" inputmode="decimal" value="${esc(String(l.qtd ?? 1))}"></label>
        <label>Un.<input data-k="unidade" value="${esc(l.unidade || '')}" maxlength="8"></label>
        <label>${l.grupo === 'inst' ? 'Preço' : 'PVP'} €<input data-k="preco" type="number" step="0.01" inputmode="decimal" value="${esc(String(l.preco ?? ''))}"></label>
        <label>Desc. %<input data-k="desconto" type="number" step="any" inputmode="decimal" value="${esc(String(l.desconto || ''))}"></label>
        <label>Custo €<input data-k="custo" type="number" step="0.01" inputmode="decimal" value="${esc(l.custo == null ? '' : String(l.custo))}" placeholder="—"></label>
      </div></div>`;
  const desenharLinhas = () => {
    for (const [g, sel] of [['eq', '#oLinhasEq'], ['inst', '#oLinhasInst']]) {
      const h = linhas.map((l, i) => (l.grupo === g ? linhaHtml(l, i) : '')).join('');
      $(sel, c).innerHTML = h || '<p class="muted" style="margin:0">Sem linhas.</p>';
    }
    $$('[data-x]', c).forEach((b) => b.onclick = () => { lerLinhas(); linhas.splice(+b.dataset.x, 1); desenharLinhas(); });
    $$('[data-l] input', c).forEach((i) => i.oninput = desenharTotais);
    desenharTotais();
  };
  desenharLinhas();
  $('#oIva', c).onchange = desenharTotais;
  const nova = (l) => { lerLinhas(); linhas.push({ id: Date.now().toString(36) + linhas.length, qtd: 1, desconto: 0, unidade: 'un', grupo: 'eq', ...l }); desenharLinhas(); };
  $('#oMaisLivre', c).onclick = () => nova({ tipo: 'livre', grupo: 'eq', descricao: '', preco: 0, custo: null });
  $('#oMaisInst', c).onclick = () => nova({ tipo: 'livre', grupo: 'inst', unidade: 'vg', descricao: '', preco: 0, custo: null });
  $('#oMaisCat', c).onclick = () => escolherCatalogo(c, (l) => nova({ ...l, grupo: 'eq' }));
  $('#oMaisArt', c).onclick = () => escolherArtigo(c, (l) => nova({ ...l, grupo: 'eq' }));
  $('#oMaisMO', c).onclick = () => escolherMO(c, (l) => nova({ ...l, grupo: 'inst' }));

  $('#oGuardar', c).onclick = () => {
    lerLinhas();
    const erro = (m) => { $('#oErro', c).textContent = m; };
    if (!cliente) return erro('Escolha o cliente (ou «Cliente sem ficha»).');
    if (cliente.provisorio && editarProv) return erro('Confirme os dados do cliente sem ficha («Usar estes dados»).');
    const assunto = $('#oAssunto', c).value.trim();
    if (!assunto) return erro('Indique o projeto.');
    if (!linhas.length) return erro('Acrescente pelo menos uma linha.');
    if (linhas.some((l) => !l.descricao)) return erro('Todas as linhas precisam de descrição.');
    if (linhas.some((l) => !(Number(l.qtd) >= 0))) return erro('Quantidade inválida.');
    if (!linhas.some((l) => Number(l.qtd) > 0)) return erro('Pelo menos uma linha com quantidade.');
    const dias = Math.max(1, Math.min(365, Math.round(Number($('#oVal', c).value) || 30)));
    const ivaRegime = regime();
    const dados = {
      formato: 'arp', tipologia: tip, ivaRegime,
      clienteId: cliente.id, clienteProvisorio: !!cliente.provisorio, clienteNome: cliente.nome, clienteNif: cliente.nif || '', clienteEmail: cliente.provisorio ? cliente.email || '' : (o && o.clienteEmail) || cliente.email || '', clienteTelefone: cliente.telefone || '',
      morada: cliente.morada || '', codigoPostal: cliente.codigoPostal || '', localidade: cliente.localidade || '',
      assunto, introducao: '', textoInstalacao: $('#oTxtInst', c).value.trim(),
      linhas: linhas.map((l) => ({ id: l.id, grupo: l.grupo === 'inst' ? 'inst' : 'eq', tipo: l.tipo || 'livre', ref: l.ref || '', artigoId: l.artigoId || '', descricao: l.descricao,
        qtd: Number(l.qtd) || 0, unidade: l.unidade || '', preco: Number(l.preco) || 0, desconto: Number(l.desconto) || 0, custo: l.custo == null || l.custo === '' ? null : Number(l.custo) })),
      ivaTaxa: ivaRegime === 'autoliq' ? 0 : 23, validadeDias: dias,
      validade: Timestamp.fromDate(addDias(inicioDia(new Date()), dias)), pagamento: $('#oPag', c).value, garantia: $('#oGar', c).value.trim(), exclusoes: $('#oExc', c).value.trim(),
      condicoes: $('#oCond', c).value.trim(), textoFinal: $('#oFinal', c).value.trim(), notasInternas: $('#oNotas', c).value.trim(),
      atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
    };
    dados.referencia = o && o.referencia ? TIPOLOGIAS_ORC[tip].prefixo + o.referencia.replace(/^ARP-[A-Z]+/, '') : referenciaOrc(tip);
    dados.total = totaisProposta(dados.linhas, dados.ivaTaxa).total;
    comBotao($('#oGuardar', c), async () => {
      try {
        let id = o && o.id;
        // referência única (o formato ssMM-DDmm repete-se raramente): se já existir, tenta com os segundos seguintes
        for (let i = 1; i <= 5; i++) {
          const ja = await getDocs(query(collection(db, 'orcamentos'), where('referencia', '==', dados.referencia), limit(2)));
          if (!ja.docs.some((d) => d.id !== id)) break;
          const mv = /^(.*)_V(\d+)$/.exec(dados.referencia);
          dados.referencia = mv ? `${mv[1]}_V${Number(mv[2]) + 1}` : referenciaOrc(tip, new Date(Date.now() + i * 1000));
        }
        if (ed) {
          dados.pesquisa = tokensPesquisa(o.numero, dados.referencia, cliente.nome, cliente.nif, assunto).slice(0, 200);
          await updateDoc(doc(db, 'orcamentos', id), dados);
          // se já foi enviado e ainda não teve resposta, a proposta do cliente acompanha a alteração
          if (o.estado === 'Enviado' && o.codigo) await setDoc(doc(db, 'propostas', o.codigo), dadosProposta({ ...o, ...dados, validade: dados.validade }), { merge: true });
        } else {
          const ano = new Date().getFullYear();
          const cRef = doc(db, 'contadores', 'orcamentos-' + ano);
          const ref = doc(collection(db, 'orcamentos'));
          id = ref.id;
          await runTransaction(db, async (tx) => {
            const s = await tx.get(cRef);
            const fRef = folha ? doc(db, 'folhas', folha.id) : null;
            const n = (s.exists() ? s.data().valor : 0) + 1;
            const numero = `ORC-${ano}-${String(n).padStart(4, '0')}`;
            tx.set(cRef, { valor: n });
            tx.set(ref, { ...dados, numero, estado: 'Rascunho', codigo: '', folhaId: folha ? folha.id : '', folhaNumero: folha ? folha.numero : '',
              pesquisa: tokensPesquisa(numero, dados.referencia, cliente.nome, cliente.nif, assunto).slice(0, 200), criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email });
            if (fRef) tx.update(fRef, { orcamentoId: id, orcamentoNumero: dados.referencia || numero, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
          });
          pedidos = null;
        }
        fecharModal();
        toast('Orçamento guardado.', 'ok');
        history.replaceState({}, '', pagina('orcamentos', { id }));
        abrirDetalhe(id);
      } catch (e) { erro(erroFirebase(e)); }
    });
  };
}

// ---------- Catálogo de equipamentos (tabela de preços; só o Master; config/catalogo, fora do código público) ----------
let catalogo = null;
async function lerCatalogo() {
  if (!catalogo) {
    try { const s = await getDoc(doc(db, 'config', 'catalogo')); catalogo = s.exists() ? { ...s.data(), produtos: JSON.parse(s.data().produtosJson || '[]') } : { produtos: [] }; } catch (e) { catalogo = { produtos: [] }; }
  }
  return catalogo;
}
// escalões [[limite, %], …, [null, %]]: desconto pelo PVP unitário (como na ferramenta antiga)
function descontoEscalao(preco, escaloes) {
  for (const [lim, pct] of escaloes || []) if (lim == null || Number(preco) < Number(lim)) return Number(pct) || 0;
  return 0;
}
function escaloesTexto(e) { return (e || []).map(([l, p]) => (l == null ? `resto:${p}` : `${l}:${p}`)).join('; '); }
function lerEscaloesTexto(t) {
  const r = [];
  for (const parte of String(t || '').split(/[;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = parte.match(/^(resto|\d+(?:[.,]\d+)?)\s*:\s*(\d+(?:[.,]\d+)?)\s*%?$/i);
    if (!m) throw new Error(`Escalão inválido: «${parte}» (use p.ex. 1000:5; 1200:6; resto:15)`);
    r.push([/^resto$/i.test(m[1]) ? null : Number(m[1].replace(',', '.')), Number(m[2].replace(',', '.'))]);
  }
  return r;
}
function lerCSV(txt) {
  const sep = (txt.split('\n')[0].match(/;/g) || []).length >= (txt.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const linhas = []; let campo = '', linha = [], aspas = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (aspas) { if (ch === '"' && txt[i + 1] === '"') { campo += '"'; i++; } else if (ch === '"') aspas = false; else campo += ch; }
    else if (ch === '"') aspas = true;
    else if (ch === sep) { linha.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && txt[i + 1] === '\n') i++; linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else campo += ch;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.filter((l) => l.some((x) => x.trim()));
}
// aceita o JSON preparado pelo Claude ou o CSV exportado da folha (Tab, Subcategoria, Referência, Descrição, Preço)
function lerFicheiroCatalogo(nome, txt) {
  txt = txt.replace(/^﻿/, '');
  if (/\.json$/i.test(nome) || /^\s*[[{]/.test(txt)) {
    const j = JSON.parse(txt);
    const lista = Array.isArray(j) ? j : j.produtos;
    if (!Array.isArray(lista)) throw new Error('O ficheiro não tem produtos.');
    return { produtos: lista.map((x) => ({ t: x.t ?? x.tab, s: x.s ?? x.sub ?? '', r: x.r ?? x.ref, d: x.d ?? x.desc ?? '', p: Number(x.p ?? x.price) || 0 })), escaloes: j.escaloes || null };
  }
  const ls = lerCSV(txt);
  const cab = ls.shift().map((h) => h.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
  const col = (...n) => cab.findIndex((h) => n.includes(h));
  const ci = { t: col('tab', 'separador'), s: col('subcategoria', 'sub'), r: col('referencia', 'ref'), d: col('descricao', 'desc'), p: col('preco', 'price', 'pvp') };
  if (ci.t < 0 || ci.r < 0 || ci.p < 0) throw new Error('O CSV precisa das colunas Tab, Referência e Preço.');
  const num = (v) => Number(String(v || '').replace(/[€\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0;
  return { produtos: ls.map((l) => ({ t: (l[ci.t] || '').trim(), s: ci.s < 0 ? '' : (l[ci.s] || '').trim(), r: (l[ci.r] || '').trim(), d: ci.d < 0 ? '' : (l[ci.d] || '').trim(), p: num(l[ci.p]) })), escaloes: null };
}
async function importarCatalogo(ficheiro) {
  const { produtos, escaloes } = lerFicheiroCatalogo(ficheiro.name, await ficheiro.text());
  const ok = produtos.filter((p) => p.t && p.r).map((p) => ({ t: String(p.t).slice(0, 20), s: String(p.s || '').slice(0, 80), r: String(p.r).slice(0, 60), d: String(p.d || '').slice(0, 300), p: Math.round((Number(p.p) || 0) * 100) / 100 }));
  if (!ok.length) throw new Error('Nenhum produto com Tab e Referência.');
  const json = JSON.stringify(ok);
  if (json.length > 900000) throw new Error('Tabela demasiado grande para um só documento (' + Math.round(json.length / 1024) + ' KB).');
  const b = writeBatch(db);
  b.set(doc(db, 'config', 'catalogo'), { produtosJson: json, n: ok.length, separadores: [...new Set(ok.map((p) => p.t))], ficheiro: ficheiro.name.slice(0, 120), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
  if (escaloes) b.set(doc(db, 'config', 'orcamentos'), { escaloes: escaloes.map(([l, p]) => ({ limite: l, pct: p })) }, { merge: true });
  await b.commit();
  catalogo = null; cfgOrc = null;
  return ok.length;
}
function escaloesCfg(cf) { return (cf.escaloes || []).map((e) => [e.limite, e.pct]); }

async function escolherCatalogo(cEditor, nova) {
  const [cat, cf] = await Promise.all([lerCatalogo(), lerCfgOrc()]);
  const box = document.createElement('div');
  box.className = 'cartao';
  if (!cat.produtos.length) {
    box.innerHTML = '<p class="muted" style="margin:0">Sem tabela de equipamentos. Importe-a em Orçamentos › ⚙. <button type="button" class="btn btn-peq" id="kFechar">Fechar</button></p>';
    $('#oMaisCat', cEditor).parentElement.after(box); $('#kFechar', box).onclick = () => box.remove(); return;
  }
  const seps = [...new Set(cat.produtos.map((p) => p.t))];
  const NOMES = { AC: 'Ar condicionado', SKYAIR: 'Sky Air', MULTISPLIT: 'Multi split', AQ: 'Aquecimento', FCU: 'Ventilo-convectores', UTA: 'UTA', VRV: 'VRV / VRF', PURIF: 'Purificadores', ACESS: 'Acessórios' };
  const esc2 = escaloesCfg(cf);
  let tab = '';
  box.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>Catálogo de equipamentos</b><button type="button" class="btn btn-peq" id="kFechar">✕</button></div>
    ${esc2.length ? `<p class="muted" style="font-size:.8rem;margin:4px 0 8px">Desconto por escalão de PVP: ${esc2.map(([l, p]) => (l == null ? `resto → ${p}%` : `&lt;${l} € → ${p}%`)).join(' · ')}</p>` : ''}
    <div class="chips" id="kTabs" style="gap:6px;margin-bottom:8px">${['', ...seps].map((t) => `<button type="button" class="btn btn-peq${t === '' ? ' btn-primario' : ''}" data-tab="${esc(t)}">${esc(t ? NOMES[t] || t : 'Todos')}</button>`).join('')}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap"><select id="kSub" style="flex:1 1 160px"></select>
      <input id="kQ" placeholder="Pesquisar referência ou descrição (ex.: 2MXM, FTXJ, 3,5 kW)" autocomplete="off" style="flex:2 1 200px"></div>
    <div id="kRes" style="max-height:50vh;overflow:auto;margin-top:6px"></div>`;
  $('#oMaisCat', cEditor).parentElement.after(box);
  $('#kFechar', box).onclick = () => box.remove();
  const subs = () => {
    const l = [...new Set(cat.produtos.filter((p) => !tab || p.t === tab).map((p) => p.s).filter(Boolean))];
    $('#kSub', box).innerHTML = '<option value="">Todas as subcategorias</option>' + l.map((x) => `<option>${esc(x)}</option>`).join('');
  };
  const filtrar = () => {
    const sub = $('#kSub', box).value;
    const q = normalizar($('#kQ', box).value).split(/\s+/).filter(Boolean);
    // com pesquisa escrita, procura em todos os separadores (como na ferramenta antiga)
    const l = cat.produtos.filter((p) => (q.length || !tab || p.t === tab) && (!sub || p.s === sub) && q.every((w) => normalizar(`${p.r} ${p.s} ${p.d}`).includes(w))).slice(0, 60);
    $('#kRes', box).innerHTML = l.map((p, i) => {
      const d = descontoEscalao(p.p, esc2), liq = Math.round(p.p * (1 - d / 100) * 100) / 100;
      return `<div class="artigo-op" style="display:flex;gap:8px;align-items:center;cursor:default">
        <div style="flex:1;min-width:0"><span class="muted" style="font-size:.78rem">${esc(p.r)}</span><br>${esc(p.d)}<br><span class="muted" style="font-size:.78rem">${esc(NOMES[p.t] || p.t)} · ${esc(p.s)}</span></div>
        <div style="text-align:right;white-space:nowrap"><b>${esc(eurP(p.p))}</b>${d ? `<br><span style="color:#008689;font-size:.8rem">${esc(String(d))}% → ${esc(eurP(liq))}</span>` : ''}</div>
        <button type="button" class="btn btn-peq btn-primario" data-k="${i}" aria-label="Acrescentar ${esc(p.r)}">+</button></div>`;
    }).join('') || '<p class="muted">Nenhum equipamento.</p>';
    $$('[data-k]', box).forEach((b) => b.onclick = () => {
      const p = l[+b.dataset.k];
      nova({ tipo: 'catalogo', ref: p.r, descricao: p.d || p.r, unidade: 'un', preco: p.p, desconto: descontoEscalao(p.p, esc2), custo: null });
      toast(p.r + ' acrescentado.', 'ok', 1500);
    });
  };
  $$('[data-tab]', box).forEach((b) => b.onclick = () => {
    tab = b.dataset.tab;
    $$('[data-tab]', box).forEach((x) => x.classList.toggle('btn-primario', x === b));
    subs(); filtrar();
  });
  $('#kSub', box).onchange = filtrar;
  $('#kQ', box).oninput = filtrar;
  subs(); filtrar();
  $('#kQ', box).focus();
}

function escolherArtigo(cEditor, nova) {
  const box = document.createElement('div');
  box.className = 'cartao';
  box.innerHTML = `<div style="display:flex;gap:6px"><input id="aQ" placeholder="Referência ou designação" autocomplete="off"><button type="button" class="btn" id="aBtn">Procurar</button><button type="button" class="btn" id="aFechar">✕</button></div><div id="aRes"></div>`;
  $('#oMaisArt', cEditor).parentElement.after(box);
  $('#aQ', box).focus();
  $('#aFechar', box).onclick = () => box.remove();
  const procurar = () => comBotao($('#aBtn', box), async () => {
    const l = await pesquisarArtigos($('#aQ', box).value).catch(() => []);
    $('#aRes', box).innerHTML = l.slice(0, 15).map((a, i) => `<button type="button" class="artigo-op" data-a="${i}"><b>${esc(a.ref)}</b> ${esc(a.design)} <span class="muted">· disp. ${esc(fmtQtd(disponivel(a)))} ${esc(a.unidade || '')}</span></button>`).join('') || '<p class="muted">Nenhum artigo.</p>';
    $$('[data-a]', box).forEach((b) => b.onclick = async () => {
      const a = l[+b.dataset.a];
      let custo = null;
      try { const s = await getDoc(doc(db, 'artigos', a.id, 'privado', 'custo')); if (s.exists()) custo = Number(s.data().custo) || null; } catch (e) { /* sem custo */ }
      box.remove();
      nova({ tipo: 'artigo', artigoId: a.id, ref: a.ref, descricao: a.design, unidade: a.unidade || 'un', preco: custo ? Math.round(custo * 1.35 * 100) / 100 : 0, custo });
    });
  });
  $('#aBtn', box).onclick = procurar;
  $('#aQ', box).onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurar(); } };
}

async function escolherMO(cEditor, nova) {
  const t = await tabelaPrecos();
  const ls = (t.linhas || []).filter((l) => l.preco);
  const box = document.createElement('div');
  box.className = 'cartao';
  box.innerHTML = ls.length ? `<label class="campo"><span>Mão de obra (tabela de preço/hora)</span><select id="mLinha">${ls.map((l, i) => `<option value="${i}">${esc(l.tipo)} · ${esc(l.composicao)} — ${esc(eurP(l.preco))}/h</option>`).join('')}</select></label>
    <div class="linha2"><label class="campo"><span>Horas</span><input type="number" id="mHoras" min="0.5" step="0.5" value="2" inputmode="decimal"></label>
    <div class="acoes" style="align-items:flex-end"><button type="button" class="btn" id="mFechar">Cancelar</button><button type="button" class="btn btn-primario" id="mOk">Acrescentar</button></div></div>`
    : '<p class="muted">A tabela de preço/hora está vazia (Utilizadores › Preço/hora). <button type="button" class="btn btn-peq" id="mFechar">Fechar</button></p>';
  $('#oMaisMO', cEditor).parentElement.after(box);
  $('#mFechar', box).onclick = () => box.remove();
  if (!ls.length) return;
  $('#mOk', box).onclick = () => {
    const l = ls[+$('#mLinha', box).value];
    box.remove();
    nova({ tipo: 'mo', ref: 'MO', descricao: `Mão de obra — ${l.composicao}`, unidade: 'h', qtd: Number($('#mHoras', box).value) || 1, preco: l.preco, custo: null });
  };
}

// ---------- Enviar ----------
function dadosProposta(o) {
  return {
    orcamentoId: o.id, numero: numOrc(o), estado: 'Enviado', clienteNome: o.clienteNome, clienteNif: o.clienteNif || '', morada: o.morada || '', codigoPostal: o.codigoPostal || '', localidade: o.localidade || '',
    assunto: o.assunto || '', introducao: o.introducao || '', condicoes: o.condicoes || '', ivaTaxa: o.ivaTaxa,
    linhas: (o.linhas || []).map((l) => ({ ...(o.formato === 'arp' ? { grupo: l.grupo === 'inst' ? 'inst' : 'eq' } : {}), ref: l.tipo === 'mo' ? '' : (l.ref || ''), descricao: l.descricao, qtd: l.qtd, unidade: l.unidade || '', preco: l.preco, desconto: l.desconto || 0 })),
    validade: o.validade, data: Timestamp.now(), notificar: 'nao',
    ...(o.formato === 'arp' ? { formato: 'arp', tipologia: o.tipologia, referencia: o.referencia || '', ivaRegime: o.ivaRegime || 'normal', clienteEmail: o.clienteEmail || '', clienteTelefone: o.clienteTelefone || '',
      textoInstalacao: o.textoInstalacao || '', garantia: o.garantia || '', exclusoes: o.exclusoes || '', pagamento: o.pagamento || '', validadeDias: o.validadeDias || 0, textoFinal: o.textoFinal || '' } : {}),
  };
}
function emailProposta(o, para, link) {
  const t = totaisOrc(o);
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:680px;margin:0 auto">
    ${cabecalhoEmail('Proposta ' + numOrc(o))}
    <div style="padding:16px 18px;font-size:14px">
      <p style="margin:0 0 12px">Exmos. Senhores,</p>
      <p style="margin:0 0 12px">Enviamos a nossa proposta <b>${esc(numOrc(o))}</b>${o.assunto ? ` — ${esc(o.assunto)}` : ''}, no valor de <b>${esc(eurP(t.total))}</b> (${esc(notaIva(o))}), válida até ${esc(fmtData(o.validade))}.</p>
      <p style="margin:18px 0"><a href="${esc(link)}" style="background:${COR_ARPURO};color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:bold;display:inline-block">Ver a proposta e responder</a></p>
      <p style="margin:0 0 12px;font-size:13px;color:#475569">Na página pode consultar o detalhe, guardar em PDF e aceitar ou recusar a proposta. Se o botão não funcionar, copie este endereço para o navegador:<br><span style="word-break:break-all">${esc(link)}</span></p>
      <p style="margin:0">Com os melhores cumprimentos,<br>Arpuro Climatização</p>
      <p style="margin:18px 0 0;font-size:12px;color:#64748b">ARPURO &amp; REDEMÓVEL, LDA · NIF 503198749 · São João da Madeira<br>Para qualquer questão, responda a este email.</p>
    </div></div>`;
  const texto = `Arpuro Climatização — proposta ${numOrc(o)}\n\n${o.assunto || ''}\nValor: ${eurP(t.total)} (${notaIva(o)}), válida até ${fmtData(o.validade)}.\n\nVer a proposta e responder: ${link}\n\nPara qualquer questão, responda a este email.`;
  return { tipo: 'orcamento', estado: 'Pendente', para, assunto: assuntoEmail(`Proposta ${numOrc(o)} — `, o.assunto || o.clienteNome, ' — Arpuro Climatização'), html, texto, assinaturaPng: '',
    folhaId: '', orcamentoId: o.id, folhaNumero: numOrc(o), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email, criadoEm: serverTimestamp() };
}
// assunto do email: no máximo 200 caracteres (regras); o projeto é cortado se for comprido
function assuntoEmail(ini, meio, fim) {
  const livre = 200 - ini.length - fim.length;
  const m = String(meio || '').replace(/\s+/g, ' ').trim();
  return ini + (m.length > livre ? m.slice(0, livre - 1).trimEnd() + '…' : m) + fim;
}
let ultimoEmail = null;
function enviar() {
  const o = atual;
  const c = abrirModal((o.estado === 'Rascunho' ? 'Enviar ' : 'Reenviar ') + numOrc(o), `
    <p style="margin-top:0">${esc(o.clienteNome)} · <b>${esc(eurP(totaisOrc(o).total))}</b> (${esc(notaIva(o))})</p>
    <label class="campo"><span>Email do cliente *</span><input type="text" id="eEmail" inputmode="email" value="${esc(o.clienteEmail || '')}" placeholder="email@cliente.pt"></label>
    <p class="muted" style="font-size:.85rem">O cliente recebe um email com a proposta em PDF e o link para a ver, aceitar ou recusar. Cópia oculta para rbastos@arpuro.pt.</p>
    <div class="msg-erro" id="eErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="eOk">Enviar</button></div>`);
  $('#eOk', c).onclick = () => {
    const para = $('#eEmail', c).value.trim();
    if (!emailValido(para)) { $('#eErro', c).textContent = 'Indique um email válido (vários: separe com «;»).'; return; }
    comBotao($('#eOk', c), async () => {
      try {
        const codigo = o.codigo || codigoAleatorio();
        const validade = o.estado === 'Rascunho' ? Timestamp.fromDate(addDias(inicioDia(new Date()), o.validadeDias || 30)) : o.validade;
        const oo = { ...o, validade };
        const link = linkProposta(codigo);
        const em = emailProposta(oo, para, link);
        ultimoEmail = em;
        // PDF da proposta em anexo (formato novo); se não der, segue só com o link
        if (oo.formato === 'arp') {
          try {
            const pdf = await pdfProposta({ ...dadosProposta(oo), data: Timestamp.now() });
            const b64 = pdf.output('datauristring').split(',')[1];
            if (b64.length < 700000) em.anexos = [{ nome: nomePdfProposta(oo), tipo: 'application/pdf', b64 }];
            else toast('O PDF ficou grande demais para anexar: segue só o link.', 'erro', 6000);
          } catch (e) { toast('PDF não gerado (' + e.message + '): segue só o link.', 'erro', 6000); }
        }
        const b = writeBatch(db);
        b.set(doc(db, 'propostas', codigo), dadosProposta(oo));
        b.set(doc(collection(db, 'emails')), em);
        b.update(doc(db, 'orcamentos', o.id), { estado: 'Enviado', codigo, validade, clienteEmail: para, enviadoPara: para, enviadoEm: serverTimestamp(), envio: null, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        await b.commit();
        tocarCampainha();
        fecharModal();
        toast('Proposta a enviar para ' + para + '.', 'ok', 5000);
        abrirDetalhe(o.id);
      } catch (e) {
        console.error('Enviar proposta', e, ultimoEmail && { assunto: ultimoEmail.assunto.length, html: ultimoEmail.html.length, texto: ultimoEmail.texto.length, anexo: ultimoEmail.anexos ? ultimoEmail.anexos[0].b64.length : 0 });
        const m = [];
        if (e.code === 'permission-denied' && ultimoEmail) {
          if (ultimoEmail.assunto.length > 200) m.push('assunto com ' + ultimoEmail.assunto.length + ' caracteres');
          if (ultimoEmail.html.length > 300000) m.push('email com ' + ultimoEmail.html.length + ' caracteres');
          if (ultimoEmail.texto.length > 50000) m.push('texto com ' + ultimoEmail.texto.length + ' caracteres');
        }
        $('#eErro', c).textContent = erroFirebase(e) + (m.length ? ' (' + m.join('; ') + ')' : '');
      }
    });
  };
}

async function descarregarPdf(btn) {
  const o = atual;
  const fazer = async () => { try { (await pdfProposta({ ...o, data: o.enviadoEm || o.criadoEm })).save(nomePdfProposta(o)); } catch (e) { toast('Não foi possível gerar o PDF: ' + e.message, 'erro'); } };
  if (btn) await comBotao(btn, fazer); else await fazer();
}
function imprimir() {
  const w = window.open('', '_blank');
  if (!w) { toast('O navegador bloqueou a janela. Permita pop-ups para esta página.', 'erro'); return; }
  w.document.write(`<!DOCTYPE html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(atual.referencia || atual.numero)}</title>
    <style>@page{size:A4;margin:12mm}body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>${htmlProposta({ ...atual, data: atual.enviadoEm || atual.criadoEm })}</body></html>`);
  w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) { /* o utilizador imprime à mão */ } }, 300);
}

// ---------- Resposta registada à mão, folha, anular ----------
function respostaManual(aceite, depois) {
  const c = abrirModal(aceite ? 'Registar aceitação' : 'Registar recusa', `
    <label class="campo"><span>Quem respondeu *</span><input id="rNome" maxlength="120"></label>
    ${aceite ? '<label class="campo"><span>N.º da nota de encomenda</span><input id="rNE" maxlength="60"></label>' : ''}
    <label class="campo"><span>Nota</span><textarea id="rNota" maxlength="1000" placeholder="${aceite ? 'Ex.: aceite por telefone' : 'Motivo'}"></textarea></label>
    <div class="msg-erro" id="rErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="rOk">Guardar</button></div>`);
  $('#rOk', c).onclick = () => {
    const nome = $('#rNome', c).value.trim();
    if (nome.length < 2) { $('#rErro', c).textContent = 'Indique quem respondeu.'; return; }
    const alt = { estado: aceite ? 'Aceite' : 'Rejeitado', respostaNome: nome, respostaNE: aceite ? $('#rNE', c).value.trim() : '', respostaNota: $('#rNota', c).value.trim(), respondidoEm: Timestamp.now(), respostaManual: true };
    comBotao($('#rOk', c), async () => {
      try {
        const b = writeBatch(db);
        b.update(doc(db, 'orcamentos', atual.id), { ...alt, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        if (atual.codigo) b.update(doc(db, 'propostas', atual.codigo), { estado: alt.estado, respostaNome: nome, respostaNE: alt.respostaNE, respostaNota: alt.respostaNota, respondidoEm: serverTimestamp(), notificar: 'nao' });
        await b.commit();
        fecharModal();
        toast(aceite ? 'Aceitação registada.' : 'Recusa registada.', 'ok');
        if (depois) depois(); else abrirDetalhe(atual.id);
      } catch (e) { $('#rErro', c).textContent = erroFirebase(e); }
    });
  };
}
// cliente sem ficha: antes da folha, ligar a uma ficha (já criada no PHC, de preferência) ou criar uma ficha manual
function fichaParaOrcamento(o, depois) {
  const c = abrirModal('Ficha do cliente', `
    <p style="margin-top:0"><b>${esc(o.clienteNome)}</b> ainda não tem ficha. Para criar a folha de obra é preciso uma.</p>
    <p class="muted" style="font-size:.88rem">O melhor é criar o cliente no PHC (a folha vai para o PHC com o n.º de cliente): crie-o lá, carregue em ↻ PHC e procure-o aqui.</p>
    <div style="display:flex;gap:8px"><input id="fQ" placeholder="Nome, sigla ou NIF" autocomplete="off" value="${esc(o.clienteNif || o.clienteNome)}"><button type="button" class="btn" id="fBtn">Procurar</button></div><div id="fRes"></div>
    <hr style="border:0;border-top:1px solid var(--linha);margin:12px 0">
    <p class="muted" style="font-size:.88rem;margin:0 0 6px">Ou criar já uma ficha manual com os dados do orçamento (NIF obrigatório):</p>
    <div class="linha2"><label class="campo"><span>NIF *</span><input id="fNif" maxlength="20" value="${esc(o.clienteNif || '')}"></label>
      <div class="acoes" style="align-self:end;margin-bottom:12px"><button type="button" class="btn" id="fCriar">Criar ficha manual</button></div></div>
    <div class="msg-erro" id="fErro"></div>`);
  const ligar = async (cli) => {
    await updateDoc(doc(db, 'orcamentos', o.id), { clienteId: cli.id, clienteProvisorio: false, clienteNome: cli.nome, clienteNif: cli.nif || '', morada: cli.morada || o.morada || '', codigoPostal: cli.codigoPostal || o.codigoPostal || '', localidade: cli.localidade || o.localidade || '', atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
    atual = { ...o, clienteId: cli.id, clienteProvisorio: false, clienteNome: cli.nome, clienteNif: cli.nif || '' };
    fecharModal();
    toast('Cliente ligado ao orçamento.', 'ok');
    depois();
  };
  $('#fBtn', c).onclick = () => comBotao($('#fBtn', c), async () => {
    const l = await pesquisarClientes($('#fQ', c).value, { soAtivos: true }).catch(() => []);
    $('#fRes', c).innerHTML = l.map((x, i) => `<button type="button" class="artigo-op" data-f="${i}"><b>${esc(x.nome)}</b>${etiquetaEstab(x)} <span class="muted">${esc(x.nif || '')} ${esc(x.localidade || '')}</span></button>`).join('') || '<p class="muted">Nenhum cliente.</p>';
    $$('[data-f]', c).forEach((b) => b.onclick = () => comBotao(b, async () => { try { await ligar(l[+b.dataset.f]); } catch (e) { $('#fErro', c).textContent = erroFirebase(e); } }));
  });
  $('#fCriar', c).onclick = () => {
    const v = validarNIF($('#fNif', c).value);
    if (!v.ok) { $('#fErro', c).textContent = v.erro; return; }
    comBotao($('#fCriar', c), async () => {
      try {
        const dup = await getDocs(query(collection(db, 'clientes'), where('nif', '==', v.nif), limit(1)));
        if (!dup.empty) { await ligar({ id: dup.docs[0].id, ...dup.docs[0].data() }); return; }   // já existe: liga-se a essa ficha
        const ref = doc(collection(db, 'clientes'));
        const dados = { nome: o.clienteNome, nomePesquisa: normalizar(o.clienteNome), pesquisa: tokensPesquisa(o.clienteNome, o.localidade || ''), nif: v.nif, nifPais: v.pais,
          morada: o.morada || '', codigoPostal: o.codigoPostal || '', localidade: o.localidade || '', telefone: o.clienteTelefone || '', contacto: '', email: o.clienteEmail || '', observacoes: 'Criado a partir do orçamento ' + numOrc(o),
          origem: 'manual', phcId: null, criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid };
        await setDoc(ref, dados);
        await ligar({ id: ref.id, ...dados });
      } catch (e) { $('#fErro', c).textContent = erroFirebase(e); }
    });
  };
}
function criarFolhaDoOrcamento() {
  const o = atual;
  if (!o.clienteId) { fichaParaOrcamento(o, () => criarFolhaDoOrcamento()); return; }
  const c = abrirModal('Folha de obra para ' + numOrc(o), `
    <div class="campo"><span>Tipo *</span><div class="chips">${TIPOS.map((t) => `<label><input type="radio" name="tipo" value="${esc(t)}" ${t === 'Instalação' ? 'checked' : ''}><span>${esc(TIPO_NOME[t])}</span></label>`).join('')}</div></div>
    <p class="muted">A folha nasce «Por agendar», com a descrição do orçamento. Agende-a na Agenda › Equipa.</p>
    <div class="msg-erro" id="cErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="cOk">Criar folha</button></div>`);
  $('#cOk', c).onclick = () => comBotao($('#cOk', c), async () => {
    try {
      const sc = await getDoc(doc(db, 'clientes', o.clienteId));
      const cliente = sc.exists() ? { id: sc.id, ...sc.data() } : { id: o.clienteId, nome: o.clienteNome, nif: o.clienteNif };
      const tipo = $('input[name=tipo]:checked', c).value;
      const descricao = `${o.assunto} (orçamento ${numOrc(o)}${o.respostaNE ? ', NE ' + o.respostaNE : ''})\n` + o.linhas.map((l) => `- ${fmtQtd(l.qtd)} ${l.unidade || ''} ${l.descricao}`).join('\n');
      const oRef = doc(db, 'orcamentos', o.id);
      const id = await criarFolhaNova(cliente, {
        tipo, tecnicoUid: '', tecnicoNome: '', dataPrevista: null, morada: cliente.morada || o.morada || '', codigoPostal: cliente.codigoPostal || '', localidade: cliente.localidade || '',
        contacto: cliente.contacto || '', telefone: cliente.telefone || '', clienteEmail: o.clienteEmail || cliente.email || '', descricao: descricao.slice(0, 4900),
        duracaoPrevista: (o.linhas.filter((l) => l.tipo === 'mo').reduce((s, l) => s + (Number(l.qtd) || 0), 0)) || 0, orcamentoId: o.id, orcamentoNumero: numOrc(o),
      });
      const sf = await getDoc(doc(db, 'folhas', id));
      await updateDoc(oRef, { folhaId: id, folhaNumero: sf.data().numero, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      fecharModal();
      toast('Folha ' + sf.data().numero + ' criada (Por agendar).', 'ok', 5000);
      abrirDetalhe(o.id);
    } catch (e) { $('#cErro', c).textContent = erroFirebase(e); }
  });
}
// associar o orçamento a uma folha de obra que já existe (do mesmo cliente, ou pelo n.º)
async function associarFolha() {
  const o = atual;
  const c = abrirModal('Associar ' + numOrc(o) + ' a uma folha de obra', `
    <div class="barra" style="margin:0"><input id="aNum" inputmode="numeric" placeholder="N.º da FO (ex.: 1836)" autocomplete="off"><button class="btn" id="aProcurar">Procurar</button></div>
    <div id="aLista"><div class="vazio">A carregar…</div></div>
    <div class="msg-erro" id="aErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button></div>`);
  const linha = (f) => `<button type="button" class="res-cli" data-f="${esc(f.id)}"><b>${esc(nFO(f.numero))}</b> <span class="badge">${esc(f.estado)}</span><br><span class="muted">${esc((f.descricao || '').split('\n')[0].slice(0, 70))}</span></button>`;
  let lista = [];
  const mostrar = () => {
    $('#aLista', c).innerHTML = lista.length ? lista.map(linha).join('') : '<p class="muted">Sem folhas deste cliente. Procure pelo n.º.</p>';
    $$('#aLista [data-f]', c).forEach((b) => b.onclick = () => comBotao(b, () => ligar(lista.find((f) => f.id === b.dataset.f))));
  };
  const ligar = async (f) => {
    try {
      const b = writeBatch(db);
      b.update(doc(db, 'orcamentos', o.id), { folhaId: f.id, folhaNumero: f.numero, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      if (!f.orcamentoId) b.update(doc(db, 'folhas', f.id), { orcamentoId: o.id, orcamentoNumero: numOrc(o), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      await b.commit();
      fecharModal();
      toast(`${numOrc(o)} associado à ${nFO(f.numero)}.`, 'ok');
      abrirDetalhe(o.id);
    } catch (e) { $('#aErro', c).textContent = erroFirebase(e); }
  };
  try {
    if (o.clienteId) {
      const ids = [...new Set([o.clienteId, clienteBase(o.clienteId)])];
      const s = await getDocs(query(collection(db, 'folhas'), where('clienteId', 'in', ids), limit(60)));
      lista = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((f) => f.estado !== 'Anulada')
        .sort((a, b) => (paraData(b.criadoEm) || 0) - (paraData(a.criadoEm) || 0)).slice(0, 30);
    }
  } catch (e) { $('#aErro', c).textContent = erroFirebase(e); }
  mostrar();
  $('#aProcurar', c).onclick = () => comBotao($('#aProcurar', c), async () => {
    const n = $('#aNum', c).value.replace(/\D/g, '');
    if (!n) return;
    try {
      const anos = [new Date().getFullYear(), new Date().getFullYear() - 1, new Date().getFullYear() - 2];
      const s = await getDocs(query(collection(db, 'folhas'), where('numero', 'in', anos.map((a) => `FO-${a}-${n.padStart(4, '0')}`)), limit(5)));
      lista = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      mostrar();
      if (!lista.length) $('#aLista', c).innerHTML = '<p class="muted">Não encontrei a FO ' + esc(n) + '.</p>';
    } catch (e) { $('#aErro', c).textContent = erroFirebase(e); }
  });
}

// orçamento aceite de uma folha parada «Pendente — Orçamento»: passa a «Pendente — Peças» (encomendar) ou retoma «Em curso»
async function retomarFolha(btn) {
  const ref = doc(db, 'folhas', atual.folhaId);
  const c = abrirModal('Retomar ' + atual.folhaNumero, `
    <p style="margin-top:0">O orçamento foi aceite. O que se segue na folha?</p>
    <div class="acoes" style="flex-direction:column;align-items:stretch">
      <button class="btn" data-r="pecas">Encomendar peças (Pendente — Peças)</button>
      <button class="btn btn-primario" data-r="agendar">Pronta a agendar (Por agendar)</button></div>
    <div class="msg-erro" id="tErro"></div>`);
  $$('[data-r]', c).forEach((b) => b.onclick = () => comBotao(b, async () => {
    try {
      await runTransaction(db, async (tx) => {
        const s = await tx.get(ref);
        const d = s.data();
        const nota = `Orçamento ${numOrc(atual)} aceite${atual.respostaNE ? ' (NE ' + atual.respostaNE + ')' : ''}`;
        let alt;
        if (b.dataset.r === 'pecas') {
          if (d.estado !== 'Pendente') throw new Error(`A folha está «${d.estado}».`);
          alt = { pendencia: { ...d.pendencia, motivo: 'Peças', nota, uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now() } };
        } else {
          alt = { estado: 'Por agendar', pendencia: null, historico: [...(d.historico || []), { estado: 'Por agendar', de: d.estado, uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now(), nota }], estadoAlteradoEm: serverTimestamp() };
        }
        tx.update(ref, { ...alt, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      });
      fecharModal();
      toast('Folha atualizada.', 'ok');
    } catch (e) { $('#tErro', c).textContent = erroFirebase(e); }
  }));
}
async function anular(btn, depois) {
  if (!(await confirmar(`Anular ${numOrc(atual)}?${atual.codigo ? ' O cliente deixa de poder aceitar pela página.' : ''}`, { ok: 'Anular', perigo: true }))) return;
  const fazer = async () => {
    try {
      const b = writeBatch(db);
      b.update(doc(db, 'orcamentos', atual.id), { estado: 'Anulado', atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      if (atual.codigo) b.update(doc(db, 'propostas', atual.codigo), { estado: 'Retirada' });
      await b.commit();
      toast('Orçamento anulado.', 'ok');
      if (depois) depois(); else abrirDetalhe(atual.id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  };
  if (btn) await comBotao(btn, fazer); else await fazer();
}

setTimeout(rota, 0);   // depois de carregados os módulos partilhados (proposta.doc.js: TIPOLOGIAS_ORC…)
