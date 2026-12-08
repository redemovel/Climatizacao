// Várias máquinas do cliente de uma vez: escolher na lista (a partir da folha de obra) e registar a mesma intervenção em todas
// (ex.: verificação de fugas de todo o parque). Cada máquina fica com a sua intervenção, o seu resultado e as suas observações.
// Só declarações de funções (o ficheiro é juntado depois do módulo principal).

// a folha já traz máquinas (do contrato, ou escolhidas pelo escritório): começa com elas escolhidas
function iniciarSelecaoFolha() {
  if (ctx.selIniciada || !ctxCliente || !(ctxCliente.maquinasFolha || []).length || !lista.length) return;
  ctx.selIniciada = true;
  const ativas = new Set(lista.filter((m) => m.ativo).map((m) => m.id));
  const ids = ctxCliente.maquinasFolha.filter((id) => ativas.has(id));
  if (ids.length) selecao = new Set(ids);
}
function desenharSelecao(visiveis) {
  const em = !!selecao;
  $('#barraSel').classList.toggle('oculto', !em);
  $('#btnSelVarias').classList.toggle('oculto', em || !lista.some((m) => m.ativo));
  if (!em) return;
  $('#selN').textContent = `${selecao.size} escolhida${selecao.size === 1 ? '' : 's'}`;
  $('#selRegistar').disabled = !selecao.size;
  $('#selGuardarFolha').classList.toggle('oculto', !(ctx.folha && ctxCliente && ctxCliente.folhaNumero && !['Concluída', 'Revista', 'Aguarda NE', 'Faturada', 'Anulada'].includes(ctxCliente.folhaEstado)));
  $('#selTodas').onclick = () => { for (const m of (visiveis || lista)) if (m.ativo) selecao.add(m.id); desenharCliente(); };
  $('#selNenhuma').onclick = () => { selecao.clear(); desenharCliente(); };
  $('#selSair').onclick = () => { selecao = null; desenharCliente(); };
  $('#selRegistar').onclick = () => { if (selecao.size) irPara({ varias: [...selecao].join(',') }); };
  $('#selGuardarFolha').onclick = () => comBotao($('#selGuardarFolha'), async () => {
    try {
      const ids = [...selecao].slice(0, 100);
      await updateDoc(doc(db, 'folhas', ctx.folha), { maquinas: ids, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
      ctxCliente.maquinasFolha = ids;
      toast(`${ids.length} máquina${ids.length === 1 ? '' : 's'} guardada${ids.length === 1 ? '' : 's'} na folha: da próxima vez abrem já escolhidas.`, 'ok');
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}
function alternarSelecao(id) {
  if (selecao.has(id)) selecao.delete(id); else selecao.add(id);
  const a = $(`#lista a[data-m="${CSS.escape(id)}"]`);
  if (a) { a.classList.toggle('marcada', selecao.has(id)); const c = $('.chk-sel', a); if (c) c.checked = selecao.has(id); }
  desenharSelecao(null);
}
function ligarSelecao() {
  $('#btnSelVarias').onclick = () => { selecao = new Set(); desenharCliente(); };
}

// ---------- Intervenção em várias máquinas ----------
async function formIntervencaoVarias(ids) {
  mostrar('<div class="vazio">A carregar…</div>', textoVoltarLista(), null);
  let ms;
  try {
    const porId = new Map(lista.map((m) => [m.id, m]));
    ms = await Promise.all(ids.slice(0, 100).map(async (id) => {
      if (porId.has(id)) return porId.get(id);
      const s = await getDoc(doc(db, 'maquinas', id));
      return s.exists() ? { id: s.id, ...s.data() } : null;
    }));
    ms = ms.filter((m) => m && m.ativo);
  } catch (e) { mostrar(`<div class="vazio">${esc(erroFirebase(e))}</div>`, textoVoltarLista(), null); return; }
  if (!ms.length) { mostrar('<div class="vazio">Nenhuma máquina ativa escolhida.</div>', textoVoltarLista(), null); return; }
  const hoje = isoLocal(new Date());
  const TIPOS_V = TIPOS_INT.filter(([k]) => !['fluid_charge', 'fluid_recovery'].includes(k));
  const nomeM = (m) => `${m.codigoCliente ? m.codigoCliente + ' · ' : ''}${[m.marca, m.modelo].filter(Boolean).join(' ')}`;
  mostrar(`
    <div class="cartao">
      <h1 style="margin-top:0">Intervenção em ${ms.length} máquina${ms.length === 1 ? '' : 's'}</h1>
      <p class="muted" style="margin-top:-6px">${esc(ms[0].clienteNome)}${ctxCliente && ctxCliente.folhaNumero ? ` · Folha de obra <b>${esc(nFO(ctxCliente.folhaNumero))}</b>` : ''}</p>
      <label class="campo"><span>Data da intervenção *</span><input type="date" id="vData" value="${hoje}" max="${hoje}"></label>
      <h3>Tipo de intervenção (igual em todas) *</h3>
      <div class="check-grelha">${TIPOS_V.map(([k, t]) => `<label><input type="checkbox" data-t="${k}"> ${esc(t)}</label>`).join('')}</div>
      <p class="muted" style="margin:6px 0 0">Carga ou recuperação de fluido: registe na própria máquina (os kg são de cada uma).</p>
      <label class="campo oculto" id="vOutroWrap"><span>Descreva a outra intervenção *</span><textarea id="vOutro" maxlength="500" rows="2"></textarea></label>
      <label class="campo"><span>Acrescentar às observações de todas</span><input id="vExtra" maxlength="300" placeholder="opcional"></label>
    </div>
    <div class="cartao">
      <div class="cab-cartao"><h3 style="margin:0">Máquinas</h3><button class="btn btn-peq oculto" type="button" id="vTodasSem">Todas sem fuga</button></div>
      <div id="vMaqs">${ms.map((m, k) => `
        <div class="maq-varias" data-k="${k}">
          <div><b>${esc(nomeM(m))}</b><br><span class="muted">${esc([m.local, m.serie ? 'S/N ' + m.serie : ''].filter(Boolean).join(' · '))}</span></div>
          <div class="check-grelha res-fuga oculto"><label><input type="radio" name="vf${k}" value="0"> Sem fuga</label><label><input type="radio" name="vf${k}" value="1"> Com fuga</label></div>
          <input class="onde-fuga oculto" maxlength="150" placeholder="Onde estava a fuga">
          <p class="muted obs-prev" style="margin:4px 0 0;white-space:pre-wrap"></p>
        </div>`).join('')}</div>
    </div>
    <div class="msg-erro" id="vErro"></div>
    <div class="acoes"><button class="btn" id="vCancelar">Cancelar</button><button class="btn btn-primario" id="vGuardar">Guardar ${ms.length} intervenç${ms.length === 1 ? 'ão' : 'ões'}</button></div>`, textoVoltarLista(), null);
  $('#vCancelar').onclick = () => irPara(null);
  const tipos = () => $$('[data-t]').filter((c) => c.checked).map((c) => c.dataset.t);
  const pedeRes = (t) => t.includes('search_or_leak_detection') || t.includes('accompaniment');
  const linha = (k) => $(`.maq-varias[data-k="${k}"]`);
  const fugaDe = (k) => { const r = $$(`[name="vf${k}"]`).find((x) => x.checked); return r ? r.value === '1' : null; };
  const extra = () => $('#vExtra').value.trim();
  const obsDe = (k, t) => {
    const o = { tipos: t, fuga: pedeRes(t) ? fugaDe(k) : null, fugaLocal: $('.onde-fuga', linha(k)).value.trim(), outro: $('#vOutro').value.trim() };
    return [textoObservacoes(ms[k].codigoCliente, o), extra()].filter(Boolean).join(' ').slice(0, 2000);
  };
  const atualizar = () => {
    const t = tipos();
    $('#vErro').textContent = '';
    $('#vOutroWrap').classList.toggle('oculto', !t.includes('other'));
    $('#vTodasSem').classList.toggle('oculto', !pedeRes(t));
    ms.forEach((m, k) => {
      const l = linha(k);
      $('.res-fuga', l).classList.toggle('oculto', !pedeRes(t));
      $('.onde-fuga', l).classList.toggle('oculto', !((pedeRes(t) && fugaDe(k) === true) || t.includes('leak_repair')));
      $('.obs-prev', l).textContent = t.length ? obsDe(k, t) : '';
    });
  };
  $$('[data-t], #vMaqs input[type=radio]').forEach((c) => c.addEventListener('change', atualizar));
  $$('#vOutro, #vExtra, .onde-fuga').forEach((c) => c.addEventListener('input', atualizar));
  $('#vTodasSem').onclick = () => { ms.forEach((m, k) => { const r = $(`[name="vf${k}"][value="0"]`); if (fugaDe(k) === null) r.checked = true; }); atualizar(); };

  $('#vGuardar').onclick = () => {
    const erro = (x) => { $('#vErro').textContent = x; };
    const t = tipos();
    const data = $('#vData').value ? deIsoLocal($('#vData').value, '12:00') : null;
    if (!data || data > addDias(new Date(), 1)) return erro('Indique a data da intervenção (não pode ser no futuro).');
    if (!t.length) return erro('Escolha pelo menos um tipo de intervenção.');
    if (t.includes('other') && $('#vOutro').value.trim().length < 3) return erro('Descreva a outra intervenção.');
    if (pedeRes(t)) {
      const falta = ms.map((m, k) => (fugaDe(k) === null ? nomeM(m) : null)).filter(Boolean);
      if (falta.length) return erro(`Indique sem fuga ou com fuga em: ${falta.slice(0, 3).join('; ')}${falta.length > 3 ? ` e mais ${falta.length - 3}` : ''}.`);
    }
    comBotao($('#vGuardar'), async () => {
      try {
        const b = writeBatch(db);
        ms.forEach((m, k) => {
          const ref = doc(collection(db, 'intervencoes'));
          b.set(ref, {
            maquinaId: m.id, clienteId: m.clienteId, clienteNome: m.clienteNome, maquina: snapMaquina(m),
            data: Timestamp.fromDate(data), tipos: t, outroDescricao: t.includes('other') ? $('#vOutro').value.trim() : '',
            carga: null, recuperadoKg: 0, destinos: [], destruicaoDescricao: '',
            comentarios: comCodigo(m.codigoCliente, obsDe(k, t)).slice(0, 2000),
            fuga: pedeRes(t) ? fugaDe(k) : null, fugaLocal: $('.onde-fuga', linha(k)).value.trim().slice(0, 150),
            folhaId: ctx.folha || '', folhaNumero: (ctxCliente && ctxCliente.folhaNumero) || '',
            tecnicoUid: sessao.uid, tecnicoNome: sessao.nome || sessao.email,
            aiporEstado: 'Por lançar', emLote: ms.length,
            criadoEm: serverTimestamp(), criadoPor: sessao.uid, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid,
          });
          const mud = mudancaMaquina(m, t, data);
          if (Object.keys(mud).length) b.update(doc(db, 'maquinas', m.id), { ...mud, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        });
        await b.commit();
        toast(`${ms.length} intervenç${ms.length === 1 ? 'ão registada' : 'ões registadas'}. Lance cada uma na AIPOR (As minhas intervenções).`, 'ok');
        selecao = null;
        lista = [];
        irPara(null);
      } catch (e) { erro(erroFirebase(e)); }
    });
  };
}
