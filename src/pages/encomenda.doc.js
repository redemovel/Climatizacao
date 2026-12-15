// Pedido de nota de encomenda (NE) tal como o cliente o vê: folhas de obra com os valores do PHC (folhas/{id}/privado/phc).
// Partilhado pela página pública «encomenda» e por «faturacao». Os valores são copiados do PHC tal como estão: nada se recalcula.
const eurN = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const qtdN = (v) => (Number(v) || 0).toLocaleString('pt-PT', { maximumFractionDigits: 3 });
const arred2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
function novoCodigoLink() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => a[x % a.length]).join('');
}
function linkEncomenda(codigo) { return new URL('encomenda' + (ENV === 'dev' ? '-dev' : '') + '.html?c=' + codigo, location.href).href; }
// folha da plataforma + privado/phc → linha do pedido; devolve { folha } ou { erro }
function folhaPedidoNE(f, phc) {
  if (!phc || !Array.isArray(phc.linhas)) return { erro: 'ainda sem valores do PHC (a FO ainda não foi lida da PontePHC)' };
  const linhas = phc.linhas.map((l) => ({ ref: String(l.ref || ''), descricao: String(l.descricao || ''), qtd: Number(l.qtd) || 0, preco: Number(l.preco) || 0, total: arred2(l.total) }));
  const soma = arred2(linhas.reduce((s, l) => s + l.total, 0));
  const total = arred2(phc.totalVenda);
  if (Math.abs(soma - total) >= 0.005) return { erro: `as linhas somam ${eurN(soma)} mas o total da FO no PHC é ${eurN(total)} — confira a FO no PHC` };
  if (!(total > 0)) return { erro: 'total da FO no PHC é 0 €' };
  return { folha: { id: f.id, numero: f.numero, data: f.dataPrevista || null, tecnico: f.tecnicoNome || '', descricao: String(f.descricao || '').slice(0, 600), linhas, total } };
}
function htmlPedidoNE(p) {
  const e = esc;
  const th = 'style="text-align:left;padding:5px 4px;border-bottom:2px solid #008689;font-size:11px;color:#475569;font-weight:600"';
  const thr = 'style="text-align:right;padding:5px 4px;border-bottom:2px solid #008689;font-size:11px;color:#475569;font-weight:600;white-space:nowrap"';
  const td = 'style="padding:5px 4px;border-bottom:1px solid #e2e8f0;font-size:12px;vertical-align:top"';
  const tdn = 'style="padding:5px 4px;border-bottom:1px solid #e2e8f0;font-size:12px;vertical-align:top;text-align:right;white-space:nowrap"';
  // preço unitário só quando bate com o total da linha do PHC (senão houve desconto na linha: mostra-se só o total)
  const pu = (l) => (Math.abs(arred2(l.qtd * l.preco) - l.total) < 0.005 ? e(eurN(l.preco)) : '');
  return `<div class="doc-ne" style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:760px;margin:0 auto;background:#fff">
    ${cabecalhoEmail('Pedido de nota de encomenda')}
    <div style="padding:14px 16px">
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:12px"><tr>
        <td style="vertical-align:top;padding:0 8px 0 0"><div style="color:#64748b;font-size:12px">Cliente</div><b>${e(p.clienteNome)}</b>${p.clienteNif ? `<br>NIF ${e(p.clienteNif)}` : ''}</td>
        <td style="vertical-align:top;text-align:right;white-space:nowrap"><div style="color:#64748b;font-size:12px">Data</div>${e(fmtData(p.data || new Date()))}</td></tr></table>
      <p style="margin:0 0 12px;font-size:13px">Para podermos faturar ${p.folhas.length > 1 ? 'os trabalhos abaixo' : 'o trabalho abaixo'}, pedimos a V. nota de encomenda.</p>
      ${p.folhas.map((f) => `<div style="margin:0 0 14px">
        <div style="background:#e6f4f4;padding:6px 8px;font-size:13px"><b>FO ${e(String(f.numero || '').replace(/^FO-\d{4}-0*/, ''))}</b> · ${e(f.data ? fmtData(f.data) : '—')}${f.tecnico ? ' · ' + e(f.tecnico) : ''}</div>
        ${f.descricao ? `<div style="font-size:12px;color:#334155;padding:6px 8px;white-space:pre-wrap">${e(f.descricao)}</div>` : ''}
        <table style="width:100%;border-collapse:collapse">
          <tr><th ${th}>Ref.</th><th ${th}>Descrição</th><th ${thr}>Qtd.</th><th ${thr}>Preço un.</th><th ${thr}>Total</th></tr>
          ${f.linhas.map((l) => `<tr><td ${td}>${e(l.ref)}</td><td ${td}>${e(l.descricao)}</td><td ${tdn}>${e(qtdN(l.qtd))}</td><td ${tdn}>${pu(l)}</td><td ${tdn}>${e(eurN(l.total))}</td></tr>`).join('')}
          <tr><td colspan="4" style="padding:6px 4px;text-align:right;font-size:12px;font-weight:bold">Total FO s/IVA</td><td style="padding:6px 4px;text-align:right;font-size:12px;font-weight:bold;white-space:nowrap">${e(eurN(f.total))}</td></tr>
        </table></div>`).join('')}
      <table style="margin:6px 0 0 auto;border-collapse:collapse"><tr><td style="padding:8px 12px;background:#008689;color:#fff;font-size:14px;font-weight:bold">Total s/IVA</td>
        <td style="padding:8px 12px;background:#008689;color:#fff;font-size:14px;font-weight:bold;text-align:right;white-space:nowrap">${e(eurN(p.total))}</td></tr></table>
      <p style="margin:10px 0 0;font-size:11px;color:#64748b">Valores sem IVA, iguais aos das folhas de obra. Na fatura acresce o IVA à taxa legal (ou autoliquidação, quando aplicável).</p>
      <p style="margin:14px 0 0;font-size:11px;color:#64748b">ARPURO &amp; REDEMÓVEL, LDA · NIF 503198749 · São João da Madeira</p>
    </div></div>`;
}
