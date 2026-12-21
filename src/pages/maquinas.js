// Máquinas com gases fluorados (Reg. (UE) 2024/573) e intervenções para as fichas da AIPOR.
// maquinas/{id}: equipamento no cliente (marca, modelo, n.º de série, fluido, carga) e calendário de verificação de fugas.
// intervencoes/{id}: cada intervenção do técnico (carga, recuperação, fugas…), com cópia dos dados da máquina nesse dia,
// à espera de ser lançada no site da AIPOR (app.aipor.pt não importa ficheiros: o marcador «Preencher AIPOR» preenche o formulário).
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);

// Fluidos tal como na AIPOR: [id, nome, GWP]
const FLUIDOS = [[74,"Isceon MO89",3805],[22,"PFC-116",12200],[21,"PFC-14",7390],[23,"PFC-218",8830],[24,"PFC-3-1-10",8860],[25,"PFC-4-1-12",9160],[26,"PFC-5-1-14",9300],[27,"PFC-c-318",10300],[93,"R-1234ze",7],[5,"R-125",3500],[6,"R-134",1100],[7,"R-134a",1430],[8,"R-143",353],[9,"R-143a",4470],[10,"R-152",53],[11,"R-152a",124],[12,"R-161",12],[13,"R-227ea (FM-200)",3220],[2,"R-23",14800],[14,"R-236cb",1340],[15,"R-236ea",1370],[16,"R-236fa",9810],[17,"R-245ca",693],[18,"R-245fa",1030],[96,"R-290",3],[3,"R-32",675],[19,"R-365mfc",794],[28,"R-401A",681],[29,"R-401B",14],[30,"R-401C",19],[31,"R-402A",2100],[32,"R-402B",1330],[33,"R-403A",1766],[34,"R-403B",3444],[35,"R-404A",3922],[36,"R-405A",4386],[37,"R-407A",2107],[38,"R-407B",2804],[39,"R-407C",1774],[40,"R-407D",1627],[41,"R-407E",1552],[42,"R-407F",1825],[85,"R-407H",1495],[4,"R-41",92],[43,"R-410A",2088],[44,"R-410B",2229],[45,"R-411A",14],[46,"R-411B",4],[47,"R-413A",2053],[48,"R-415A",22],[49,"R-415B",93],[50,"R-416A",844],[51,"R-417A",2346],[52,"R-417B",3026],[53,"R-418A",3],[54,"R-419A",2967],[55,"R-420A",1258],[56,"R-421A",2631],[57,"R-421B",3190],[58,"R-422A",3143],[59,"R-422B",2526],[60,"R-422C",3085],[61,"R-422D",2729],[62,"R-423A",2280],[63,"R-424A",2440],[64,"R-425A",1505],[65,"R-426A",1509],[66,"R-427A",2138],[67,"R-428A",3607],[68,"R-429A",14],[20,"R-43-10mee",1640],[69,"R-430A",95],[70,"R-431A",38],[71,"R-434A",3245],[72,"R-435A",26],[73,"R-437A",1805],[75,"R-438A",2265],[76,"R-442A",1888],[77,"R-444B",296],[78,"R-448A",1387],[79,"R-449A",1397],[80,"R-450A",605],[84,"R-452A",2140],[86,"R-452B",698],[87,"R-453A",1765],[98,"R-454A",238],[90,"R-454B",466],[92,"R-454C",148],[99,"R-455A",148],[89,"R-469A",1357],[91,"R-472B",526],[81,"R-507A",3985],[82,"R-508A",13214],[83,"R-508B",13396],[88,"R-513A",631],[100,"R-515B",299],[97,"R-600A",3],[95,"R-717",0],[94,"R-744",1],[1,"SF6",22800],
  // R-22 (HCFC): não é gás fluorado do Reg. 2024/573 nem existe na AIPOR (é do Reg. 2024/590, substâncias que empobrecem o ozono).
  // GWP 1810: as t CO2eq dão os mesmos escalões de verificação desse regulamento (3 / 30 / 300 kg).
  ['R22', 'R-22 (HCFC)', 1810]];
const FLUIDO = Object.fromEntries(FLUIDOS.map((f) => [String(f[0]), { id: String(f[0]), nome: f[1], gwp: f[2] }]));
const FLUIDOS_COMUNS = ['3', '43', '39', '7', '90', '86', '88', '96', 'R22'];   // R-32, R-410A, R-407C, R-134a, R-454B, R-452B, R-513A, R-290, R-22
const foraAipor = (fluido) => fluido === 'R22';   // fluidos que não se lançam na AIPOR
// aviso a vermelho nas fichas: R-22 regista-se na APA, nunca na AIPOR
const avisoAPA = (id) => `<div class="aviso-phc erro aviso-apa" id="${id}"><b>R-22: NÃO registar na AIPOR.</b> As intervenções em equipamentos com R-22 (HCFC) registam-se na <b>APA</b> (Decreto-Lei n.º 152/2005).</div>`;
const TIPOS_INSTALACAO = [['1', 'Ar condicionado - Monosplit'], ['2', 'Ar condicionado - Multisplit'], ['5', 'Ar condicionado - Bomba de calor'], ['4', 'Ar condicionado - Sistema VRF'],
  ['3', 'Ar condicionado - Chiller'], ['6', 'Ar condicionado - Outro'], ['7', 'Refrigeração - Doméstico'], ['9', 'Refrigeração - Comercial'], ['8', 'Refrigeração - Industrial'], ['10', 'Refrigeração - Outro']];
const TIPOS_INT = [['fluid_charge', 'Carga de fluido'], ['fluid_recovery', 'Recuperação de fluido'], ['search_or_leak_detection', 'Pesquisa ou deteção de fugas'], ['leak_repair', 'Reparação de fugas'],
  ['accompaniment', 'Ação de acompanhamento'], ['verification_test', 'Teste de verificação'], ['instalation', 'Instalação'], ['other', 'Outra']];
const DESTINOS = [['same_equipment', 'Reutilizado no mesmo equipamento'], ['other_equipment', 'Reutilizado noutro equipamento'], ['recycle', 'Reciclagem'], ['valued', 'Valorização'], ['destruction', 'Destruição']];
const nomeTipoInt = (k) => (TIPOS_INT.find((t) => t[0] === k) || [k, k])[1];
const DIAS_AVISO = 60;

// ---------- Código da máquina no cliente e observações para a AIPOR ----------
// O código é o que o cliente dá à máquina (ex.: ACN-0056, AC_EXT3.2). Guarda-se como está, só sem espaços a mais.
const limparCodigo = (c) => String(c || '').replace(/\s+/g, ' ').trim().slice(0, 40);
// variantes para a procura: «ACN-0056» também se encontra por «acn0056» e por «56»
const pesqCodigo = (c) => c ? [c, c.replace(/[\s_-]/g, ''), c.replace(/(^|\D)0+(\d)/g, '$1$2')] : [];
const FRASE_PESQUISA = 'Pesquisa e deteção de fugas usando dispositivos de deteção de gases, soluções de espuma com sabão e controlo visual e manual de todo o sistema.';
const NOMES_DESTINO = { same_equipment: 'reutilizado no mesmo equipamento', other_equipment: 'reutilizado noutro equipamento', recycle: 'reciclagem', valued: 'valorização', destruction: 'destruição' };
// Observações montadas a partir do que o técnico marcou; começam sempre pelo código da máquina no cliente (se existir).
function textoObservacoes(codigo, o) {
  const t = o.tipos || [], partes = [];
  const kg = (n) => fmtQtd(n) + ' kg';
  const resultado = () => o.fuga === true ? `Com Fuga${o.fugaLocal ? ': ' + o.fugaLocal.replace(/\.$/, '') : ''}.` : o.fuga === false ? 'Sem Fuga.' : '';
  if (t.includes('instalation')) partes.push('Instalação de máquina nova.');
  if (t.includes('search_or_leak_detection')) partes.push(FRASE_PESQUISA, resultado());
  if (t.includes('leak_repair')) partes.push(`Reparação de fuga${o.fugaLocal ? ': ' + o.fugaLocal.replace(/\.$/, '') : ''}.`);
  if (t.includes('accompaniment')) partes.push('Ação de acompanhamento após reparação de fuga.', t.includes('search_or_leak_detection') ? '' : resultado());
  if (t.includes('verification_test')) partes.push('Teste de verificação do sistema de deteção de fugas.');
  if (t.includes('fluid_charge') && o.carga) {
    const total = (o.carga.virgem || 0) + (o.carga.reciclado || 0) + (o.carga.valorizado || 0);
    if (total > 0) partes.push(`Carga de ${kg(total)} de ${(FLUIDO[o.carga.fluido] || {}).nome || 'fluido'}.`);
  }
  if (t.includes('fluid_recovery') && o.recuperadoKg > 0) partes.push(`Recuperação de ${kg(o.recuperadoKg)} de fluido${(o.destinos || []).length ? ' (' + o.destinos.map((d) => NOMES_DESTINO[d] || d).join(', ') + ')' : ''}.`);
  if (t.includes('other') && o.outro) partes.push(o.outro.replace(/([^.!?])$/, '$1.'));
  return [codigo, ...partes].filter(Boolean).join(' ');
}
// garante que as observações começam pelo código da máquina (o técnico pode ter apagado ou escrito à mão)
function comCodigo(codigo, texto) {
  const c = limparCodigo(codigo), t = String(texto || '').trim();
  if (!c) return t;
  const n = (x) => normalizar(x).replace(/[^a-z0-9.]/g, '').replace(/(^|\D)0+(\d)/g, '$1$2');
  return n(t.slice(0, c.length + 4)).startsWith(n(c)) ? t : (c + ' ' + t).trim();
}

// ---------- Regras de verificação de fugas ----------
// t CO2eq = carga (kg) × GWP / 1000. Isenta: < 5 t (hermeticamente fechada: < 10 t).
// 5–50 t: 12 meses · 50–500 t: 6 meses · ≥ 500 t: 3 meses; com sistema de deteção de fugas, o dobro.
const tco2 = (m) => { const f = FLUIDO[m.fluido]; return f ? Math.round((Number(m.cargaKg) || 0) * f.gwp) / 1000 : 0; };
function periodicidadeFugas(t, hermetico, detecao) {
  if (t < (hermetico ? 10 : 5)) return 0;
  const base = t < 50 ? 12 : t < 500 ? 6 : 3;
  return detecao ? base * 2 : base;
}
function proximaVerificacao(m) {
  if (!m.ativo || !m.periodicidadeMeses) return null;
  const ult = paraData(m.ultimaVerificacao);
  let p = ult ? addMeses(ult, m.periodicidadeMeses) : inicioDia(new Date());
  const ac = paraData(m.acompanhamentoAte);
  if (ac && ac < p) p = ac;
  return p;
}
const fmtKg = (n) => fmtQtd(n) + ' kg';
const fmtT = (t) => (Number(t) || 0).toLocaleString('pt-PT', { maximumFractionDigits: 2 }) + ' t CO₂eq';
function badgePeriodo(m) {
  if (!m.ativo) return '<span class="maq-periodo isenta">Desinstalada</span>';
  if (!m.periodicidadeMeses) return '<span class="maq-periodo isenta">Sem verificação obrigatória</span>';
  const p = paraData(m.proximaVerificacao);
  const atr = p && p < inicioDia(new Date());
  return `<span class="maq-periodo ${atr ? 'atrasada' : ''}">${atr ? 'Verificação em atraso' : 'Verificar até ' + esc(fmtData(p))}</span>`;
}

// ---------- Contexto (aberta a partir de uma folha de obra ou de um cliente) ----------
const P0 = new URLSearchParams(location.search);
const ctx = { cliente: P0.get('cliente') || '', folha: P0.get('folha') || '' };
let ctxCliente = null;   // { id, nome, morada, codigoPostal, localidade, folhaNumero, maquinasFolha }
let selecao = null;      // Set de ids quando está a escolher várias máquinas (maquinas.varias.js)
async function carregarContexto() {
  if (!ctx.cliente && !ctx.folha) return;
  try {
    if (ctx.folha) {
      const s = await getDoc(doc(db, 'folhas', ctx.folha));
      if (s.exists()) {
        const f = s.data();
        ctx.cliente = f.clienteId;
        ctxCliente = { id: f.clienteId, nome: f.clienteNome, morada: f.morada || '', codigoPostal: f.codigoPostal || '', localidade: f.localidade || '', folhaNumero: f.numero, dataFolha: f.dataPrevista, maquinasFolha: f.maquinas || [], folhaEstado: f.estado };
      }
    } else if (staff) {
      const s = await getDoc(doc(db, 'clientes', ctx.cliente));
      if (s.exists()) { const c = s.data(); ctxCliente = { id: s.id, nome: c.nome, morada: c.morada || '', codigoPostal: c.codigoPostal || '', localidade: c.localidade || '' }; }
    }
  } catch (e) { toast(erroFirebase(e), 'erro'); }
}

// ---------- Lista ----------
let lista = [];
let cursor = null;
const MODOS = ctx.cliente ? [] : staff
  ? [['verificar', `A verificar (próximos ${DIAS_AVISO} dias)`], ['aipor', 'Intervenções por lançar na AIPOR'], ['procurar', 'Procurar máquina'], ['confirmar', 'Máquinas com dados a confirmar']]
  : [['procurar', 'Procurar máquina'], ['minhas', 'As minhas intervenções'], ['aipor', 'Intervenções por lançar na AIPOR']];
$('#fModo').innerHTML = MODOS.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('');
const modo = () => (ctx.cliente ? 'cliente' : $('#fModo').value);
$('#fModo').onchange = () => { mostrarBarra(); carregarLista(); };
$('#btnProcurar').onclick = () => { if (modo() !== 'procurar') $('#fModo').value = 'procurar'; mostrarBarra(); comBotao($('#btnProcurar'), () => carregarLista()); };
$('#fTexto').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('#btnProcurar').click(); } };
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarLista(true));
$('#btnNova').onclick = () => irPara({ nova: 1 });
if (sessao.perfil === 'master' && !ctx.cliente) {
  $('#btnNova').insertAdjacentHTML('beforebegin', '<button class="btn" id="btnImportar">Importar da AIPOR</button>');
  $('#btnImportar').onclick = () => irPara({ importar: 1 });
}
function mostrarBarra() {
  $('#barra').classList.toggle('oculto', !!ctx.cliente);
  $('#barraCli').classList.toggle('oculto', !ctx.cliente);
  $('#procWrap').classList.toggle('oculto', modo() !== 'procurar');
  $('#btnNova').classList.toggle('oculto', !(staff || ctx.cliente));
}

const htmlMaquina = (m) => `
  <a class="lista-item${selecao && m.ativo ? ' li-sel' + (selecao.has(m.id) ? ' marcada' : '') : ''}" href="${pagina('maquinas', { ...ctxParams(), m: m.id })}" data-m="${esc(m.id)}">
    <div class="li-topo">${selecao && m.ativo ? `<input type="checkbox" class="chk-sel" tabindex="-1" ${selecao.has(m.id) ? 'checked' : ''} aria-label="Escolher">` : ''}<span class="li-titulo">${m.codigoCliente ? `<b>${esc(m.codigoCliente)}</b> · ` : ''}${esc([m.marca, m.modelo].filter(Boolean).join(' '))}${m.local ? ' · ' + esc(m.local) : ''}</span>${badgePeriodo(m)}</div>
    <div class="li-sub">${esc(m.clienteNome)}${m.serie ? ' · S/N ' + esc(m.serie) : ''}</div>
    <div class="li-meta">${esc((FLUIDO[m.fluido] || {}).nome || '')} · ${esc(fmtKg(m.cargaKg))} · ${esc(fmtT(m.tco2))}${!m.ativo && m.inativaMotivo ? ' · ' + esc(m.inativaMotivo) : ''}</div>
    ${staff && m.aConfirmar && (m.avisos || []).length ? `<ul class="li-avisos">${m.avisos.slice(0, 3).map((a) => `<li>${esc(a)}</li>`).join('')}${m.avisos.length > 3 ? `<li>… e mais ${m.avisos.length - 3}</li>` : ''}</ul>` : ''}
  </a>`;
const htmlIntervencao = (i) => `
  <a class="lista-item" href="${pagina('maquinas', { ...ctxParams(), i: i.id })}" data-i="${esc(i.id)}">
    <div class="li-topo"><span class="li-titulo">${esc(fmtData(i.data))} · ${esc(i.clienteNome)}</span>${foraAipor(i.maquina?.fluido) ? '<span class="etq urgente">APA</span>' : badgeEstado(i.aiporEstado)}</div>
    <div class="li-sub">${i.maquina?.codigoCliente ? esc(i.maquina.codigoCliente) + ' · ' : ''}${esc([i.maquina?.marca, i.maquina?.modelo].filter(Boolean).join(' '))}${i.maquina?.serie ? ' · S/N ' + esc(i.maquina.serie) : ''}</div>
    <div class="li-meta">${foraAipor(i.maquina?.fluido) ? '<span class="etq urgente">R-22 · APA</span>' : ''}${esc((i.tipos || []).map(nomeTipoInt).join(', '))} · ${esc(i.tecnicoNome || '')}</div>
  </a>`;

async function pesquisarMaquinas(texto) {
  const t = String(texto || '').trim();
  const palavras = normalizar(t).split(/[^a-z0-9]+/).filter((p) => p.length >= 2).map((p) => p.slice(0, 15));
  if (!palavras.length) return [];
  const chave = palavras.reduce((a, b) => (b.length > a.length ? b : a));
  const snap = await getDocs(query(collection(db, 'maquinas'), where('pesquisa', 'array-contains', chave), limit(30)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((m) => palavras.every((p) => (m.pesquisa || []).includes(p)));
}

async function carregarLista(mais = false) {
  if (!mais) { lista = []; cursor = null; $('#lista').innerHTML = '<div class="vazio">A carregar…</div>'; }
  const md = modo();
  let docs = [], paginado = true, intervs = false;
  try {
    if (md === 'cliente') {
      paginado = false;
      const s = await getDocs(query(collection(db, 'maquinas'), where('clienteId', '==', ctx.cliente), limit(100)));
      docs = s.docs;
    } else if (md === 'procurar') {
      paginado = false;
      if (!$('#fTexto').value.trim()) { $('#lista').innerHTML = '<div class="vazio">Escreva o cliente, a marca, o modelo ou o n.º de série e carregue em Procurar.</div>'; $('#maisWrap').classList.add('oculto'); return; }
      lista = await pesquisarMaquinas($('#fTexto').value);
    } else {
      const c = [];
      if (md === 'verificar') c.push(where('proximaVerificacao', '<=', Timestamp.fromDate(addDias(inicioDia(new Date()), DIAS_AVISO))), orderBy('proximaVerificacao'));
      else if (md === 'confirmar') c.push(where('aConfirmar', '==', true));
      else { intervs = true; c.push(...(md === 'aipor' ? [where('aiporEstado', '==', 'Por lançar'), orderBy('data')] : [where('tecnicoUid', '==', sessao.uid), orderBy('data', 'desc')])); }
      if (cursor) c.push(startAfter(cursor));
      c.push(limit(PAGINA_TAM));
      const s = await getDocs(query(collection(db, intervs ? 'intervencoes' : 'maquinas'), ...c));
      docs = s.docs;
      cursor = docs[docs.length - 1] || cursor;
    }
    if (docs.length) lista = lista.concat(docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => md !== 'aipor' || !foraAipor((x.maquina || {}).fluido)));
    if (md === 'cliente') lista.sort((a, b) => (b.ativo - a.ativo) || String(a.local).localeCompare(String(b.local)));
    $('#maisWrap').classList.toggle('oculto', !paginado || docs.length < PAGINA_TAM);
    const vazio = { cliente: 'Este cliente ainda não tem máquinas registadas.', procurar: 'Nenhuma máquina encontrada.', verificar: 'Nenhuma máquina para verificar nos próximos ' + DIAS_AVISO + ' dias.', aipor: 'Nenhuma intervenção por lançar na AIPOR.', confirmar: 'Nenhuma máquina com dados a confirmar.', minhas: 'Ainda não registou intervenções.' }[md];
    if (md === 'cliente') { desenharCliente(); return; }
    $('#lista').innerHTML = (md === 'aipor' && staff && lista.length ? `<div class="cartao" id="cartaoLote" style="margin-bottom:10px">
        <p style="margin:0 0 8px">Já lançou estas intervenções na AIPOR? Marque-as todas de uma vez.</p>
        <label class="campo" style="margin:0 0 8px"><span>Intervenções até ao dia (inclusive)</span><input type="date" id="loteAte" value="${isoLocal(new Date())}" max="${isoLocal(new Date())}"></label>
        <button class="btn btn-primario" type="button" id="btnLoteLancadas">Marcar todas como lançadas</button></div>` : '')
      + (lista.length ? lista.map(intervs ? htmlIntervencao : htmlMaquina).join('') : `<div class="vazio">${esc(vazio)}</div>`);
    if ($('#btnLoteLancadas')) $('#btnLoteLancadas').onclick = () => marcarTodasLancadas();
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}
// escritório: marcar como lançadas na AIPOR todas as intervenções por lançar até um dia (o R-22 fica de fora: vai para a APA)
async function marcarTodasLancadas() {
  const ate = $('#loteAte').value ? deIsoLocal($('#loteAte').value, '23:59') : new Date();
  const btn = $('#btnLoteLancadas');
  let docs;
  try {
    const s = await getDocs(query(collection(db, 'intervencoes'), where('aiporEstado', '==', 'Por lançar'), orderBy('data'), limit(500)));
    docs = s.docs.filter((d) => { const x = d.data(); return !foraAipor((x.maquina || {}).fluido) && paraData(x.data) <= ate; });
  } catch (e) { toast(erroFirebase(e), 'erro'); return; }
  if (!docs.length) { toast('Não há intervenções por lançar até esse dia.', 'info'); return; }
  if (!(await confirmar(`Marcar ${docs.length} intervenç${docs.length === 1 ? 'ão' : 'ões'} até ${fmtData(ate)} como já lançada${docs.length === 1 ? '' : 's'} na AIPOR?`, { ok: 'Marcar todas' }))) return;
  comBotao(btn, async () => {
    try {
      for (let i = 0; i < docs.length; i += 400) {
        const b = writeBatch(db);
        for (const d of docs.slice(i, i + 400)) b.update(d.ref, { aiporEstado: 'Lançada', aiporEm: serverTimestamp(), aiporPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        await b.commit();
      }
      toast(`${docs.length} intervenç${docs.length === 1 ? 'ão marcada' : 'ões marcadas'} como lançada${docs.length === 1 ? '' : 's'} na AIPOR.`, 'ok');
      carregarLista();
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}
// máquinas do cliente: já estão todas carregadas, por isso filtra-se no telemóvel (sem leituras)
function desenharCliente() {
  iniciarSelecaoFolha();
  const ps = normalizar($('#fCli').value).split(/[^a-z0-9]+/).filter(Boolean);
  const l = ps.length ? lista.filter((m) => { const t = normalizar([m.codigoCliente, ...pesqCodigo(m.codigoCliente), m.marca, m.modelo, m.serie, m.local, m.morada, m.proprietario, (FLUIDO[m.fluido] || {}).nome].join(' ')); return ps.every((p) => t.includes(p)); }) : lista;
  $('#lista').innerHTML = l.length ? l.map(htmlMaquina).join('')
    : `<div class="vazio">${lista.length ? 'Nenhuma máquina corresponde à procura.' : 'Este cliente ainda não tem máquinas registadas.'}</div>`;
  desenharSelecao(l);
}
$('#fCli').addEventListener('input', () => { if (modo() === 'cliente') desenharCliente(); });
$('#lista').addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-m], a[data-i]');
  if (!a || ev.metaKey || ev.ctrlKey) return;
  ev.preventDefault();
  if (selecao && a.dataset.m && a.classList.contains('li-sel')) { alternarSelecao(a.dataset.m); return; }
  irPara(a.dataset.m ? { m: a.dataset.m } : { i: a.dataset.i });
});

// ---------- Navegação ----------
function ctxParams() { return ctx.folha ? { folha: ctx.folha } : ctx.cliente ? { cliente: ctx.cliente } : {}; }
function irPara(params) { history.pushState({}, '', pagina('maquinas', params ? { ...ctxParams(), ...params } : ctxParams())); rota(); }
window.addEventListener('popstate', rota);
function rota() {
  const p = new URLSearchParams(location.search);
  fecharModal();
  pararContagem();
  if (p.get('importar') && sessao.perfil === 'master') { vistaImportar(); return; }
  if (p.get('nova')) { formMaquina(null); return; }
  if (p.get('m') && p.get('editar')) { abrirMaquina(p.get('m'), 'editar'); return; }
  if (p.get('m') && p.get('intervencao')) { abrirMaquina(p.get('m'), 'intervencao'); return; }
  if (p.get('varias')) { formIntervencaoVarias(p.get('varias').split(',')); return; }
  if (p.get('m')) { abrirMaquina(p.get('m')); return; }
  if (p.get('i')) { abrirIntervencao(p.get('i')); return; }
  $('#vDetalhe').classList.add('oculto');
  $('#vLista').classList.remove('oculto');
  if (!lista.length) carregarLista();
}
function mostrar(html, voltarTxt, voltarPara) {
  $('#vLista').classList.add('oculto');
  const v = $('#vDetalhe');
  v.classList.remove('oculto');
  v.innerHTML = `<a href="#" class="voltar" id="voltar">‹ ${esc(voltarTxt)}</a>` + html;
  $('#voltar').onclick = (ev) => { ev.preventDefault(); irPara(voltarPara); };
  window.scrollTo(0, 0);
  return v;
}
const textoVoltarLista = () => (ctx.cliente ? 'Máquinas do cliente' : 'Máquinas');

function desenharContexto() {
  if (!ctx.cliente) return;
  $('#tituloLista').textContent = 'Máquinas do cliente';
  $('#subLista').innerHTML = ctxCliente ? `<b>${esc(ctxCliente.nome)}</b>${ctxCliente.localidade ? ' · ' + esc(ctxCliente.localidade) : ''}` : '';
  $('#contexto').innerHTML = ctx.folha
    ? `<p style="margin:0 0 10px"><a href="${pagina('folhas', { id: ctx.folha })}" id="voltarFolha">‹ Voltar à ${esc(ctxCliente ? nFO(ctxCliente.folhaNumero) : 'folha de obra')}</a></p>` : '';
}

// ---------- Máquina: detalhe ----------
async function abrirMaquina(id, acao = '') {
  mostrar('<div class="vazio">A carregar…</div>', textoVoltarLista(), null);
  let m;
  try {
    const s = await getDoc(doc(db, 'maquinas', id));
    if (!s.exists()) { mostrar('<div class="vazio">Máquina não encontrada.</div>', textoVoltarLista(), null); return; }
    m = { id: s.id, ...s.data() };
  } catch (e) { mostrar(`<div class="vazio">${esc(erroFirebase(e))}</div>`, textoVoltarLista(), null); return; }
  if (acao === 'editar') { formMaquina(m); return; }
  if (acao === 'intervencao') { formIntervencao(m); return; }
  const f = FLUIDO[m.fluido] || {};
  mostrar(`
    <div class="cartao">
      <div class="det-cab"><div><h1 id="detTitulo">${esc([m.marca, m.modelo].filter(Boolean).join(' '))}</h1><span class="tipo">${esc((TIPOS_INSTALACAO.find((t) => t[0] === m.tipoInstalacao) || ['', ''])[1])}</span></div>${badgePeriodo(m)}</div>
      <dl class="dl">
        <div><dt>Cliente</dt><dd>${esc(m.clienteNome)}${m.proprietario && m.proprietario !== m.clienteNome ? `\n<span class="muted">Proprietário: ${esc(m.proprietario)}</span>` : ''}</dd></div>
        <div><dt>Localização</dt><dd>${esc(m.local || '—')}\n<span class="muted">${esc([m.morada, [m.codigoPostal, m.localidade].filter(Boolean).join(' ')].filter(Boolean).join(', '))}</span></dd></div>
        ${m.codigoCliente ? `<div><dt>Código no cliente</dt><dd id="detCodigo"><b>${esc(m.codigoCliente)}</b></dd></div>` : ''}
        <div><dt>N.º de série</dt><dd id="detSerie">${esc(m.serie || '—')}${m.ano && m.ano !== '0000' ? ` · ${esc(m.ano)}` : ''}</dd></div>
        <div><dt>Potência</dt><dd>${esc([m.potE ? 'elétrica ' + fmtQtd(m.potE) + ' kW' : '', m.potC ? 'calor ' + fmtQtd(m.potC) + ' kW' : '', m.potF ? 'frio ' + fmtQtd(m.potF) + ' kW' : ''].filter(Boolean).join(' · ') || '—')}</dd></div>
        <div><dt>Fluido</dt><dd id="detFluido">${esc(f.nome || '—')} · ${esc(fmtKg(m.cargaKg))} · <b>${esc(fmtT(m.tco2))}</b>${m.hermetico ? '\n<span class="muted">Hermeticamente fechado</span>' : ''}</dd></div>
        <div><dt>Verificação de fugas</dt><dd id="detPeriodo">${m.periodicidadeMeses ? `De ${m.periodicidadeMeses} em ${m.periodicidadeMeses} meses${m.detecaoFugas ? ' (com sistema de deteção)' : ''}` : 'Não obrigatória (abaixo do limite)'}${m.ultimaVerificacao ? `\n<span class="muted">Última: ${esc(fmtData(m.ultimaVerificacao))}</span>` : ''}${m.acompanhamentoAte ? `\n<span class="muted">Acompanhamento da reparação até ${esc(fmtData(m.acompanhamentoAte))}</span>` : ''}</dd></div>
      </dl>
    </div>
    ${foraAipor(m.fluido) ? avisoAPA('apaMaq') : ''}
    ${!m.ativo ? `<div class="cartao"><p style="margin:0" id="detInativa"><b>Máquina desinstalada.</b> ${esc(m.inativaMotivo || '')}</p></div>` : ''}
    ${staff && (m.avisos || []).length ? `<div class="cartao" id="avisosMaq"><h3 style="margin-top:0">Dados a confirmar</h3><ul style="margin:0 0 8px;padding-left:20px">${m.avisos.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
      <p class="muted" style="margin:0 0 8px">Se os dados estão certos, carregue em «Dados conferidos». Se não, corrija em «Editar» e guarde. Nos dois casos a máquina sai da lista «Dados a confirmar».</p>
      <button class="btn btn-primario" id="btnConferido">Dados conferidos</button></div>` : ''}
    <div class="cartao acoes" style="justify-content:flex-start">
      ${m.ativo ? '<button class="btn btn-primario" id="btnIntervencao">Registar intervenção</button>' : ''}
      <button class="btn" id="btnEditar">Editar</button>
      ${staff && m.periodicidadeMeses ? `<button class="btn" id="btnRecalc">Recalcular a próxima verificação</button>` : ''}
      ${staff ? `<button class="btn" id="btnAtivo">${m.ativo ? 'Desinstalada (já não existe)' : 'Voltar a ativar'}</button>` : ''}
      ${sessao.perfil === 'master' ? '<button class="btn btn-perigo" id="btnApagar">Apagar máquina</button>' : ''}
    </div>
    <div class="cartao"><h3 style="margin-top:0">Intervenções</h3><div id="historico"><p class="muted">A carregar…</p></div></div>`, textoVoltarLista(), null);
  if ($('#btnIntervencao')) $('#btnIntervencao').onclick = () => irPara({ m: m.id, intervencao: 1 });
  $('#btnEditar').onclick = () => irPara({ m: m.id, editar: 1 });
  if ($('#btnConferido')) $('#btnConferido').onclick = () => comBotao($('#btnConferido'), async () => {
    try {
      await updateDoc(doc(db, 'maquinas', m.id), { avisos: [], aConfirmar: false, conferidoEm: serverTimestamp(), conferidoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      toast('Dados conferidos.', 'ok');
      lista = [];
      abrirMaquina(m.id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  if ($('#btnRecalc')) $('#btnRecalc').onclick = () => comBotao($('#btnRecalc'), async () => {
    try {
      const alt = await recalcularCalendario(m.id);
      toast('Próxima verificação: ' + (alt && alt.proximaVerificacao ? fmtData(alt.proximaVerificacao) : '—') + ' (sem contar as intervenções anuladas).', 'ok', 5000);
      abrirMaquina(m.id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  // Master: apagar (só sem intervenções — as intervenções são o histórico dos gases fluorados)
  if ($('#btnApagar')) $('#btnApagar').onclick = () => comBotao($('#btnApagar'), async () => {
    try {
      const i = await getDocs(query(collection(db, 'intervencoes'), where('maquinaId', '==', m.id), limit(100)));
      const nome = `${[m.codigoCliente, m.marca, m.modelo].filter(Boolean).join(' ')}${m.local ? ' (' + m.local + ')' : ''} de ${m.clienteNome}`;
      const lanc = i.docs.filter((d) => d.data().aiporEstado === 'Lançada').length;
      const txt = i.empty ? `Apagar a máquina ${nome}? Não se pode desfazer.`
        : `Apagar a máquina ${nome} e as ${i.size} intervenções registadas nela? Não se pode desfazer.${lanc ? ` ${lanc} já ${lanc === 1 ? 'foi lançada' : 'foram lançadas'} na AIPOR: apague-${lanc === 1 ? 'a' : 'as'} também lá.` : ''} Se a máquina existe e só tem dados errados, use antes «Editar».`;
      if (!(await confirmar(txt, { ok: i.empty ? 'Apagar' : 'Apagar tudo', perigo: true }))) return;
      const b = writeBatch(db);
      i.docs.forEach((d) => b.delete(d.ref));
      b.delete(doc(db, 'maquinas', m.id));
      await b.commit();
      toast('Máquina apagada.', 'ok');
      lista = [];
      irPara(ctxParams());
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  if ($('#btnAtivo')) $('#btnAtivo').onclick = () => comBotao($('#btnAtivo'), async () => {
    if (m.ativo && !(await confirmar('Marcar esta máquina como desinstalada? Deixa de aparecer nas verificações e nos dados a confirmar.', { ok: 'Desinstalada', perigo: true }))) return;
    const novo = { ...m, ativo: !m.ativo };
    const extra = novo.ativo ? { inativaMotivo: '' }
      : { inativaMotivo: `Marcada como desinstalada por ${sessao.nome || sessao.email} em ${fmtData(new Date())}`, avisos: [], aConfirmar: false };
    try {
      await updateDoc(doc(db, 'maquinas', m.id), { ativo: novo.ativo, ...extra, proximaVerificacao: tsOuNull(proximaVerificacao(novo)), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      lista = [];
      abrirMaquina(m.id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  try {
    const s = await getDocs(query(collection(db, 'intervencoes'), where('maquinaId', '==', m.id), orderBy('data', 'desc'), limit(20)));
    const h = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    $('#historico').innerHTML = h.length ? h.map(htmlIntervencao).join('') : '<p class="muted" style="margin:0">Sem intervenções registadas.</p>';
    $$('#historico a[data-i]').forEach((a) => a.onclick = (ev) => { if (ev.metaKey || ev.ctrlKey) return; ev.preventDefault(); irPara({ i: a.dataset.i }); });
  } catch (e) { $('#historico').innerHTML = `<p class="muted">${esc(erroFirebase(e))}</p>`; }
}
const tsOuNull = (d) => (d ? Timestamp.fromDate(d) : null);

// ---------- Máquina: nova / editar ----------
function formMaquina(m) {
  const novo = !m;
  let cliente = novo ? ctxCliente : { id: m.clienteId, nome: m.clienteNome };
  const anoAtual = new Date().getFullYear();
  const opFluidos = (sel) => `<option value="">Escolha o fluido</option><optgroup label="Mais usados">${FLUIDOS_COMUNS.map((id) => `<option value="${id}" ${id === sel ? 'selected' : ''}>${esc(FLUIDO[id].nome)}</option>`).join('')}</optgroup>
    <optgroup label="Todos">${FLUIDOS.filter((f) => !FLUIDOS_COMUNS.includes(String(f[0]))).map((f) => `<option value="${f[0]}" ${String(f[0]) === sel ? 'selected' : ''}>${esc(f[1])}</option>`).join('')}</optgroup>`;
  const v = m || {};
  mostrar(`
    <div class="cartao">
      <h1 style="margin-top:0">${novo ? 'Nova máquina' : 'Editar máquina'}</h1>
      <div id="mCli"></div>
      <div class="grelha-2">
        <label class="campo"><span>Proprietário do equipamento</span><input id="mProp" maxlength="120" value="${esc(v.proprietario || '')}" placeholder="Se for diferente do cliente"></label>
        <label class="campo"><span>Localização do equipamento *</span><input id="mLocal" maxlength="80" value="${esc(v.local || '')}" placeholder="ex.: Sala de reuniões, piso 1"></label>
      </div>
      <label class="campo"><span>Código da máquina no cliente</span><input id="mCodigo" maxlength="40" autocomplete="off" value="${esc(v.codigoCliente || '')}" placeholder="ex.: ACN-0056 (como o cliente a identifica)"></label>
      <label class="campo"><span>Morada *</span><input id="mMorada" maxlength="150" value="${esc(v.morada || '')}"></label>
      <div class="grelha-2">
        <label class="campo"><span>Código postal *</span><input id="mCP" maxlength="8" inputmode="numeric" placeholder="0000-000" value="${esc(v.codigoPostal || '')}"></label>
        <label class="campo"><span>Localidade</span><input id="mLoc" maxlength="80" value="${esc(v.localidade || '')}"></label>
      </div>
    </div>
    <div class="cartao">
      <h3 style="margin-top:0">Equipamento</h3>
      <div class="grelha-2">
        <label class="campo"><span>Marca *</span><input id="mMarca" maxlength="80" value="${esc(v.marca || '')}" placeholder="ex.: Daikin"></label>
        <label class="campo"><span>Modelo *</span><input id="mModelo" maxlength="80" value="${esc(v.modelo || '')}"></label>
        <label class="campo"><span>N.º de série *</span><input id="mSerie" maxlength="60" autocomplete="off" value="${esc(v.serie || '')}"></label>
        <label class="campo"><span>Ano de fabrico</span><select id="mAno"><option value="0000">Não disponível</option>${Array.from({ length: anoAtual - 1989 }, (_, k) => String(anoAtual - k)).map((a) => `<option ${a === v.ano ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label class="campo"><span>Tipo de instalação *</span><select id="mTipo"><option value="">Escolha</option>${TIPOS_INSTALACAO.map(([id, t]) => `<option value="${id}" ${id === v.tipoInstalacao ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <label class="campo"><span>Hermeticamente fechado *</span><select id="mHerm"><option value="">Escolha</option><option value="1" ${v.hermetico === true ? 'selected' : ''}>Sim</option><option value="0" ${v.hermetico === false ? 'selected' : ''}>Não</option></select></label>
      </div>
      <div class="grelha-3">
        <label class="campo"><span>Potência elétrica (kW)</span><input id="mPotE" type="number" inputmode="decimal" min="0" step="any" value="${v.potE || ''}"></label>
        <label class="campo"><span>Potência calor (kW)</span><input id="mPotC" type="number" inputmode="decimal" min="0" step="any" value="${v.potC || ''}"></label>
        <label class="campo"><span>Potência frio (kW)</span><input id="mPotF" type="number" inputmode="decimal" min="0" step="any" value="${v.potF || ''}"></label>
      </div>
    </div>
    <div class="cartao">
      <h3 style="margin-top:0">Fluido</h3>
      <div class="grelha-2">
        <label class="campo"><span>Fluido *</span><select id="mFluido">${opFluidos(v.fluido || '')}</select></label>
        <label class="campo"><span>Carga (kg) *</span><input id="mCarga" type="number" inputmode="decimal" min="0" step="any" value="${v.cargaKg || ''}"></label>
      </div>
      <label class="interruptor" style="display:flex;gap:8px;margin:4px 0 8px"><input type="checkbox" id="mDetecao" ${v.detecaoFugas ? 'checked' : ''}> Tem sistema de deteção de fugas</label>
      <label class="campo"><span>Última verificação de fugas</span><input type="date" id="mUltima" value="${v.ultimaVerificacao ? isoLocal(paraData(v.ultimaVerificacao)) : ''}"></label>
      <p class="aguarda-phc ok" id="mCalc" style="margin-bottom:0"></p>
    </div>
    <div class="msg-erro" id="mErro"></div>
    <div class="acoes"><button class="btn" id="mCancelar">Cancelar</button><button class="btn btn-primario" id="mGuardar">${novo ? 'Guardar máquina' : 'Guardar alterações'}</button></div>`,
  novo ? textoVoltarLista() : 'Máquina', novo ? null : { m: m.id });
  $('#mCancelar').onclick = () => irPara(novo ? null : { m: m.id });

  const preencherMorada = (c) => {
    if (!c) return;
    if (!$('#mMorada').value) $('#mMorada').value = c.morada || '';
    if (!$('#mCP').value) $('#mCP').value = c.codigoPostal || '';
    if (!$('#mLoc').value) $('#mLoc').value = c.localidade || '';
  };
  const desenharCliente = () => {
    if (cliente) {
      $('#mCli').innerHTML = `<div class="cliente-escolhido"><div><span class="muted">Cliente</span><br><b>${esc(cliente.nome)}</b></div>${staff && (!novo || !ctx.cliente) ? '<button class="btn" type="button" id="mTrocar">Trocar</button>' : ''}</div>`;
      if ($('#mTrocar')) $('#mTrocar').onclick = () => { cliente = null; desenharCliente(); };
      return;
    }
    $('#mCli').innerHTML = `<label class="campo"><span>Cliente *</span><div class="linha-proc"><input id="mCProc" placeholder="Nome ou NIF do cliente" autocomplete="off"><button class="btn" type="button" id="mCBtn">Procurar</button></div></label><div id="mCRes"></div>`;
    const procurar = () => comBotao($('#mCBtn'), async () => {
      const l = await pesquisarClientes($('#mCProc').value, { soAtivos: true }).catch((e) => { toast(erroFirebase(e), 'erro'); return []; });
      $('#mCRes').innerHTML = l.map((c, k) => `<button type="button" class="artigo-op" data-c="${k}"><b>${esc(c.nome)}</b>${etiquetaEstab(c)} <span class="muted">${esc(c.nif || '')} · ${esc(c.localidade || '')}</span></button>`).join('') || '<p class="muted">Nenhum cliente encontrado.</p>';
      $$('[data-c]').forEach((b) => b.onclick = () => { const c = l[+b.dataset.c]; cliente = { id: c.id, nome: c.nome, morada: c.morada, codigoPostal: c.codigoPostal, localidade: c.localidade }; preencherMorada(cliente); desenharCliente(); });
    });
    $('#mCBtn').onclick = procurar;
    $('#mCProc').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); procurar(); } };
  };
  desenharCliente();
  if (novo) preencherMorada(cliente);

  const ler = () => {
    const num = (id) => r3(String($(id).value).replace(',', '.'));
    const d = {
      codigoCliente: limparCodigo($('#mCodigo').value),
      proprietario: $('#mProp').value.trim(), local: $('#mLocal').value.trim(), morada: $('#mMorada').value.trim(),
      codigoPostal: $('#mCP').value.trim(), localidade: $('#mLoc').value.trim(),
      marca: $('#mMarca').value.trim(), modelo: $('#mModelo').value.trim(), serie: limparSerie($('#mSerie').value), ano: $('#mAno').value,
      tipoInstalacao: $('#mTipo').value, hermetico: $('#mHerm').value === '1', hermeticoEscolhido: $('#mHerm').value !== '',
      potE: num('#mPotE'), potC: num('#mPotC'), potF: num('#mPotF'),
      fluido: $('#mFluido').value, cargaKg: num('#mCarga'), detecaoFugas: $('#mDetecao').checked,
      ultimaVerificacao: $('#mUltima').value ? deIsoLocal($('#mUltima').value) : null,
    };
    d.tco2 = tco2(d);
    d.periodicidadeMeses = periodicidadeFugas(d.tco2, d.hermetico, d.detecaoFugas);
    return d;
  };
  const calc = () => {
    const d = ler();
    $('#mCalc').textContent = d.fluido && d.cargaKg ? `${fmtT(d.tco2)} · ${d.periodicidadeMeses ? `verificação de fugas de ${d.periodicidadeMeses} em ${d.periodicidadeMeses} meses` : 'sem verificação de fugas obrigatória'}` : 'Indique o fluido e a carga para calcular as t CO₂eq e a verificação de fugas.';
  };
  ['#mFluido', '#mCarga', '#mHerm', '#mDetecao'].forEach((s) => { $(s).addEventListener('input', calc); $(s).addEventListener('change', calc); });
  calc();

  $('#mGuardar').onclick = () => {
    const erro = (t) => { $('#mErro').textContent = t; };
    const d = ler();
    if (!cliente) return erro('Escolha o cliente.');
    if (!d.local) return erro('Indique onde está o equipamento (ex.: sala, piso, cobertura).');
    if (!d.morada) return erro('Indique a morada.');
    if (!/^\d{4}-\d{3}$/.test(d.codigoPostal)) return erro('Código postal no formato 0000-000.');
    if (!d.marca || !d.modelo) return erro('Indique a marca e o modelo.');
    if (d.serie.length < 3) return erro('Indique o n.º de série.');
    if (!d.tipoInstalacao) return erro('Escolha o tipo de instalação.');
    if (!d.hermeticoEscolhido) return erro('Indique se é hermeticamente fechado.');
    if (!d.fluido) return erro('Escolha o fluido.');
    if (!(d.cargaKg > 0)) return erro('Indique a carga de fluido em kg.');
    if (d.ultimaVerificacao && d.ultimaVerificacao > new Date()) return erro('A última verificação não pode ser no futuro.');
    delete d.hermeticoEscolhido;
    comBotao($('#mGuardar'), async () => {
      const dados = {
        ...d, clienteId: cliente.id, clienteNome: cliente.nome,
        ultimaVerificacao: tsOuNull(d.ultimaVerificacao),
        acompanhamentoAte: novo ? null : (m.acompanhamentoAte || null),
        ativo: novo ? true : m.ativo,
        pesquisa: tokensPesquisa(cliente.nome, d.proprietario, d.marca, d.modelo, d.serie, d.local, d.localidade, ...pesqCodigo(d.codigoCliente)).slice(0, 400),
        avisos: [], aConfirmar: false,
        atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
      };
      dados.proximaVerificacao = tsOuNull(proximaVerificacao(dados));
      try {
        if (novo) {
          const ref = doc(collection(db, 'maquinas'));
          await setDoc(ref, { ...dados, criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email });
          toast('Máquina registada.', 'ok');
          lista = [];
          history.replaceState({}, '', pagina('maquinas', { ...ctxParams(), m: ref.id }));
          abrirMaquina(ref.id);
        } else {
          await updateDoc(doc(db, 'maquinas', m.id), dados);
          toast('Máquina atualizada.', 'ok');
          lista = [];
          irPara({ m: m.id });
        }
      } catch (e) { erro(erroFirebase(e)); }
    });
  };
}

// cópia dos dados da máquina no dia da intervenção (para a ficha da AIPOR)
function snapMaquina(m) {
  const snap = {};
  for (const k of ['codigoCliente', 'proprietario', 'local', 'morada', 'codigoPostal', 'localidade', 'marca', 'modelo', 'serie', 'ano', 'potE', 'potC', 'potF', 'tipoInstalacao', 'hermetico', 'fluido', 'cargaKg', 'tco2']) snap[k] = m[k] ?? '';
  return snap;
}
// calendário de verificação de fugas da máquina depois de uma intervenção: só os campos que mudam
function mudancaMaquina(m, t, data) {
  const novo = { ...m };
  if (t.includes('search_or_leak_detection') || t.includes('accompaniment')) {
    const u = paraData(m.ultimaVerificacao);
    if (!u || data > u) novo.ultimaVerificacao = data;
  }
  if (t.includes('accompaniment')) novo.acompanhamentoAte = null;
  if (t.includes('leak_repair') && !t.includes('accompaniment')) novo.acompanhamentoAte = addMeses(data, 1);
  const prox = proximaVerificacao(novo);
  const mud = {};
  if (paraData(novo.ultimaVerificacao)?.getTime() !== paraData(m.ultimaVerificacao)?.getTime()) mud.ultimaVerificacao = tsOuNull(paraData(novo.ultimaVerificacao));
  if (paraData(novo.acompanhamentoAte)?.getTime() !== paraData(m.acompanhamentoAte)?.getTime()) mud.acompanhamentoAte = tsOuNull(paraData(novo.acompanhamentoAte));
  if (prox?.getTime() !== paraData(m.proximaVerificacao)?.getTime()) mud.proximaVerificacao = tsOuNull(prox);
  return mud;
}

// ---------- Intervenção: nova ----------
function formIntervencao(m) {
  const hoje = isoLocal(new Date());
  mostrar(`
    <div class="cartao">
      <h1 style="margin-top:0">Intervenção</h1>
      ${foraAipor(m.fluido) ? avisoAPA('apaInt') : ''}
      <p class="muted" style="margin-top:-6px">${esc([m.marca, m.modelo].filter(Boolean).join(' '))} · S/N ${esc(m.serie)} · ${esc(m.local)}<br>${esc(m.clienteNome)} · ${esc((FLUIDO[m.fluido] || {}).nome || '')} ${esc(fmtKg(m.cargaKg))}</p>
      ${ctxCliente && ctxCliente.folhaNumero ? `<p class="muted">Folha de obra: <b>${esc(nFO(ctxCliente.folhaNumero))}</b></p>` : ''}
      <label class="campo"><span>Data da intervenção *</span><input type="date" id="iData" value="${hoje}" max="${hoje}"></label>
      <h3>Tipo de intervenção *</h3>
      <div class="check-grelha">${TIPOS_INT.map(([k, t]) => `<label><input type="checkbox" data-t="${k}"> ${esc(t)}</label>`).join('')}</div>
      <label class="campo oculto" id="iOutroWrap"><span>Descreva a outra intervenção *</span><textarea id="iOutro" maxlength="500" rows="2"></textarea></label>
      <div class="oculto" id="iFugaWrap">
        <h3>Resultado da verificação *</h3>
        <div class="check-grelha"><label><input type="radio" name="iFuga" value="0"> Sem fuga</label><label><input type="radio" name="iFuga" value="1"> Com fuga</label></div>
      </div>
      <label class="campo oculto" id="iFugaLocalWrap"><span>Onde estava a fuga</span><input id="iFugaLocal" maxlength="150" placeholder="ex.: porca da válvula de serviço"></label>
      <p class="aguarda-phc oculto" id="iNotaFuga">Encontrou fuga: marque também «Reparação de fugas» se a reparou.</p>
      <p class="aguarda-phc oculto" id="iNotaRep">Depois de uma reparação de fugas, tem de fazer uma ação de acompanhamento até um mês depois.</p>
    </div>
    <div class="cartao oculto" id="iCargaWrap">
      <h3 style="margin-top:0">Fluido carregado</h3>
      <p class="aguarda-phc erro ${foraAipor(m.fluido) ? '' : 'oculto'}" id="iNotaR22" style="margin:0 0 8px">R-22: desde 2015 é proibido carregar HCFC (virgem ou reciclado) na manutenção. Confirme antes de registar.</p>
      <label class="campo"><span>Fluido</span><select id="iFluidoC">${FLUIDOS.map((f) => `<option value="${f[0]}" ${String(f[0]) === m.fluido ? 'selected' : ''}>${esc(f[1])}</option>`).join('')}</select></label>
      <div class="grelha-3">
        <label class="campo"><span>Virgem (kg)</span><input id="iVirgem" type="number" inputmode="decimal" min="0" step="any"></label>
        <label class="campo"><span>Reciclado/recuperado (kg)</span><input id="iReciclado" type="number" inputmode="decimal" min="0" step="any"></label>
        <label class="campo"><span>Valorizado (kg)</span><input id="iValorizado" type="number" inputmode="decimal" min="0" step="any"></label>
      </div>
    </div>
    <div class="cartao oculto" id="iRecWrap">
      <h3 style="margin-top:0">Fluido recuperado</h3>
      <label class="campo"><span>Quantidade recuperada (kg) *</span><input id="iRecuperado" type="number" inputmode="decimal" min="0" step="any"></label>
      <p class="muted" style="margin:4px 0">Destino *</p>
      <div class="check-grelha">${DESTINOS.map(([k, t]) => `<label><input type="checkbox" data-dest="${k}"> ${esc(t)}</label>`).join('')}</div>
      <label class="campo oculto" id="iDestrWrap"><span>Onde foi destruído *</span><textarea id="iDestr" maxlength="500" rows="2"></textarea></label>
    </div>
    <div class="cartao">
      <label class="campo" style="margin:0"><span>Observações (vão para a AIPOR)</span><textarea id="iComent" maxlength="2000" rows="6"></textarea></label>
      <p class="muted" id="iComentNota" style="margin:6px 0 0">Preenchido automaticamente com o que marcou. Pode acrescentar ou corrigir.</p>
      <button class="btn oculto" type="button" id="iRepor" style="margin-top:6px">Repor texto automático</button>
    </div>
    <div class="msg-erro" id="iErro"></div>
    <div class="acoes"><button class="btn" id="iCancelar">Cancelar</button><button class="btn btn-primario" id="iGuardar">Guardar intervenção</button></div>`, 'Máquina', { m: m.id });
  $('#iCancelar').onclick = () => irPara({ m: m.id });
  const tipos = () => $$('[data-t]').filter((c) => c.checked).map((c) => c.dataset.t);
  const destinos = () => $$('[data-dest]').filter((c) => c.checked).map((c) => c.dataset.dest);
  const numI = (id) => r3(String($(id).value).replace(',', '.'));
  const fugaSel = () => { const r = $$('[name="iFuga"]').find((x) => x.checked); return r ? r.value === '1' : null; };
  const pedeResultado = (t) => t.includes('search_or_leak_detection') || t.includes('accompaniment');
  const lerObs = () => {
    const t = tipos();
    return {
      tipos: t, fuga: pedeResultado(t) ? fugaSel() : null, fugaLocal: $('#iFugaLocal').value.trim(),
      carga: t.includes('fluid_charge') ? { fluido: $('#iFluidoC').value, virgem: numI('#iVirgem'), reciclado: numI('#iReciclado'), valorizado: numI('#iValorizado') } : null,
      recuperadoKg: t.includes('fluid_recovery') ? numI('#iRecuperado') : 0, destinos: destinos(), outro: $('#iOutro').value.trim(),
    };
  };
  let editado = false;
  const gerar = () => { if (!editado) $('#iComent').value = textoObservacoes(m.codigoCliente, lerObs()); };
  $('#iComent').addEventListener('input', () => { editado = true; $('#iRepor').classList.remove('oculto'); $('#iComentNota').textContent = 'Texto alterado à mão: já não é atualizado automaticamente.'; });
  $('#iRepor').onclick = () => { editado = false; gerar(); $('#iRepor').classList.add('oculto'); $('#iComentNota').textContent = 'Preenchido automaticamente com o que marcou. Pode acrescentar ou corrigir.'; };
  const mostrarSeccoes = () => {
    const t = tipos();
    const comFuga = pedeResultado(t) && fugaSel() === true;
    $('#iFugaWrap').classList.toggle('oculto', !pedeResultado(t));
    $('#iFugaLocalWrap').classList.toggle('oculto', !(comFuga || t.includes('leak_repair')));
    $('#iNotaFuga').classList.toggle('oculto', !(comFuga && !t.includes('leak_repair')));
    $('#iOutroWrap').classList.toggle('oculto', !t.includes('other'));
    $('#iCargaWrap').classList.toggle('oculto', !t.includes('fluid_charge'));
    $('#iRecWrap').classList.toggle('oculto', !t.includes('fluid_recovery'));
    $('#iNotaRep').classList.toggle('oculto', !(t.includes('leak_repair') && !t.includes('accompaniment')));
    $('#iDestrWrap').classList.toggle('oculto', !destinos().includes('destruction'));
  };
  $$('[data-t], [data-dest], [name="iFuga"]').forEach((c) => c.onchange = () => { $('#iErro').textContent = ''; mostrarSeccoes(); gerar(); });
  ['#iFugaLocal', '#iOutro', '#iVirgem', '#iReciclado', '#iValorizado', '#iRecuperado'].forEach((sel) => $(sel).addEventListener('input', gerar));
  $('#iFluidoC').addEventListener('change', () => { $('#iNotaR22').classList.toggle('oculto', !foraAipor($('#iFluidoC').value)); gerar(); });
  gerar();

  $('#iGuardar').onclick = () => {
    const erro = (t) => { $('#iErro').textContent = t; };
    const num = (id) => r3(String($(id).value).replace(',', '.'));
    const t = tipos();
    const data = $('#iData').value ? deIsoLocal($('#iData').value, '12:00') : null;
    if (!data || data > addDias(new Date(), 1)) return erro('Indique a data da intervenção (não pode ser no futuro).');
    if (!t.length) return erro('Escolha pelo menos um tipo de intervenção.');
    if (t.includes('other') && $('#iOutro').value.trim().length < 3) return erro('Descreva a outra intervenção.');
    if (pedeResultado(t) && fugaSel() === null) return erro('Indique o resultado da verificação: sem fuga ou com fuga.');
    const carga = t.includes('fluid_charge') ? { fluido: $('#iFluidoC').value, virgem: num('#iVirgem'), reciclado: num('#iReciclado'), valorizado: num('#iValorizado') } : null;
    if (carga && !(carga.virgem + carga.reciclado + carga.valorizado > 0)) return erro('Indique quanto fluido carregou (kg).');
    const recuperadoKg = t.includes('fluid_recovery') ? num('#iRecuperado') : 0;
    if (t.includes('fluid_recovery') && !(recuperadoKg > 0)) return erro('Indique quanto fluido recuperou (kg).');
    if (t.includes('fluid_recovery') && !destinos().length) return erro('Indique o destino do fluido recuperado.');
    if (destinos().includes('destruction') && $('#iDestr').value.trim().length < 3) return erro('Indique onde foi destruído o fluido.');
    comBotao($('#iGuardar'), async () => {
      const iv = {
        maquinaId: m.id, clienteId: m.clienteId, clienteNome: m.clienteNome, maquina: snapMaquina(m),
        data: Timestamp.fromDate(data), tipos: t, outroDescricao: t.includes('other') ? $('#iOutro').value.trim() : '',
        carga, recuperadoKg, destinos: t.includes('fluid_recovery') ? destinos() : [],
        destruicaoDescricao: destinos().includes('destruction') ? $('#iDestr').value.trim() : '',
        comentarios: comCodigo(m.codigoCliente, $('#iComent').value).slice(0, 2000),
        fuga: pedeResultado(t) ? fugaSel() : null, fugaLocal: $('#iFugaLocal').value.trim(),
        folhaId: ctx.folha || '', folhaNumero: (ctxCliente && ctxCliente.folhaNumero) || '',
        tecnicoUid: sessao.uid, tecnicoNome: sessao.nome || sessao.email,
        aiporEstado: 'Por lançar',
        criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
      };
      try {
        const ref = doc(collection(db, 'intervencoes'));
        const b = writeBatch(db);
        b.set(ref, iv);
        const mud = mudancaMaquina(m, t, data);
        if (Object.keys(mud).length) b.update(doc(db, 'maquinas', m.id), { ...mud, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        await b.commit();
        toast('Intervenção registada.', 'ok');
        lista = [];
        history.replaceState({}, '', pagina('maquinas', { ...ctxParams(), i: ref.id }));
        abrirIntervencao(ref.id);
      } catch (e) { erro(erroFirebase(e)); }
    });
  };
}

// Recalcula a última verificação, o acompanhamento e a próxima verificação a partir das intervenções que contam
// (sem as anuladas). Uma data de «última verificação» posta à mão que não venha de uma intervenção anulada mantém-se.
async function recalcularCalendario(maquinaId) {
  const ms = await getDoc(doc(db, 'maquinas', maquinaId));
  if (!ms.exists()) return null;
  const m = { id: ms.id, ...ms.data() };
  const s = await getDocs(query(collection(db, 'intervencoes'), where('maquinaId', '==', maquinaId), orderBy('data', 'desc'), limit(300)));
  const todas = s.docs.map((d) => d.data());
  const dia = (x) => isoLocal(paraData(x));
  const anuladas = new Set(todas.filter((i) => i.aiporEstado === 'Anulada').map((i) => dia(i.data)));
  let ult = null, ac = null;
  for (const i of todas.filter((x) => x.aiporEstado !== 'Anulada').reverse()) {
    const t = i.tipos || [], d = paraData(i.data);
    if (t.includes('search_or_leak_detection') || t.includes('accompaniment')) { if (!ult || d > ult) ult = d; }
    if (t.includes('accompaniment')) ac = null;
    if (t.includes('leak_repair') && !t.includes('accompaniment')) ac = addMeses(d, 1);
  }
  const atual = paraData(m.ultimaVerificacao);
  if (atual && (!ult || atual > ult) && !anuladas.has(dia(atual))) ult = atual;
  const novo = { ...m, ultimaVerificacao: ult, acompanhamentoAte: ac };
  const alt = { ultimaVerificacao: tsOuNull(ult), acompanhamentoAte: tsOuNull(ac), proximaVerificacao: tsOuNull(proximaVerificacao(novo)),
    atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid };
  await updateDoc(doc(db, 'maquinas', maquinaId), alt);
  return alt;
}

// ---------- Intervenção: detalhe e AIPOR ----------
const n3 = (x) => ((Number(x) || 0) ? String(r3(x)) : '');
function dadosAipor(i) {
  const m = i.maquina || {};
  if (foraAipor(m.fluido)) throw new Error('R-22: não se regista na AIPOR (registar na APA, DL 152/2005).');
  const d = {
    intervention_date: isoLocal(paraData(i.data)),
    client_name: i.clienteNome, client_equipment_owner: m.proprietario || i.clienteNome, client_equipment_location: m.local || '',
    // na AIPOR o campo client_address é a «Localidade» (não há campo para a rua)
    client_address: m.localidade || m.morada || '', client_post_code: m.codigoPostal || '',
    equipment_brand_id: m.marca || '', equipment_model: m.modelo || '', equipment_serial_number: m.serie || '', equipment_building_date: m.ano || '0000',
    equipment_power_output: n3(m.potE), equipment_heat_output: n3(m.potC), equipment_cold_output: n3(m.potF),
    equipment_installation_type_id: m.tipoInstalacao || '', equipment_hermetically_closed: m.hermetico ? '1' : '0',
    fluid_existent_id: m.fluido || '', fluid_existent_weight: n3(m.cargaKg),
  };
  for (const [k] of TIPOS_INT) d['fluid_intervention_type_' + k] = (i.tipos || []).includes(k);
  d.fluid_intervention_type_other_description = i.outroDescricao || '';
  d.fluid_charged_type_id = i.carga ? i.carga.fluido : '';
  d.fluid_charged_virgin_weight = i.carga ? n3(i.carga.virgem) : '';
  d.fluid_charged_recycled_recovered_weight = i.carga ? n3(i.carga.reciclado) : '';
  d.fluid_charged_valued_weight = i.carga ? n3(i.carga.valorizado) : '';
  d.fluid_recovered_weight = n3(i.recuperadoKg);
  for (const [k] of DESTINOS) d['fluid_recovered_destination_' + k] = (i.destinos || []).includes(k);
  d.fluid_recovered_destination_destruction_description = i.destruicaoDescricao || '';
  d.fluid_intervention_comments = [i.comentarios, i.folhaNumero ? nFO(i.folhaNumero) : ''].filter(Boolean).join(' · ');
  return d;
}

// Marcador (bookmarklet) para a página «Nova intervenção» da AIPOR: lê os dados copiados e preenche o formulário.
const MARCADOR_AIPOR = 'javascript:' + encodeURIComponent(`(async()=>{
if(!/aipor/.test(location.host)&&!window.__testeAipor){alert('Abra primeiro, na AIPOR, a página da nova intervenção e carregue aqui outra vez.');return}
let t='';try{t=await navigator.clipboard.readText()}catch(e){}
if(!/"aipor"/.test(t))t=prompt('Cole aqui (Ctrl+V) os dados copiados na plataforma da climatização:')||'';
let d=null;try{d=JSON.parse(t).aipor}catch(e){}
if(!d){alert('Os dados colados não são da plataforma. Copie-os outra vez.');return}
const N=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').replace(/[^a-z0-9]/g,'');
const J=window.jQuery,falta=[];
const el=n=>[...document.getElementsByName(n)].find(e=>e.type!=='hidden');
const put=(n,v)=>{const e=el(n);if(!e){falta.push(n);return}
if(e.type==='checkbox')e.checked=!!v;
else if(n==='equipment_brand_id'){const a=N(v),ops=[...e.options].filter(o=>o.value&&a),m1=f=>ops.filter(f).sort((x,y)=>x.value-y.value)[0];const o=m1(o=>N(o.text)===a)||m1(o=>N(o.text).startsWith(a));if(o)e.value=o.value;else falta.push('marca '+v)}
else e.value=v==null?'':v;
e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));if(J)J(e).trigger('change')};
for(const k in d){if(k!=='intervention_date')put(k,d[k])}
const dt=document.getElementById('intervention-date');
if(dt&&d.intervention_date){const p=d.intervention_date.split('-');const r=J&&J(dt).data('daterangepicker');
if(r&&window.moment){const x=moment(d.intervention_date,'YYYY-MM-DD');r.setStartDate(x);r.setEndDate(x);dt.value=x.format(r.locale.format)}else dt.value=p[2]+'-'+p[1]+'-'+p[0];
dt.dispatchEvent(new Event('change',{bubbles:true}))}
try{if(window.conversor)conversor()}catch(e){}
try{if(window.checkRepFugas)checkRepFugas()}catch(e){}
alert('Ficha preenchida. Confira tudo antes de gravar na AIPOR.'+(falta.length?' Falta preencher à mão: '+falta.join(', ')+'.':''))})()`);

async function abrirIntervencao(id) {
  mostrar('<div class="vazio">A carregar…</div>', textoVoltarLista(), null);
  let i;
  try {
    const s = await getDoc(doc(db, 'intervencoes', id));
    if (!s.exists()) { mostrar('<div class="vazio">Intervenção não encontrada.</div>', textoVoltarLista(), null); return; }
    i = { id: s.id, ...s.data() };
  } catch (e) { mostrar(`<div class="vazio">${esc(erroFirebase(e))}</div>`, textoVoltarLista(), null); return; }
  const m = i.maquina || {};
  // lançar na AIPOR: escritório ou qualquer técnico (não só quem registou)
  const meu = staff || sessao.perfil === 'tecnico';
  const carga = i.carga ? [['virgem', i.carga.virgem], ['reciclado', i.carga.reciclado], ['valorizado', i.carga.valorizado]].filter(([, x]) => x).map(([k, x]) => fmtKg(x) + ' ' + k).join(' · ') : '';
  mostrar(`
    ${foraAipor(m.fluido) ? avisoAPA('semAipor') : ''}
    <div class="cartao">
      <div class="det-cab"><div><h1 id="detTitulo">Intervenção de ${esc(fmtData(i.data))}</h1><span class="tipo">${esc(i.tecnicoNome || '')}${i.folhaNumero ? ' · ' + esc(nFO(i.folhaNumero)) : ''}</span></div>${foraAipor(m.fluido) ? '<span class="etq urgente">Registar na APA</span>' : badgeEstado(i.aiporEstado)}</div>
      <dl class="dl">
        <div><dt>Máquina</dt><dd><a href="${pagina('maquinas', { ...ctxParams(), m: i.maquinaId })}" id="linkMaquina">${m.codigoCliente ? esc(m.codigoCliente) + ' · ' : ''}${esc([m.marca, m.modelo].filter(Boolean).join(' '))}</a>\n<span class="muted">S/N ${esc(m.serie || '—')} · ${esc(m.local || '')}</span></dd></div>
        <div><dt>Cliente</dt><dd>${esc(i.clienteNome)}</dd></div>
        <div><dt>Intervenção</dt><dd id="detTipos">${esc((i.tipos || []).map(nomeTipoInt).join(', '))}${i.outroDescricao ? '\n' + esc(i.outroDescricao) : ''}${i.fuga === true ? '\n<b>Com fuga</b>' + (i.fugaLocal ? ': ' + esc(i.fugaLocal) : '') : i.fuga === false ? '\nSem fuga' : ''}</dd></div>
        ${carga ? `<div><dt>Fluido carregado</dt><dd>${esc((FLUIDO[i.carga.fluido] || {}).nome || '')} · ${esc(carga)}</dd></div>` : ''}
        ${i.recuperadoKg ? `<div><dt>Fluido recuperado</dt><dd>${esc(fmtKg(i.recuperadoKg))}\n<span class="muted">${esc((i.destinos || []).map((k) => (DESTINOS.find((x) => x[0] === k) || [k, k])[1]).join(', '))}${i.destruicaoDescricao ? ' — ' + esc(i.destruicaoDescricao) : ''}</span></dd></div>` : ''}
        ${i.comentarios ? `<div><dt>Observações</dt><dd>${esc(i.comentarios)}</dd></div>` : ''}
      </dl>
    </div>
    ${meu && i.aiporEstado === 'Por lançar' && !foraAipor(m.fluido) ? `
    <div class="cartao" id="cartaoAipor">
      <h3 style="margin-top:0">Lançar na AIPOR</h3>
      <ol style="padding-left:20px;margin:0 0 10px">
        <li>Carregue em <b>Copiar dados</b>.</li>
        <li>Abra a <a href="https://app.aipor.pt/interventions/add" target="_blank" rel="noopener">nova intervenção na AIPOR</a> (entre com a sua conta).</li>
        <li>Carregue no marcador <b>Preencher AIPOR</b> (no telemóvel: Android, escreva «Preencher» na barra de endereço; iPhone, nos Marcadores) e confira a ficha antes de gravar.</li>
        <li>Volte aqui e carregue em <b>Marcar como lançada</b>.</li>
      </ol>
      <div class="acoes" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn btn-primario" id="btnCopiarAipor">Copiar dados</button>
        <button class="btn" id="btnLancada">Marcar como lançada</button>
        ${staff ? '<button class="btn btn-perigo" id="btnAnularInt">Anular</button>' : ''}
      </div>
      <details style="margin-top:10px" id="instMarcador"><summary>Instalar o marcador «Preencher AIPOR» (uma vez em cada aparelho)</summary>
        <p style="margin:8px 0 4px"><b>Telemóvel</b></p>
        <ol style="padding-left:20px;margin:0 0 8px">
          <li>Carregue em <button type="button" class="btn btn-peq" id="btnCopiarMarcador">Copiar código do marcador</button></li>
          <li><b>Android (Chrome):</b> abra uma página qualquer, toque em ⋮ e na estrela ☆; depois toque em «Editar»: nome <b>Preencher AIPOR</b> e, no endereço, apague tudo e cole o código.<br>
            <b>iPhone (Safari):</b> abra uma página qualquer, toque em <span aria-hidden="true">⎙</span> (partilhar) › «Adicionar marcador» › Guardar; depois, em Marcadores › Editar, toque nele: nome <b>Preencher AIPOR</b> e, no endereço, apague tudo e cole o código.</li>
          <li>Para usar, já na página da AIPOR:<br>
            <b>Android:</b> toque na barra de endereço, escreva <b>Preencher</b> e toque no marcador que aparece na lista (aberto a partir dos marcadores não funciona).<br>
            <b>iPhone:</b> abra os Marcadores e toque em «Preencher AIPOR».</li>
          <li>Se aparecer uma caixa a pedir os dados: toque nela, «Colar» e OK.</li>
        </ol>
        <p style="margin:8px 0 4px"><b>Computador</b></p>
        <p class="muted" style="margin:0 0 6px">Com a barra de favoritos visível (Ctrl+Shift+B), arraste este botão para lá:</p>
        <a class="marcador-aipor" id="marcadorAipor" href="${esc(MARCADOR_AIPOR)}" onclick="return false">Preencher AIPOR</a>
      </details>
      <textarea id="txtAipor" class="oculto" rows="4" readonly style="width:100%;margin-top:8px"></textarea>
    </div>` : ''}
    ${i.aiporEstado === 'Lançada' ? `<div class="cartao"><p class="ok-at" style="margin:0" id="aiporOk">Lançada na AIPOR${i.aiporEm ? ' em ' + esc(fmtDataHora(i.aiporEm)) : ''}.</p></div>` : ''}`,
  textoVoltarLista(), null);
  $('#linkMaquina').onclick = (ev) => { if (ev.metaKey || ev.ctrlKey) return; ev.preventDefault(); irPara({ m: i.maquinaId }); };
  if ($('#btnCopiarAipor')) $('#btnCopiarAipor').onclick = async () => {
    const txt = JSON.stringify({ aipor: dadosAipor(i) });
    try { await navigator.clipboard.writeText(txt); toast('Dados copiados. Abra a AIPOR e carregue em «Preencher AIPOR».', 'ok', 5000); }
    catch (e) { const t = $('#txtAipor'); t.value = txt; t.classList.remove('oculto'); t.select(); toast('Copie o texto selecionado (Ctrl+C).', 'info', 5000); }
  };
  if ($('#btnCopiarMarcador')) $('#btnCopiarMarcador').onclick = async () => {
    const codigo = decodeURIComponent(MARCADOR_AIPOR.slice('javascript:'.length)).replace(/\n/g, '');
    const txt = 'javascript:' + codigo;
    try { await navigator.clipboard.writeText(txt); toast('Código do marcador copiado. Cole-o no endereço do favorito.', 'ok', 5000); }
    catch (e) { const t = $('#txtAipor'); t.value = txt; t.classList.remove('oculto'); t.select(); toast('Copie o texto selecionado.', 'info', 5000); }
  };
  const mudar = (btn, estado, msg) => comBotao(btn, async () => {
    try {
      await updateDoc(doc(db, 'intervencoes', i.id), { aiporEstado: estado, aiporEm: serverTimestamp(), aiporPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      toast(msg, 'ok');
      lista = [];
      abrirIntervencao(i.id);
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
  if ($('#btnLancada')) $('#btnLancada').onclick = () => mudar($('#btnLancada'), 'Lançada', 'Marcada como lançada na AIPOR.');
  if ($('#btnAnularInt')) $('#btnAnularInt').onclick = async () => {
    if (!(await confirmar('Anular esta intervenção? Não vai para a AIPOR e deixa de contar para a próxima verificação da máquina.', { ok: 'Anular', perigo: true }))) return;
    await mudar($('#btnAnularInt'), 'Anulada', 'Intervenção anulada.');
    // a anulada deixa de contar para o calendário de verificação da máquina
    try { await recalcularCalendario(i.maquinaId); } catch (e) { toast('Intervenção anulada, mas não foi possível recalcular a próxima verificação: ' + erroFirebase(e), 'erro', 6000); }
  };
}

// ---------- Arranque ----------
await carregarContexto();
desenharContexto();
mostrarBarra();
ligarSelecao();
rota();
