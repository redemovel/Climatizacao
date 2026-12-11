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
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarLista(true));

const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const nomeRegisto = (r) => (r.phc && r.phc.obrano) ? 'RM ' + r.phc.obrano : 'Registo por gravar';
const totalLinha = (l) => Math.round((Number(l.qtd) || 0) * (Number(l.preco) || 0) * (1 - (Number(l.desconto) || 0) / 100) * 100) / 100;

// ---------- Lista ----------
async function carregarLista(mais = false) {
  if (!mais) { lista = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  const c = [];
  if (!staff) c.push(where('tecnicoUid', '==', sessao.uid));
  if ($('#fEstado').value) c.push(where('estado', '==', $('#fEstado').value));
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
        <div class="li-meta">${(r.linhas || []).length} artigo${(r.linhas || []).length === 1 ? '' : 's'}${(r.linhas || []).some((l) => !l.artigoId) ? ' · com referências novas' : ''}</div>
      </a>`).join('') : '<div class="vazio">Sem registos.</div>';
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
  const total = val ? (r.linhas || []).reduce((s, l) => s + (linhaVal(l) ? totalLinha({ qtd: l.qtd, ...linhaVal(l) }) : 0), 0) : 0;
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
        ${val ? `<td class="n">${linhaVal(l) ? `${esc(eur(linhaVal(l).preco))}${linhaVal(l).desconto ? ` −${esc(String(linhaVal(l).desconto))}%` : ''}<br><b>${esc(eur(totalLinha({ qtd: l.qtd, ...linhaVal(l) })))}</b>` : '—'}</td>` : ''}</tr>`).join('')}
      </tbody></table>
      ${val ? `<p style="text-align:right;margin:10px 0 0">Total s/IVA: <b id="detTotal">${esc(eur(total))}</b></p>` : ''}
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
          <label class="campo"><span>Preço unit. (€) *</span><input type="number" inputmode="decimal" min="0" step="any" data-p="${i}" value="${l.preco === '' ? '' : l.preco}"></label>
          <label class="campo"><span>Desconto %</span><input type="number" inputmode="decimal" min="0" max="100" step="any" data-desc="${i}" value="${l.desconto || ''}"></label>
        </div>
        ${!l.artigoId ? `<label class="interruptor" style="display:flex;gap:8px;margin:4px 0"><input type="checkbox" data-eq="${i}" ${l.comSerie ? 'checked' : ''}> Equipamento com n.º de série</label>` : ''}
        ${l.comSerie ? `<div class="series-campos">${Array.from({ length: Math.max(0, Math.min(50, Math.floor(l.qtd || 0))) }, (_, k) =>
          `<input data-sl="${i}" data-sk="${k}" autocomplete="off" placeholder="N.º de série ${k + 1} *" value="${esc((l.series || [])[k] || '')}">`).join('') || '<span class="muted">Indique a quantidade (em unidades).</span>'}</div>` : ''}
        <div class="muted" style="text-align:right" data-tot="${i}">${l.qtd && l.preco !== '' ? esc(eur(totalLinha(l))) : ''}</div>
      </div>`).join('') + `<p style="text-align:right;margin:6px 0 0">Total s/IVA: <b id="rTotal">${esc(eur(linhas.reduce((s, l) => s + totalLinha(l), 0)))}</b></p>`
      : '<p class="muted">Ainda sem material.</p>';
    const num = (x) => (String(x).trim() === '' ? '' : r3(String(x).replace(',', '.')));
    const atualizarTotais = () => {
      linhas.forEach((l, i) => { const e = $(`[data-tot="${i}"]`); if (e) e.textContent = l.qtd && l.preco !== '' ? eur(totalLinha(l)) : ''; });
      if ($('#rTotal')) $('#rTotal').textContent = eur(linhas.reduce((s, l) => s + totalLinha(l), 0));
    };
    $$('[data-d]').forEach((inp) => inp.oninput = () => { linhas[+inp.dataset.d].design = inp.value; });
    $$('[data-u]').forEach((inp) => inp.onchange = () => { linhas[+inp.dataset.u].unidade = inp.value; });
    $$('[data-q]').forEach((inp) => {
      inp.oninput = () => { linhas[+inp.dataset.q].qtd = num(inp.value) || 0; atualizarTotais(); };
      inp.onchange = () => { if (linhas[+inp.dataset.q].comSerie) desenharLinhas(); };
    });
    $$('[data-p]').forEach((inp) => inp.oninput = () => { linhas[+inp.dataset.p].preco = num(inp.value); atualizarTotais(); });
    $$('[data-desc]').forEach((inp) => inp.oninput = () => { linhas[+inp.dataset.desc].desconto = Math.min(100, Math.max(0, Number(num(inp.value)) || 0)); atualizarTotais(); });
    $$('[data-eq]').forEach((inp) => inp.onchange = () => { linhas[+inp.dataset.eq].comSerie = inp.checked; desenharLinhas(); });
    $$('[data-sl]').forEach((inp) => inp.oninput = () => { const l = linhas[+inp.dataset.sl]; (l.series = l.series || [])[+inp.dataset.sk] = inp.value; });
    $$('[data-x]').forEach((b) => b.onclick = () => { linhas.splice(+b.dataset.x, 1); desenharLinhas(); });
  };
  desenharLinhas();
  const novaLinha = (a) => ({ id: 'l' + (++seq), artigoId: a ? a.id : '', ref: a ? a.ref : '', design: a ? a.design : '', unidade: a ? (a.unidade || 'un') : 'un', comSerie: a ? !!a.comSerie : false, qtd: 0, preco: '', desconto: 0, series: [] });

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
      if (l.preco === '' || !(Number(l.preco) >= 0)) return erro(`Indique o preço unitário de ${nome}.`);
      if (l.comSerie) {
        if (!Number.isInteger(l.qtd)) return erro(`${nome}: equipamento com n.º de série, a quantidade tem de ser em unidades.`);
        l.series = (l.series || []).slice(0, l.qtd).map(limparSerie);
        if (l.series.length !== l.qtd || l.series.some((x) => x.length < 3)) return erro(`${nome}: indique o n.º de série de cada unidade.`);
      } else l.series = [];
    }
    const todas = linhas.flatMap((l) => l.series);
    if (new Set(todas.map(idSerie)).size !== todas.length) return erro('Há números de série repetidos.');
    comBotao($('#rGuardar'), async () => {
      try {
        const ref = doc(collection(db, 'registos'));
        const b = writeBatch(db);
        b.set(ref, {
          estado: 'Por gravar', fornecedorId: fornecedor.id, fornecedorNo: Number(fornecedor.no) || 0, fornecedorNome: fornecedor.nome, fornecedorNif: fornecedor.nif || '',
          documento, data: Timestamp.fromDate(deIsoLocal($('#rData').value)),
          linhas: linhas.map((l) => ({ id: l.id, artigoId: l.artigoId, ref: l.ref, design: String(l.design).trim().slice(0, 60), unidade: l.unidade || 'un', qtd: l.qtd, comSerie: !!l.comSerie, series: l.series })),
          tecnicoUid: sessao.uid, tecnicoNome: sessao.nome || sessao.email,
          criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
        });
        const val = {};
        for (const l of linhas) val[l.id] = { preco: Number(l.preco) || 0, desconto: Number(l.desconto) || 0 };
        b.set(doc(db, 'registos', ref.id, 'privado', 'valores'), { linhas: val, total: Math.round(linhas.reduce((s, l) => s + totalLinha(l), 0) * 100) / 100, criadoPor: sessao.uid });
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
