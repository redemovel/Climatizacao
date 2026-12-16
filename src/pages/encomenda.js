// Página pública do pedido de nota de encomenda: o cliente abre o link do email (sem conta), vê as folhas com os valores,
// e envia o n.º da NE e/ou o documento (PDF ou imagem). Só lê pedidosNE/{código de 32 caracteres}; as regras só deixam
// marcar «visto» e responder uma vez, enquanto estiver «Enviado». O anexo vai para o Storage em ne/{código}/… (só o Master lê).
const codigo = new URLSearchParams(location.search).get('c') || '';
let ped = null;
const MAX_ANEXO = 10 * 1024 * 1024;

async function carregarPedido() {
  const box = $('#ne');
  if (!/^[A-Za-z0-9]{32}$/.test(codigo)) { box.innerHTML = '<div class="vazio">Link inválido. Confirme o endereço recebido por email.</div>'; return; }
  try {
    const s = await getDoc(doc(db, 'pedidosNE', codigo));
    if (!s.exists()) { box.innerHTML = '<div class="vazio">Este pedido não existe ou foi retirado.</div>'; return; }
    ped = s.data();
    if (['A validar', 'Recusado'].includes(ped.estado)) { box.innerHTML = '<div class="vazio">Este pedido ainda não está disponível. Tente de novo daqui a alguns minutos.</div>'; return; }
    render();
    if (!ped.vistoEm) updateDoc(doc(db, 'pedidosNE', codigo), { vistoEm: serverTimestamp() }).catch(() => {});
  } catch (e) { box.innerHTML = `<div class="vazio">Não foi possível abrir o pedido (${esc(erroFirebase(e))}).</div>`; }
}

function render() {
  const p = ped;
  const respondido = ['Respondido', 'Aplicado'].includes(p.estado);
  const estado = respondido ? `<div class="prop-estado ok" id="neFeito">Recebemos a nota de encomenda${p.neNumero ? ' <b>' + esc(p.neNumero) + '</b>' : ''}${p.anexo ? ' (documento anexado)' : ''}. Obrigado!</div>`
    : p.estado === 'Anulado' ? '<div class="prop-estado">Este pedido foi retirado. Contacte-nos se tiver dúvidas.</div>' : '';
  $('#ne').innerHTML = `${estado}
    ${p.estado === 'Enviado' ? `<div class="cartao nao-imprimir" id="neForm">
      <h2 style="margin:0 0 8px;font-size:1.05rem">Enviar a nota de encomenda</h2>
      <label class="campo"><span>N.º da nota de encomenda</span><input id="nNum" maxlength="60" autocomplete="off"></label>
      <label class="campo"><span>Documento da nota de encomenda (PDF ou imagem, até 10 MB)</span><input type="file" id="nFich" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"></label>
      <label class="campo"><span>O seu nome *</span><input id="nNome" autocomplete="name" maxlength="120"></label>
      <label class="campo"><span>Observações</span><textarea id="nNota" maxlength="1000"></textarea></label>
      <p class="muted" style="font-size:.85rem;margin:0 0 8px">Indique o n.º da nota de encomenda, anexe o documento, ou ambos.</p>
      <div class="msg-erro" id="nErro"></div>
      <div class="acoes"><button class="btn btn-primario" id="nEnviar">Enviar</button></div></div>` : ''}
    <div class="prop-acoes nao-imprimir"><button class="btn" id="btnImprimir">Imprimir / PDF</button></div>
    <div class="prop-folha">${htmlPedidoNE(p)}</div>
    <p class="muted nao-imprimir" style="text-align:center;font-size:.85rem">Dúvidas? Responda ao email que recebeu ou contacte a Arpuro.</p>`;
  $('#btnImprimir').onclick = () => window.print();
  if (p.estado === 'Enviado') $('#nEnviar').onclick = enviar;
}

function enviar() {
  const erro = (m) => { $('#nErro').textContent = m; };
  const numero = $('#nNum').value.trim().slice(0, 60);
  const nome = $('#nNome').value.trim();
  const fich = $('#nFich').files[0] || null;
  if (!numero && !fich) return erro('Indique o n.º da nota de encomenda ou anexe o documento.');
  if (nome.length < 2) return erro('Indique o seu nome.');
  if (fich && fich.size > MAX_ANEXO) return erro('O documento tem mais de 10 MB.');
  if (fich && !/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/.test(fich.type)) return erro('O documento tem de ser PDF ou imagem (JPG, PNG).');
  erro('');
  comBotao($('#nEnviar'), async () => {
    try {
      let anexo = null;
      if (fich) {
        const nomeSeg = fich.name.replace(/[^\w.\-]+/g, '_').slice(-80) || 'nota-encomenda';
        const caminho = `ne/${codigo}/${Date.now()}-${nomeSeg}`;
        await uploadBytesResumable(sRef(storage, caminho), fich, { contentType: fich.type });
        anexo = { caminho, nome: fich.name.slice(0, 150), tipo: fich.type, tamanho: fich.size };
      }
      const alt = { estado: 'Respondido', neNumero: numero, respostaNome: nome.slice(0, 120), respostaNota: $('#nNota').value.trim().slice(0, 1000), anexo, respondidoEm: serverTimestamp(), notificar: 'sim' };
      await updateDoc(doc(db, 'pedidosNE', codigo), alt);
      ped = { ...ped, ...alt, respondidoEm: Timestamp.now() };
      render();
      toast('Nota de encomenda enviada. Obrigado!', 'ok', 6000);
      window.scrollTo(0, 0);
    } catch (e) { erro('Não foi possível enviar (' + erroFirebase(e) + '). Tente de novo ou responda ao email com a nota de encomenda.'); }
  });
}

carregarPedido();
