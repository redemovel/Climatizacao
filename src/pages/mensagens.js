// Mensagens: conversas das folhas de obra («Por ler» em tempo real; «Todas» por páginas, da mais recente).
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico'] });
const staff = ehStaff(sessao.perfil);
let vista = new URLSearchParams(location.search).get('v') === 'todas' ? 'todas' : 'porler';
let todas = [], cursor = null, fim = false;

function htmlConversa(c) {
  const porLer = (c.porLer || []).includes(sessao.uid);
  return `<div class="lista-item${porLer ? ' li-porler' : ''}" data-conv="${esc(c.id)}">
    <a href="${pagina('folhas', { id: c.folhaId || c.id, msg: 1 })}" style="text-decoration:none;color:inherit;display:block">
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
    if (!staff) cs.unshift(where('participantes', 'array-contains', sessao.uid));
    if (cursor) cs.push(startAfter(cursor));
    const sn = await getDocs(query(collection(db, 'conversas'), ...cs));
    todas.push(...sn.docs.map((d) => ({ id: d.id, ...d.data() })));
    cursor = sn.docs[sn.docs.length - 1] || cursor;
    fim = sn.docs.length < PAGINA_TAM;
  } catch (e) { $('#lista').innerHTML = `<div class="vazio">${esc(erroFirebase(e))}</div>`; return; }
  desenhar();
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
  if (!b) return;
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
});
document.addEventListener('mensagens', () => { if (vista === 'porler') desenhar(); });
if (vista === 'todas') carregarTodas(); else desenhar();
setTimeout(() => { if (vista === 'porler' && $('#lista .vazio')?.textContent === 'A carregar…') desenhar(); }, 1500);
