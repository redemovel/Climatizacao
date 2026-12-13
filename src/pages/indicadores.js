// Indicadores (dashboard): números calculados pela PontePHC uma vez por dia (às 3h) — a página só lê os resumos:
//  estatisticas/{AAAA-MM} (equipa, staff) · estatisticas/{AAAA-MM}/tecnicos/{uid} (cada técnico o seu)
//  estatisticas/atual (trabalho por faturar, folhas paradas, agenda; staff) · estatisticas/atual/privado/valores (Master)
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);
const master = sessao.perfil === 'master';
const N_MESES = 12;

const hoje = new Date();
const meses = [];
for (let i = 0; i < N_MESES; i++) { const d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1); meses.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
const nomeMes = (m) => { const [a, n] = m.split('-').map(Number); const t = new Date(a, n - 1, 1).toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); };
$('#fMes').innerHTML = meses.map((m) => `<option value="${m}">${esc(nomeMes(m))}</option>`).join('');

const num = (v, c = 0) => (Number(v) || 0).toLocaleString('pt-PT', { minimumFractionDigits: c, maximumFractionDigits: c });
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) + '%' : '—');
const eur = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
// classe de cor para uma percentagem (bom ≥ ok, médio ≥ med)
const cor = (a, b, ok = 90, med = 70) => { if (!(b > 0)) return ''; const p = (a / b) * 100; return p >= ok ? 'ind-bom' : p >= med ? 'ind-medio' : 'ind-mau'; };

let porMes = {};   // mes -> dados (staff: estatisticas/{mes}; técnico: estatisticas/{mes}/tecnicos/{uid})
let atual = null, valores = null;

async function carregar() {
  try {
    const ler = meses.map((m) => getDoc(staff ? doc(db, 'estatisticas', m) : doc(db, 'estatisticas', m, 'tecnicos', sessao.uid)).catch(() => null));
    const extra = staff ? [getDoc(doc(db, 'estatisticas', 'atual')).catch(() => null), master ? getDoc(doc(db, 'estatisticas', 'atual', 'privado', 'valores')).catch(() => null) : null] : [];
    const r = await Promise.all([...ler, ...extra]);
    meses.forEach((m, i) => { if (r[i] && r[i].exists()) porMes[m] = r[i].data(); });
    if (staff) { atual = r[N_MESES] && r[N_MESES].exists() ? r[N_MESES].data() : null; valores = r[N_MESES + 1] && r[N_MESES + 1].exists() ? r[N_MESES + 1].data() : null; }
    const g = (atual && atual.geradoEm) || (porMes[meses[0]] && porMes[meses[0]].geradoEm);
    $('#gerado').textContent = g ? `Atualizado todos os dias às 3h · último cálculo: ${fmtDataHora(g)}` : 'Atualizado todos os dias às 3h.';
    desenhar();
  } catch (e) { $('#conteudo').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; }
}

// métricas de uma pessoa (ou dos totais)
function blocoPessoa(p, titulo, total = false) {
  const media = p.dias > 0 ? p.horas / p.dias : 0;
  const desvio = p.horasPrevistas > 0 ? Math.round(((p.horasReais - p.horasPrevistas) / p.horasPrevistas) * 100) : null;
  return `<div class="cartao ind-pessoa">
    <h2 style="margin:0 0 8px">${esc(titulo)}</h2>
    <div class="ind-grelha">
      <div class="ind-num"><b>${num(p.horas, 1)} h</b><span>horas registadas</span></div>
      <div class="ind-num"><b class="${media ? (media >= 7.5 ? 'ind-bom' : media >= 6 ? 'ind-medio' : 'ind-mau') : ''}">${media ? num(media, 1) + ' h' : '—'}</b><span>${total ? `média por pessoa e dia (${num(p.dias)} dias de trabalho)` : `média por dia (${num(p.dias)} dias)`}</span></div>
      <div class="ind-num"><b>${num(p.concluidas)}</b><span>folhas concluídas${p.previstas ? ` (${num(p.previstas)} previstas no mês)` : ''}</span></div>
      <div class="ind-num"><b class="${desvio === null ? '' : Math.abs(desvio) <= 15 ? 'ind-bom' : Math.abs(desvio) <= 35 ? 'ind-medio' : 'ind-mau'}">${desvio === null ? '—' : (desvio > 0 ? '+' : '') + desvio + '%'}</b><span>duração real vs prevista${p.comPrevista ? ` (${num(p.comPrevista)} folhas)` : ''}</span></div>
      <div class="ind-num"><b class="${cor(p.comRelatorio, p.concluidas)}">${pct(p.comRelatorio, p.concluidas)}</b><span>com relatório</span></div>
      <div class="ind-num"><b class="${cor(p.comAssinatura, p.concluidas)}">${pct(p.comAssinatura, p.concluidas)}</b><span>com assinatura do cliente</span></div>
      <div class="ind-num"><b class="${cor(p.guiasNoDia, p.guias)}">${pct(p.guiasNoDia, p.guias)}</b><span>guias fechadas no dia (${num(p.guias)} guias)</span></div>
      <div class="ind-num"><b class="${p.guiasPorGastar ? 'ind-mau' : p.guias ? 'ind-bom' : ''}">${num(p.guiasPorGastar)}</b><span>guias com material por gastar</span></div>
      <div class="ind-num"><b>${num(p.fechos)}</b><span>fechos do dia${p.fechos ? ` · ${num(p.fechosJustificados)} justificados` : ''}</span></div>
    </div>
  </div>`;
}

// Um só gráfico, um só eixo de meses (contínuo, desde o primeiro mês com dados; mínimo 3; até 6 no telemóvel e 12 no computador).
// Em cada mês, dois grupos: horas (possíveis vs registadas) e folhas (previstas vs concluídas). A coluna clara é o possível/previsto,
// a escura por dentro é o realizado. Linhas tracejadas: média mensal do realizado de cada série.
// a app entrou em produção a 08/12/2026: antes disso as horas e as conclusões estavam na NetWorker (dados incompletos)
const INICIO_APP = '2026-12-08';
function diasUteis(mes, ateHoje) {
  const [a, m] = mes.split('-').map(Number);
  const fer = feriadosPT(a);
  const fim = new Date(a, m, 0);
  const hoje0 = new Date(); hoje0.setHours(0, 0, 0, 0);
  let n = 0;
  const [ia, im, id] = INICIO_APP.split('-').map(Number);
  const inicio = new Date(ia, im - 1, id);
  for (let d = new Date(a, m - 1, 1); d <= fim; d.setDate(d.getDate() + 1)) {
    if (ateHoje && d > hoje0) break;
    if (d < inicio) continue;
    const ds = d.getDay();
    if (ds !== 0 && ds !== 6 && !fer.has(isoLocal(d))) n++;
  }
  return n;
}
function pessoasDoMes(m) {
  if (!staff) return 1;
  const d = porMes[m];
  return d ? Object.values(d.pessoas || {}).filter((p) => p.uid || (p.horas || 0) > 0).length : 0;
}
const SERIES_TEND = [
  { nome: 'Horas', cor: '#008689', clara: '#d3ecec', fmt: (v) => num(v) + ' h',
    feito: (p) => Number(p && p.horas) || 0,
    possivel: (p, m) => diasUteis(m, m === meses[0]) * 8 * pessoasDoMes(m), rotPossivel: 'possíveis' },
  { nome: 'Folhas', cor: '#d97706', clara: '#fbe7cc', fmt: (v) => num(v),
    feito: (p) => Number(p && p.concluidas) || 0,
    possivel: (p) => Number(p && p.previstas) || 0, rotPossivel: 'previstas' },
];
function tendencia() {
  const todos = [...meses].reverse();
  const dados = (m) => { const d = porMes[m]; return staff ? d && d.totais : d; };
  let ini = todos.findIndex((m) => SERIES_TEND.some((x) => x.feito(dados(m)) > 0));
  if (ini < 0) return '<p class="muted" style="margin:4px 0">Ainda sem dados.</p>';
  const maxMeses = window.innerWidth < 600 ? 4 : 12;
  ini = Math.max(Math.min(ini, todos.length - 3), todos.length - maxMeses);
  // nunca antes do mês em que a app começou (os meses anteriores não têm dados completos)
  const ms = todos.slice(ini).filter((m) => m >= INICIO_APP.slice(0, 7));
  const sel = $('#fMes').value;
  const w = 340, topo = 28, h = 150, esq = 4, dir = 52, bw = (w - esq - dir) / ms.length, larg = Math.min((bw - 8) / 2, 40);
  const vals = SERIES_TEND.map((x) => ms.map((m) => ({ feito: x.feito(dados(m)), poss: x.possivel(dados(m), m) })));
  const maxes = vals.map((vs) => Math.max(1, ...vs.map((v) => Math.max(v.feito, v.poss))));
  const yv = (v, k) => h - (v / maxes[k]) * (h - topo);
  let svg = `<line x1="0" y1="${h}" x2="${w}" y2="${h}" stroke="#cbd5e1"/>`;
  ms.forEach((m, i) => {
    const centro = esq + i * bw + bw / 2;
    SERIES_TEND.forEach((x, k) => {
      const { feito, poss } = vals[k][i];
      const bx = centro - larg - 1 + k * (larg + 2);
      const forte = m === sel;
      if (poss > 0) svg += `<rect x="${bx}" y="${yv(poss, k)}" width="${larg}" height="${h - yv(poss, k)}" rx="3" fill="${x.clara}" stroke="${x.cor}" stroke-opacity=".35"><title>${esc(nomeMes(m))} · ${esc(x.nome)} ${esc(x.rotPossivel)}: ${esc(x.fmt(poss))}</title></rect>`;
      svg += `<rect x="${bx + 3}" y="${yv(feito, k)}" width="${larg - 6}" height="${Math.max(h - yv(feito, k), feito > 0 ? 1 : 0)}" rx="2" fill="${x.cor}" opacity="${forte ? 1 : .75}"><title>${esc(nomeMes(m))} · ${esc(x.nome)}: ${esc(x.fmt(feito))}${poss ? ' de ' + esc(x.fmt(poss)) : ''}</title></rect>`;
      const ytxt = Math.min(yv(feito, k), poss > 0 ? yv(poss, k) : h) - 3;
      svg += `<text x="${bx + larg / 2}" y="${ytxt - (poss > 0 && (bw >= 60 || forte) ? 9 : 0)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#1e293b">${esc(x.fmt(feito))}</text>`;
      // «de N» (o possível) só quando há espaço ou no mês escolhido
      if (poss > 0 && (bw >= 60 || forte)) svg += `<text x="${bx + larg / 2}" y="${ytxt}" text-anchor="middle" font-size="7.5" fill="#64748b">de ${esc(num(poss))}</text>`;
    });
    svg += `<text x="${centro}" y="${h + 13}" text-anchor="middle" font-size="9.5" fill="${m === sel ? '#0f172a' : '#64748b'}"${m === sel ? ' font-weight="700"' : ''}>${esc(nomeMes(m).slice(0, 3).toLowerCase())}/${m.slice(2, 4)}</text>`;
  });
  // médias mensais do realizado (meses com dados)
  SERIES_TEND.forEach((x, k) => {
    const com = vals[k].filter((v) => v.feito > 0);
    if (com.length < 2) return;   // média só com 2 ou mais meses
    const media = com.reduce((a, v) => a + v.feito, 0) / com.length, y = yv(media, k);
    svg += `<line x1="${esq}" y1="${y}" x2="${w - dir + 2}" y2="${y}" stroke="${x.cor}" stroke-width="1.2" stroke-dasharray="4 3"><title>Média mensal · ${esc(x.nome)}: ${esc(x.fmt(Math.round(media)))}</title></line>`;
    svg += `<text x="${w - dir + 5}" y="${y + 3}" font-size="8" fill="${x.cor}" font-weight="600">média ${esc(x.fmt(Math.round(media)))}</text>`;
  });
  const legenda = `<span class="ind-leg"><i style="background:#d3ecec;border:1px solid #8fcfd0"></i>horas possíveis</span><span class="ind-leg"><i style="background:#008689"></i>horas registadas</span>
    <span class="ind-leg"><i style="background:#fbe7cc;border:1px solid #f0c48a"></i>folhas previstas</span><span class="ind-leg"><i style="background:#d97706"></i>folhas concluídas</span>
    <span class="ind-leg"><i style="height:0;border-top:2px dashed #64748b;border-radius:0"></i>média mensal</span>`;
  return `<div class="ind-legs">${legenda}</div><svg viewBox="0 0 ${w} ${h + 18}" width="100%" style="max-width:720px" role="img" aria-label="Horas possíveis e registadas; folhas previstas e concluídas, por mês">${svg}</svg>`;
}

function htmlAtual() {
  if (!atual) return '<div class="cartao"><p class="muted" style="margin:0">Ainda sem dados da situação atual: são calculados pela PontePHC todos os dias às 3h.</p></div>';
  const e = atual.porFaturarEstados || {};
  const vEst = (valores && valores.porEstado) || {};
  const vFol = (valores && valores.folhas) || {};
  const linha = (f, extra) => `<li><a href="${pagina('folhas', { id: f.id })}">${esc(nFO(f.numero))}</a><span>${esc(f.cliente || '')}${extra}</span><b class="${f.dias > 30 ? 'ind-mau' : f.dias > 15 ? 'ind-medio' : ''}">${num(f.dias)} d</b></li>`;
  const pm = atual.pendentesMotivos || [];
  return `
  <div class="cartao" id="cartaoFaturar">
    <h2 style="margin:0 0 8px">Trabalho por faturar</h2>
    <div class="ind-grelha">
      <div class="ind-num"><b>${num(atual.porFaturar)}</b><span>folhas${master && valores ? ` · <b>${esc(eur(valores.porFaturarValor))}</b>` : ''}</span></div>
      <div class="ind-num"><b>${num(e.Concluida)}</b><span>Concluídas${master && valores ? ' · ' + esc(eur(vEst.Concluida)) : ''}</span></div>
      <div class="ind-num"><b>${num(e.Revista)}</b><span>Revistas${master && valores ? ' · ' + esc(eur(vEst.Revista)) : ''}</span></div>
      <div class="ind-num"><b>${num(e.AguardaNE)}</b><span>Aguardam NE${master && valores ? ' · ' + esc(eur(vEst.AguardaNE)) : ''}</span></div>
      <div class="ind-num"><b class="${atual.porFaturarDiasMedio > 30 ? 'ind-mau' : atual.porFaturarDiasMedio > 15 ? 'ind-medio' : 'ind-bom'}">${num(atual.porFaturarDiasMedio)} d</b><span>à espera, em média</span></div>
      <div class="ind-num"><b class="${atual.porFaturarMais30 ? 'ind-mau' : 'ind-bom'}">${num(atual.porFaturarMais30)}</b><span>há mais de 30 dias</span></div>
    </div>
    ${(atual.porFaturarLista || []).length ? `<details style="margin-top:8px"><summary>As ${num(atual.porFaturarLista.length)} mais antigas</summary>
      <ul class="hist ind-lista">${atual.porFaturarLista.map((f) => linha(f, ` · ${esc(f.estado)}${master && vFol[f.id.replace(/[^A-Za-z0-9_]/g, '_')] ? ' · ' + esc(eur(vFol[f.id.replace(/[^A-Za-z0-9_]/g, '_')])) : ''}`)).join('')}</ul></details>` : ''}
  </div>
  <div class="cartao" id="cartaoParadas">
    <h2 style="margin:0 0 8px">Folhas paradas e agenda</h2>
    <div class="ind-grelha">
      <div class="ind-num"><b class="${atual.pendentes ? 'ind-medio' : 'ind-bom'}">${num(atual.pendentes)}</b><span>Pendentes${pm.length ? ': ' + pm.map((x) => `${esc(x.motivo)} ${num(x.n)}`).join(' · ') : ''}</span></div>
      <div class="ind-num"><b>${num(atual.porAgendar)}</b><span>por agendar</span></div>
      <div class="ind-num"><b class="${atual.emAtraso ? 'ind-mau' : 'ind-bom'}">${num(atual.emAtraso)}</b><span>agendadas em atraso</span></div>
    </div>
    ${(atual.pendentesLista || []).length ? `<details style="margin-top:8px"><summary>Pendentes há mais tempo</summary>
      <ul class="hist ind-lista">${atual.pendentesLista.map((f) => linha(f, ` · ${esc(f.motivo || 'Outro')} · ${esc(f.tecnico || '')}`)).join('')}</ul></details>` : ''}
  </div>`;
}

function desenhar() {
  const m = $('#fMes').value;
  const d = porMes[m];
  const tend = `<div class="cartao"><h2 style="margin:0 0 2px">Evolução por mês${staff ? ' · equipa' : ''}</h2><p class="muted" style="margin:0 0 6px;font-size:.8rem">Claro = possível (dias úteis × 8 h${staff ? ' × pessoas' : ''}; folhas previstas no mês); escuro = realizado; tracejado = média (a partir de 2 meses). Conta desde 08/12/2026 e, no mês em curso, até hoje.</p>${tendencia()}</div>`;
  if (!staff) {
    $('#conteudo').innerHTML = (d ? blocoPessoa(d, 'O meu mês · ' + nomeMes(m)) : `<div class="cartao"><p class="muted" style="margin:0">Sem dados em ${esc(nomeMes(m))}.</p></div>`) + tend;
    return;
  }
  const pessoas = d ? Object.values(d.pessoas || {}).sort((a, b) => (b.horas || 0) - (a.horas || 0)) : [];
  $('#conteudo').innerHTML = `
    ${m === meses[0] ? htmlAtual() : ''}
    <h2 class="ind-sec">Equipa · ${esc(nomeMes(m))}</h2>
    ${d ? blocoPessoa(d.totais || {}, 'Total da equipa', true) + pessoas.map((p) => blocoPessoa(p, p.nome || '(sem nome)')).join('') : `<div class="cartao"><p class="muted" style="margin:0">Sem dados em ${esc(nomeMes(m))}.</p></div>`}
    ${tend}`;
}
$('#fMes').onchange = desenhar;
carregar();
