// Compras de material (Registo de Material AC, série 115 no PHC): o técnico regista o que comprou a um fornecedor
// (n.º da fatura/VD), artigo a artigo. Se o artigo ainda não existe, a PontePHC cria a referência RMAC{aa}-{n.º}-{linha}.
// Os preços ficam em registos/{id}/privado/valores (só o Master lê); o registo é gravado no PHC pela PontePHC (Fase 5).
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);
const master = sessao.perfil === 'master';
const UNIDADES = ['un', 'm', 'mt', 'kg', 'l', 'cx', 'rolo'];

let lista = [];
let cursor = null;

if (!staff) $('#tituloLista').textContent = 'As minhas compras';
$('#btnNovo').onclick = () => irPara({ novo: 1 });
$('#fEstado').onchange = () => carregarLista();
$('#fPeriodo').onchange = () => carregarLista();
// período (por data de registo): por omissão os últimos 30 dias
function desdePeriodo() {
  const v = $('#fPeriodo').value;
  if (!v) return null;
  const d = new Date();
  if (v === 'ano') return new Date(d.getFullYear(), 0, 1);
  d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - Number(v));
  return d;
}
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarLista(true));

const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const nomeRegisto = (r) => (r.phc && r.phc.obrano) ? 'RM ' + r.phc.obrano : 'Registo por gravar';
const totalLinha = (l) => Math.round((Number(l.qtd) || 0) * (Number(l.preco) || 0) * (1 - (Number(l.desconto) || 0) / 100) * 100) / 100;
// valor guardado de uma linha (privado/valores): o total escrito da fatura, se houver; sem preço = 0
const totalVal = (qtd, v) => (!v || v.semPreco ? 0 : (v.total != null ? Number(v.total) : totalLinha({ qtd, ...v })));

// ---------- Preço unitário ↔ total da linha (no registo novo e quando o Master edita os preços) ----------
// Escreve-se o preço unitário OU o total da linha da fatura (a app calcula o outro). Vazio = sem preço (guia não valorizada).
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const fatorLinha = (l) => (Number(l.qtd) || 0) * (1 - (Number(l.desconto) || 0) / 100);
const semPreco = (l) => l.preco === '' && l.total === '';
function acertarPar(l) {
  if (l.modo === 'total') l.preco = l.total === '' ? '' : (fatorLinha(l) > 0 ? r6(l.total / fatorLinha(l)) : '');
  else l.total = l.preco === '' ? '' : totalLinha(l);
}
const totalEfetivo = (l) => (semPreco(l) ? 0 : (l.modo === 'total' && l.total !== '' ? Number(l.total) : totalLinha(l)));
const numCampo = (x) => (String(x).trim() === '' ? '' : Number(String(x).replace(',', '.')));
function htmlPrecos(l, i) {
  return `<label class="campo"><span>Preço unit. (€)</span><input type="number" inputmode="decimal" min="0" step="any" data-p="${i}" value="${l.preco === '' ? '' : l.preco}" placeholder="sem preço"></label>
          <label class="campo"><span>Desconto %</span><input type="number" inputmode="decimal" min="0" max="100" step="any" data-desc="${i}" value="${l.desconto || ''}"></label>
          <label class="campo"><span>Total da linha (€)</span><input type="number" inputmode="decimal" min="0" step="any" data-t="${i}" value="${l.total === '' ? '' : l.total}" placeholder="sem preço"></label>`;
}
// liga os campos de preço; aoMudar() redesenha os totais
function ligarPrecos(linhas, aoMudar) {
  const mostrar = (i) => {
    const l = linhas[i];
    const p = $(`[data-p="${i}"]`), t = $(`[data-t="${i}"]`);
    if (p && document.activeElement !== p) p.value = l.preco === '' ? '' : l.preco;
    if (t && document.activeElement !== t) t.value = l.total === '' ? '' : Number(l.total).toFixed(2);
    const n = $(`[data-sp="${i}"]`);
    if (n) n.textContent = semPreco(l) ? 'Sem preço: fica por valorizar (edita-se quando chegar a fatura).' : '';
  };
  $$('[data-p]').forEach((inp) => inp.oninput = () => { const i = +inp.dataset.p, l = linhas[i]; l.modo = 'preco'; l.preco = numCampo(inp.value); if (l.preco !== '' && !(l.preco >= 0)) l.preco = ''; acertarPar(l); mostrar(i); aoMudar(); });
  $$('[data-t]').forEach((inp) => inp.oninput = () => { const i = +inp.dataset.t, l = linhas[i]; l.modo = 'total'; l.total = numCampo(inp.value); if (l.total !== '' && !(l.total >= 0)) l.total = ''; acertarPar(l); mostrar(i); aoMudar(); });
  $$('[data-desc]').forEach((inp) => inp.oninput = () => { const i = +inp.dataset.desc, l = linhas[i]; l.desconto = Math.min(100, Math.max(0, Number(numCampo(inp.value)) || 0)); acertarPar(l); mostrar(i); aoMudar(); });
  linhas.forEach((_, i) => mostrar(i));
  return mostrar;
}
const textoTotal = (linhas) => {
  const n = linhas.filter(semPreco).length;
  return eur(linhas.reduce((s, l) => s + totalEfetivo(l), 0)) + (n ? ` · ${n} sem preço` : '');
};
// valores a guardar em privado/valores
function valoresDe(linhas) {
  const val = {};
  for (const l of linhas) {
    val[l.id] = semPreco(l) ? { preco: 0, desconto: Number(l.desconto) || 0, semPreco: true }
      : { preco: Number(l.preco) || 0, desconto: Number(l.desconto) || 0, total: Math.round(totalEfetivo(l) * 100) / 100 };
  }
  return { linhas: val, total: Math.round(linhas.reduce((s, l) => s + totalEfetivo(l), 0) * 100) / 100 };
}

// ---------- Lista ----------
async function carregarLista(mais = false) {
  if (!mais) { lista = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  const c = [];
  if (!staff) c.push(where('tecnicoUid', '==', sessao.uid));
  if ($('#fEstado').value) c.push(where('estado', '==', $('#fEstado').value));
  const desde = desdePeriodo();
  if (desde) c.push(where('criadoEm', '>=', Timestamp.fromDate(desde)));
  c.push(orderBy('criadoEm', 'desc'));
  if (cursor) c.push(startAfter(cursor));
  c.push(limit(PAGINA_TAM));
  try {
    const snap = await getDocs(query(collection(db, 'registos'), ...c));
    lista = lista.concat(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    cursor = snap.docs[snap.docs.length - 1] || cursor;
    $('#maisWrap').classList.toggle('oculto', snap.docs.length < PAGINA_TAM);
    $('#lista').innerHTML = lista.length ? lista.map((r) => `
      <a class="lista-item ${classeEstado(r.estado).replace('estado-', 'b-')}" href="${pagina('registos', { id: r.id })}" data-id="${esc(r.id)}">
        <div class="li-topo"><span class="li-titulo">${esc(nomeRegisto(r))} · ${esc(r.fornecedorNome)}</span>${badgeEstado(r.estado)}</div>
        <div class="li-sub">${esc(r.documento)} · ${esc(fmtData(r.data))} · ${esc(r.tecnicoNome || '')}</div>
        <div class="li-meta">${(r.linhas || []).length} artigo${(r.linhas || []).length === 1 ? '' : 's'}${(r.linhas || []).some((l) => !l.artigoId) ? ' · com referências novas' : ''}${r.porValorizar && r.estado !== 'Anulado' ? ' · <span class="tag-nova">por valorizar</span>' : ''}</div>
      </a>`).join('') : `<div class="vazio">Sem registos${$('#fPeriodo').value ? ' neste período' : ''}.</div>`;
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
$('#lista').addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-id]');
  if (!a || ev.metaKey || ev.ctrlKey) return;
  ev.preventDefault();
  irPara({ id: a.dataset.id });
});

function irPara(params) { history.pushState({}, '', pagina('registos', params)); rota(); }
window.addEventListener('popstate', rota);
function rota() {
  const p = new URLSearchParams(location.search);
  fecharModal();
  if (p.get('novo')) { formNovo(); return; }
  if (p.get('id')) { abrirDetalhe(p.get('id')); return; }
  $('#vDetalhe').classList.add('oculto');
  $('#vLista').classList.remove('oculto');
  if (!lista.length) carregarLista();
}

// ---------- Detalhe ----------
async function abrirDetalhe(id) {
  $('#vLista').classList.add('oculto');
  const v = $('#vDetalhe');
  v.classList.remove('oculto');
  v.innerHTML = '<div class="vazio">A carregar…</div>';
  let r, val = null;
  try {
    const s = await getDoc(doc(db, 'registos', id));
    if (!s.exists()) { v.innerHTML = '<div class="vazio">Registo não encontrado.</div>'; return; }
    r = { id: s.id, ...s.data() };
    if (master) { try { const p = await getDoc(doc(db, 'registos', id, 'privado', 'valores')); if (p.exists()) val = p.data(); } catch (e) { /* sem valores */ } }
  } catch (e) { v.innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; return; }
  const refsNovas = (r.phcTeste && r.phcTeste.refs) || (r.phc && r.phc.refs) || {};
  const linhaVal = (l) => (val && val.linhas && val.linhas[l.id]) || null;
  const total = val ? (r.linhas || []).reduce((s, l) => s + totalVal(l.qtd, linhaVal(l)), 0) : 0;
  const podeEditar = master && r.estado !== 'Anulado';
  v.innerHTML = `
    <a href="${pagina('registos')}" class="voltar" id="voltar">‹ ${staff ? 'Compras de material' : 'As minhas compras'}</a>
    <div class="cartao">
      <div class="det-cab"><div><h1 id="detTitulo">${esc(nomeRegisto(r))}</h1><span class="tipo">Registo de Material AC</span></div>${badgeEstado(r.estado)}</div>
      ${r.phc && ehStaff(sessao.perfil) ? htmlPHC(r.phc, 'RM') : ''}
      ${r.phcTeste && master ? `<p class="muted" id="detPhcTeste">${r.phcTeste.erro ? `<span style="color:var(--vermelho,#b42318)">PHC (base de testes): erro — ${esc(r.phcTeste.erro)}</span>` : `PHC (base de testes): RM n.º ${esc(String(r.phcTeste.obrano || ''))}/${esc(String(r.phcTeste.ano || ''))}`} · ${esc(fmtDataHora(r.phcTeste.em))}</p>` : ''}
      ${r.estado === 'Por gravar' ? (r.phcTeste && !r.phcTeste.erro
        ? '<p class="aguarda-phc ok" id="aguardaPHC">Gravado na base de testes do PHC. Enquanto estivermos em testes fica «Por gravar»; em produção passa a «Gravado» sozinho.</p>'
        : '<p class="aguarda-phc" id="aguardaPHC"></p>') : ''}
      <dl class="dl">
        <div><dt>Fornecedor</dt><dd>${esc(r.fornecedorNome)}${r.fornecedorNif ? `\n<span class="muted">NIF ${esc(r.fornecedorNif)}</span>` : ''}</dd></div>
        <div><dt>Documento do fornecedor</dt><dd id="detDoc">${esc(r.documento)} · ${esc(fmtData(r.data))}</dd></div>
        <div><dt>Registado por</dt><dd>${esc(r.tecnicoNome || '')} · ${esc(fmtDataHora(r.criadoEm))}</dd></div>
      </dl>
    </div>
    <div class="cartao">
      <h3 style="margin-top:0">Material (armazém 99)</h3>
      <table class="tabela-guia" id="detLinhas"><thead><tr><th>Artigo</th><th class="n">Qtd.</th>${val ? '<th class="n">Valor</th>' : ''}</tr></thead><tbody>
      ${(r.linhas || []).map((l) => `<tr><td><b>${esc(l.ref || refsNovas[l.id] || 'Referência nova')}</b>${!l.artigoId ? ' <span class="tag-nova">nova</span>' : ''}<br>${esc(l.design)}${(l.series || []).length ? `<br>${l.series.map((x) => `<span class="serie-tag">${esc(x)}</span>`).join('')}` : ''}</td>
        <td class="n">${esc(fmtQtd(l.qtd))} ${esc(l.unidade || '')}</td>
        ${val ? `<td class="n">${linhaVal(l) && !linhaVal(l).semPreco ? `${esc(eur(linhaVal(l).preco))}${linhaVal(l).desconto ? ` −${esc(String(linhaVal(l).desconto))}%` : ''}<br><b>${esc(eur(totalVal(l.qtd, linhaVal(l))))}</b>` : '<span class="muted">sem preço</span>'}</td>` : ''}</tr>`).join('')}
      </tbody></table>
      ${val ? `<p style="text-align:right;margin:10px 0 0">Total s/IVA: <b id="detTotal">${esc(eur(total))}</b></p>` : ''}
      ${r.porValorizar && r.estado !== 'Anulado' ? `<p class="aguarda-phc" id="porValorizar">Por valorizar: ${master ? 'há linhas sem preço (guia do fornecedor não valorizada). Quando chegar a fatura, use «Editar preços».' : 'há linhas sem preço; o Master acerta quando chegar a fatura.'}</p>` : ''}
      ${master && r.precosPendentes === 'sim' && r.phc && r.phc.bostamp ? '<p class="muted" id="precosPHC">Preços alterados: a PontePHC vai atualizá-los no PHC.</p>' : ''}
      ${master && r.precosPendentes === 'erro' ? `<p class="aguarda-phc" id="precosErro" style="color:var(--vermelho,#b42318)">Os preços não foram atualizados no PHC: ${esc((r.phc && r.phc.precosErro) || '')}. Corrija e guarde de novo, ou acerte no PHC.</p>` : ''}
      ${master && r.phc && r.phc.precosEm && !r.precosPendentes ? `<p class="muted" id="precosPHCok">Preços atualizados no PHC em ${esc(fmtDataHora(r.phc.precosEm))}.</p>` : ''}
      ${podeEditar ? '<button class="btn" id="btnPrecos" style="margin-top:10px">Editar preços</button>' : ''}
    </div>
    ${r.estado === 'Por gravar' && (staff || r.tecnicoUid === sessao.uid) ? '<div class="cartao"><button class="btn btn-perigo" id="btnAnular">Anular registo</button></div>' : ''}`;
  $('#voltar').onclick = (ev) => { ev.preventDefault(); irPara(null); };
  if ($('#aguardaPHC') && !$('#aguardaPHC').classList.contains('ok')) {
    contagemPHC($('#aguardaPHC'), r.criadoEm, PRAZO_PHC_MIN.registo, 'Gravação no PHC prevista dentro de', async () => {
      const s = await getDoc(doc(db, 'registos', id));
      const d = s.data() || {};
      if (d.estado !== r.estado || (d.phcTeste && !r.phcTeste) || (d.phc && !r.phc)) abrirDetalhe(id);
    });
  }
  if ($('#btnPrecos')) $('#btnPrecos').onclick = () => editarPrecos(r, val);
  if ($('#btnAnular')) $('#btnAnular').onclick = () => comBotao($('#btnAnular'), async () => {
    if (!(await confirmar('Anular este registo? O material não entra no stock.', { ok: 'Anular', perigo: true }))) return;
    try {
      await updateDoc(doc(db, 'registos', id), { estado: 'Anulado', atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      tocarCampainha();
      toast('Registo anulado.', 'ok');
      lista = [];
      abrirDetalhe(id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}

// ---------- Master: editar os preços (ex.: chegou a fatura de uma guia não valorizada) ----------
function editarPrecos(r, val) {
  const linhas = (r.linhas || []).map((l) => {
    const v = (val && val.linhas && val.linhas[l.id]) || null;
    const sem = !v || v.semPreco;
    return { id: l.id, ref: l.ref || ((r.phc && r.phc.refs) || {})[l.id] || 'Referência nova', design: l.design, unidade: l.unidade, qtd: l.qtd,
      preco: sem ? '' : Number(v.preco) || 0, desconto: v ? Number(v.desconto) || 0 : 0,
      total: sem ? '' : totalVal(l.qtd, v), modo: v && v.total != null ? 'total' : 'preco' };
  });
  const v = $('#vDetalhe');
  v.innerHTML = `
    <a href="${pagina('registos', { id: r.id })}" class="voltar" id="voltar">‹ ${esc(nomeRegisto(r))}</a>
    <div class="cartao">
      <h1 style="margin-top:0">Preços da compra</h1>
      <p class="muted" style="margin-top:-6px">${esc(r.fornecedorNome)} · ${esc(r.documento)}. Escreva o preço unitário ou o total da linha da fatura.${r.phc && r.phc.bostamp ? ' O registo já está no PHC: a PontePHC atualiza lá os preços.' : ''}</p>
      ${linhas.map((l, i) => `<div class="rm-linha" data-l="${i}">
        <div class="rm-topo"><div><b>${esc(l.ref)}</b><br>${esc(l.design)} · ${esc(fmtQtd(l.qtd))} ${esc(l.unidade || '')}</div></div>
        <div class="grelha-3">${htmlPrecos(l, i)}</div>
        <div class="muted" data-sp="${i}"></div>
      </div>`).join('')}
      <p style="text-align:right;margin:6px 0 0">Total s/IVA: <b id="pTotal"></b></p>
    </div>
    <div class="msg-erro" id="pErro"></div>
    <div class="acoes"><button class="btn" id="pCancelar">Cancelar</button><button class="btn btn-primario" id="pGuardar">Guardar preços</button></div>`;
  const totais = () => { $('#pTotal').textContent = textoTotal(linhas); };
  ligarPrecos(linhas, totais);
  totais();
  const voltar = () => abrirDetalhe(r.id);
  $('#voltar').onclick = (ev) => { ev.preventDefault(); voltar(); };
  $('#pCancelar').onclick = voltar;
  $('#pGuardar').onclick = () => comBotao($('#pGuardar'), async () => {
    try {
      const b = writeBatch(db);
      b.set(doc(db, 'registos', r.id, 'privado', 'valores'), { ...valoresDe(linhas), criadoPor: (val && val.criadoPor) || r.criadoPor, alteradoPor: sessao.uid, alteradoEm: serverTimestamp() });
      b.update(doc(db, 'registos', r.id), { porValorizar: linhas.some(semPreco), precosPendentes: 'sim', atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      await b.commit();
      tocarCampainha();
      toast(r.phc && r.phc.bostamp ? 'Preços guardados. A PontePHC vai atualizá-los no PHC.' : 'Preços guardados.', 'ok');
      lista = [];
      voltar();
    } catch (e) { $('#pErro').textContent = erroFirebase(e); }
  });
}

// ---------- Novo registo ----------
async function pesquisarFornecedores(texto) {
  const t = String(texto || '').trim();
  const nif = t.replace(/\D/g, '');
  if (nif.length === 9) {
    const s = await getDocs(query(collection(db, 'fornecedores'), where('nif', '==', nif), limit(5)));
    if (!s.empty) return s.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
  const palavras = normalizar(t).split(/[^a-z0-9]+/).filter((p) => p.length >= 2).map((p) => p.slice(0, 15));
  if (!palavras.length) return [];
  const chave = palavras.reduce((a, b) => (b.length > a.length ? b : a));
  const snap = await getDocs(query(collection(db, 'fornecedores'), where('pesquisa', 'array-contains', chave), limit(20)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((f) => palavras.every((p) => (f.pesquisa || []).includes(p)));
}

function formNovo() {
  $('#vLista').classList.add('oculto');
  const v = $('#vDetalhe');
  v.classList.remove('oculto');
  let fornecedor = null;
  const linhas = [];
  let seq = 0;
  v.innerHTML = `
    <a href="${pagina('registos')}" class="voltar" id="voltar">‹ Compras de material</a>
    <div class="cartao">
      <h1 style="margin-top:0">Novo registo de material</h1>
      <p class="muted" style="margin-top:-6px">O que comprou entra no stock do armazém 99. Se o artigo não existe, é criada uma referência nova.</p>
      <div id="rForn"></div>
      <div class="grelha-2">
        <label class="campo"><span>N.º do documento do fornecedor *</span><input id="rDoc" maxlength="40" placeholder="ex.: FAC 2/43976" autocomplete="off"></label>
        <label class="campo"><span>Data do documento *</span><input type="date" id="rData" value="${isoLocal(new Date())}"></label>
      </div>
    </div>
    <div class="cartao">
      <h3 style="margin-top:0">Material comprado</h3>
      <div class="linha-proc"><input id="rProc" placeholder="Referência ou nome do artigo" autocomplete="off"><button class="btn" id="rProcBtn" type="button">Procurar</button></div>
      <div id="rRes"></div>
      <button class="btn" type="button" id="rNovoArt" style="margin-top:8px">+ Artigo que não existe (referência nova)</button>
      <div id="rLinhas" style="margin-top:10px"></div>
    </div>
    <div class="msg-erro" id="rErro"></div>
    <div class="acoes"><button class="btn" id="rCancelar">Cancelar</button><button class="btn btn-primario" id="rGuardar">Guardar registo</button></div>`;
  $('#voltar').onclick = (ev) => { ev.preventDefault(); irPara(null); };
  $('#rCancelar').onclick = () => irPara(null);

  const desenharFornecedor = () => {
    $('#rForn').innerHTML = fornecedor
      ? `<div class="cliente-escolhido"><div><b>${esc(fornecedor.nome)}</b><br><span class="muted">NIF ${esc(fornecedor.nif || '—')} · ${esc(fornecedor.local || '')}</span></div><button class="btn" type="button" id="rTrocar">Trocar</button></div>`
      : `<label class="campo"><span>Fornecedor *</span><div class="linha-proc"><input id="rFProc" placeholder="Nome ou NIF do fornecedor" autocomplete="off"><button class="btn" type="button" id="rFBtn">Procurar</button></div></label><div id="rFRes"></div>`;
    if ($('#rTrocar')) $('#rTrocar').onclick = () => { fornecedor = null; desenharFornecedor(); };
    if ($('#rFBtn')) {
      const procurarF = () => comBotao($('#rFBtn'), async () => {
        const l = await pesquisarFornecedores($('#rFProc').value).catch((e) => { toast(erroFirebase(e), 'erro'); return []; });
        $('#rFRes').innerHTML = l.map((x, i) => `<button type="button" class="artigo-op" data-f="${i}"><b>${esc(x.nome)}</b> <span class="muted">${esc(x.nif || '')} · ${esc(x.local || '')}</span></button>`).join('')
          || '<p class="muted">Nenhum fornecedor encontrado. Os fornecedores vêm do PHC: se for novo, peça ao escritório para o criar.</p>';
        $$('[data-f]').forEach((b) => b.onclick = () => { fornecedor = l[+b.dataset.f]; desenharFornecedor(); });
      });
      $('#rFBtn').onclick = procurarF;
      $('#rFProc').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurarF(); } };
    }
  };
  desenharFornecedor();

  const desenharLinhas = () => {
    $('#rLinhas').innerHTML = linhas.length ? linhas.map((l, i) => `
      <div class="rm-linha" data-l="${i}">
        <div class="rm-topo">
          ${l.artigoId ? `<div><b>${esc(l.ref)}</b><br>${esc(l.design)}</div>`
            : `<label class="campo" style="flex:1;margin:0"><span>Descrição do artigo novo *</span><input data-d="${i}" maxlength="60" value="${esc(l.design)}" placeholder="ex.: Casquilho duplo latão 1&quot; x 3/4&quot;"></label>`}
          <button type="button" class="lixo" data-x="${i}" aria-label="Tirar">✕</button>
        </div>
        <div class="grelha-3">
          <label class="campo"><span>Qtd. *</span><input type="number" inputmode="decimal" min="0" step="any" data-q="${i}" value="${l.qtd || ''}"></label>
          ${l.artigoId ? `<label class="campo"><span>Unidade</span><input value="${esc(l.unidade || '')}" disabled></label>`
            : `<label class="campo"><span>Unidade</span><select data-u="${i}">${UNIDADES.map((u) => `<option ${u === l.unidade ? 'selected' : ''}>${u}</option>`).join('')}</select></label>`}
          ${htmlPrecos(l, i)}
        </div>
        ${!l.artigoId ? `<label class="interruptor" style="display:flex;gap:8px;margin:4px 0"><input type="checkbox" data-eq="${i}" ${l.comSerie ? 'checked' : ''}> Equipamento com n.º de série</label>` : ''}
        ${l.comSerie ? `<div class="series-campos">${Array.from({ length: Math.max(0, Math.min(50, Math.floor(l.qtd || 0))) }, (_, k) =>
          `<input data-sl="${i}" data-sk="${k}" autocomplete="off" placeholder="N.º de série ${k + 1} *" value="${esc((l.series || [])[k] || '')}">`).join('') || '<span class="muted">Indique a quantidade (em unidades).</span>'}</div>` : ''}
        <div class="muted" data-sp="${i}"></div>
      </div>`).join('') + `<p style="text-align:right;margin:6px 0 0">Total s/IVA: <b id="rTotal">${esc(textoTotal(linhas))}</b></p>`
      : '<p class="muted">Ainda sem material.</p>';
    const num = (x) => (String(x).trim() === '' ? '' : r3(String(x).replace(',', '.')));
    const atualizarTotais = () => { if ($('#rTotal')) $('#rTotal').textContent = textoTotal(linhas); };
    const mostrar = linhas.length ? ligarPrecos(linhas, atualizarTotais) : () => {};
    $$('[data-d]').forEach((inp) => inp.oninput = () => { linhas[+inp.dataset.d].design = inp.value; });
    $$('[data-u]').forEach((inp) => inp.onchange = () => { linhas[+inp.dataset.u].unidade = inp.value; });
    $$('[data-q]').forEach((inp) => {
      inp.oninput = () => { const i = +inp.dataset.q; linhas[i].qtd = num(inp.value) || 0; acertarPar(linhas[i]); mostrar(i); atualizarTotais(); };
      inp.onchange = () => { if (linhas[+inp.dataset.q].comSerie) desenharLinhas(); };
    });
    $$('[data-eq]').forEach((inp) => inp.onchange = () => { linhas[+inp.dataset.eq].comSerie = inp.checked; desenharLinhas(); });
    $$('[data-sl]').forEach((inp) => inp.oninput = () => { const l = linhas[+inp.dataset.sl]; (l.series = l.series || [])[+inp.dataset.sk] = inp.value; });
    $$('[data-x]').forEach((b) => b.onclick = () => { linhas.splice(+b.dataset.x, 1); desenharLinhas(); });
  };
  desenharLinhas();
  const novaLinha = (a) => ({ id: 'l' + (++seq), artigoId: a ? a.id : '', ref: a ? a.ref : '', design: a ? a.design : '', unidade: a ? (a.unidade || 'un') : 'un', comSerie: a ? !!a.comSerie : false, qtd: 0, preco: '', total: '', modo: 'preco', desconto: 0, series: [] });

  const procurar = () => comBotao($('#rProcBtn'), async () => {
    const t = $('#rProc').value.trim();
    if (t.length < 2) return;
    const l = await pesquisarArtigos(t).catch((e) => { toast(erroFirebase(e), 'erro'); return []; });
    $('#rRes').innerHTML = l.length ? `<div class="lista-artigos">${l.map((x, i) => `<button type="button" class="artigo-op" data-a="${i}"><b>${esc(x.ref)}</b> ${esc(x.design)}</button>`).join('')}</div>`
      : '<p class="muted">Nenhum artigo encontrado. Se não existe, use «Artigo que não existe».</p>';
    $$('[data-a]').forEach((b) => b.onclick = () => {
      linhas.push(novaLinha(l[+b.dataset.a]));
      $('#rRes').innerHTML = ''; $('#rProc').value = '';
      desenharLinhas();
      const q = $$('[data-q]').pop(); if (q) q.focus();
    });
  });
  $('#rProcBtn').onclick = procurar;
  $('#rProc').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurar(); } };
  $('#rNovoArt').onclick = () => { linhas.push(novaLinha(null)); desenharLinhas(); const d = $$('[data-d]').pop(); if (d) d.focus(); };

  $('#rGuardar').onclick = () => {
    const erro = (m) => { $('#rErro').textContent = m; };
    const documento = $('#rDoc').value.trim();
    if (!fornecedor) return erro('Escolha o fornecedor.');
    if (!documento) return erro('Indique o n.º do documento do fornecedor (fatura, VD ou guia).');
    if (!$('#rData').value) return erro('Indique a data do documento.');
    if (!linhas.length) return erro('Acrescente pelo menos um artigo.');
    for (const l of linhas) {
      const nome = l.ref || l.design || 'artigo novo';
      if (!l.artigoId && String(l.design).trim().length < 3) return erro('Indique a descrição de cada artigo novo.');
      if (!(l.qtd > 0)) return erro(`Indique a quantidade de ${nome}.`);
      if (l.comSerie) {
        if (!Number.isInteger(l.qtd)) return erro(`${nome}: equipamento com n.º de série, a quantidade tem de ser em unidades.`);
        l.series = (l.series || []).slice(0, l.qtd).map(limparSerie);
        if (l.series.length !== l.qtd || l.series.some((x) => x.length < 3)) return erro(`${nome}: indique o n.º de série de cada unidade.`);
      } else l.series = [];
    }
    const todas = linhas.flatMap((l) => l.series);
    if (new Set(todas.map(idSerie)).size !== todas.length) return erro('Há números de série repetidos.');
    comBotao($('#rGuardar'), async () => {
      const nSem = linhas.filter(semPreco).length;
      if (nSem && !(await confirmar(`${nSem === linhas.length ? 'Nenhum artigo tem' : nSem + ' artigo' + (nSem === 1 ? ' não tem' : 's não têm')} preço. Entra${nSem === 1 ? '' : 'm'} no stock com custo 0 e o registo fica «por valorizar»: quando chegar a fatura, o Master acerta os preços.`, { ok: 'Guardar sem preço' }))) return;
      try {
        const ref = doc(collection(db, 'registos'));
        const b = writeBatch(db);
        b.set(ref, {
          estado: 'Por gravar', fornecedorId: fornecedor.id, fornecedorNo: Number(fornecedor.no) || 0, fornecedorNome: fornecedor.nome, fornecedorNif: fornecedor.nif || '',
          documento, data: Timestamp.fromDate(deIsoLocal($('#rData').value)),
          linhas: linhas.map((l) => ({ id: l.id, artigoId: l.artigoId, ref: l.ref, design: String(l.design).trim().slice(0, 60), unidade: l.unidade || 'un', qtd: l.qtd, comSerie: !!l.comSerie, series: l.series })),
          tecnicoUid: sessao.uid, tecnicoNome: sessao.nome || sessao.email, porValorizar: nSem > 0,
          criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
        });
        b.set(doc(db, 'registos', ref.id, 'privado', 'valores'), { ...valoresDe(linhas), criadoPor: sessao.uid });
        await b.commit();
        tocarCampainha();
        toast('Registo guardado. Vai ser gravado no PHC.', 'ok');
        lista = [];
        history.replaceState({}, '', pagina('registos', { id: ref.id }));
        abrirDetalhe(ref.id);
      } catch (e) { erro(erroFirebase(e)); }
    });
  };
}

rota();
