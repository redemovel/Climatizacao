// Fotos da obra (sem Firebase Storage): cada foto é reduzida no telemóvel (máx. 1600 px, JPEG) e guardada
// num documento próprio em folhas/{id}/fotos/{fotoId} (limite do Firestore: 1 MB por documento; aqui ≤ 700 KB).
// Lidas só quando se abre a folha (uma leitura por foto). Máximo de FOTOS_MAX por folha.

function fotosMax() { return 20; }
function htmlFotos(f) {
  const pode = podeRegistarTrabalho(f);
  return `<div class="cartao" id="cartaoFotos">
    <div class="cab-cartao"><h3>Fotos</h3>${pode ? `<label class="btn btn-peq btn-primario" id="btnFoto">+ Foto<input type="file" id="inFoto" accept="image/*" capture="environment" multiple hidden></label>` : ''}</div>
    <div class="fotos-grelha" id="fotosGrelha"><p class="muted" style="margin:0">A carregar…</p></div>
  </div>`;
}

// reduz a imagem até caber no limite (lado maior 1600 px; baixa a qualidade e o tamanho se for preciso)
async function reduzirFoto(ficheiro) {
  const url = URL.createObjectURL(ficheiro);
  try {
    const img = await new Promise((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => erro(new Error('imagem')); i.src = url; });
    for (const [lado, q] of [[1600, 0.75], [1600, 0.6], [1280, 0.6], [1024, 0.55], [800, 0.5]]) {
      const k = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const dados = c.toDataURL('image/jpeg', q);
      if (dados.length <= 700000) return { imagem: dados, largura: c.width, altura: c.height };
    }
    throw new Error('A foto é demasiado grande.');
  } finally { URL.revokeObjectURL(url); }
}

async function carregarFotos(f) {
  const el = $('#fotosGrelha');
  if (!el) return;
  const pode = podeRegistarTrabalho(f);
  try {
    const s = await getDocs(query(collection(db, 'folhas', f.id, 'fotos'), orderBy('criadoEm'), limit(fotosMax())));
    const fotos = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    window.__fotos = fotos;
    el.innerHTML = fotos.length ? fotos.map((x, i) => `<figure class="foto-mini">
        <img src="${esc(x.imagem)}" alt="Foto ${i + 1}" data-foto="${i}" loading="lazy">
        <figcaption>${esc(x.legenda || fmtDataHora(x.criadoEm))}${pode && (staff || x.criadoPor === sessao.uid) ? ` <button class="lixo" data-apagar-foto="${esc(x.id)}" aria-label="Apagar foto">✕</button>` : ''}</figcaption></figure>`).join('')
      : '<p class="muted" style="margin:0">Sem fotos.</p>';
    $$('[data-foto]', el).forEach((im) => im.onclick = () => {
      const x = fotos[+im.dataset.foto];
      abrirModal(x.legenda || 'Foto', `<img src="${esc(x.imagem)}" alt="" style="width:100%;height:auto;border-radius:8px">
        <p class="muted">${esc(fmtDataHora(x.criadoEm))} · ${esc(x.nome || '')}</p>`);
    });
    $$('[data-apagar-foto]', el).forEach((b) => b.onclick = async () => {
      if (!(await confirmar('Apagar esta foto?', { ok: 'Apagar', perigo: true }))) return;
      try { await deleteDoc(doc(db, 'folhas', f.id, 'fotos', b.dataset.apagarFoto)); toast('Foto apagada.', 'ok'); carregarFotos(f); }
      catch (e) { toast(erroFirebase(e), 'erro'); }
    });
    const inp = $('#inFoto');
    if (inp) inp.onchange = async () => {
      const lista = [...inp.files];
      inp.value = '';
      if (!lista.length) return;
      if (fotos.length + lista.length > fotosMax()) { toast(`No máximo ${fotosMax()} fotos por folha.`, 'erro'); return; }
      const legenda = lista.length === 1 ? ((await perguntarLegenda()) ?? '') : '';
      let n = 0;
      for (const fi of lista) {
        try {
          el.insertAdjacentHTML('afterbegin', '<p class="muted" id="fotoAEnviar" style="margin:0 0 6px">A enviar foto…</p>');
          const r = await reduzirFoto(fi);
          await setDoc(doc(collection(db, 'folhas', f.id, 'fotos')), { ...r, legenda: legenda.slice(0, 120), criadoEm: serverTimestamp(), criadoPor: sessao.uid, nome: sessao.nome || sessao.email });
          n++;
        } catch (e) { toast(e.code ? erroFirebase(e) : e.message, 'erro'); }
        finally { if ($('#fotoAEnviar')) $('#fotoAEnviar').remove(); }
      }
      if (n) toast(n === 1 ? 'Foto guardada.' : `${n} fotos guardadas.`, 'ok');
      carregarFotos(f);
    };
  } catch (e) { el.innerHTML = `<p class="muted" style="margin:0">${esc(erroFirebase(e))}</p>`; }
}

function perguntarLegenda() {
  return new Promise((ok) => {
    abrirModal('Legenda da foto', `<label class="campo"><span>Opcional (ex.: «antes», «unidade exterior»)</span><input id="fotoLegenda" maxlength="120" autocomplete="off"></label>
      <div class="acoes"><button class="btn" id="fotoSemLeg">Sem legenda</button><button class="btn btn-primario" id="fotoComLeg">Guardar</button></div>`, { aoFechar: () => ok('') });
    $('#fotoLegenda').focus();
    $('#fotoSemLeg').onclick = () => { fecharModal(); ok(''); };
    $('#fotoComLeg').onclick = () => { const v = $('#fotoLegenda').value.trim(); fecharModal(); ok(v); };
  });
}
