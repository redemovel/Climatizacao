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
      <div class="ind-num"><b>${num(p.concluidas)}</b><span>folhas concluídas</span></div>
      <div class="ind-num"><b class="${desvio === null ? '' : Math.abs(desvio) <= 15 ? 'ind-bom' : Math.abs(desvio) <= 35 ? 'ind-medio' : 'ind-mau'}">${desvio === null ? '—' : (desvio > 0 ? '+' : '') + desvio + '%'}</b><span>duração real vs prevista${p.comPrevista ? ` (${num(p.comPrevista)} folhas)` : ''}</span></div>
      <div class="ind-num"><b class="${cor(p.comRelatorio, p.concluidas)}">${pct(p.comRelatorio, p.concluidas)}</b><span>com relatório</span></div>
      <div class="ind-num"><b class="${cor(p.comAssinatura, p.concluidas)}">${pct(p.comAssinatura, p.concluidas)}</b><span>com assinatura do cliente</span></div>
      <div class="ind-num"><b class="${cor(p.guiasNoDia, p.guias)}">${pct(p.guiasNoDia, p.guias)}</b><span>guias fechadas no dia (${num(p.guias)} guias)</span></div>
      <div class="ind-num"><b class="${p.guiasPorGastar ? 'ind-mau' : p.guias ? 'ind-bom' : ''}">${num(p.guiasPorGastar)}</b><span>guias com material por gastar</span></div>
      <div class="ind-num"><b>${num(p.fechos)}</b><span>fechos do dia${p.fechos ? ` · ${num(p.fechosJustificados)} justificados` : ''}</span></div>
    </div>
  </div>`;
}

// barras por mês: só desde o primeiro mês com dados (até 12), com o valor em cima de cada barra e o mês por baixo
function tendencia(titulo, campo, fmt) {
  const todos = [...meses].reverse();
  const val = (m) => { const d = porMes[m]; const p = staff ? d && d.totais : d; return p ? Number(p[campo]) || 0 : 0; };
  let ini = todos.findIndex((m) => val(m) > 0);
  if (ini < 0) return `<div class="ind-tend"><div class="ind-tend-t">${esc(titulo)}</div><p class="muted" style="margin:4px 0">Ainda sem dados.</p></div>`;
  ini = Math.min(ini, todos.length - 3);   // pelo menos 3 meses no gráfico
  const ms = todos.slice(ini);
  const vs = ms.map(val);
  const max = Math.max(1, ...vs);
  const w = 300, topo = 14, h = 80, bw = w / ms.length, larg = Math.min(bw - 8, 46);
  const sel = $('#fMes').value;
  const barras = vs.map((v, i) => {
    const alt = (v / max) * (h - topo), x = i * bw + (bw - larg) / 2, y = h - alt;
    return `<rect x="${x}" y="${y}" width="${larg}" height="${Math.max(alt, v > 0 ? 1 : 0)}" rx="3" fill="${ms[i] === sel ? 'var(--azul)' : '#9fd3d4'}"><title>${esc(nomeMes(ms[i]))}: ${esc(fmt(v))}</title></rect>
      <text x="${i * bw + bw / 2}" y="${y - 3}" text-anchor="middle" font-size="9" font-weight="600" fill="#334155">${esc(fmt(v))}</text>`;
  }).join('');
  const passo = ms.length > 8 ? 2 : 1;
  const rot = ms.map((m, i) => (i % passo === 0 || m === sel ? `<text x="${i * bw + bw / 2}" y="${h + 12}" text-anchor="middle" font-size="9" fill="${m === sel ? '#0f172a' : '#64748b'}"${m === sel ? ' font-weight="700"' : ''}>${esc(nomeMes(m).slice(0, 3).toLowerCase())}/${m.slice(2, 4)}</text>` : '')).join('');
  return `<div class="ind-tend"><div class="ind-tend-t">${esc(titulo)} por mês</div><svg viewBox="0 0 ${w} ${h + 16}" width="100%" role="img" aria-label="${esc(titulo)} por mês">
    <line x1="0" y1="${h}" x2="${w}" y2="${h}" stroke="#cbd5e1"/>${barras}${rot}</svg></div>`;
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
  const tend = `<div class="cartao"><h2 style="margin:0 0 2px">Evolução por mês${staff ? ' · equipa' : ''}</h2><p class="muted" style="margin:0 0 6px;font-size:.8rem">Cada barra é um mês (a escura é o mês escolhido em cima). Os registos na app começaram a 08/12/2026: os meses anteriores ficam vazios.</p><div class="ind-tends">
    ${tendencia('Horas registadas', 'horas', (v) => num(v) + ' h')}${tendencia('Folhas concluídas', 'concluidas', (v) => num(v))}</div></div>`;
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
