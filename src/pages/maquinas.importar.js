// Importação do histórico da AIPOR (só o Master): ficheiro aipor-importacao.json preparado a partir da exportação
// de intervenções da AIPOR. Passo 1: fazer corresponder cada cliente da AIPOR a um cliente da plataforma (PHC).
// Passo 2: criar as máquinas e as intervenções (já «Lançadas»). Ids fixos (aipor-…): repetir não duplica.
// Só declarações de funções neste ficheiro: é acrescentado depois do arranque da página.

function impEstado() {
  if (!window.__imp) window.__imp = { dados: null, mapa: {}, filtro: 'todos' };
  return window.__imp;
}
function impGuardarMapa() { try { localStorage.setItem('aiporMapa', JSON.stringify(impEstado().mapa)); } catch (e) { /* sem armazenamento */ } }
function impLerMapa() { try { return JSON.parse(localStorage.getItem('aiporMapa') || '{}') || {}; } catch (e) { return {}; } }

function impTokens(n) {
  const GEN = new Set(['sa', 's', 'a', 'lda', 'unipessoal', 'de', 'da', 'do', 'das', 'dos', 'e', 'sociedade', 'soc', 'industria', 'industrias', 'comercio', 'produtos', 'gestao', 'imobiliaria', 'imobiliario', 'moldes', 'plasticos', 'plastico']);
  return normalizar(String(n || '').replace(/\(.*?\)/g, ' ').replace(/\b([a-z])\s*\.\s*(?=[a-z]\b)/gi, '$1').replace(/\b([a-z])\./gi, '$1'))
    .split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !GEN.has(t));
}
function impTodosTokens(n) {
  return new Set(normalizar(String(n || '').replace(/\(.*?\)/g, ' ').replace(/\b([a-z])\s*\.\s*(?=[a-z]\b)/gi, '$1').replace(/\b([a-z])\./gi, '$1'))
    .split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !['sa', 'lda', 'unipessoal', 'de', 'da', 'do', 'das', 'dos', 'e'].includes(t)));
}
function impSemelhanca(a, b) {
  const A = impTodosTokens(a), B = impTodosTokens(b);
  if (!A.size || !B.size) return 0;
  let comum = 0;
  for (const t of A) if (B.has(t) || [...B].some((u) => (t.length >= 5 && u.length >= 5 && (t.startsWith(u) || u.startsWith(t))))) comum++;
  return (2 * comum) / (A.size + B.size);
}

// procura candidatos para um cliente da AIPOR e pontua-os
async function impCandidatos(c) {
  const vistos = new Map();
  const juntar = (lista) => { for (const x of lista) if (!vistos.has(x.id)) vistos.set(x.id, x); };
  // palavras da localidade (ex.: «azemeis») apanham clientes de toda a terra: não servem para procurar
  const daTerra = new Set((c.localidades || []).flatMap((l) => normalizar(l).split(/[^a-z0-9]+/)));
  const toks = [...new Set(c.variantes.flatMap(impTokens))].filter((t) => !daTerra.has(t)).sort((a, b) => b.length - a.length).slice(0, 2);
  for (const t of toks) {
    const s = await getDocs(query(collection(db, 'clientes'), where('pesquisa', 'array-contains', t.slice(0, 15)), limit(20)));
    juntar(s.docs.map((d) => ({ id: d.id, ...d.data() })));
  }
  juntar(await pesquisarClientes(c.nome).catch(() => []));
  const loc = new Set((c.localidades || []).map(normalizar));
  return [...vistos.values()].map((x) => {
    const sc = Math.max(...c.variantes.map((v) => impSemelhanca(v, x.nome)));
    return { ...x, score: Math.min(1, sc + (loc.has(normalizar(x.localidade || '')) ? 0.08 : 0) - (x.ativo === false ? 0.05 : 0)) };
  }).sort((a, b) => b.score - a.score).slice(0, 6);
}
function impResumoCliente(x) { return { id: x.id, nome: x.nome, nif: x.nif || '', localidade: x.localidade || '', morada: x.morada || '', codigoPostal: x.codigoPostal || '' }; }

function vistaImportar() {
  const st = impEstado();
  st.mapa = Object.keys(st.mapa).length ? st.mapa : impLerMapa();
  const v = mostrar(`
    <div class="cartao">
      <h1 style="margin-top:0">Importar histórico da AIPOR</h1>
      <p class="muted" style="margin-top:-6px">Escolha o ficheiro <b>aipor-importacao.json</b>. Primeiro faz-se corresponder cada cliente da AIPOR a um cliente da plataforma; depois criam-se as máquinas e as intervenções (ficam como «Lançadas»).</p>
      <input type="file" id="impFicheiro" accept=".json,application/json">
      <div id="impResumo" style="margin-top:10px"></div>
    </div>
    <div id="impClientes"></div>
    <div class="cartao oculto" id="impFim"></div>`, 'Máquinas', null);
  $('#impFicheiro').onchange = async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.tipo === 'ajustes-aipor') { impAjustes(d); return; }
      if (d.versao !== 1 || !Array.isArray(d.clientes) || !Array.isArray(d.maquinas) || !Array.isArray(d.intervencoes)) throw new Error('formato');
      st.dados = d;
      impDesenhar();
    } catch (e) { toast('Este ficheiro não é o da importação da AIPOR.', 'erro'); }
  };
  if (st.dados) impDesenhar();
  return v;
}

function impDesenhar() {
  const st = impEstado(), d = st.dados;
  const porEscolher = d.clientes.filter((c) => !st.mapa[c.k]);
  const ignorados = d.clientes.filter((c) => st.mapa[c.k] === 'ignorar');
  const auto = d.clientes.filter((c) => st.mapa[c.k] && st.mapa[c.k] !== 'ignorar' && st.mapa[c.k].auto);
  const nMaqImport = d.maquinas.filter((m) => st.mapa[m.cliente] && st.mapa[m.cliente] !== 'ignorar').length;
  $('#impResumo').innerHTML = `
    <p style="margin:0 0 8px"><b>${d.clientes.length}</b> clientes · <b>${d.maquinas.length}</b> máquinas · <b>${d.intervencoes.length}</b> intervenções · <b>${d.maquinas.filter((m) => m.avisos.length).length}</b> máquinas com dados a confirmar</p>
    <p style="margin:0 0 8px" id="impContagem">Por escolher: <b>${porEscolher.length}</b> · automáticos por rever: <b>${auto.length}</b> · ignorados: <b>${ignorados.length}</b></p>
    <div class="acoes" style="justify-content:flex-start;flex-wrap:wrap">
      <button class="btn" id="impProcurar">${porEscolher.length ? `Procurar os ${porEscolher.length} clientes na plataforma` : 'Procurar de novo'}</button>
      <select id="impFiltro" style="width:auto"><option value="todos">Todos</option><option value="rever" ${st.filtro === 'rever' ? 'selected' : ''}>Só por escolher ou automáticos</option></select>
      <button class="btn btn-primario" id="impImportar" ${porEscolher.length ? 'disabled' : ''}>Importar ${nMaqImport} máquinas</button>
    </div>
    ${porEscolher.length ? '<p class="muted" style="margin:6px 0 0">Para importar, todos os clientes têm de estar escolhidos ou ignorados.</p>' : ''}`;
  $('#impFiltro').onchange = () => { st.filtro = $('#impFiltro').value; impDesenhar(); };
  $('#impProcurar').onclick = () => comBotao($('#impProcurar'), impProcurarTodos);
  $('#impImportar').onclick = () => impImportar();
  const lista = d.clientes.filter((c) => st.filtro !== 'rever' || !st.mapa[c.k] || (st.mapa[c.k] !== 'ignorar' && st.mapa[c.k].auto));
  $('#impClientes').innerHTML = lista.map((c) => {
    const m = st.mapa[c.k];
    const estado = !m ? '<span class="badge estado-pendente">por escolher</span>' : m === 'ignorar' ? '<span class="badge estado-anulada">ignorado</span>'
      : m.auto ? '<span class="badge estado-por-lancar">automático</span>' : '<span class="badge estado-lancada">confirmado</span>';
    return `<div class="cartao imp-cli" data-k="${esc(c.k)}">
      <div class="li-topo"><span class="li-titulo">${esc(c.nome)}</span>${estado}</div>
      <div class="li-sub">AIPOR: ${c.nMaquinas} máquinas · ${c.nIntervencoes} intervenções${c.localidades.length ? ' · ' + esc(c.localidades.join(', ')) : ''}${c.variantes.length > 1 ? `<br><span class="muted">Também escrito: ${esc(c.variantes.filter((x) => x !== c.nome).slice(0, 4).join(' · '))}${c.variantes.length > 5 ? '…' : ''}</span>` : ''}</div>
      ${m && m !== 'ignorar' ? `<p style="margin:6px 0" class="imp-escolhido">→ <b>${esc(m.nome)}</b> <span class="muted">${esc([m.nif, m.localidade].filter(Boolean).join(' · '))}</span></p>` : ''}
      <div class="acoes" style="justify-content:flex-start;flex-wrap:wrap;margin-top:6px">
        ${m && m !== 'ignorar' && m.auto ? '<button class="btn btn-peq" data-a="ok">Confirmar</button>' : ''}
        <button class="btn btn-peq" data-a="trocar">${m && m !== 'ignorar' ? 'Trocar' : 'Escolher cliente'}</button>
        ${m === 'ignorar' ? '' : '<button class="btn btn-peq" data-a="ignorar">Ignorar</button>'}
      </div>
      <div class="imp-proc"></div>
    </div>`;
  }).join('') || '<div class="vazio">Nada por rever.</div>';
  $$('#impClientes [data-a]').forEach((b) => b.onclick = () => {
    const k = b.closest('[data-k]').dataset.k;
    const c = d.clientes.find((x) => x.k === k);
    if (b.dataset.a === 'ok') { st.mapa[k] = { ...st.mapa[k], auto: false }; impGuardarMapa(); impDesenhar(); }
    else if (b.dataset.a === 'ignorar') { st.mapa[k] = 'ignorar'; impGuardarMapa(); impDesenhar(); }
    else impEscolher(c, b.closest('[data-k]').querySelector('.imp-proc'));
  });
}

async function impEscolher(c, el) {
  const st = impEstado();
  el.innerHTML = `<div class="linha-proc" style="margin-top:8px"><input class="imp-texto" value="${esc(c.nome)}" autocomplete="off"><button class="btn imp-btn">Procurar</button></div><div class="imp-res"><p class="muted">A procurar…</p></div>`;
  const mostrarRes = (l) => {
    el.querySelector('.imp-res').innerHTML = l.map((x, i) => `<button type="button" class="artigo-op" data-i="${i}"><b>${esc(x.nome)}</b> <span class="muted">${esc([x.nif, x.localidade].filter(Boolean).join(' · '))}${x.score != null ? ' · ' + Math.round(x.score * 100) + '%' : ''}${x.ativo === false ? ' · inativo' : ''}</span></button>`).join('') || '<p class="muted">Nenhum cliente encontrado. Procure por outra palavra ou pelo NIF.</p>';
    el.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => { st.mapa[c.k] = { ...impResumoCliente(l[+b.dataset.i]), auto: false }; impGuardarMapa(); impDesenhar(); });
  };
  const procurar = async () => {
    const t = el.querySelector('.imp-texto').value.trim();
    try { mostrarRes(t === c.nome ? await impCandidatos(c) : await pesquisarClientes(t)); } catch (e) { el.querySelector('.imp-res').innerHTML = `<p class="muted">${esc(erroFirebase(e))}</p>`; }
  };
  el.querySelector('.imp-btn').onclick = procurar;
  el.querySelector('.imp-texto').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurar(); } };
  procurar();
}

async function impProcurarTodos() {
  const st = impEstado(), d = st.dados;
  const falta = d.clientes.filter((c) => !st.mapa[c.k]);
  let n = 0;
  for (const c of falta) {
    n++;
    $('#impContagem').textContent = `A procurar ${n} de ${falta.length}: ${c.nome}…`;
    try {
      const l = await impCandidatos(c);
      const [a, b] = l;
      if (a && a.score >= 0.7 && (!b || a.score - b.score >= 0.1)) st.mapa[c.k] = { ...impResumoCliente(a), auto: true, score: a.score };
    } catch (e) { toast(erroFirebase(e), 'erro'); break; }
  }
  impGuardarMapa();
  impDesenhar();
}

// grava um lote; se o lote for recusado (limite de verificações das regras por pedido), grava um a um
async function impGravar(ops) {
  try {
    const b = writeBatch(db);
    for (const [ref, dados] of ops) b.set(ref, dados);
    await b.commit();
  } catch (e) {
    if (e.code !== 'permission-denied') throw e;
    for (const [ref, dados] of ops) await setDoc(ref, dados);
  }
}

function impTs(iso, hora = '12:00') { return iso ? Timestamp.fromDate(deIsoLocal(iso, hora)) : null; }

async function impImportar() {
  const st = impEstado(), d = st.dados;
  if (!(await confirmar(`Criar as máquinas e as intervenções dos clientes escolhidos? (Repetir a importação não duplica.)`, { ok: 'Importar' }))) return;
  const fim = $('#impFim');
  fim.classList.remove('oculto');
  fim.innerHTML = '<p id="impProg">A preparar…</p><div class="barra-prog"><div id="impBarra" style="width:0%"></div></div>';
  window.scrollTo(0, document.body.scrollHeight);
  $('#impImportar').disabled = true;
  try {
    // o que já foi importado (para não repetir)
    const refFeito = doc(db, 'listas', 'importacaoAipor');
    const sf = await getDoc(refFeito);
    const feito = { maquinas: new Set(sf.exists() ? sf.data().maquinas || [] : []), intervencoes: new Set(sf.exists() ? sf.data().intervencoes || [] : []) };
    // técnicos da plataforma pelo nome (primeiro e último nome)
    const us = (await getDocs(query(collection(db, 'utilizadores'), limit(100)))).docs.map((x) => ({ uid: x.id, ...x.data() }));
    const pn = (n) => { const t = normalizar(n).split(/\s+/).filter(Boolean); return t[0] + ' ' + t[t.length - 1]; };
    const tecUid = (nome) => (us.find((u) => pn(u.nome || '') === pn(nome)) || {}).uid || '';
    const maqs = d.maquinas.filter((m) => st.mapa[m.cliente] && st.mapa[m.cliente] !== 'ignorar');
    const ids = new Set(maqs.map((m) => m.id));
    const ints = d.intervencoes.filter((i) => ids.has(i.maquina));
    const porId = Object.fromEntries(maqs.map((m) => [m.id, m]));
    const total = maqs.length + ints.length;
    let feitos = 0, criadasM = 0, criadasI = 0;
    const prog = (t) => { $('#impProg').textContent = t; $('#impBarra').style.width = Math.round((feitos / total) * 100) + '%'; };
    const LOTE = 8;
    const novasM = maqs.filter((m) => !feito.maquinas.has(m.id));
    feitos += maqs.length - novasM.length;
    for (let i = 0; i < novasM.length; i += LOTE) {
      const lote = novasM.slice(i, i + LOTE);
      const ops = [];
      for (const m of lote) {
        const c = st.mapa[m.cliente];
        const dados = {
          clienteId: c.id, clienteNome: c.nome,
          proprietario: normalizar(m.proprietario) === normalizar(c.nome) ? '' : m.proprietario,
          local: m.local || '', morada: m.morada || c.morada || '', codigoPostal: m.codigoPostal || c.codigoPostal || '', localidade: m.localidade || c.localidade || '',
          marca: m.marca || '—', modelo: m.modelo || '', serie: m.serie || '', ano: m.ano || '0000', tipoInstalacao: m.tipoInstalacao || '', hermetico: !!m.hermetico,
          potE: m.potE || 0, potC: m.potC || 0, potF: m.potF || 0, fluido: m.fluido || '', cargaKg: m.cargaKg || 0, detecaoFugas: false,
          ultimaVerificacao: impTs(m.ultimaVerificacao), acompanhamentoAte: m.acompanhamentoDesde ? Timestamp.fromDate(addMeses(deIsoLocal(m.acompanhamentoDesde, '12:00'), 1)) : null,
          ativo: !m.inativa, inativaMotivo: m.inativa || '', avisos: m.inativa ? [] : (m.avisos || []).slice(0, 30), aConfirmar: !m.inativa && !!(m.avisos || []).length, origem: 'aipor',
          pesquisa: tokensPesquisa(c.nome, m.proprietario, m.marca, m.modelo, m.serie, m.local, m.localidade).slice(0, 400),
          criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
        };
        dados.tco2 = tco2(dados);
        dados.periodicidadeMeses = periodicidadeFugas(dados.tco2, dados.hermetico, false);
        dados.proximaVerificacao = tsOuNull(proximaVerificacao(dados));
        ops.push([doc(db, 'maquinas', m.id), dados]);
      }
      await impGravar(ops);
      await setDoc(refFeito, { maquinas: arrayUnion(...lote.map((m) => m.id)), atualizadoEm: serverTimestamp() }, { merge: true });
      feitos += lote.length; criadasM += lote.length;
      prog(`Máquinas: ${criadasM} de ${novasM.length}…`);
    }
    const novasI = ints.filter((i) => !feito.intervencoes.has(i.registo));
    feitos += ints.length - novasI.length;
    for (let i = 0; i < novasI.length; i += LOTE) {
      const lote = novasI.slice(i, i + LOTE);
      const ops = [];
      for (const x of lote) {
        const m = porId[x.maquina], c = st.mapa[m.cliente];
        ops.push([doc(db, 'intervencoes', 'aipor-' + x.registo), {
          maquinaId: m.id, clienteId: c.id, clienteNome: c.nome, maquina: { ...x.maquinaDados },
          data: impTs(x.data), tipos: x.tipos.slice(0, 8), outroDescricao: x.outroDescricao || '', carga: x.carga || null, recuperadoKg: x.recuperadoKg || 0,
          destinos: x.destinos || [], destruicaoDescricao: x.destruicaoDescricao || '', comentarios: x.comentarios || '',
          folhaId: '', folhaNumero: '', tecnicoUid: tecUid(x.tecnico), tecnicoNome: x.tecnico,
          aiporEstado: 'Lançada', aiporRegisto: x.registo, importado: true,
          criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
        }]);
      }
      await impGravar(ops);
      await setDoc(refFeito, { intervencoes: arrayUnion(...lote.map((x) => x.registo)), atualizadoEm: serverTimestamp() }, { merge: true });
      feitos += lote.length; criadasI += lote.length;
      prog(`Intervenções: ${criadasI} de ${novasI.length}…`);
    }
    feitos = total;
    prog(`Concluído: ${criadasM} máquinas e ${criadasI} intervenções criadas${total - criadasM - criadasI ? ` (${total - criadasM - criadasI} já tinham sido importadas)` : ''}.`);
    if ($('#impOk')) $('#impOk').remove();
    fim.insertAdjacentHTML('beforeend', '<p class="muted" id="impOk">Veja «Máquinas com dados a confirmar» e «A verificar» na lista de máquinas.</p>');
    lista = [];
    $('#impImportar').disabled = false;
  } catch (e) {
    $('#impProg').textContent = 'Parou: ' + erroFirebase(e) + '. Pode carregar outra vez em Importar: continua onde parou.';
    $('#impImportar').disabled = false;
  }
}

// Correções às máquinas já importadas (ficheiro aipor-ajustes.json): desinstaladas segundo a AIPOR e avisos revistos.
// Avisos: só se acrescentam os novos às máquinas já conferidas; as desinstaladas saem das verificações e dos dados a confirmar.
function impAjustes(a) {
  const ids = Object.keys(a.maquinas || {});
  const nIn = ids.filter((k) => a.maquinas[k].inativa).length;
  const nCod = ids.filter((k) => a.maquinas[k].codigoCliente).length;
  $('#impResumo').innerHTML = `<p style="margin:0 0 8px">Correções para <b>${ids.length}</b> máquinas importadas${nIn ? `: <b>${nIn}</b> desinstaladas segundo a AIPOR` : ''}${nCod ? `; <b>${nCod}</b> com o código da máquina no cliente (só preenche onde ainda está vazio)` : ''}; avisos revistos.</p>
    <button class="btn btn-primario" id="impAplicar">Aplicar correções</button><p id="impAjProg" class="muted"></p>`;
  $('#impClientes').innerHTML = '';
  $('#impAplicar').onclick = () => comBotao($('#impAplicar'), async () => {
    let feitas = 0, naoExiste = 0;
    try {
      for (const id of ids) {
        const aj = a.maquinas[id];
        const s = await getDoc(doc(db, 'maquinas', id));
        if (!s.exists()) { naoExiste++; continue; }
        const m = s.data();
        const mud = { atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid };
        if (aj.codigoCliente && !m.codigoCliente) {
          mud.codigoCliente = limparCodigo(aj.codigoCliente);
          mud.pesquisa = tokensPesquisa(m.clienteNome, m.proprietario, m.marca, m.modelo, m.serie, m.local, m.localidade, ...pesqCodigo(mud.codigoCliente)).slice(0, 400);
        }
        if (aj.inativa) {
          if (m.ativo || !m.inativaMotivo) Object.assign(mud, { ativo: false, inativaMotivo: aj.inativa, proximaVerificacao: null, avisos: [], aConfirmar: false });
        } else {
          const atuais = (m.avisos || []).filter((x) => !(aj.removidos || []).includes(x));
          const avisos = [...atuais, ...(aj.novos || []).filter((x) => !atuais.includes(x))].slice(0, 30);
          Object.assign(mud, { avisos, aConfirmar: avisos.length > 0 });
        }
        await updateDoc(doc(db, 'maquinas', id), mud);
        feitas++;
        $('#impAjProg').textContent = `${feitas} de ${ids.length}…`;
      }
      $('#impAjProg').innerHTML = `<b id="impAjOk">Concluído: ${feitas} máquinas corrigidas${naoExiste ? ` (${naoExiste} não estavam importadas)` : ''}.</b>`;
      lista = [];
    } catch (e) { $('#impAjProg').textContent = 'Parou: ' + erroFirebase(e) + '. Pode carregar outra vez: repetir não estraga.'; }
  });
}
