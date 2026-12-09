// Mensagens da folha de obra (também usado na página Mensagens): toda a equipa fala sobre a obra (pedir orçamento, material, agendamento…).
// Cada mensagem fica registada na folha; quem não a leu vê-a em «Mensagens» e no menu. Abrir a folha marca como lida.
// Só declarações de funções (ficheiro juntado depois do módulo principal); o estado vive em `window.__msgF`.

function estadoMsg() {
  if (!window.__msgF) window.__msgF = { folha: null, unsub: null, msgs: [], rascunho: '', etq: '', naoLidaManual: false, carregado: false, ultimoId: '' };
  return window.__msgF;
}
function htmlMensagens(f) {
  const st = estadoMsg();
  return `<div class="cartao" id="cartaoMsg">
    <div class="cab-cartao"><h3>Mensagens</h3><button class="btn btn-peq" id="btnNaoLida" type="button">Marcar como não lida</button></div>
    <div class="msg-lista" id="msgLista"><p class="muted" style="margin:0">A carregar…</p></div>
    <div class="etiquetas" id="msgEtq">${ETIQUETAS_MSG.map((e) => `<button type="button" data-etq="${esc(e)}" class="${st.etq === e ? 'sel' : ''}">${esc(e)}</button>`).join('')}</div>
    <div class="compor"><textarea id="msgTexto" maxlength="2000" rows="2" placeholder="Escreva uma mensagem (ex.: pedir orçamento ao escritório)">${esc(st.rascunho)}</textarea>
      <button class="btn btn-primario" id="btnEnviarMsg" type="button">Enviar</button></div>
    <p class="muted" style="margin:6px 0 0">Toda a equipa vê: técnicos, backoffice e Master.</p>
  </div>`;
}
function desenharMsgs() {
  const st = estadoMsg(), el = $('#msgLista');
  if (!el) return;
  if (!st.carregado) return;
  el.innerHTML = st.msgs.length ? st.msgs.map((m) => `<div class="msg${m.autorUid === sessao.uid ? ' minha' : ''}" data-msg="${esc(m.id)}">
      <div class="msg-cab"><b>${esc(m.autorNome || '')}</b> · ${esc(fmtDataHora(m.criadoEm))}</div>
      ${m.etiqueta ? `<span class="etq${m.etiqueta === 'Urgente' ? ' urgente' : ''}">${esc(m.etiqueta)}</span>` : ''}<span class="msg-txt">${esc(m.texto)}</span></div>`).join('')
    : '<p class="muted" style="margin:0">Ainda não há mensagens nesta folha.</p>';
  el.scrollTop = el.scrollHeight;
}
function ligarMensagens(f) {
  const st = estadoMsg();
  if (st.folha !== f.id) {
    if (st.unsub) st.unsub();
    Object.assign(st, { folha: f.id, msgs: [], rascunho: '', etq: '', naoLidaManual: false, carregado: false, ultimoId: '' });
    st.unsub = onSnapshot(query(collection(db, 'folhas', f.id, 'mensagens'), orderBy('criadoEm', 'desc'), limit(50)), (sn) => {
      st.msgs = sn.docs.map((d) => ({ id: d.id, ...d.data() })).reverse();
      const ult = st.msgs.length ? st.msgs[st.msgs.length - 1] : null;
      const nova = ult && st.carregado && ult.id !== st.ultimoId && ult.autorUid !== sessao.uid;
      if (nova) st.naoLidaManual = false;
      st.ultimoId = ult ? ult.id : '';
      st.carregado = true;
      desenharMsgs();
      lerSeAberta();
    }, (e) => { const el = $('#msgLista'); if (el) el.innerHTML = `<p class="muted" style="margin:0">${esc(erroFirebase(e))}</p>`; });
    if (!st.ouvinte) { st.ouvinte = true; document.addEventListener('mensagens', lerSeAberta); }
    if (new URLSearchParams(location.search).get('msg')) setTimeout(() => { const c = $('#cartaoMsg'); if (c) c.scrollIntoView({ block: 'start' }); }, 50);
  }
  desenharMsgs();
  const txt = $('#msgTexto');
  txt.addEventListener('input', () => { st.rascunho = txt.value; });
  $$('#msgEtq [data-etq]').forEach((b) => b.onclick = () => {
    st.etq = st.etq === b.dataset.etq ? '' : b.dataset.etq;
    $$('#msgEtq [data-etq]').forEach((x) => x.classList.toggle('sel', x.dataset.etq === st.etq));
  });
  $('#btnEnviarMsg').onclick = () => comBotao($('#btnEnviarMsg'), async () => {
    try {
      await enviarMensagem(f, $('#msgTexto').value, st.etq);
      st.rascunho = ''; st.etq = '';
      $('#msgTexto').value = '';
      $$('#msgEtq [data-etq]').forEach((x) => x.classList.remove('sel'));
    } catch (e) { toast(e.code ? erroFirebase(e) : e.message, 'erro'); }
  });
  $('#btnNaoLida').onclick = () => comBotao($('#btnNaoLida'), async () => {
    try {
      st.naoLidaManual = true;
      await marcarConversa(f.id, false);
      toast('Marcada como não lida: fica em «Mensagens» até a voltar a abrir.', 'ok');
    } catch (e) { st.naoLidaManual = false; toast(e.code === 'not-found' ? 'Ainda não há mensagens nesta folha.' : erroFirebase(e), 'erro'); }
  });
}
// a folha está aberta e tem mensagens por ler: marcar como lida (salvo se o utilizador a marcou como não lida)
function lerSeAberta() {
  const st = estadoMsg();
  if (!st.folha || !$('#cartaoMsg') || st.naoLidaManual || !MSG_POR_LER.has(st.folha)) return;
  marcarConversa(st.folha, true).catch(() => {});
}
