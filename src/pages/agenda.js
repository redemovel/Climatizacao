const AG_LIMITE = 50;
let vista = 'dia';
try { vista = localStorage.getItem('agenda.vista') || 'dia'; } catch (e) { /* sem storage */ }
let base = inicioDia(new Date());
let filtroTec = '';
let itens = [];
let cursor = null;
let mostrarConcl = false;
try { mostrarConcl = localStorage.getItem('agenda.concluidas') === '1'; } catch (e) { /* sem storage */ }

const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);

if (!staff && vista === 'equipa') vista = 'dia';
if (staff) {
  $('#vEquipa').classList.remove('oculto');
  $('#barraTec').classList.remove('oculto');
  try {
    const tecs = await carregarTecnicos();
    $('#selTec').insertAdjacentHTML('beforeend', tecs.map((t) => `<option value="${esc(t.uid)}">${esc(t.nome)}</option>`).join(''));
  } catch (e) { toast(erroFirebase(e), 'erro'); }
  $('#selTec').onchange = () => { filtroTec = $('#selTec').value; carregar(); };
  // contratos de manutenção: gera as folhas das próximas visitas (no máx. 1 vez por hora neste aparelho)
  gerarManutencoesPendentes().then((feitas) => {
    if (feitas.length) { toast(`${feitas.length} folha${feitas.length > 1 ? 's' : ''} de manutenção gerada${feitas.length > 1 ? 's' : ''} pelos contratos: veja em Folhas › Por agendar.`, 'ok', 7000); }
  });
}

function intervalo() {
  const ini = vista === 'semana' ? inicioSemana(base) : inicioDia(base);
  return { ini, fim: addDias(ini, vista === 'semana' ? 7 : 1) };
}

function marcarVista() {
  $$('#segVista button').forEach((b) => b.classList.toggle('ativo', b.dataset.v === vista));
  const { ini, fim } = intervalo();
  $('#barraTec').classList.toggle('oculto', !staff || vista === 'equipa');
  $('#lista').classList.toggle('oculto', vista === 'equipa');
  $('#equipa').classList.toggle('oculto', vista !== 'equipa');
  $('#periodo').textContent = vista !== 'semana'
    ? fmtDiaSemana(ini)
    : `${fmtData(ini, { day: 'numeric', month: 'short' })} – ${fmtData(addDias(fim, -1), { day: 'numeric', month: 'short' })}`;
}

// Trabalhos de dias anteriores que ainda não foram concluídos (só quando o período inclui hoje).
const cacheAtrasos = {};
async function carregarAtrasos() {
  const box = $('#atrasos');
  const { ini, fim } = intervalo();
  const hoje = inicioDia(new Date());
  if (!(hoje >= ini && hoje < fim)) { box.innerHTML = ''; return; }
  const tec = staff ? filtroTec : sessao.uid;
  const chave = tec || '*';
  if (!(chave in cacheAtrasos)) {
    const c = [];
    if (tec) c.push(where('tecnicoUid', '==', tec));
    const limiteAntigo = addDias(hoje, -DIAS_ATRASO);
    c.push(where('estado', 'in', ESTADOS_ABERTOS), where('dataPrevista', '>=', Timestamp.fromDate(limiteAntigo)),
      where('dataPrevista', '<', Timestamp.fromDate(hoje)), orderBy('dataPrevista'), limit(20));
    try {
      const snap = await getDocs(query(collection(db, 'folhas'), ...c));
      const l = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const antigas = staff ? `<a class="muted" style="display:block;margin:0 6px 10px" href="${pagina('folhas', { filtro: 'antigas' })}">Ver folhas abertas há mais de ${DIAS_ATRASO} dias ›</a>` : '';
      cacheAtrasos[chave] = l.length ? `<details class="atrasos" ${l.length <= 3 ? 'open' : ''}>
        <summary>Em atraso <span class="badge estado-pendente-material">${l.length}${l.length === 20 ? '+' : ''}</span></summary>
        ${l.map((f) => cartao(f, true)).join('')}${antigas}</details>` : antigas;
    } catch (e) { cacheAtrasos[chave] = ''; console.error(e); toast(erroFirebase(e), 'erro'); }
  }
  if ((staff ? filtroTec : sessao.uid) === tec) box.innerHTML = cacheAtrasos[chave];
}

async function carregar(mais = false) {
  marcarVista();
  if (!mais) carregarAtrasos();
  if (!mais) { itens = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  const { ini, fim } = intervalo();
  const tec = staff ? (vista === 'equipa' ? '' : filtroTec) : sessao.uid;
  const c = [];
  if (tec) c.push(where('tecnicoUid', '==', tec));
  if (!mostrarConcl) c.push(where('estado', 'in', ESTADOS_ABERTOS));   // agenda = trabalho por fazer
  c.push(where('dataPrevista', '>=', Timestamp.fromDate(ini)), where('dataPrevista', '<', Timestamp.fromDate(fim)), orderBy('dataPrevista'));
  if (cursor) c.push(startAfter(cursor));
  c.push(limit(AG_LIMITE));
  try {
    const snap = await getDocs(query(collection(db, 'folhas'), ...c));
    itens = itens.concat(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    cursor = snap.docs[snap.docs.length - 1] || cursor;
    $('#maisWrap').classList.toggle('oculto', snap.docs.length < AG_LIMITE);
    render();
  } catch (e) {
    $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`;
  }
}

function cartao(f, comData = false) {
  const est = classeEstado(f.estado).replace('estado-', 'b-');
  const tel = linkTel(f.telefone);
  const mapa = linkMapa(f);
  return `<div class="lista-item ${est}" data-id="${esc(f.id)}">
    <div class="ag-item">
      <div class="hora">${comData ? `<small class="hora-data">${esc(fmtData(f.dataPrevista, { day: '2-digit', month: '2-digit' }))}</small>` : ''}${esc(fmtHora(f.dataPrevista))}</div>
      <div class="ag-corpo">
        <div class="li-topo"><span class="li-titulo">${esc(f.clienteNome)}</span>${badgeEstado(f.estado)}</div>
        <div class="li-sub">${esc([f.morada, f.localidade].filter(Boolean).join(', ') || 'Sem morada')}</div>
        <div class="li-meta"><span class="tipo">${esc(TIPO_NOME[f.tipo] || f.tipo)}</span><span>${esc(nFO(f.numero) || '')}</span>${f.duracaoPrevista ? `<span>· ${esc(String(f.duracaoPrevista).replace('.', ','))} h</span>` : ''}
          ${staff ? `<span>· ${esc(f.tecnicoNome || '')}</span>` : ''}</div>
        ${f.descricao ? `<div class="li-sub">${esc(f.descricao.length > 120 ? f.descricao.slice(0, 120) + '…' : f.descricao)}</div>` : ''}
        ${(tel || mapa) ? `<div class="ag-acoes">
          ${tel ? `<a class="btn btn-peq btn-sec" href="${esc(tel)}" data-ext>Ligar</a>` : ''}
          ${mapa ? `<a class="btn btn-peq btn-sec" href="${esc(mapa)}" target="_blank" rel="noopener" data-ext>Navegar</a>` : ''}</div>` : ''}
      </div>
    </div></div>`;
}

function render() {
  if (vista === 'equipa') { renderEquipa(); return; }
  const { ini } = intervalo();
  const dias = vista === 'dia' ? 1 : 7;
  const hoje = isoLocal(new Date());
  const porDia = {};
  for (const f of itens) { const k = isoLocal(paraData(f.dataPrevista)); (porDia[k] = porDia[k] || []).push(f); }
  let html = '';
  for (let i = 0; i < dias; i++) {
    const d = addDias(ini, i);
    const k = isoLocal(d);
    const lista = porDia[k] || [];
    const fimDeSemana = d.getDay() === 0 || d.getDay() === 6;
    if (vista === 'semana' && fimDeSemana && !lista.length) continue;
    if (vista === 'semana') html += `<div class="dia-cab ${k === hoje ? 'hoje' : ''}"><span>${esc(fmtDiaSemana(d))}</span><span class="muted">${lista.length || ''}</span></div>`;
    html += lista.length ? lista.map((f) => cartao(f)).join('') : `<div class="vazio" style="padding:${vista === 'dia' ? 28 : 8}px">Sem trabalhos agendados.</div>`;
  }
  $('#lista').innerHTML = html;
}

const abrirCartao = (ev) => {
  if (ev.target.closest('[data-ext]') || ev.target.closest('[data-mover]')) return;
  const it = ev.target.closest('[data-id]');
  if (it) location.href = pagina('folhas', { id: it.dataset.id });
};
$('#lista').addEventListener('click', abrirCartao);
$('#atrasos').addEventListener('click', abrirCartao);
$$('#segVista button').forEach((b) => b.onclick = () => {
  vista = b.dataset.v;
  try { localStorage.setItem('agenda.vista', vista); } catch (e) { /* sem storage */ }
  carregar();
});
$('#mostrarConcl').checked = mostrarConcl;
$('#mostrarConcl').onchange = () => {
  mostrarConcl = $('#mostrarConcl').checked;
  try { localStorage.setItem('agenda.concluidas', mostrarConcl ? '1' : '0'); } catch (e) { /* sem storage */ }
  carregar();
};
$('#ant').onclick = () => { base = addDias(base, vista === 'semana' ? -7 : -1); carregar(); };
$('#seg').onclick = () => { base = addDias(base, vista === 'semana' ? 7 : 1); carregar(); };
$('#hoje').onclick = () => { base = inicioDia(new Date()); carregar(); };
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregar(true));

carregar();

// ---------- Mensagens por ler (ao entrar): folhas com mensagens novas ----------
function desenharCaixaMsg() {
  const l = [...MSG_POR_LER.values()];
  $('#caixaMsg').innerHTML = l.length ? `<div class="cartao caixa-msg" id="caixaMsgCartao">
    <div class="cab-cartao"><h3 style="margin:0">Mensagens por ler (${l.length})</h3><a class="btn btn-peq" href="${pagina('mensagens')}">Ver todas</a></div>
    <ul>${l.slice(0, 5).map((c) => `<li><a href="${pagina('mensagens', { f: c.folhaId || c.id })}"><b>${esc(nFO(c.folhaNumero) || '')} · ${esc(c.clienteNome || '')}</b>
      <br><span class="muted">${c.ultimaEtiqueta ? `<span class="etq${c.ultimaEtiqueta === 'Urgente' ? ' urgente' : ''}">${esc(c.ultimaEtiqueta)}</span>` : ''}${esc(c.ultimaPorNome || '')}: ${esc((c.ultimaTexto || '').slice(0, 90))}</span></a></li>`).join('')}</ul>
    ${l.length > 5 ? `<p class="muted" style="margin:6px 0 0">e mais ${l.length - 5}…</p>` : ''}</div>` : '';
}
document.addEventListener('mensagens', desenharCaixaMsg);
desenharCaixaMsg();
// técnicos: convite para ligar os avisos no telemóvel (até ligarem ou dispensarem)
async function desenharAvisosAgenda() {
  if (sessao.perfil !== 'tecnico') return;
  $('#avisosAgenda').innerHTML = await htmlAvisos(true);
  ligarAvisos(desenharAvisosAgenda);
}
desenharAvisosAgenda();
