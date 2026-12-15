// Painel de faturação (só o Master): Concluída → Revista → (cliente exige NE: Aguarda NE → NE registada) → Faturada.
// «Exige nota de encomenda» é um campo da plataforma na ficha do cliente (clientes/{id}.exigeNE).
const sessao = await iniciarPagina({ perfis: ['master'] });

const MAX = 100;
let folhas = { rever: [], revista: [], aguarda: [] };
let clientes = {};          // clienteId -> {exigeNE, nome}
let valores = null;         // folhaId -> total (PHC), carregado a pedido
let pedidos = [];         // pedidosNE «Enviado» (email com link): para mostrar em Aguarda NE
let sep = new URLSearchParams(location.search).get('s') || 'rever';

const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const diasDesde = (v) => (v ? Math.max(0, Math.floor((Date.now() - paraData(v).getTime()) / 86400000)) : 0);

$$('#sep button').forEach((b) => b.onclick = () => { sep = b.dataset.s; history.replaceState({}, '', pagina('faturacao', { s: sep })); render(); });
$('#btnValores').onclick = () => comBotao($('#btnValores'), carregarValores);

async function lerEstado(estado) {
  const snap = await getDocs(query(collection(db, 'folhas'), where('estado', '==', estado), orderBy('dataPrevista', 'asc'), limit(MAX)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function carregar() {
  try {
    const [rever, revista, aguarda] = await Promise.all([lerEstado('Concluída'), lerEstado('Revista'), lerEstado('Aguarda NE')]);
    folhas = { rever, revista, aguarda };
    if (await aplicarRespostasNE()) return carregar();
    try { pedidos = (await getDocs(query(collection(db, 'pedidosNE'), where('estado', '==', 'Enviado'), limit(100)))).docs.map((d) => ({ codigo: d.id, ...d.data() })); } catch (e) { pedidos = []; }
    // ficha de cada cliente (só para saber se exige NE): uma leitura por cliente
    const ids = [...new Set([...revista, ...aguarda, ...rever].map((f) => f.clienteId).filter((id) => id && !(id in clientes)))];
    await Promise.all(ids.map(async (id) => {
      try { const s = await getDoc(doc(db, 'clientes', id)); clientes[id] = s.exists() ? s.data() : {}; } catch (e) { clientes[id] = {}; }
    }));
    render();
  } catch (e) { $('#conteudo').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}

const exige = (f) => !!(clientes[f.clienteId] || {}).exigeNE;
function grupos() {
  return {
    rever: folhas.rever,
    pedir: folhas.revista.filter((f) => exige(f)),
    aguarda: folhas.aguarda.filter((f) => !f.ne),
    faturar: [...folhas.revista.filter((f) => !exige(f)), ...folhas.aguarda.filter((f) => f.ne)],
  };
}
function porCliente(l) {
  const m = new Map();
  for (const f of l) { const k = f.clienteId || f.clienteNome; if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
  return [...m.values()].sort((a, b) => String(a[0].clienteNome).localeCompare(String(b[0].clienteNome), 'pt'));
}

function linhaFolha(f, botoes) {
  const v = valores && valores[f.id] != null ? ` · <b>${esc(eur(valores[f.id]))}</b>` : '';
  const pe = f.estado === 'Aguarda NE' ? pedidos.find((p) => (p.folhaIds || []).includes(f.id)) : null;
  const pedTxt = pe ? ` · <span title="${esc(pe.para || '')}">pedida por email${pe.vistoEm ? ', vista ' + esc(fmtData(pe.vistoEm)) : ', ainda não vista'}</span>` : '';
  const neLink = f.ne && f.ne.viaLink ? ` · <span class="txt-ok">NE pelo link</span>${f.ne.temAnexo ? ` <button class="btn btn-peq" data-acao="verne" data-id="${esc(f.id)}">Ver NE</button>` : ''}` : '';
  const dias = f.estado === 'Aguarda NE' ? ` · <span class="${diasDesde(f.estadoAlteradoEm) > 15 ? 'txt-erro' : ''}">há ${diasDesde(f.estadoAlteradoEm)} dias</span>` : '';
  return `<div class="fat-linha" data-f="${esc(f.id)}">
    ${sep === 'pedir' ? `<input type="checkbox" class="fat-sel" data-sel="${esc(f.id)}" checked aria-label="Incluir no pedido de NE" style="width:auto;min-height:0;flex:0 0 auto">` : ''}
    <div class="fat-txt"><a href="${pagina('folhas', { id: f.id })}"><b>${esc(nFO(f.numero))}</b></a> <span class="tipo">${esc(f.tipo === 'AT' ? 'Assistência' : f.tipo)}</span>
      <div class="muted">${esc(f.dataPrevista ? fmtData(f.dataPrevista) : '—')} · ${esc(f.tecnicoNome || '—')}${dias}${v}${f.ne ? ` · NE ${esc(f.ne.numero || '(no documento)')}` : ''}${pedTxt}${neLink}</div>
      ${f.ne && f.ne.aviso ? `<div class="txt-erro" style="font-size:.85rem">${esc(f.ne.aviso)}</div>` : ''}
      ${f.descricao ? `<div class="fat-desc">${esc(f.descricao.split('\n')[0])}</div>` : ''}</div>
    <div class="fat-bts">${botoes(f)}</div>
  </div>`;
}

function render() {
  const g = grupos();
  $('#nRever').textContent = g.rever.length;
  $('#nPedir').textContent = g.pedir.length;
  $('#nAguarda').textContent = g.aguarda.length;
  $('#nFaturar').textContent = g.faturar.length;
  $$('#sep button').forEach((b) => b.classList.toggle('ativo', b.dataset.s === sep));
  const l = g[sep];
  const ajuda = {
    rever: 'Concluídas pelo técnico. Confira tempos, material e descrição na folha e marque como revista.',
    pedir: 'Revistas de clientes que exigem nota de encomenda. Escolha as folhas e carregue em «Pedir NE por email» (vai com os valores do PHC e um link para o cliente enviar a NE), ou «Sem email» se já a pediu de outra forma.',
    aguarda: 'À espera da nota de encomenda do cliente. Ao recebê-la, registe o n.º (pode cobrir várias folhas).',
    faturar: 'Prontas a faturar no PHC: revistas de clientes sem exigência de NE, ou com a NE já registada.',
  }[sep];
  if (!l.length) { $('#conteudo').innerHTML = `<p class="muted">${esc(ajuda)}</p><div class="vazio">Nada nesta fase.</div>`; return; }
  const bt = {
    rever: (f) => `<button class="btn btn-peq btn-primario" data-acao="revista" data-id="${esc(f.id)}">Revista ✓</button>`,
    pedir: () => '',
    aguarda: () => '',
    faturar: (f) => `<button class="btn btn-peq" data-acao="faturada" data-id="${esc(f.id)}">Faturada</button>`,
  }[sep];
  $('#conteudo').innerHTML = `<p class="muted" style="margin-top:0">${esc(ajuda)}${l.length >= MAX ? ' (primeiras ' + MAX + ')' : ''}</p>` + porCliente(l).map((grupo) => {
    const c = grupo[0];
    const tot = valores ? grupo.reduce((s, f) => s + (Number(valores[f.id]) || 0), 0) : null;
    const cab = sep === 'pedir' ? `<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><button class="btn btn-peq btn-primario" data-acao="pediremail" data-cli="${esc(c.clienteId)}">Pedir NE por email</button><button class="btn btn-peq" data-acao="pedir" data-cli="${esc(c.clienteId)}">Sem email</button></div>`
      : sep === 'aguarda' ? `<button class="btn btn-peq btn-primario" data-acao="ne" data-cli="${esc(c.clienteId)}">Registar NE</button>` : '';
    return `<div class="cartao fat-cli" data-cli="${esc(c.clienteId)}">
      <div class="fat-cab"><div><b>${esc(c.clienteNome)}</b>${exige(c) ? ' <span class="badge estado-aguarda-ne">Exige NE</span>' : ''}
        <div class="muted">${grupo.length} folha${grupo.length > 1 ? 's' : ''}${tot != null ? ' · ' + esc(eur(tot)) : ''}</div></div>${cab}</div>
      ${grupo.map((f) => linhaFolha(f, bt)).join('')}
    </div>`;
  }).join('');
}

$('#conteudo').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-acao]');
  if (!b) return;
  const a = b.dataset.acao;
  const todas = [...folhas.rever, ...folhas.revista, ...folhas.aguarda];
  if (a === 'revista') comBotao(b, () => mudar([todas.find((f) => f.id === b.dataset.id)], 'Revista', {}, 'Folha marcada como revista.'));
  if (a === 'faturada') faturar(todas.find((f) => f.id === b.dataset.id), b);
  if (a === 'verne') verNE(b.dataset.id, b);
  if (a === 'pediremail') { const l = selecionadas(b.dataset.cli); if (l.length) pedirPorEmail(l); }
  if (a === 'pedir') {
    const l = selecionadas(b.dataset.cli);
    if (!l.length) return;
    comBotao(b, () => mudar(l, 'Aguarda NE', { nePedidaEm: Timestamp.now() }, `${l.length} folha${l.length > 1 ? 's' : ''} a aguardar NE.`));
  }
  if (a === 'ne') registarNE(grupos().aguarda.filter((f) => f.clienteId === b.dataset.cli));
});

// folhas com visto no cartão do cliente (separador Pedir NE)
function selecionadas(cli) {
  const ids = $$(`.fat-cli[data-cli="${CSS.escape(cli)}"] [data-sel]`).filter((x) => x.checked).map((x) => x.dataset.sel);
  const l = grupos().pedir.filter((f) => ids.includes(f.id));
  if (!l.length) toast('Escolha pelo menos uma folha.', 'erro');
  return l;
}

// ---------- Pedido de NE por email (valores do PHC: folhas/{id}/privado/phc, copiados tal como estão) ----------
async function pedirPorEmail(lista) {
  const cli = clientes[lista[0].clienteId] || {};
  const c = abrirModal('Pedir nota de encomenda', '<div class="vazio">A ler os valores das FO no PHC…</div>');
  c.closest('.modal').classList.add('modal-largo');
  const ok = [], erros = [];
  await Promise.all(lista.map(async (f) => {
    let phc = null;
    try { const s = await getDoc(doc(db, 'folhas', f.id, 'privado', 'phc')); if (s.exists()) phc = s.data(); } catch (e) { /* sem valores */ }
    const r = folhaPedidoNE(f, phc);
    if (r.folha) ok.push(r.folha); else erros.push(`${nFO(f.numero)}: ${r.erro}`);
  }));
  ok.sort((a, b) => String(a.numero).localeCompare(String(b.numero)));
  const p = { clienteId: lista[0].clienteId, clienteNome: lista[0].clienteNome, clienteNif: lista[0].clienteNif || cli.nif || '', folhas: ok, total: arred2(ok.reduce((s, f) => s + f.total, 0)), data: new Date() };
  c.innerHTML = `${erros.length ? `<div class="msg-erro" id="pnErros" style="margin-bottom:10px">Ficam de fora:<br>${erros.map(esc).join('<br>')}</div>` : ''}
    ${ok.length ? `<label class="campo"><span>Email do cliente *</span><input type="email" id="pnEmail" inputmode="email" value="${esc(cli.email || lista[0].clienteEmail || '')}" placeholder="email@cliente.pt"></label>
      <p class="muted" style="font-size:.85rem;margin-top:0">Valores tal como estão nas FO do PHC (última leitura da PontePHC). Se alterou alguma FO no PHC há minutos, feche, carregue em ↻ PHC e volte a abrir. Cópia oculta para si.</p>
      <div style="border:1px solid var(--linha);border-radius:8px;max-height:50vh;overflow:auto" id="pnPrev">${htmlPedidoNE(p)}</div>` : ''}
    <div class="msg-erro" id="pnErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button>${ok.length ? `<button class="btn btn-primario" id="pnOk">Enviar (${ok.length} FO · ${esc(eurN(p.total))})</button>` : ''}</div>`;
  if (!ok.length) return;
  $('#pnOk', c).onclick = () => {
    const para = $('#pnEmail', c).value.trim();
    if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(para)) { $('#pnErro', c).textContent = 'Indique um email válido.'; return; }
    comBotao($('#pnOk', c), async () => {
      try {
        const codigo = novoCodigoLink();
        const link = linkEncomenda(codigo);
        const b = writeBatch(db);
        b.set(doc(db, 'pedidosNE', codigo), { ...p, data: Timestamp.now(), folhaIds: ok.map((f) => f.id), para, estado: 'Enviado', notificar: 'nao', criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email });
        b.set(doc(collection(db, 'emails')), emailPedidoNE(p, para, link, codigo));
        await b.commit();
        tocarCampainha();
        fecharModal();
        const env = lista.filter((f) => ok.some((x) => x.id === f.id));
        await mudar(env, 'Aguarda NE', { nePedidaEm: Timestamp.now() }, `Pedido de NE enviado para ${para} (${env.length} FO).`);
      } catch (e) { $('#pnErro', c).textContent = erroFirebase(e); }
    });
  };
}
function emailPedidoNE(p, para, link, codigo) {
  const nums = p.folhas.map((f) => nFO(f.numero)).join(', ');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:760px;margin:0 auto">
    <div style="padding:14px 16px 0;font-size:14px">
      <p style="margin:0 0 10px">Exmos. Senhores,</p>
      <p style="margin:0 0 10px">Para podermos faturar ${p.folhas.length > 1 ? 'os trabalhos' : 'o trabalho'} (${esc(nums)}), no valor de <b>${esc(eurN(p.total))}</b> s/IVA, pedimos a V. nota de encomenda.</p>
      <p style="margin:14px 0"><a href="${esc(link)}" style="background:${COR_ARPURO};color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:bold;display:inline-block">Enviar a nota de encomenda</a></p>
      <p style="margin:0 0 4px;font-size:13px;color:#475569">No link pode indicar o n.º e anexar o documento (PDF). Também pode responder a este email com a nota de encomenda. Se o botão não funcionar, copie este endereço:<br><span style="word-break:break-all">${esc(link)}</span></p>
    </div>
    ${htmlPedidoNE(p)}
    <div style="padding:0 16px 16px;font-size:14px"><p style="margin:12px 0 0">Com os melhores cumprimentos,<br>Arpuro Climatização</p></div></div>`;
  const texto = `Arpuro Climatização — pedido de nota de encomenda\n\nFolhas de obra: ${nums}\nValor: ${eurN(p.total)} s/IVA\n\nEnviar a nota de encomenda: ${link}\n\nPode também responder a este email com a nota de encomenda.`;
  return { tipo: 'pedidoNE', estado: 'Pendente', para, assunto: `Pedido de nota de encomenda — ${nums} — Arpuro Climatização`, html, texto, assinaturaPng: '',
    folhaId: '', pedidoNE: codigo, criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email, criadoEm: serverTimestamp() };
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
async function verNE(folhaId, btn) {
  await comBotao(btn, async () => {
    try {
      const s = await getDocs(query(collection(db, 'pedidosNE'), where('folhaIds', 'array-contains', folhaId), limit(5)));
      const p = s.docs.map((d) => d.data()).find((x) => x.anexo);
      if (!p) { toast('Documento não encontrado.', 'erro'); return; }
      const url = await getDownloadURL(sRef(storage, p.anexo.caminho));
      window.open(url, '_blank', 'noopener');
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}

// muda o estado de uma ou várias folhas (uma transação por folha; histórico com utilizador e hora)
async function mudar(lista, novo, extra, msg) {
  let ok = 0;
  for (const f of lista) {
    const ref = doc(db, 'folhas', f.id);
    try {
      await runTransaction(db, async (tx) => {
        const s = await tx.get(ref);
        const d = s.data();
        if (d.estado !== f.estado) throw Object.assign(new Error(`${nFO(f.numero)} foi alterada entretanto. Atualize a página.`), { code: 'alterada' });
        let aplicar = null;
        if (novo === 'Faturada') {
          const mov = movLibertarFolha(d);
          if (Object.keys(mov).length) aplicar = await aplicarReservas(tx, mov);
        }
        const entrada = { estado: novo, de: d.estado, uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now() };
        if (extra.numeroFatura) entrada.nota = 'Fatura ' + extra.numeroFatura;
        tx.update(ref, { ...extra, estado: novo, historico: [...(d.historico || []), entrada], estadoAlteradoEm: serverTimestamp(), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        if (aplicar) aplicar();
      });
      ok++;
    } catch (e) { toast(erroFirebase(e), 'erro', 6000); }
  }
  if (ok) toast(msg, 'ok');
  await carregar();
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

function registarNE(lista) {
  const c = abrirModal('Registar nota de encomenda', `<p style="margin-top:0"><b>${esc(lista[0].clienteNome)}</b></p>
    <div class="grelha-2">
      <label class="campo"><span>N.º da NE *</span><input id="neNum" autocomplete="off"></label>
      <label class="campo"><span>Data</span><input type="date" id="neData" value="${isoLocal(new Date())}"></label>
    </div>
    <div class="campo"><span>Folhas abrangidas</span>${lista.map((f) => `<label class="interruptor" style="display:flex;margin:6px 0"><input type="checkbox" data-ne="${esc(f.id)}" checked> ${esc(nFO(f.numero))} — ${esc((f.descricao || '').split('\n')[0].slice(0, 60))}</label>`).join('')}</div>
    <div class="msg-erro" id="neErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="neOk">Registar</button></div>`);
  $('#neOk', c).onclick = () => {
    const numero = $('#neNum', c).value.trim();
    const sel = $$('[data-ne]', c).filter((x) => x.checked).map((x) => x.dataset.ne);
    if (!numero) { $('#neErro', c).textContent = 'Indique o n.º da nota de encomenda.'; return; }
    if (!sel.length) { $('#neErro', c).textContent = 'Escolha pelo menos uma folha.'; return; }
    const ne = { numero, data: Timestamp.fromDate(deIsoLocal($('#neData', c).value || isoLocal(new Date()))), registadaEm: Timestamp.now(), uid: sessao.uid };
    comBotao($('#neOk', c), async () => {
      try {
        const b = writeBatch(db);
        for (const id of sel) b.update(doc(db, 'folhas', id), { ne, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        await b.commit();
        fecharModal();
        toast(`NE ${numero} registada em ${sel.length} folha${sel.length > 1 ? 's' : ''}: passa${sel.length > 1 ? 'm' : ''} para «A faturar».`, 'ok', 5000);
        await carregar();
      } catch (e) { $('#neErro', c).textContent = erroFirebase(e); }
    });
  };
}

// totais (só PHC: folhas/{id}/privado/phc.totalVenda), lidos a pedido
async function carregarValores() {
  const l = [...folhas.revista, ...folhas.aguarda, ...folhas.rever];
  valores = {};
  await Promise.all(l.map(async (f) => {
    try { const s = await getDoc(doc(db, 'folhas', f.id, 'privado', 'phc')); if (s.exists() && s.data().totalVenda != null) valores[f.id] = s.data().totalVenda; } catch (e) { /* sem valor */ }
  }));
  $('#btnValores').classList.add('oculto');
  render();
}

carregar();
