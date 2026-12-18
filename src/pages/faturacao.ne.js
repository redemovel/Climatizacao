// Pedido e registo da nota de encomenda (NE): partilhado pela Faturação e pela folha de obra (só o Master).
// Precisa de encomenda.doc.js (htmlPedidoNE, folhaPedidoNE, novoCodigoLink…).

// muda o estado de uma ou várias folhas (uma transação por folha; histórico com utilizador e hora)
async function mudarFolhas(lista, novo, extra, msg) {
  let ok = 0;
  for (const f of lista) {
    const ref = doc(db, 'folhas', f.id);
    try {
      await runTransaction(db, async (tx) => {
        const s = await tx.get(ref);
        const d = s.data();
        if (d.estado !== f.estado) throw Object.assign(new Error(`${nFO(f.numero)} foi alterada entretanto. Atualize a página.`), { code: 'alterada' });
        let aplicar = null;
        if (novo === 'Faturada') {
          const mov = movLibertarFolha(d);
          if (Object.keys(mov).length) aplicar = await aplicarReservas(tx, mov);
        }
        const entrada = { estado: novo, de: d.estado, uid: sessao.uid, nome: sessao.nome || sessao.email, em: Timestamp.now() };
        if (extra.numeroFatura) entrada.nota = 'Fatura ' + extra.numeroFatura;
        tx.update(ref, { ...extra, estado: novo, historico: [...(d.historico || []), entrada], estadoAlteradoEm: serverTimestamp(), atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        if (aplicar) aplicar();
      });
      ok++;
    } catch (e) { toast(erroFirebase(e), 'erro', 6000); }
  }
  if (ok && msg) toast(msg, 'ok');
  return ok;
}


// ---------- Pedido de NE por email (valores do PHC: folhas/{id}/privado/phc, copiados tal como estão) ----------
// lista: folhas do mesmo cliente; cli: ficha do cliente (email); depois(): recarregar a página
async function pedirPorEmail(lista, cli, depois) {
  cli = cli || {};
  const c = abrirModal('Pedir nota de encomenda', '<div class="vazio">A ler os valores das FO no PHC…</div>');
  c.closest('.modal').classList.add('modal-largo');
  const ok = [], erros = [];
  await Promise.all(lista.map(async (f) => {
    let phc = null;
    try { const s = await getDoc(doc(db, 'folhas', f.id, 'privado', 'phc')); if (s.exists()) phc = s.data(); } catch (e) { /* sem valores */ }
    const r = folhaPedidoNE(f, phc);
    if (r.folha) ok.push(r.folha); else erros.push(`${nFO(f.numero)}: ${r.erro}`);
  }));
  ok.sort((a, b) => String(a.numero).localeCompare(String(b.numero)));
  const p = { clienteId: lista[0].clienteId, clienteNome: lista[0].clienteNome, clienteNif: lista[0].clienteNif || cli.nif || '', folhas: ok, total: arred2(ok.reduce((s, f) => s + f.total, 0)), data: new Date() };
  c.innerHTML = `${erros.length ? `<div class="msg-erro" id="pnErros" style="margin-bottom:10px">Ficam de fora:<br>${erros.map(esc).join('<br>')}</div>` : ''}
    ${ok.length ? `<label class="campo"><span>Email do cliente *</span><input type="text" id="pnEmail" inputmode="email" value="${esc(cli.email || lista[0].clienteEmail || '')}" placeholder="email@cliente.pt"></label>
      <p class="muted" style="font-size:.85rem;margin-top:0">Valores tal como estão nas FO do PHC (última leitura da PontePHC). Se alterou alguma FO no PHC há minutos, feche, carregue em ↻ PHC e volte a abrir. Cópia oculta para si.</p>
      <div style="border:1px solid var(--linha);border-radius:8px;max-height:50vh;overflow:auto" id="pnPrev">${htmlPedidoNE(p)}</div>` : ''}
    <div class="msg-erro" id="pnErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button>${ok.length ? `<button class="btn btn-primario" id="pnOk">Enviar (${ok.length} FO · ${esc(eurN(p.total))})</button>` : ''}</div>`;
  if (!ok.length) return;
  $('#pnOk', c).onclick = () => {
    const para = $('#pnEmail', c).value.trim();
    if (!emailValido(para)) { $('#pnErro', c).textContent = 'Indique um email válido (vários: separe com «;»).'; return; }
    comBotao($('#pnOk', c), async () => {
      try {
        // nenhuma destas FO pode estar já noutro pedido à espera de confirmação
        const ab = (await getDocs(query(collection(db, 'pedidosNE'), where('estado', '==', 'A validar'), limit(50)))).docs.map((d) => d.data());
        const dup = ok.filter((f) => ab.some((x) => (x.folhaIds || []).includes(f.id)));
        if (dup.length) { $('#pnErro', c).textContent = `${dup.map((f) => nFO(f.numero)).join(', ')} já estão num pedido à espera de confirmação do PHC.`; return; }
        const codigo = novoCodigoLink();
        const link = linkEncomenda(codigo);
        const em = emailPedidoNE(p, para, link, codigo);
        // Travão: o pedido fica «A validar»; a PontePHC grava primeiro no PHC o que mudou na plataforma, volta a ler cada FO do PHC
        // e só envia o email se os valores forem iguais aos desta pré-visualização (senão: «Recusado», com o motivo).
        await setDoc(doc(db, 'pedidosNE', codigo), { ...p, data: Timestamp.now(), folhaIds: ok.map((f) => f.id), para, estado: 'A validar', notificar: 'nao',
          email: { assunto: em.assunto, html: em.html, texto: em.texto }, criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email });
        tocarCampainha();
        await esperarValidacaoNE(c, codigo, lista.filter((f) => ok.some((x) => x.id === f.id)), para, depois);
      } catch (e) { $('#pnErro', c).textContent = erroFirebase(e); }
    });
  };
}
// Espera pela PontePHC (até 3 min). Enviado → folhas «Aguarda NE»; Recusado → motivo; sem resposta → fica a aguardar
// (a Faturação passa as folhas a «Aguarda NE» quando o pedido aparecer como enviado).
function esperarValidacaoNE(c, codigo, env, para, depois) {
  c.innerHTML = `<div class="vazio" id="pnEspera"><b>A confirmar os valores com o PHC…</b><br><span class="muted">A PontePHC grava no PHC as últimas alterações, volta a ler as FO e só envia o email se os valores forem iguais aos da pré-visualização. Normalmente demora menos de 1 minuto.</span></div>
    <div class="acoes"><button class="btn" data-fechar>Fechar</button></div>`;
  return new Promise((resolve) => {
    let feito = false;
    const fim = async (html) => { if (feito) return; feito = true; clearTimeout(tm); par(); if (html && c.isConnected) c.innerHTML = html; resolve(); };
    const tm = setTimeout(() => fim(`<div class="aviso-concl" id="pnSemResposta"><b>A PontePHC ainda não respondeu.</b> O pedido fica à espera: é enviado quando a ponte confirmar os valores
      (as folhas passam a «Aguarda NE» quando abrir a Faturação). Se os valores tiverem mudado, aparece em Faturação › Pedir NE como recusado.</div><div class="acoes"><button class="btn" data-fechar>Fechar</button></div>`), 180000);
    const par = onSnapshot(doc(db, 'pedidosNE', codigo), async (s) => {
      const d = s.data() || {};
      if (d.estado === 'Enviado') {
        await fim();
        if (c.isConnected) fecharModal();
        await mudarFolhas(env, 'Aguarda NE', { nePedidaEm: Timestamp.now(), nePedidaPor: 'email', nePedidaPara: para }, `Valores confirmados com o PHC: pedido de NE enviado para ${para} (${env.length} FO).`);
        if (depois) await depois();
      } else if (d.estado === 'Recusado') {
        if (feito) return;
        try { await deleteDoc(doc(db, 'pedidosNE', codigo)); } catch (e) { /* fica na lista para dispensar */ }
        await fim(`<div class="msg-erro" id="pnRecusado"><b>Não foi enviado:</b> os valores no PHC não são os da pré-visualização.<br>${esc(d.validacao || '').replace(/\n/g, '<br>')}</div>
          <p class="muted">Os valores da plataforma já foram atualizados com os do PHC. Abra de novo «Pedir NE por email», confira e envie.</p>
          <div class="acoes"><button class="btn" data-fechar>Fechar</button></div>`);
        if (depois) await depois();
      }
    }, () => {});
  });
}
// Pedidos que a ponte confirmou enquanto a página estava fechada: folhas ainda «Revista» → «Aguarda NE»
async function acertarPedidosEnviados(pedidos, folhasRevistas) {
  let n = 0;
  for (const p of pedidos) {
    if (p.estado !== 'Enviado') continue;
    const l = folhasRevistas.filter((f) => (p.folhaIds || []).includes(f.id));
    if (!l.length) continue;
    await mudarFolhas(l, 'Aguarda NE', { nePedidaEm: p.enviadoEm || Timestamp.now(), nePedidaPor: 'email', nePedidaPara: p.para || '' }, '');
    n += l.length;
  }
  return n;
}
function emailPedidoNE(p, para, link, codigo) {
  const nums = p.folhas.map((f) => nFO(f.numero)).join(', ');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:760px;margin:0 auto">
    <div style="padding:14px 16px 0;font-size:14px">
      <p style="margin:0 0 10px">Exmos. Senhores,</p>
      <p style="margin:0 0 10px">Para podermos faturar ${p.folhas.length > 1 ? 'os trabalhos' : 'o trabalho'} (${esc(nums)}), no valor de <b>${esc(eurN(p.total))}</b> s/IVA, pedimos a V. nota de encomenda.</p>
      <p style="margin:14px 0"><a href="${esc(link)}" style="background:${COR_ARPURO};color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:bold;display:inline-block">Enviar a nota de encomenda</a></p>
      <p style="margin:0 0 4px;font-size:13px;color:#475569">No link pode indicar o n.º e anexar o documento (PDF). Também pode responder a este email com a nota de encomenda. Se o botão não funcionar, copie este endereço:<br><span style="word-break:break-all">${esc(link)}</span></p>
    </div>
    ${htmlPedidoNE(p)}
    <div style="padding:0 16px 16px;font-size:14px"><p style="margin:12px 0 0">Com os melhores cumprimentos,<br>Arpuro Climatização</p></div></div>`;
  const texto = `Arpuro Climatização — pedido de nota de encomenda\n\nFolhas de obra: ${nums}\nValor: ${eurN(p.total)} s/IVA\n\nEnviar a nota de encomenda: ${link}\n\nPode também responder a este email com a nota de encomenda.`;
  return { tipo: 'pedidoNE', estado: 'Pendente', para, assunto: (`Pedido de nota de encomenda — ${nums}`.length > 175 ? `Pedido de nota de encomenda — ${nums}`.slice(0, 170).replace(/,[^,]*$/, '') + ' e outras' : `Pedido de nota de encomenda — ${nums}`) + ' — Arpuro Climatização', html, texto, assinaturaPng: '',
    folhaId: '', pedidoNE: codigo, criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email, criadoEm: serverTimestamp() };
}

async function verNE(folhaId, btn) {
  await comBotao(btn, async () => {
    try {
      const s = await getDocs(query(collection(db, 'pedidosNE'), where('folhaIds', 'array-contains', folhaId), limit(5)));
      const p = s.docs.map((d) => d.data()).find((x) => x.anexo);
      if (!p) { toast('Documento não encontrado.', 'erro'); return; }
      const url = await getDownloadURL(sRef(storage, p.anexo.caminho));
      window.open(url, '_blank', 'noopener');
    } catch (e) { toast(erroFirebase(e), 'erro'); }
  });
}


// Registar a NE recebida (n.º, data e, opcional, o documento PDF/imagem). A folha fica «Aguarda NE» com `ne` → «A faturar».
// Se vier de «Revista» (NE já recebida sem pedido), passa primeiro para «Aguarda NE».
// O documento fica no Storage em ne/{código}/… com um pedidosNE «Aplicado» (manual) para o encontrar; o código não fica na folha.
function registarNE(lista, depois) {
  const c = abrirModal('Registar nota de encomenda', `<p style="margin-top:0"><b>${esc(lista[0].clienteNome)}</b></p>
    <div class="grelha-2">
      <label class="campo"><span>N.º da NE *</span><input id="neNum" autocomplete="off" maxlength="60"></label>
      <label class="campo"><span>Data</span><input type="date" id="neData" value="${isoLocal(new Date())}"></label>
    </div>
    <label class="campo"><span>Documento da NE (opcional, PDF ou imagem até 10 MB)</span><input type="file" id="neFich" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"></label>
    ${lista.length === 1
      ? `<div class="campo" id="neFolhas"><span>Folha de obra desta NE</span><div><b>${esc(nFO(lista[0].numero))}</b> <span class="muted">— ${esc((lista[0].descricao || '').split('\n')[0].slice(0, 60))}</span></div><input type="checkbox" data-ne="${esc(lista[0].id)}" checked hidden></div>`
      : `<div class="campo" id="neFolhas"><span>Folhas de obra a que esta NE se aplica (tire o visto às que não são desta NE)</span>
        <label class="interruptor" style="display:flex;margin:6px 0;padding-bottom:6px;border-bottom:1px solid var(--borda,#e3e6ea)"><input type="checkbox" id="neTodas" checked> <b>Todas (<span id="neConta">${lista.length}</span> de ${lista.length})</b></label>${lista.map((f) => `<label class="interruptor" style="display:flex;margin:6px 0"><input type="checkbox" data-ne="${esc(f.id)}" checked> <span><b>${esc(nFO(f.numero))}</b> <span class="muted">— ${esc((f.descricao || '').split('\n')[0].slice(0, 60))}</span></span></label>`).join('')}</div>`}
    <div class="msg-erro" id="neErro"></div>
    <div class="acoes"><button class="btn" data-fechar>Cancelar</button><button class="btn btn-primario" id="neOk">Registar</button></div>`);
  // marcar / desmarcar todas
  const nTodas = c.querySelector('#neTodas');
  if (nTodas) {
    const vistos = () => [...c.querySelectorAll('[data-ne]')];
    const acertar = () => { const n = vistos().filter((x) => x.checked).length; c.querySelector('#neConta').textContent = n; nTodas.checked = n === vistos().length; nTodas.indeterminate = n > 0 && n < vistos().length; };
    nTodas.onchange = () => { vistos().forEach((x) => { x.checked = nTodas.checked; }); acertar(); };
    vistos().forEach((x) => x.addEventListener('change', acertar));
  }
  $('#neOk', c).onclick = () => {
    const numero = $('#neNum', c).value.trim();
    const sel = lista.filter((f) => $$('[data-ne]', c).some((x) => x.checked && x.dataset.ne === f.id));
    const fich = $('#neFich', c).files[0] || null;
    if (!numero) { $('#neErro', c).textContent = 'Indique o n.º da nota de encomenda.'; return; }
    if (!sel.length) { $('#neErro', c).textContent = 'Deixe o visto em pelo menos uma folha de obra (a NE tem de ficar numa folha).'; return; }
    if (fich && (fich.size > 10 * 1024 * 1024 || !/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/.test(fich.type))) { $('#neErro', c).textContent = 'O documento tem de ser PDF ou imagem, até 10 MB.'; return; }
    comBotao($('#neOk', c), async () => {
      try {
        let temAnexo = false;
        if (fich) {
          const codigo = novoCodigoLink();
          const caminho = `ne/${codigo}/${Date.now()}-${fich.name.replace(/[^\w.\-]+/g, '_').slice(-80) || 'nota-encomenda'}`;
          await uploadBytesResumable(sRef(storage, caminho), fich, { contentType: fich.type });
          await setDoc(doc(db, 'pedidosNE', codigo), { estado: 'Aplicado', manual: true, clienteId: sel[0].clienteId, clienteNome: sel[0].clienteNome, folhaIds: sel.map((f) => f.id),
            folhas: [], total: 0, neNumero: numero, anexo: { caminho, nome: fich.name.slice(0, 150), tipo: fich.type, tamanho: fich.size }, notificar: 'nao',
            criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email, aplicadoEm: serverTimestamp(), aplicadoPor: sessao.uid });
          temAnexo = true;
        }
        const ne = { numero, data: Timestamp.fromDate(deIsoLocal($('#neData', c).value || isoLocal(new Date()))), registadaEm: Timestamp.now(), uid: sessao.uid, temAnexo };
        const revistas = sel.filter((f) => f.estado === 'Revista');
        if (revistas.length) await mudarFolhas(revistas, 'Aguarda NE', { nePedidaEm: Timestamp.now(), nePedidaPor: 'manual' }, '');
        const b = writeBatch(db);
        for (const f of sel) b.update(doc(db, 'folhas', f.id), { ne, atualizadoEm: serverTimestamp(), atualizadoPor: sessao.uid });
        await b.commit();
        fecharModal();
        toast(`NE ${numero} registada em ${sel.length} folha${sel.length > 1 ? 's' : ''}: pronta${sel.length > 1 ? 's' : ''} a faturar no PHC.`, 'ok', 5000);
        if (depois) await depois();
      } catch (e) { $('#neErro', c).textContent = erroFirebase(e); }
    });
  };
}

// «Já pedi a NE (sem email)» e «Voltar a por pedir»
async function nePedidaSemEmail(lista, depois) {
  await mudarFolhas(lista, 'Aguarda NE', { nePedidaEm: Timestamp.now(), nePedidaPor: 'manual' }, `${lista.length} folha${lista.length > 1 ? 's' : ''} a aguardar NE.`);
  if (depois) await depois();
}
async function voltarPorPedir(f, depois) {
  if (!(await confirmar(`Voltar ${nFO(f.numero)} a «por pedir NE»?`, { ok: 'Voltar' }))) return;
  await mudarFolhas([f], 'Revista', { nePedidaEm: null, nePedidaPor: null, ne: null }, 'A NE volta a estar por pedir.');
  if (depois) await depois();
}
