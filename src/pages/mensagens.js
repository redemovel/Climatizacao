// Mensagens: conversas das folhas de obra, vistas por toda a equipa.
// «Por ler» em tempo real; «Todas» por páginas (da mais recente); ?f=<folha> abre a conversa para ler e responder.
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);
const tecnico = sessao.perfil === 'tecnico';
const params = new URLSearchParams(location.search);
let vista = params.get('v') === 'todas' ? 'todas' : 'porler';
let todas = [], cursor = null, fim = false;

function htmlConversa(c) {
  const porLer = (c.porLer || []).includes(sessao.uid);
  return `<div class="lista-item${porLer ? ' li-porler' : ''}" data-conv="${esc(c.id)}">
    <a href="${pagina('mensagens', { f: c.folhaId || c.id })}" data-abrir="${esc(c.folhaId || c.id)}" style="text-decoration:none;color:inherit;display:block">
      <div class="li-topo"><span class="li-titulo">${porLer ? '<span class="ponto-msg"></span>' : ''}${esc(nFO(c.folhaNumero) || 'Folha')} · ${esc(c.clienteNome || '')}</span><span class="muted">${esc(fmtDataHora(c.ultimaEm))}</span></div>
      <div class="li-sub">${c.ultimaEtiqueta ? `<span class="etq${c.ultimaEtiqueta === 'Urgente' ? ' urgente' : ''}">${esc(c.ultimaEtiqueta)}</span>` : ''}<b>${esc(c.ultimaPorNome || '')}:</b> ${esc(c.ultimaTexto || '')}</div>
    </a>
    <div class="li-meta"><span>${c.n || 0} mensage${c.n === 1 ? 'm' : 'ns'}</span>
      <button class="btn btn-peq" type="button" data-marcar="${esc(c.id)}" data-lida="${porLer ? '1' : '0'}" style="margin-left:auto">${porLer ? 'Marcar como lida' : 'Marcar como não lida'}</button></div>
  </div>`;
}
function desenhar() {
  $$('#segMsg button').forEach((b) => b.classList.toggle('ativo', b.dataset.v === vista));
  if (vista === 'porler') {
    const l = [...MSG_POR_LER.values()];
    $('#lista').innerHTML = l.length ? l.map(htmlConversa).join('') : '<div class="vazio">Não tem mensagens por ler.</div>';
    $('#maisWrap').classList.add('oculto');
  } else {
    $('#lista').innerHTML = todas.length ? todas.map(htmlConversa).join('') : `<div class="vazio">${fim ? 'Ainda não há conversas.' : 'A carregar…'}</div>`;
    $('#maisWrap').classList.toggle('oculto', fim);
  }
}
async function carregarTodas(mais = false) {
  if (!mais) { todas = []; cursor = null; fim = false; }
  try {
    const cs = [orderBy('ultimaEm', 'desc'), limit(PAGINA_TAM)];
    if (cursor) cs.push(startAfter(cursor));
    const sn = await getDocs(query(collection(db, 'conversas'), ...cs));
    todas.push(...sn.docs.map((d) => ({ id: d.id, ...d.data() })));
    cursor = sn.docs[sn.docs.length - 1] || cursor;
    fim = sn.docs.length < PAGINA_TAM;
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; return; }
  desenhar();
}

// ---------- uma conversa ----------
async function abrirConversa(fid) {
  $('#vLista').classList.add('oculto');
  const v = $('#vConversa');
  v.classList.remove('oculto');
  v.innerHTML = '<div class="vazio">A carregar…</div>';
  let c = MSG_POR_LER.get(fid) || todas.find((x) => (x.folhaId || x.id) === fid);
  if (!c) {
    try { const s = await getDoc(doc(db, 'conversas', fid)); c = s.exists() ? { id: s.id, ...s.data() } : null; } catch (e) { c = null; }
  }
  // folha sem conversa ainda (vinda da folha): o escritório e o técnico da folha leem a folha
  if (!c) {
    try { const s = await getDoc(doc(db, 'folhas', fid)); if (s.exists()) { const f = s.data(); c = { id: fid, folhaId: fid, folhaNumero: f.numero, clienteNome: f.clienteNome, tecnicoUid: f.tecnicoUid }; } } catch (e) { /* sem acesso */ }
  }
  if (!c) { v.innerHTML = `<a class="voltar" href="${pagina('mensagens')}">‹ Mensagens</a><div class="vazio">Conversa não encontrada.</div>`; return; }
  const f = { id: c.folhaId || fid, numero: c.folhaNumero, clienteNome: c.clienteNome, tecnicoUid: c.tecnicoUid };
  const podeFolha = staff || (tecnico && c.tecnicoUid === sessao.uid);
  v.innerHTML = `<a class="voltar" href="${pagina('mensagens')}" id="voltarMsg">‹ Mensagens</a>
    <div class="cartao"><div class="cab-cartao"><h1 style="margin:0" id="convTitulo">${esc(nFO(c.folhaNumero) || 'Folha')}</h1>
      ${podeFolha ? `<a class="btn btn-peq" id="abrirFolha" href="${pagina('folhas', { id: f.id })}">Abrir a folha</a>` : ''}</div>
      <p class="muted" style="margin:4px 0 0">${esc(c.clienteNome || '')}</p></div>
    ${htmlMensagens(f)}`;
  ligarMensagens(f);
}

$('#segMsg').onclick = (ev) => {
  const b = ev.target.closest('[data-v]');
  if (!b) return;
  vista = b.dataset.v;
  history.replaceState(null, '', pagina('mensagens', vista === 'todas' ? { v: 'todas' } : {}));
  if (vista === 'todas') { desenhar(); carregarTodas(); } else desenhar();
};
$('#btnMais').onclick = () => comBotao($('#btnMais'), () => carregarTodas(true));
$('#lista').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-marcar]');
  if (b) {
    ev.preventDefault();
    const lida = b.dataset.lida === '1';
    comBotao(b, async () => {
      try {
        await marcarConversa(b.dataset.marcar, lida);
        const c = todas.find((x) => x.id === b.dataset.marcar);
        if (c) c.porLer = lida ? (c.porLer || []).filter((u) => u !== sessao.uid) : [...(c.porLer || []), sessao.uid];
        if (vista === 'todas') desenhar();
      } catch (e) { toast(erroFirebase(e), 'erro'); }
    });
    return;
  }
  const a = ev.target.closest('[data-abrir]');
  if (a && !ev.metaKey && !ev.ctrlKey) {
    ev.preventDefault();
    history.pushState(null, '', pagina('mensagens', { f: a.dataset.abrir }));
    abrirConversa(a.dataset.abrir);
  }
});
window.addEventListener('popstate', () => location.reload());
document.addEventListener('mensagens', () => { if (vista === 'porler' && $('#vConversa').classList.contains('oculto')) desenhar(); });
async function desenharAvisos() { $('#avisosMsg').innerHTML = await htmlAvisos(false); ligarAvisos(desenharAvisos); }
desenharAvisos();
if (params.get('f')) abrirConversa(params.get('f'));
else if (vista === 'todas') carregarTodas(); else desenhar();
