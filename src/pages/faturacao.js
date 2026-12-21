// Painel de faturação (só o Master): Concluída → Revista → (cliente exige NE: Aguarda NE → NE registada) → Faturada.
// «Exige nota de encomenda» é um campo da plataforma na ficha do cliente (clientes/{id}.exigeNE).
const sessao = await iniciarPagina({ perfis: ['master'] });

const MAX = 100;
let folhas = { rever: [], revista: [], aguarda: [] };
let clientes = {};          // clienteId -> {exigeNE, nome}
let valores = null;         // folhaId -> total (PHC), carregado a pedido
let pedidos = [];         // pedidosNE «Enviado» (email com link): para mostrar em Aguarda NE
let cursores = {};          // estado -> último documento lido (para «Carregar mais»); null = não há mais
let antigas = false;        // mostrar as FO anteriores à plataforma (criadas no PHC antes de 08/12/2026)
let procura = null;         // resultado da pesquisa (lista de folhas) ou null
const INICIO_PLATAFORMA = new Date(2026, 11, 8);
const ESTADO_SEP = { rever: ['Concluída'], pedir: ['Revista'], aguarda: ['Aguarda NE'], faturar: ['Revista', 'Aguarda NE'] };
const chaveEstado = { 'Concluída': 'rever', 'Revista': 'revista', 'Aguarda NE': 'aguarda' };
let sep = new URLSearchParams(location.search).get('s') || 'rever';

const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const diasDesde = (v) => (v ? Math.max(0, Math.floor((Date.now() - paraData(v).getTime()) / 86400000)) : 0);

$$('#sep button').forEach((b) => b.onclick = () => { sep = b.dataset.s; history.replaceState({}, '', pagina('faturacao', { s: sep })); render(); });
$('#btnValores').onclick = () => comBotao($('#btnValores'), carregarValores);

// mais recentes primeiro (criadoEm = data de criação, também no PHC); índice estado + criadoEm ↓
async function lerEstado(estado, depois = null) {
  const snap = await getDocs(query(collection(db, 'folhas'), where('estado', '==', estado), orderBy('criadoEm', 'desc'), ...(depois ? [startAfter(depois)] : []), limit(MAX)));
  cursores[estado] = snap.docs.length === MAX ? snap.docs[snap.docs.length - 1] : null;
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function carregar() {
  try {
    const [rever, revista, aguarda] = await Promise.all([lerEstado('Concluída'), lerEstado('Revista'), lerEstado('Aguarda NE')]);
    folhas = { rever, revista, aguarda };
    await lerClientes();
    if (await aplicarRespostasNE()) return carregar();
    try { pedidos = (await getDocs(query(collection(db, 'pedidosNE'), where('estado', 'in', ['Enviado', 'A validar', 'Recusado']), limit(100)))).docs.map((d) => ({ codigo: d.id, ...d.data() })); } catch (e) { pedidos = []; }
    if (await acertarPedidosEnviados(pedidos, folhas.revista)) return carregar();
    render();
  } catch (e) { $('#conteudo').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}

// ficha de cada cliente (só para saber se exige NE): uma leitura por cliente
async function lerClientes(extra = []) {
  const ids = [...new Set([...folhas.revista, ...folhas.aguarda, ...folhas.rever, ...extra].flatMap((f) => [f.clienteId, clienteBase(f.clienteId)]).filter((id) => id && !(id in clientes)))];
  await Promise.all(ids.map(async (id) => {
    try { const s = await getDoc(doc(db, 'clientes', id)); clientes[id] = s.exists() ? s.data() : {}; } catch (e) { clientes[id] = {}; }
  }));
}
async function carregarMais(btn) {
  await comBotao(btn, async () => {
    try {
      for (const e of ESTADO_SEP[sep]) if (cursores[e]) folhas[chaveEstado[e]].push(...(await lerEstado(e, cursores[e])));
      await lerClientes();
      render();
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}
// anterior à plataforma: criada no PHC antes de 08/12 e ainda no estado em que veio do PHC
// (se alguém a mexeu na plataforma — revista, NE… — o último registo do histórico não é do PHC e passa a contar)
const ehAntiga = (f) => {
  if (f.origem !== 'phc' || (paraData(f.criadoEm) || new Date()) >= INICIO_PLATAFORMA) return false;
  const h = (f.historico || [])[(f.historico || []).length - 1];
  return !h || h.uid === 'phc';
};
const exige = (f) => !!((clientes[f.clienteId] || {}).exigeNE || (clientes[clienteBase(f.clienteId)] || {}).exigeNE);
function grupos(todas = false) {
  const v = (l) => (todas || antigas ? l : l.filter((f) => !ehAntiga(f)));
  const rev = v(folhas.revista), agu = v(folhas.aguarda);
  return {
    rever: v(folhas.rever),
    pedir: rev.filter((f) => exige(f)),
    aguarda: agu.filter((f) => !f.ne),
    faturar: [...rev.filter((f) => !exige(f)), ...agu.filter((f) => f.ne)],
  };
}
const sepDaFolha = (f) => (f.estado === 'Concluída' ? 'rever' : f.estado === 'Revista' ? (exige(f) ? 'pedir' : 'faturar') : f.estado === 'Aguarda NE' ? (f.ne ? 'faturar' : 'aguarda') : '');
const NOME_SEP = { rever: 'Por rever', pedir: 'Pedir NE', aguarda: 'Aguarda NE', faturar: 'A faturar' };

// pesquisa por n.º de FO ou cliente (servidor: numero ou pesquisa[]), só nos estados da faturação
async function procurar() {
  const texto = $('#fatQ').value.trim();
  if (!texto) { procura = null; render(); return; }
  await comBotao($('#fatQBtn'), async () => {
    try {
      let docs = [];
      const n = texto.replace(/^FO\s*/i, '');
      if (/^\d{1,5}$/.test(n)) {
        const a = new Date().getFullYear();
        const nums = [a, a - 1, a - 2].map((x) => `FO-${x}-${n.padStart(4, '0')}`);
        docs = (await getDocs(query(collection(db, 'folhas'), where('numero', 'in', nums), limit(10)))).docs;
      } else {
        const palavras = normalizar(texto).split(/[^a-z0-9]+/).filter((p) => p.length >= 2).map((p) => p.slice(0, 15));
        if (!palavras.length) { toast('Escreva pelo menos 2 letras ou números.', 'erro'); return; }
        const chave = palavras.reduce((x, y) => (y.length > x.length ? y : x));
        docs = (await getDocs(query(collection(db, 'folhas'), where('pesquisa', 'array-contains', chave), orderBy('criadoEm', 'desc'), limit(60)))).docs
          .filter((d) => palavras.every((p) => (d.data().pesquisa || []).includes(p)));
      }
      procura = docs.map((d) => ({ id: d.id, ...d.data() }));
      // a pesquisa só traz as 60 mais recentes (muitas já faturadas): para os clientes encontrados, junta todas as folhas
      // que estão na faturação (Por rever, Revista, Aguarda NE), mesmo antigas
      const clis = [...new Set(procura.map((f) => f.clienteId).filter(Boolean))].slice(0, 5);
      for (const cid of clis) {
        const extra = await folhasFaturacaoDoCliente(cid, ['Concluída', 'Revista', 'Aguarda NE']);
        for (const f of extra) if (!procura.some((x) => x.id === f.id)) procura.push(f);
      }
      await lerClientes(procura);
      render();
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}
$('#fatQBtn').onclick = procurar;
$('#fatQ').onkeydown = (ev) => { if (ev.key === 'Enter') procurar(); };
$('#fatAntigas').onchange = () => { antigas = $('#fatAntigas').checked; render(); };
// todas as folhas de um cliente nos estados indicados (sem ordenar no Firestore: não precisa de índice composto)
async function folhasFaturacaoDoCliente(clienteId, estados) {
  const s = await getDocs(query(collection(db, 'folhas'), where('clienteId', '==', clienteId), where('estado', 'in', estados), limit(300)));
  return s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (paraData(b.criadoEm) || 0) - (paraData(a.criadoEm) || 0));
}
// Registar NE: todas as FO do cliente à espera de NE (também as que ainda não foram carregadas na lista)
async function registarNECliente(cid, b) {
  await comBotao(b, async () => {
    try {
      const l = [...grupos(true).aguarda.filter((f) => f.clienteId === cid)];
      for (const f of await folhasFaturacaoDoCliente(cid, ['Aguarda NE'])) if (!f.ne && !l.some((x) => x.id === f.id)) l.push(f);
      if (!l.length) { toast('Este cliente não tem folhas à espera de NE.', 'erro'); return; }
      registarNE(l, async () => { await carregar(); if (procura) await procurar(); });
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}
function porCliente(l) {
  const m = new Map();
  for (const f of l) { const k = f.clienteId || f.clienteNome; if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
  return [...m.values()].sort((a, b) => String(a[0].clienteNome).localeCompare(String(b[0].clienteNome), 'pt'));
}

function linhaFolha(f, botoes) {
  const v = valores && valores[f.id] != null ? ` · <b>${esc(eur(valores[f.id]))}</b>` : '';
  const pe = f.estado === 'Aguarda NE' ? pedidos.find((p) => (p.folhaIds || []).includes(f.id)) : null;
  const pedTxt = pe ? ` · <span title="${esc(pe.para || '')}">pedida por email${pe.vistoEm ? ', vista ' + esc(fmtData(pe.vistoEm)) : ', ainda não vista'}</span>`
    : f.estado === 'Aguarda NE' && !f.ne ? (f.nePedidaPor === 'manual' ? ' · pedida sem email' : f.nePedidaPor === 'email' ? ' · pedida por email' : '') : '';
  const neLink = f.ne && f.ne.viaLink ? ` · <span class="txt-ok">NE pelo link</span>${f.ne.temAnexo ? ` <button class="btn btn-peq" data-acao="verne" data-id="${esc(f.id)}">Ver NE</button>` : ''}` : '';
  const dias = f.estado === 'Aguarda NE' ? ` · <span class="${diasDesde(f.estadoAlteradoEm) > 15 ? 'txt-erro' : ''}">há ${diasDesde(f.estadoAlteradoEm)} dias</span>` : '';
  return `<div class="fat-linha" data-f="${esc(f.id)}">
    ${sep === 'pedir' && !procura ? `<input type="checkbox" class="fat-sel" data-sel="${esc(f.id)}" checked aria-label="Incluir no pedido de NE" style="width:auto;min-height:0;flex:0 0 auto">` : ''}
    <div class="fat-txt"><a href="${pagina('folhas', { id: f.id })}"><b>${esc(nFO(f.numero))}</b></a> <span class="tipo">${esc(f.tipo === 'AT' ? 'Assistência' : f.tipo)}</span>
      <div class="muted">${esc(f.dataPrevista ? fmtData(f.dataPrevista) : '—')} · ${esc(f.tecnicoNome || '—')}${dias}${v}${f.ne ? ` · NE ${esc(f.ne.numero || '(no documento)')}` : ''}${pedTxt}${neLink}</div>
      ${f.ne && f.ne.aviso ? `<div class="txt-erro" style="font-size:.85rem">${esc(f.ne.aviso)}</div>` : ''}
      ${f.descricao ? `<div class="fat-desc">${esc(f.descricao.split('\n')[0])}</div>` : ''}</div>
    <div class="fat-bts">${botoes(f)}</div>
  </div>`;
}

function render() {
  const g = grupos();
  const mais = (k) => ESTADO_SEP[k].some((e) => cursores[e]);
  $('#nRever').textContent = g.rever.length + (mais('rever') ? '+' : '');
  $('#nPedir').textContent = g.pedir.length + (mais('pedir') ? '+' : '');
  $('#nAguarda').textContent = g.aguarda.length + (mais('aguarda') ? '+' : '');
  $('#nFaturar').textContent = g.faturar.length + (mais('faturar') ? '+' : '');
  const nAnt = [...folhas.rever, ...folhas.revista, ...folhas.aguarda].filter(ehAntiga).length;
  $('#fatAntigasN').textContent = nAnt + ([...Object.values(cursores)].some(Boolean) ? '+' : '');
  if (procura) { renderProcura(); return; }
  $$('#sep button').forEach((b) => b.classList.toggle('ativo', b.dataset.s === sep));
  const l = g[sep];
  const ajuda = {
    rever: 'Concluídas pelo técnico. Confira tempos, material e descrição na folha e marque como revista.',
    pedir: 'Revistas de clientes que exigem nota de encomenda. Escolha as folhas e carregue em «Pedir NE por email» (vai com os valores do PHC e um link para o cliente enviar a NE), ou «Sem email» se já a pediu de outra forma.',
    aguarda: 'À espera da nota de encomenda do cliente. Ao recebê-la, registe o n.º (pode cobrir várias folhas).',
    faturar: 'Prontas a faturar no PHC: revistas de clientes sem exigência de NE, ou com a NE já registada.',
  }[sep];
  const pend = sep === 'pedir' ? pedidos.filter((p) => p.estado !== 'Enviado') : [];
  const avisoPed = pend.map((p) => `<div class="${p.estado === 'Recusado' ? 'msg-erro' : 'aviso-concl'}" style="margin-bottom:8px" data-ped="${esc(p.codigo)}">
      <b>${esc(p.clienteNome)}</b> · ${esc((p.folhas || []).map((f) => nFO(f.numero)).join(', '))}: ${p.estado === 'A validar' ? 'pedido de NE à espera da confirmação dos valores pelo PHC (PontePHC).' : 'pedido NÃO enviado — ' + esc(p.validacao || 'valores diferentes no PHC')}
      <button class="btn btn-peq" data-acao="dispensar" data-cod="${esc(p.codigo)}">${p.estado === 'A validar' ? 'Cancelar pedido' : 'Dispensar'}</button></div>`).join('');
  const btMais = mais(sep) ? '<div class="acoes" style="justify-content:center"><button class="btn" id="btnMais">Carregar mais</button></div>' : '';
  if (!l.length) { $('#conteudo').innerHTML = avisoPed + `<p class="muted">${esc(ajuda)}</p><div class="vazio">Nada nesta fase${antigas ? '' : ' (sem contar as anteriores à plataforma)'}.</div>${btMais}`; if ($('#btnMais')) $('#btnMais').onclick = () => carregarMais($('#btnMais')); return; }
  const bt = {
    rever: (f) => `<button class="btn btn-peq btn-primario" data-acao="revista" data-id="${esc(f.id)}">Revista ✓</button>`,
    pedir: () => '',
    aguarda: (f) => `<button class="btn btn-peq" data-acao="porpedir" data-id="${esc(f.id)}" title="NE marcada como pedida por engano">Voltar a por pedir</button>`,
    faturar: (f) => `<button class="btn btn-peq" data-acao="faturada" data-id="${esc(f.id)}">Faturada</button>`,
  }[sep];
  $('#conteudo').innerHTML = avisoPed + `<p class="muted" style="margin-top:0">${esc(ajuda)} Mais recentes primeiro.</p>` + porCliente(l).map((grupo) => {
    const c = grupo[0];
    const tot = valores ? grupo.reduce((s, f) => s + (Number(valores[f.id]) || 0), 0) : null;
    const cab = sep === 'pedir' ? `<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><button class="btn btn-peq btn-primario" data-acao="pediremail" data-cli="${esc(c.clienteId)}">Pedir NE por email</button><button class="btn btn-peq" data-acao="pedir" data-cli="${esc(c.clienteId)}">Sem email</button></div>`
      : sep === 'aguarda' ? `<button class="btn btn-peq btn-primario" data-acao="ne" data-cli="${esc(c.clienteId)}">Registar NE</button>` : '';
    return `<div class="cartao fat-cli" data-cli="${esc(c.clienteId)}">
      <div class="fat-cab"><div><b>${esc(c.clienteNome)}</b>${exige(c) ? ' <span class="badge estado-aguarda-ne">Exige NE</span>' : ''}
        <div class="muted">${grupo.length} folha${grupo.length > 1 ? 's' : ''}${tot != null ? ' · ' + esc(eur(tot)) : ''}</div></div>${cab}</div>
      ${grupo.map((f) => linhaFolha(f, bt)).join('')}
    </div>`;
  }).join('') + btMais;
  if ($('#btnMais')) $('#btnMais').onclick = () => carregarMais($('#btnMais'));
}
function renderProcura() {
  const l = procura.filter((f) => sepDaFolha(f));
  const outras = procura.length - l.length;
  $('#conteudo').innerHTML = `<div class="fat-cab" style="margin-bottom:8px"><span class="muted">${l.length} folha${l.length === 1 ? '' : 's'} na faturação${outras ? ` · ${outras} noutros estados (ver em Folhas)` : ''}</span>
      <button class="btn btn-peq" id="fatLimpar">Limpar pesquisa</button></div>
    ${l.length ? porCliente(l).map((grupo) => `<div class="cartao fat-cli"><div class="fat-cab"><div><b>${esc(grupo[0].clienteNome)}</b>${exige(grupo[0]) ? ' <span class="badge estado-aguarda-ne">Exige NE</span>' : ''}</div>${grupo.some((f) => sepDaFolha(f) === 'aguarda') && grupo[0].clienteId ? `<button class="btn btn-peq btn-primario" data-acao="ne" data-cli="${esc(grupo[0].clienteId)}">Registar NE (${grupo.filter((f) => sepDaFolha(f) === 'aguarda').length})</button>` : ''}</div>
      ${grupo.map((f) => linhaFolha(f, () => `<span class="badge estado-${esc(normalizar(f.estado).replace(/\s+/g, '-'))}">${esc(NOME_SEP[sepDaFolha(f)])}</span>`)).join('')}</div>`).join('') : '<div class="vazio">Nenhuma folha encontrada na faturação.</div>'}`;
  $('#fatLimpar').onclick = () => { procura = null; $('#fatQ').value = ''; render(); };
}

$('#conteudo').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-acao]');
  if (!b) return;
  const a = b.dataset.acao;
  const todas = [...folhas.rever, ...folhas.revista, ...folhas.aguarda, ...(procura || [])];
  if (a === 'revista') comBotao(b, () => mudar([todas.find((f) => f.id === b.dataset.id)], 'Revista', {}, 'Folha marcada como revista.'));
  if (a === 'faturada') faturar(todas.find((f) => f.id === b.dataset.id), b);
  if (a === 'verne') verNE(b.dataset.id, b);
  if (a === 'dispensar') comBotao(b, async () => { try { await deleteDoc(doc(db, 'pedidosNE', b.dataset.cod)); await carregar(); } catch (e) { toast(erroFirebase(e), 'erro'); } });
  if (a === 'pediremail') { const l = selecionadas(b.dataset.cli); if (l.length) pedirPorEmail(l, clientes[l[0].clienteId], carregar); }
  if (a === 'pedir') {
    const l = selecionadas(b.dataset.cli);
    if (!l.length) return;
    comBotao(b, () => nePedidaSemEmail(l, carregar));
  }
  if (a === 'ne') registarNECliente(b.dataset.cli, b);
  if (a === 'porpedir') voltarPorPedir(todas.find((f) => f.id === b.dataset.id), carregar);
});

// folhas com visto no cartão do cliente (separador Pedir NE)
function selecionadas(cli) {
  const ids = $$(`.fat-cli[data-cli="${CSS.escape(cli)}"] [data-sel]`).filter((x) => x.checked).map((x) => x.dataset.sel);
  const l = grupos().pedir.filter((f) => ids.includes(f.id));
  if (!l.length) toast('Escolha pelo menos uma folha.', 'erro');
  return l;
}

// respostas pelo link (pedidosNE «Respondido»): o n.º e o anexo passam para as folhas (que seguem para «A faturar»)
const neFalhados = new Set();   // não repetir na mesma visita um pedido que falhou
async function aplicarRespostasNE() {
  let snap, feitos = 0;
  try { snap = await getDocs(query(collection(db, 'pedidosNE'), where('estado', '==', 'Respondido'), limit(20))); } catch (e) { return false; }
  for (const d of snap.docs) {
    if (neFalhados.has(d.id)) continue;
    const p = d.data();
    try {
      const avisos = [];
      const b = writeBatch(db);
      for (const fp of p.folhas || []) {
        const sf = await getDoc(doc(db, 'folhas', fp.id));
        if (!sf.exists() || sf.data().estado !== 'Aguarda NE') continue;
        let aviso = '';
        try { const s = await getDoc(doc(db, 'folhas', fp.id, 'privado', 'phc')); if (s.exists() && Math.abs(arred2(s.data().totalVenda) - fp.total) >= 0.005) aviso = 'O valor da FO no PHC mudou depois do pedido de NE: confira antes de faturar.'; } catch (e) { /* sem valores */ }
        if (aviso) avisos.push(nFO(fp.numero));
        b.update(doc(db, 'folhas', fp.id), { ne: { numero: p.neNumero || '', data: p.respondidoEm || Timestamp.now(), registadaEm: Timestamp.now(), uid: sessao.uid, viaLink: true, temAnexo: !!p.anexo, nome: p.respostaNome || '', nota: p.respostaNota || '', aviso },
          atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      }
      b.update(doc(db, 'pedidosNE', d.id), { estado: 'Aplicado', aplicadoEm: serverTimestamp(), aplicadoPor: sessao.uid, diferencas: avisos });
      await b.commit();
      feitos++;
      toast(`${p.clienteNome}: NE ${p.neNumero || '(documento)'} recebida pelo link.${avisos.length ? ' Atenção: valores mudaram em ' + avisos.join(', ') + '.' : ''}`, avisos.length ? 'erro' : 'ok', 8000);
    } catch (e) { neFalhados.add(d.id); toast('NE de ' + p.clienteNome + ': ' + erroFirebase(e), 'erro', 6000); }
  }
  return feitos > 0;
}
function faturar(f, btn) {
  const c = abrirModal('Marcar como faturada', `<p style="margin-top:0">${esc(nFO(f.numero))} · ${esc(f.clienteNome)}</p>
    <label class="campo"><span>N.º da fatura (opcional)</span><input id="fNum" autocomplete="off" placeholder="Ex.: FT 2026/123"></label>
    <p class="muted">Normalmente não é preciso: a folha passa a «Faturada» sozinha quando a FO é faturada (fechada) no PHC. Use só para trabalho que não se fatura no PHC.</p>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="fOk">Faturada</button></div>`);
  $('#fOk', c).onclick = () => {
    const n = $('#fNum', c).value.trim();
    fecharModal();
    comBotao(btn, () => mudar([f], 'Faturada', n ? { numeroFatura: n } : {}, 'Folha marcada como faturada.'));
  };
}

// totais (só PHC: folhas/{id}/privado/phc.totalVenda), lidos a pedido
async function mudar(lista, novo, extra, msg) { await mudarFolhas(lista, novo, extra, msg); await carregar(); }

async function carregarValores() {
  const l = [...folhas.revista, ...folhas.aguarda, ...folhas.rever, ...(procura || [])];
  valores = {};
  await Promise.all(l.map(async (f) => {
    try { const s = await getDoc(doc(db, 'folhas', f.id, 'privado', 'phc')); if (s.exists() && s.data().totalVenda != null) valores[f.id] = s.data().totalVenda; } catch (e) { /* sem valor */ }
  }));
  $('#btnValores').classList.add('oculto');
  render();
}

carregar();
