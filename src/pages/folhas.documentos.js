// Documentos da folha de obra (Firebase Storage): fotografia de uma peça, manual de instruções, projeto, PDF, Word, Excel…
// O ficheiro vai para Storage em folhas/{folha}/{documento}/{nome}; a ficha (nome, tipo, tamanho, quem juntou) fica no
// Firestore em folhas/{folha}/documentos/{documento}. Lê quem vê a folha; junta quem vê a folha (com a folha aberta);
// apaga o autor ou o escritório. Só declarações de funções.

function docsMaxMB() { return 25; }
function tipoPorExtensao(nome) {
  const ext = (String(nome).split('.').pop() || '').toLowerCase();
  return ({
    pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp', gif: 'image/gif',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
    dwg: 'application/acad', dxf: 'application/dxf', mp4: 'video/mp4', mov: 'video/quicktime', msg: 'application/vnd.ms-outlook', eml: 'message/rfc822',
  })[ext] || '';
}
function iconeDoc(tipo, nome) {
  const t = String(tipo), e = (String(nome).split('.').pop() || '').toUpperCase().slice(0, 4);
  if (t.startsWith('image/')) return '🖼️';
  if (t === 'application/pdf') return 'PDF';
  if (/word/.test(t)) return 'DOC';
  if (/excel|sheet|csv/.test(t)) return 'XLS';
  if (/powerpoint|presentation/.test(t)) return 'PPT';
  if (t.startsWith('video/')) return '🎞️';
  return e || 'FIC';
}
function fmtTamanho(b) {
  if (b >= 1048576) return (b / 1048576).toLocaleString('pt-PT', { maximumFractionDigits: 1 }) + ' MB';
  return Math.max(1, Math.round(b / 1024)).toLocaleString('pt-PT') + ' KB';
}
function nomeSeguro(nome) {
  const n = normalizar(nome).replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (n || 'ficheiro').slice(-80);
}
function podeDocs(f) {
  if (tecnico) return f.tecnicoUid === sessao.uid && !ESTADOS_MASTER.includes(f.estado);
  if (sessao.perfil === 'master') return f.estado !== 'Faturada' && f.estado !== 'Anulada';
  return staff && !ESTADOS_MASTER.includes(f.estado);
}
function htmlDocumentos(f) {
  const pode = podeDocs(f);
  return `<div class="cartao" id="cartaoDocs">
    <div class="cab-cartao"><h3>Documentos</h3>${pode ? `<label class="btn btn-peq btn-primario" id="btnDoc">+ Documento<input type="file" id="inDoc" multiple hidden></label>` : ''}</div>
    <p class="muted" style="margin:-4px 0 8px">Fotografias de peças, manuais, projetos, PDF, Word, Excel… (até ${docsMaxMB()} MB cada).</p>
    <div id="docsProg"></div>
    <ul class="docs-lista" id="docsLista"><li class="muted">A carregar…</li></ul>
  </div>`;
}
async function carregarDocumentos(f) {
  const el = $('#docsLista');
  if (!el) return;
  try {
    const s = await getDocs(query(collection(db, 'folhas', f.id, 'documentos'), orderBy('criadoEm', 'desc'), limit(100)));
    const docs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!$('#docsLista')) return;
    el.innerHTML = docs.length ? docs.map((d) => `<li data-doc="${esc(d.id)}">
        <span class="doc-ico">${esc(iconeDoc(d.tipo, d.nome))}</span>
        <span class="doc-info"><a href="#" data-abrir-doc="${esc(d.id)}">${esc(d.nome)}</a>
          <span class="muted">${esc(fmtTamanho(d.tamanho || 0))} · ${esc(d.criadoPorNome || '')} · ${esc(fmtDataHora(d.criadoEm))}</span>
          ${d.descricao ? `<span class="muted">${esc(d.descricao)}</span>` : ''}</span>
        ${podeDocs(f) && (staff || d.criadoPor === sessao.uid) ? `<button class="lixo" data-apagar-doc="${esc(d.id)}" aria-label="Apagar">✕</button>` : ''}
      </li>`).join('') : '<li class="muted">Sem documentos.</li>';
    $$('[data-abrir-doc]', el).forEach((a) => a.onclick = (ev) => {
      ev.preventDefault();
      const d = docs.find((x) => x.id === a.dataset.abrirDoc);
      // abrir já a janela (o iPhone bloqueia janelas abertas depois de esperar) e depois apontar para o ficheiro
      const jan = window.open('', '_blank');
      getDownloadURL(sRef(storage, d.caminho)).then((url) => {
        if (jan) jan.location.href = url; else location.href = url;
      }).catch((e) => { if (jan) jan.close(); toast(erroStorage(e), 'erro'); });
    });
    $$('[data-apagar-doc]', el).forEach((b) => b.onclick = async () => {
      const d = docs.find((x) => x.id === b.dataset.apagarDoc);
      if (!(await confirmar(`Apagar o documento «${d.nome}»?`, { ok: 'Apagar', perigo: true }))) return;
      try {
        await deleteObject(sRef(storage, d.caminho)).catch((e) => { if (e.code !== 'storage/object-not-found') throw e; });
        await deleteDoc(doc(db, 'folhas', f.id, 'documentos', d.id));
        toast('Documento apagado.', 'ok');
        carregarDocumentos(f);
      } catch (e) { toast(erroStorage(e), 'erro'); }
    });
  } catch (e) { el.innerHTML = `<li class="muted">${esc(erroFirebase(e))}</li>`; }
}
function erroStorage(e) {
  const c = (e && e.code) || '';
  if (c === 'storage/unauthorized') return 'Sem permissão para este ficheiro.';
  if (c === 'storage/quota-exceeded') return 'Espaço de ficheiros esgotado: avise o Master.';
  if (c === 'storage/unknown' || c === 'storage/retry-limit-exceeded') return 'Falhou a ligação ao armazenamento de ficheiros. Tente de novo.';
  if (c === 'storage/canceled') return 'Envio cancelado.';
  return c.startsWith('storage/') ? 'Erro nos ficheiros: ' + (e.message || c) : erroFirebase(e);
}
function ligarDocumentos(f) {
  carregarDocumentos(f);
  const inp = $('#inDoc');
  if (!inp) return;
  inp.onchange = async () => {
    const fichs = [...inp.files];
    inp.value = '';
    if (!fichs.length) return;
    const grandes = fichs.filter((x) => x.size > docsMaxMB() * 1048576);
    if (grandes.length) { toast(`Maior que ${docsMaxMB()} MB: ${grandes.map((x) => x.name).join(', ')}`, 'erro', 6000); }
    const proibido = (x) => /\.(html?|xhtml|svg|js|mjs|exe|bat|cmd|ps1|vbs|msi|scr)$/i.test(x.name) || /text\/html|javascript|image\/svg/i.test(x.type);
    if (fichs.some(proibido)) toast(`Tipo de ficheiro não aceite: ${fichs.filter(proibido).map((x) => x.name).join(', ')}`, 'erro', 6000);
    const ok = fichs.filter((x) => x.size <= docsMaxMB() * 1048576 && x.size > 0 && !proibido(x));
    if (!ok.length) return;
    const descricao = ok.length === 1 ? await perguntarDescricaoDoc(ok[0].name) : '';
    if (descricao === null) return;
    const prog = $('#docsProg');
    let feitos = 0;
    for (const fi of ok) {
      const ref = doc(collection(db, 'folhas', f.id, 'documentos'));
      const nome = fi.name.slice(0, 150);
      const tipo = fi.type || tipoPorExtensao(fi.name) || 'application/octet-stream';
      const caminho = `folhas/${f.id}/${ref.id}/${nomeSeguro(fi.name)}`;
      if (prog) prog.innerHTML = `<p class="muted" style="margin:0 0 4px">A enviar ${esc(nome)}…</p><div class="barra-prog"><div style="width:0%"></div></div>`;
      try {
        await new Promise((resolve, reject) => {
          const tarefa = uploadBytesResumable(sRef(storage, caminho), fi, { contentType: tipo, customMetadata: { criadoPor: sessao.uid, folhaId: f.id, nome } });
          tarefa.on('state_changed', (sn) => {
            const b = $('#docsProg .barra-prog > div');
            if (b && sn.totalBytes) b.style.width = Math.round(100 * sn.bytesTransferred / sn.totalBytes) + '%';
          }, reject, resolve);
        });
        try {
          await setDoc(ref, { nome, tipo, tamanho: fi.size, caminho, descricao: (descricao || '').slice(0, 200),
            criadoEm: serverTimestamp(), criadoPor: sessao.uid, criadoPorNome: sessao.nome || sessao.email });
        } catch (e) { deleteObject(sRef(storage, caminho)).catch(() => {}); throw e; }
        feitos++;
      } catch (e) { toast(`${nome}: ${erroStorage(e)}`, 'erro', 6000); }
    }
    if (prog) prog.innerHTML = '';
    if (feitos) toast(feitos === 1 ? 'Documento juntado à folha.' : `${feitos} documentos juntados à folha.`, 'ok');
    carregarDocumentos(f);
  };
}
function perguntarDescricaoDoc(nome) {
  return new Promise((resolve) => {
    let feito = false;
    const acabar = (v) => { if (!feito) { feito = true; resolve(v); } };
    abrirModal('Documento', `<p style="margin-top:0"><b>${esc(nome)}</b></p>
      <label class="campo"><span>Descrição (opcional)</span><input id="docDesc" maxlength="200" placeholder="ex.: manual da unidade exterior"></label>
      <div class="acoes"><button class="btn" id="docCanc">Cancelar</button><button class="btn btn-primario" id="docOk">Enviar</button></div>`, { aoFechar: () => acabar(null) });
    $('#docOk').onclick = () => { const v = $('#docDesc').value.trim(); acabar(v); fecharModal(); };
    $('#docCanc').onclick = () => { acabar(null); fecharModal(); };
  });
}
