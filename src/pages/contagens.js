// Contagens de stock do armazém 99 (sem valores).
// O escritório cria a contagem (artigos com stock no PHC) e escolhe quem conta; o técnico conta às cegas (não vê o esperado)
// e entrega; o escritório compara com o esperado no armazém (= disponível: stock − FO por faturar − guias/carrinhas),
// pede recontagem das diferenças e aprova. O acerto do stock faz-se no PHC (lista de acertos em CSV).
//  contagens/{id}: titulo, estado (Em contagem → Para aprovar → Aprovada | Anulada), contadores[], contadoresNomes[], nLinhas, nContadas, ...
//  contagens/{id}/linhas/{artigoId}: ref, design, unidade, comSerie, contado (null = por contar), naoEncontrado, series, nota,
//    esperado (fotografia do esperado no momento da contagem), contadoPor/Nome/Em, recontar, contadoAnterior, extra
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);
let lista = [], cursor = null;

if (staff) $('#btnNova').classList.remove('oculto');
else $('#tituloLista').textContent = 'As minhas contagens';
$('#btnNova').onclick = () => formNova();
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarLista(true));

const nomeCont = (c) => c.titulo || 'Contagem';
const temDif = (l) => l.contado != null && Math.abs((Number(l.contado) || 0) - (Number(l.esperado) || 0)) > 0.0005;

// ---------- Lista ----------
async function carregarLista(mais = false) {
  if (!mais) { lista = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  try {
    let docs;
    if (staff) {
      const c = [orderBy('criadoEm', 'desc')];
      if (cursor) c.push(startAfter(cursor));
      c.push(limit(PAGINA_TAM));
      const snap = await getDocs(query(collection(db, 'contagens'), ...c));
      docs = snap.docs; cursor = snap.docs[snap.docs.length - 1] || cursor;
      $('#maisWrap').classList.toggle('oculto', snap.docs.length < PAGINA_TAM);
    } else {
      // só igualdade (sem índice composto); ordena aqui
      const snap = await getDocs(query(collection(db, 'contagens'), where('contadores', 'array-contains', sessao.uid), limit(50)));
      docs = snap.docs.slice().sort((a, b) => (b.data().criadoEm?.toMillis?.() || 0) - (a.data().criadoEm?.toMillis?.() || 0));
      $('#maisWrap').classList.add('oculto');
    }
    lista = lista.concat(docs.map((d) => ({ id: d.id, ...d.data() })));
    $('#lista').innerHTML = lista.length ? lista.map((c) => `
      <a class="lista-item ${classeEstado(c.estado).replace('estado-', 'b-')}" href="${pagina('contagens', { id: c.id })}" data-id="${esc(c.id)}">
        <div class="li-topo"><span class="li-titulo">${esc(nomeCont(c))}</span>${badgeEstado(c.estado)}</div>
        <div class="li-sub">${esc(fmtData(c.criadoEm))} · ${esc((c.contadoresNomes || []).join(', '))}</div>
        <div class="li-meta">${num(c.nLinhas)} artigos${c.nContadas != null ? ` · ${num(c.nContadas)} contados` : ''}</div>
      </a>`).join('') : `<div class="vazio">${staff ? 'Ainda não há contagens. Carregue em «+ Nova contagem».' : 'Não tem contagens atribuídas.'}</div>`;
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
const num = (v) => (Number(v) || 0).toLocaleString('pt-PT');
$('#lista').addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-id]');
  if (!a || ev.metaKey || ev.ctrlKey) return;
  ev.preventDefault();
  irPara({ id: a.dataset.id });
});
function irPara(params) { history.pushState({}, '', pagina('contagens', params)); rota(); }
window.addEventListener('popstate', rota);
function rota() {
  const p = new URLSearchParams(location.search);
  fecharModal();
  if (p.get('id')) { abrirDetalhe(p.get('id')); return; }
  $('#vDetalhe').classList.add('oculto');
  $('#vLista').classList.remove('oculto');
  if (!lista.length) carregarLista();
}

// ---------- Nova contagem (escritório) ----------
async function formNova() {
  let tecs = [];
  try { tecs = await carregarTecnicos(); } catch (e) { toast(erroFirebase(e), 'erro'); return; }
  const hoje = new Date();
  const c = abrirModal('Nova contagem', `
    <label class="campo"><span>Nome</span><input id="nTitulo" maxlength="80" value="Contagem ${esc(fmtData(hoje))}"></label>
    <label class="campo"><span>Que artigos</span><select id="nAmbito">
      <option value="stock">Todos os que têm stock no PHC (armazém 99)</option>
      <option value="texto">Só os que contêm um texto (referência ou nome)</option>
    </select></label>
    <label class="campo oculto" id="nTextoW"><span>Texto</span><input id="nTexto" placeholder="ex.: tubo, R410, daikin"></label>
    <div class="campo"><span>Quem conta</span>
      <div id="nTecs" style="display:flex;flex-direction:column;gap:6px;margin-top:4px">${tecs.map((t) => `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" value="${esc(t.uid)}" data-nome="${esc(t.nome || t.email)}" style="width:auto;min-height:0"><span>${esc(t.nome || t.email)}</span></label>`).join('')}</div></div>
    <p class="muted">Quem conta não vê o que «devia estar»: conta o que vê na prateleira. A comparação aparece só ao escritório.</p>
    <p class="erro" id="nErro"></p>
    <div class="acoes"><button class="btn" type="button" data-fechar>Cancelar</button><button class="btn btn-primario" id="nCriar">Criar</button></div>`);
  $('#nAmbito', c).onchange = () => $('#nTextoW', c).classList.toggle('oculto', $('#nAmbito', c).value !== 'texto');
  $('#nCriar', c).onclick = () => comBotao($('#nCriar', c), async () => {
    const erro = (m) => { $('#nErro', c).textContent = m; };
    const contadores = $$('#nTecs input:checked', c).map((i) => ({ uid: i.value, nome: i.dataset.nome }));
    if (!contadores.length) return erro('Escolha quem conta.');
    const ambito = $('#nAmbito', c).value, texto = normalizar($('#nTexto', c).value);
    if (ambito === 'texto' && texto.length < 2) return erro('Escreva o texto.');
    try {
      const s = await getDocs(query(collection(db, 'artigos'), where('stock', '>', 0), limit(2000)));
      // só o que deve estar fisicamente no armazém: stock − FO por faturar − guias (carrinhas) > 0
      let arts = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => a.ativo !== false && a.servico !== true && disponivel(a) > 0.0005);
      if (ambito === 'texto') arts = arts.filter((a) => normalizar(a.ref + ' ' + a.design).includes(texto));
      if (!arts.length) return erro('Nenhum artigo com stock disponível no armazém para contar.');
      arts.sort((a, b) => String(a.ref).localeCompare(String(b.ref), 'pt'));
      const ref = doc(collection(db, 'contagens'));
      const cab = {
        titulo: $('#nTitulo', c).value.trim() || 'Contagem', estado: 'Em contagem', armazem: 99,
        ambito: ambito === 'texto' ? 'Texto: ' + $('#nTexto', c).value.trim() : 'Todos com disponível no armazém',
        contadores: contadores.map((x) => x.uid), contadoresNomes: contadores.map((x) => x.nome),
        nLinhas: arts.length, nContadas: 0,
        historico: [{ estado: 'Em contagem', uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now() }],
        criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email,
      };
      // cabeçalho primeiro (as regras das linhas leem o cabeçalho), depois as linhas em lotes
      await setDoc(ref, cab);
      for (let i = 0; i < arts.length; i += 400) {
        const b = writeBatch(db);
        for (const a of arts.slice(i, i + 400)) {
          b.set(doc(db, 'contagens', ref.id, 'linhas', a.id), {
            artigoId: a.id, ref: a.ref || '', design: a.design || '', unidade: a.unidade || '', comSerie: a.comSerie === true,
            contado: null, naoEncontrado: false, series: [], nota: '', extra: false, recontar: false,
          });
        }
        await b.commit();
      }
      fecharModal();
      toast(`Contagem criada com ${arts.length} artigos.`, 'ok');
      lista = [];
      irPara({ id: ref.id });
    } catch (e) { erro(erroFirebase(e)); }
  });
}

// ---------- Detalhe ----------
let cont = null, linhas = [], filtro = 'porcontar', procura = '';
async function abrirDetalhe(id) {
  $('#vLista').classList.add('oculto');
  const v = $('#vDetalhe');
  v.classList.remove('oculto');
  v.innerHTML = '<div class="vazio">A carregar…</div>';
  try {
    const s = await getDoc(doc(db, 'contagens', id));
    if (!s.exists()) { v.innerHTML = '<div class="vazio">Contagem não encontrada.</div>'; return; }
    cont = { id: s.id, ...s.data() };
    const ls = await getDocs(query(collection(db, 'contagens', id, 'linhas'), orderBy('ref'), limit(2000)));
    linhas = ls.docs.map((d) => ({ id: d.id, ...d.data() }));
    filtro = cont.estado === 'Em contagem' ? (linhas.some((l) => l.recontar) ? 'recontar' : 'porcontar') : (staff ? 'dif' : 'todas');
    procura = '';
    dispAtual = new Map();
    desenhar();
    if (verEsperado()) carregarDispAtual();
  } catch (e) { v.innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
// escritório: nos artigos ainda por contar, o que devia estar agora no armazém (lido do artigo; os contados têm o valor
// fotografado no momento da contagem)
let dispAtual = new Map();
async function carregarDispAtual() {
  const por = linhas.filter((l) => l.contado == null && l.artigoId && !dispAtual.has(l.id));
  for (let i = 0; i < por.length; i += 25) {
    const parte = por.slice(i, i + 25);
    const ds = await Promise.all(parte.map((l) => getDoc(doc(db, 'artigos', l.artigoId)).catch(() => null)));
    parte.forEach((l, k) => {
      const d = ds[k];
      dispAtual.set(l.id, d && d.exists() ? { disp: disponivel(d.data()), stock: d.data().stock || 0, servico: d.data().servico === true } : null);
      const e = document.querySelector(`[data-dev="${CSS.escape(l.id)}"]`);
      if (e) e.innerHTML = textoDevAtual(l.id);
    });
  }
}
function textoDevAtual(id) {
  const x = dispAtual.get(id);
  if (x === undefined) return '';
  if (x === null) return 'artigo já não existe';
  return `${x.servico ? 'serviço · ' : ''}devia: ${esc(fmtQtd(x.disp))}${Math.abs(x.stock - x.disp) > 0.0005 ? ` <span title="stock no PHC">(stock ${esc(fmtQtd(x.stock))})</span>` : ''}`;
}
const souContador = () => (cont.contadores || []).includes(sessao.uid);
const podeContar = () => cont.estado === 'Em contagem' && (souContador() || staff);
const verEsperado = () => staff && cont.estado !== 'Em contagem';

function linhasFiltradas() {
  const t = normalizar(procura);
  return linhas.filter((l) => {
    if (t && !normalizar(l.ref + ' ' + l.design).includes(t)) return false;
    if (filtro === 'porcontar') return l.contado == null;
    if (filtro === 'contadas') return l.contado != null;
    if (filtro === 'recontar') return l.recontar;
    if (filtro === 'dif') return temDif(l) || l.contado == null;
    return true;
  });
}

function htmlLinha(l) {
  const contar = podeContar() && (!linhas.some((x) => x.recontar) || l.recontar || staff);
  const dif = verEsperado() && l.contado != null ? r3((Number(l.contado) || 0) - (Number(l.esperado) || 0)) : null;
  return `<div class="cont-linha${l.contado != null ? ' contada' : ''}${l.recontar ? ' recontar' : ''}" data-l="${esc(l.id)}">
    <div class="cont-art"><b>${esc(l.ref)}</b>${l.extra ? ' <span class="serie-tag">acrescentado</span>' : ''}${l.recontar ? ' <span class="etq urgente">recontar</span>' : ''}<span>${esc(l.design)}</span>
      ${l.contadoPorNome ? `<span class="muted" style="font-size:.75rem">${esc(l.contadoPorNome)} · ${esc(fmtDataHora(l.contadoEm))}${l.naoEncontrado ? ' · não encontrado' : ''}${l.contadoAnterior != null ? ` · antes: ${esc(fmtQtd(l.contadoAnterior))}` : ''}</span>` : ''}
      ${l.nota ? `<span class="muted" style="font-size:.75rem">Nota: ${esc(l.nota)}</span>` : ''}
      ${(l.series || []).length ? `<span class="muted" style="font-size:.75rem">N.º série: ${esc(l.series.join(', '))}</span>` : ''}</div>
    ${contar ? `<div class="cont-qtd"><input type="text" inputmode="decimal" data-qtd="${esc(l.id)}" value="${l.contado != null ? esc(String(l.contado).replace('.', ',')) : ''}" placeholder="qtd" aria-label="Quantidade de ${esc(l.ref)}"><span class="muted">${esc(l.unidade)}</span>
        <button class="btn btn-peq" type="button" data-mais="${esc(l.id)}" title="Não encontrei / nota / n.º de série">⋯</button></div>`
      : `<div class="cont-res"><b>${l.contado != null ? esc(fmtQtd(l.contado)) : '—'}</b> <span class="muted">${esc(l.unidade)}</span>
        ${verEsperado() && l.contado == null ? `<span class="muted" style="font-size:.78rem" data-dev="${esc(l.id)}">${textoDevAtual(l.id)}</span>` : ''}
        ${verEsperado() && l.contado != null ? `<span class="muted" style="font-size:.78rem">devia: ${esc(fmtQtd(l.esperado))}</span>${dif !== null ? `<b class="${dif === 0 ? 'ind-bom' : 'ind-mau'}">${dif > 0 ? '+' : ''}${esc(fmtQtd(dif))}</b>` : ''}` : ''}
        ${staff && cont.estado === 'Para aprovar' ? `<label class="cont-sel"><input type="checkbox" data-sel="${esc(l.id)}"> recontar</label>` : ''}</div>`}
  </div>`;
}

function desenhar() {
  const c = cont;
  const n = linhas.length, feitas = linhas.filter((l) => l.contado != null).length;
  const difs = linhas.filter(temDif).length, porRecontar = linhas.filter((l) => l.recontar).length;
  const filtros = cont.estado === 'Em contagem'
    ? [['porcontar', `Por contar (${n - feitas})`], ['contadas', `Contados (${feitas})`], ...(porRecontar ? [['recontar', `A recontar (${porRecontar})`]] : []), ['todas', 'Todos']]
    : verEsperado() ? [['dif', `Com diferença ou sem contagem (${difs + (n - feitas)})`], ['todas', `Todos (${n})`]] : [['todas', `Todos (${n})`]];
  if (!filtros.some((f) => f[0] === filtro)) filtro = filtros[0][0];
  const ls = linhasFiltradas();
  $('#vDetalhe').innerHTML = `
    <a class="voltar" href="${pagina('contagens')}" id="voltar">‹ Contagens</a>
    <div class="cartao">
      <div class="det-cab"><div><h1>${esc(nomeCont(c))}</h1><span class="tipo">Armazém 99 · ${esc(c.ambito || '')}</span></div><div>${badgeEstado(c.estado)}</div></div>
      <p class="muted" style="margin:6px 0">Contam: ${esc((c.contadoresNomes || []).join(', '))} · criada ${esc(fmtDataHora(c.criadoEm))} por ${esc(c.criadoPorNome || '')}</p>
      <div class="cont-prog"><div style="width:${n ? Math.round((feitas / n) * 100) : 0}%"></div></div>
      <p style="margin:4px 0 0"><b>${num(feitas)}</b> de ${num(n)} contados${verEsperado() ? ` · <b class="${difs ? 'ind-mau' : 'ind-bom'}">${num(difs)}</b> com diferença` : ''}</p>
      ${podeContar() ? `<p class="muted" style="margin:6px 0 0">Conte o que está <b>no armazém</b> (não o que está nas carrinhas ou nos clientes). Escreva a quantidade de cada artigo; grava sozinho. Artigo que está na prateleira mas não na lista: «+ Artigo não listado».</p>` : ''}
      ${verEsperado() ? `<p class="muted" style="margin:6px 0 0">«Devia» = stock do PHC − material nas FO por faturar − material nas carrinhas (guias abertas), no momento em que o artigo foi contado.</p>` : ''}
    </div>
    <div class="cartao">
      <div class="barra" style="flex-wrap:wrap">
        <select id="cFiltro" aria-label="Mostrar">${filtros.map(([k, t]) => `<option value="${k}"${k === filtro ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <input id="cProc" placeholder="Procurar na lista" value="${esc(procura)}" style="flex:1;min-width:140px">
      </div>
      <div id="cLinhas">${ls.length ? ls.map(htmlLinha).join('') : '<div class="vazio">Nada a mostrar.</div>'}</div>
    </div>
    <div class="cartao acoes-col" id="cAcoes">
      ${podeContar() ? `<button class="btn" id="cExtra">+ Artigo não listado</button>` : ''}
      ${podeContar() && souContador() ? `<button class="btn btn-primario" id="cEntregar">Entregar contagem</button>` : ''}
      ${podeContar() && staff && !souContador() ? `<button class="btn btn-primario" id="cEntregar">Fechar contagem (passar a «Para aprovar»)</button>` : ''}
      ${staff && ['Em contagem', 'Para aprovar'].includes(c.estado) && linhas.some((l) => l.contado == null && !l.extra) ? `<button class="btn" id="cLimpar">Tirar os artigos por contar sem disponível no armazém</button>` : ''}
      ${staff && c.estado === 'Para aprovar' ? `<button class="btn" id="cRecontar">Pedir recontagem dos marcados</button><button class="btn btn-primario" id="cAprovar">Aprovar contagem</button>` : ''}
      ${staff && c.estado !== 'Em contagem' ? `<button class="btn" id="cCSV">Descarregar lista de acertos (CSV)</button>` : ''}
      ${staff && ['Em contagem', 'Para aprovar'].includes(c.estado) ? `<button class="btn btn-perigo" id="cAnular">Anular contagem</button>` : ''}
    </div>
    <div class="cartao"><h2>Histórico</h2><ul class="hist">${(c.historico || []).map((h) => `<li>${badgeEstado(h.estado)}<span>${esc(h.nome || '')}${h.nota ? ' · ' + esc(h.nota) : ''}</span><span class="muted">${esc(fmtDataHora(h.em))}</span></li>`).join('')}</ul></div>`;
  $('#voltar').onclick = (ev) => { ev.preventDefault(); irPara({}); };
  $('#cFiltro').onchange = () => { filtro = $('#cFiltro').value; desenhar(); };
  $('#cProc').oninput = () => { procura = $('#cProc').value; $('#cLinhas').innerHTML = linhasFiltradas().map(htmlLinha).join('') || '<div class="vazio">Nada a mostrar.</div>'; ligarLinhas(); };
  ligarLinhas();
  if ($('#cExtra')) $('#cExtra').onclick = formExtra;
  if ($('#cEntregar')) $('#cEntregar').onclick = () => entregar();
  if ($('#cRecontar')) $('#cRecontar').onclick = () => pedirRecontagem();
  if ($('#cLimpar')) $('#cLimpar').onclick = () => comBotao($('#cLimpar'), limparSemDisponivel);
  if ($('#cAprovar')) $('#cAprovar').onclick = () => aprovar();
  if ($('#cCSV')) $('#cCSV').onclick = descarregarCSV;
  if ($('#cAnular')) $('#cAnular').onclick = () => mudarEstado('Anulada', 'Anular esta contagem?', true);
}

function ligarLinhas() {
  $$('[data-qtd]').forEach((inp) => {
    inp.onchange = () => gravarLinha(inp.dataset.qtd, { qtdTexto: inp.value });
    inp.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); } };
  });
  $$('[data-mais]').forEach((b) => b.onclick = () => formMais(b.dataset.mais));
}

// grava a contagem de uma linha (com a fotografia do «devia estar» nesse momento)
async function gravarLinha(id, { qtdTexto, naoEncontrado = false, nota, series } = {}) {
  const l = linhas.find((x) => x.id === id);
  if (!l) return;
  const alt = {};
  if (qtdTexto !== undefined) {
    const t = String(qtdTexto).trim().replace(',', '.');
    if (t === '') { alt.contado = null; alt.naoEncontrado = false; }
    else {
      const q = r3(t);
      if (!(q >= 0) || !/^\d+(\.\d+)?$/.test(t)) { toast('Quantidade inválida: ' + qtdTexto, 'erro'); return; }
      alt.contado = q; alt.naoEncontrado = naoEncontrado;
    }
  }
  if (nota !== undefined) alt.nota = String(nota).slice(0, 300);
  if (series !== undefined) alt.series = series.slice(0, 200);
  if (alt.contado !== undefined && alt.contado !== null) {
    try { const a = await getDoc(doc(db, 'artigos', l.artigoId)); alt.esperado = a.exists() ? disponivel(a.data()) : 0; } catch (e) { alt.esperado = 0; }
    alt.contadoPor = sessao.uid; alt.contadoPorNome = sessao.nome || sessao.email; alt.contadoEm = Timestamp.now();
    if (l.recontar) alt.recontar = false;
  }
  try {
    await updateDoc(doc(db, 'contagens', cont.id, 'linhas', id), alt);
    Object.assign(l, alt);
    const el = $(`[data-l="${CSS.escape(id)}"]`);
    if (el) { el.outerHTML = htmlLinha(l); ligarLinhas(); }
    const feitas = linhas.filter((x) => x.contado != null).length;
    const p = $('.cont-prog div'); if (p) p.style.width = Math.round((feitas / linhas.length) * 100) + '%';
  } catch (e) { toast(erroFirebase(e), 'erro'); }
}

function formMais(id) {
  const l = linhas.find((x) => x.id === id);
  const c = abrirModal(l.ref, `
    <p style="margin-top:0">${esc(l.design)}</p>
    <button class="btn" id="xNao" style="width:100%">Não encontrei nenhum (0)</button>
    <label class="campo"><span>Nota</span><input id="xNota" maxlength="300" value="${esc(l.nota || '')}" placeholder="ex.: caixa aberta, embalagem danificada"></label>
    ${l.comSerie ? `<label class="campo"><span>N.º de série encontrados (um por linha)</span><textarea id="xSeries" rows="4">${esc((l.series || []).join('\n'))}</textarea></label>` : ''}
    <div class="acoes"><button class="btn" type="button" data-fechar>Cancelar</button><button class="btn btn-primario" id="xOk">Guardar</button></div>`);
  $('#xNao', c).onclick = async () => { fecharModal(); await gravarLinha(id, { qtdTexto: '0', naoEncontrado: true }); };
  $('#xOk', c).onclick = async () => {
    const series = l.comSerie ? $('#xSeries', c).value.split(/[\n,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean) : undefined;
    fecharModal();
    await gravarLinha(id, { nota: $('#xNota', c).value.trim(), series, ...(series && series.length && l.contado == null ? { qtdTexto: String(series.length) } : {}) });
  };
}

function formExtra() {
  const c = abrirModal('Artigo não listado', `
    <p class="muted" style="margin-top:0">Para um artigo que está na prateleira mas não aparece na lista.</p>
    <label class="campo"><span>Procurar (referência ou nome)</span>
      <div style="display:flex;gap:8px"><input id="eProc" autocomplete="off"><button class="btn" id="eProcBtn" type="button">Procurar</button></div></label>
    <div id="eRes"></div>`);
  const procurar = () => comBotao($('#eProcBtn', c), async () => {
    const t = $('#eProc', c).value.trim();
    if (t.length < 2) return;
    try {
      const l = await pesquisarArtigos(t);
      $('#eRes', c).innerHTML = l.length ? `<div class="lista-artigos">${l.map((x, i) => `<button type="button" class="artigo-op" data-i="${i}"><b>${esc(x.ref)}</b> ${esc(x.design)}</button>`).join('')}</div>` : '<p class="muted">Nenhum artigo encontrado.</p>';
      $$('.artigo-op', c).forEach((bt) => bt.onclick = async () => {
        const a = l[+bt.dataset.i];
        if (linhas.some((x) => x.id === a.id)) { fecharModal(); toast(`${a.ref} já está na lista.`, 'ok'); procura = a.ref; filtro = 'todas'; desenhar(); return; }
        const nova = { artigoId: a.id, ref: a.ref || '', design: a.design || '', unidade: a.unidade || '', comSerie: a.comSerie === true,
          contado: null, naoEncontrado: false, series: [], nota: '', extra: true, recontar: false, criadoPor: sessao.uid };
        try {
          await setDoc(doc(db, 'contagens', cont.id, 'linhas', a.id), nova);
          linhas.push({ id: a.id, ...nova });
          linhas.sort((x, y) => String(x.ref).localeCompare(String(y.ref), 'pt'));
          fecharModal();
          procura = a.ref; filtro = 'todas'; desenhar();
          const inp = $(`[data-qtd="${CSS.escape(a.id)}"]`); if (inp) inp.focus();
        } catch (e) { toast(erroFirebase(e), 'erro'); }
      });
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  $('#eProcBtn', c).onclick = procurar;
  $('#eProc', c).onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurar(); } };
}

async function mudarEstado(novo, pergunta, perigo = false, extra = {}, nota = '') {
  if (pergunta && !(await confirmar(pergunta, { ok: 'Confirmar', perigo }))) return false;
  try {
    const h = { estado: novo, de: cont.estado, uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now(), ...(nota ? { nota } : {}) };
    const alt = { estado: novo, historico: [...(cont.historico || []), h], nContadas: linhas.filter((l) => l.contado != null).length,
      nLinhas: linhas.length, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid, ...extra };
    await updateDoc(doc(db, 'contagens', cont.id), alt);
    Object.assign(cont, alt, { historico: alt.historico });
    lista = [];
    desenhar();
    return true;
  } catch (e) { toast(erroFirebase(e), 'erro'); return false; }
}

async function entregar() {
  const falta = linhas.filter((l) => l.contado == null).length;
  const msg = falta ? `Faltam ${falta} artigos por contar. Entregar mesmo assim? (ficam como «sem contagem»)` : 'Entregar a contagem ao escritório?';
  if (await mudarEstado('Para aprovar', msg, false, { entregueEm: serverTimestamp(), entreguePor: sessao.uid, entreguePorNome: sessao.nome || sessao.email })) toast('Contagem entregue.', 'ok');
}

async function pedirRecontagem() {
  const ids = $$('[data-sel]:checked').map((i) => i.dataset.sel);
  if (!ids.length) { toast('Marque «recontar» nos artigos a contar outra vez.', 'erro'); return; }
  if (!(await confirmar(`Pedir recontagem de ${ids.length} artigo(s)? A contagem volta a «Em contagem» só com esses.`))) return;
  try {
    const b = writeBatch(db);
    for (const id of ids) {
      const l = linhas.find((x) => x.id === id);
      const alt = { recontar: true, contadoAnterior: l.contado, contado: null };
      b.update(doc(db, 'contagens', cont.id, 'linhas', id), alt);
      Object.assign(l, alt);
    }
    await b.commit();
    filtro = 'recontar';
    await mudarEstado('Em contagem', '', false, {}, `Recontagem de ${ids.length} artigo(s)`);
    toast('Recontagem pedida.', 'ok');
  } catch (e) { toast(erroFirebase(e), 'erro'); }
}

// Contagem já criada com «todos com stock»: tira as linhas ainda por contar cujo artigo não tem nada disponível no armazém
// (o stock está todo em FO por faturar ou nas carrinhas). As já contadas ficam.
async function limparSemDisponivel() {
  const cand = linhas.filter((l) => l.contado == null && !l.extra && l.artigoId);
  const tirar = [];
  try {
    for (let i = 0; i < cand.length; i += 30) {
      const parte = cand.slice(i, i + 30);
      const docs = await Promise.all(parte.map((l) => getDoc(doc(db, 'artigos', l.artigoId))));
      // serviços (contratos, mão de obra) também saem: não se contam
      const disp = new Map(docs.map((d) => [d.id, d.exists() && d.data().servico !== true ? disponivel(d.data()) : 0]));
      for (const l of parte) if (!((disp.get(l.artigoId) || 0) > 0.0005)) tirar.push(l);
    }
    if (!tirar.length) { toast('Todos os artigos por contar têm disponível no armazém.', 'ok'); return; }
    if (!(await confirmar(`Tirar da contagem ${tirar.length} artigo(s) por contar que não têm nada disponível no armazém (o stock está em FO por faturar ou nas carrinhas)? Ficam ${linhas.length - tirar.length}.`, { ok: 'Tirar' }))) return;
    for (let i = 0; i < tirar.length; i += 400) {
      const b = writeBatch(db);
      for (const l of tirar.slice(i, i + 400)) b.delete(doc(db, 'contagens', cont.id, 'linhas', l.id));
      await b.commit();
    }
    const ids = new Set(tirar.map((l) => l.id));
    linhas = linhas.filter((l) => !ids.has(l.id));
    await updateDoc(doc(db, 'contagens', cont.id), { nLinhas: linhas.length, nContadas: linhas.filter((l) => l.contado != null).length, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
    cont = { ...cont, nLinhas: linhas.length };
    toast(`${tirar.length} artigo(s) tirados da contagem.`, 'ok');
    desenhar();
  } catch (e) { toast(erroFirebase(e), 'erro'); }
}

async function aprovar() {
  const difs = linhas.filter(temDif).length, sem = linhas.filter((l) => l.contado == null).length;
  if (await mudarEstado('Aprovada', `Aprovar a contagem? ${difs} artigo(s) com diferença${sem ? ` e ${sem} sem contagem` : ''}. O acerto do stock faz-se no PHC (use a lista de acertos).`, false,
    { aprovadoEm: serverTimestamp(), aprovadoPor: sessao.uid, aprovadoPorNome: sessao.nome || sessao.email, nDiferencas: difs })) toast('Contagem aprovada.', 'ok');
}

function descarregarCSV() {
  const cel = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const n = (v) => (v == null ? '' : String(r3(v)).replace('.', ','));
  const linhasCsv = [['Referência', 'Designação', 'Unidade', 'Contado', 'Devia estar', 'Diferença (acerto)', 'Não encontrado', 'N.º série', 'Nota', 'Contado por', 'Contado em'].map(cel).join(';')];
  for (const l of linhas) {
    const dif = l.contado != null ? r3((Number(l.contado) || 0) - (Number(l.esperado) || 0)) : '';
    linhasCsv.push([l.ref, l.design, l.unidade, n(l.contado), n(l.esperado), dif === '' ? 'sem contagem' : n(dif), l.naoEncontrado ? 'sim' : '', (l.series || []).join(' '), l.nota || '', l.contadoPorNome || '', l.contadoEm ? fmtDataHora(l.contadoEm) : ''].map(cel).join(';'));
  }
  const blob = new Blob(['﻿' + linhasCsv.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(cont.titulo || 'contagem').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-')}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
}

rota();
