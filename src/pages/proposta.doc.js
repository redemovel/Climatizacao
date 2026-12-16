// Documento da proposta (orçamento) tal como o cliente o vê. Partilhado pela página pública «proposta» e por «orcamentos».
// Sem custos nem margens: só o que vai para o cliente.
function totalLinha(l) { return Math.round((Number(l.qtd) || 0) * (Number(l.preco) || 0) * (1 - (Number(l.desconto) || 0) / 100) * 100) / 100; }
function totaisProposta(linhas, ivaTaxa) {
  const base = Math.round((linhas || []).reduce((s, l) => s + totalLinha(l), 0) * 100) / 100;
  const iva = Math.round(base * (Number(ivaTaxa) || 0)) / 100;
  return { base, iva, total: Math.round((base + iva) * 100) / 100 };
}
const notaIva = (p) => (p.ivaRegime === 'autoliq' ? 'IVA em autoliquidação' : 'IVA incluído');
const eurP = (v) => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const qtdP = (v) => (Number(v) || 0).toLocaleString('pt-PT', { maximumFractionDigits: 3 });

function htmlProposta(p) {
  if (p.formato === 'arp') return htmlPropostaARP(p);
  const e = esc;
  const t = totaisProposta(p.linhas, p.ivaTaxa);
  const temDesc = (p.linhas || []).some((l) => Number(l.desconto));
  const th = 'style="text-align:left;padding:6px 4px;border-bottom:2px solid #008689;font-size:12px;color:#475569;font-weight:600"';
  const td = 'style="padding:6px 4px;border-bottom:1px solid #e2e8f0;font-size:13px;vertical-align:top"';
  const tdn = 'style="padding:6px 4px;border-bottom:1px solid #e2e8f0;font-size:13px;vertical-align:top;text-align:right;white-space:nowrap"';
  return `<div class="doc-proposta" style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:760px;margin:0 auto;background:#fff">
    ${cabecalhoEmail('Proposta ' + p.numero)}
    <div style="padding:16px 18px">
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px"><tr>
        <td style="vertical-align:top;padding:0 8px 0 0"><div style="color:#64748b;font-size:12px">Cliente</div><b>${e(p.clienteNome)}</b>${p.clienteNif ? `<br>NIF ${e(p.clienteNif)}` : ''}
          ${p.morada ? `<br>${e(p.morada)}` : ''}${p.localidade ? `<br>${e([p.codigoPostal, p.localidade].filter(Boolean).join(' '))}` : ''}</td>
        <td style="vertical-align:top;text-align:right;white-space:nowrap"><div style="color:#64748b;font-size:12px">Data</div>${e(p.data ? fmtData(p.data) : fmtData(new Date()))}
          <div style="color:#64748b;font-size:12px;margin-top:6px">Válida até</div>${e(p.validade ? fmtData(p.validade) : '—')}</td></tr></table>
      ${p.assunto ? `<p style="margin:0 0 12px;font-size:15px"><b>${e(p.assunto)}</b></p>` : ''}
      ${p.introducao ? `<p style="margin:0 0 12px;font-size:13px;white-space:pre-wrap">${e(p.introducao)}</p>` : ''}
      <table style="width:100%;border-collapse:collapse">
        <tr><th ${th}>Descrição</th><th ${th} style="text-align:right">Qtd.</th><th ${th} style="text-align:right">Preço</th>${temDesc ? `<th ${th} style="text-align:right">Desc.</th>` : ''}<th ${th} style="text-align:right">Total</th></tr>
        ${(p.linhas || []).map((l) => `<tr><td ${td}>${e(l.descricao)}${l.ref ? `<br><span style="font-size:11px;color:#64748b">${e(l.ref)}</span>` : ''}</td>
          <td ${tdn}>${e(qtdP(l.qtd))} ${e(l.unidade || '')}</td><td ${tdn}>${e(eurP(l.preco))}</td>${temDesc ? `<td ${tdn}>${Number(l.desconto) ? e(qtdP(l.desconto)) + '%' : ''}</td>` : ''}<td ${tdn}>${e(eurP(totalLinha(l)))}</td></tr>`).join('')}
      </table>
      <table style="margin:10px 0 0 auto;border-collapse:collapse;font-size:13px">
        <tr><td style="padding:3px 12px 3px 0;color:#475569">Total sem IVA</td><td style="text-align:right">${e(eurP(t.base))}</td></tr>
        <tr><td style="padding:3px 12px 3px 0;color:#475569">IVA ${e(qtdP(p.ivaTaxa))}%</td><td style="text-align:right">${e(eurP(t.iva))}</td></tr>
        <tr><td style="padding:6px 12px 3px 0;font-size:15px"><b>Total</b></td><td style="text-align:right;font-size:15px;padding-top:6px"><b>${e(eurP(t.total))}</b></td></tr>
      </table>
      ${p.condicoes ? `<div style="margin-top:16px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:12px;color:#334155"><b>Condições</b><div style="white-space:pre-wrap;margin-top:4px">${e(p.condicoes)}</div></div>` : ''}
      <p style="margin:18px 0 0;font-size:11px;color:#64748b">ARPURO &amp; REDEMÓVEL, LDA · NIF 503198749 · São João da Madeira</p>
    </div></div>`;
}

// ===================== Formato «ARP» (igual às propostas da ferramenta Arpuro Orçamentos) =====================
// Tipologias e textos de base (os mesmos da ferramenta anterior). Preços e custos nunca vêm daqui.
const TIPOLOGIAS_ORC = {
  INS: { label: 'Instalação', prefixo: 'ARP-INS', dias: 8, garantia: 'Daikin: Garantia integral de 3 anos.',
    exclusoes: 'Excluídos quaisquer trabalhos, materiais e serviços para além dos expressamente mencionados na presente proposta.',
    texto: `Instalação dos equipamentos acima descritos, cumprindo as normas do Decreto Lei DL 145/2017, de 30 Novembro e Regulamento (EU) n.º 517/2014 de 16 de abril, para Manuseamento de Gases Fluorados com Efeito de Estufa em Equipamentos Fixos de Refrigeração, Ar Condicionado e Bombas de Calor * Categoria I por técnicos certificados para o efeito, com os seguintes pressupostos:

- Comprimento máximo de 15m/l de tubagem (linha de cobre+isolamento de alta e baixa pressão) com cabo elétrico para ligação e comando entre unidade interior/exterior, ou existência de pré-instalação no local de todas as unidades, com tubagem em cobre lacrada e isenta de humidade no seu interior e em perfeito estado de conservação e execução;
- Garantia dos equipamentos no local da instalação;
- Arranque e testes (NÃO INCLUÍNDO acerto de carga de fluído refrigerante dos equipamentos);
- Trabalhos de construção/reconstrução civil, camuflagem da instalação, ligação da drenagem de condensados a rede de esgotos ou outra, seguro de material em obra e fornecimento de instalação e energia elétrica ao equipamento, são excluídos.` },
  MAN: { label: 'Manutenção', prefixo: 'ARP-MAN', dias: 30, garantia: 'Garantia de 6 meses sobre o serviço prestado em cada visita técnica.',
    exclusoes: 'Excluídos todos os trabalhos, materiais e serviços para além dos expressamente mencionados na presente proposta.',
    texto: `Contrato de Manutenção Preventiva dos equipamentos abaixo identificados, cumprindo o Decreto Lei DL 145/2017 de 30 de novembro e o Regulamento (UE) n.º 517/2014 de 16 de abril, executado por técnicos certificados Categoria I para Manuseamento de Gases Fluorados com Efeito de Estufa.

O contrato inclui:
- Visitas técnicas periódicas conforme plano abaixo;
- Verificação do funcionamento geral de cada equipamento;
- Limpeza dos filtros das unidades interiores;
- Verificação visual do estado das tubagens, isolamentos e ligações elétricas;
- Verificação e registo de pressões e temperaturas de funcionamento;
- Verificação de eventuais fugas de fluido refrigerante (sem reposição);
- Relatório de intervenção entregue após cada visita.

Estão excluídos do âmbito deste contrato:
- Substituição de peças, componentes ou materiais consumíveis;
- Reposição de fluido refrigerante;
- Reparações decorrentes de uso incorreto, vandalismo ou força maior;
- Trabalhos de construção civil ou alterações às instalações elétrica/hidráulica;
- Intervenções de assistência técnica fora do calendário de visitas.` },
  AT: { label: 'Assistência Técnica', prefixo: 'ARP-AT', dias: 15, garantia: 'Garantia de 3 meses sobre a intervenção realizada e materiais substituídos.',
    exclusoes: 'Excluídos todos os trabalhos, materiais e serviços para além dos expressamente mencionados.',
    texto: `Prestação de Serviços de Assistência Técnica para diagnóstico e/ou reparação dos equipamentos abaixo identificados, executada por técnicos certificados Categoria I para Manuseamento de Gases Fluorados com Efeito de Estufa.

A intervenção inclui:
- Deslocação ao local indicado pelo cliente;
- Diagnóstico técnico da avaria ou anomalia reportada;
- Mão de obra de reparação conforme descrito nas linhas abaixo;
- Fornecimento de materiais e peças conforme listado (quando aplicável);
- Teste de funcionamento e arranque após intervenção;
- Relatório técnico da intervenção realizada.

Estão excluídos:
- Materiais ou peças não expressamente listadas;
- Reposição de fluido refrigerante para além do estritamente necessário;
- Reparações de avarias adicionais não contempladas;
- Trabalhos de construção civil.` },
  PAC: { label: 'Pedido de Autorização de Compra', prefixo: 'ARP-PAC', dias: 15, garantia: 'Garantia de 3 meses sobre as peças fornecidas, condicionada à sua correta instalação por técnico certificado.',
    exclusoes: 'Excluídos todos os trabalhos de mão de obra, deslocação, diagnóstico, instalação e quaisquer outros serviços ou materiais para além das peças expressamente discriminadas.',
    texto: `Na sequência da visita técnica realizada às vossas instalações, e no âmbito da Folha de Obra acima referenciada, foi identificada a necessidade de aquisição das peças abaixo discriminadas para substituição dos componentes avariados.

Vimos assim solicitar a vossa autorização prévia para que possamos proceder à encomenda junto do fabricante. A substituição será realizada aquando da próxima deslocação ao local, sendo enviada no final a respetiva Folha de Obra para emissão da Nota de Encomenda.

Notas importantes:

— As peças orçamentadas destinam-se exclusivamente à substituição dos componentes identificados durante a visita técnica. Não estão incluídos quaisquer trabalhos de mão de obra, deslocação ou outros serviços.

— Após diagnóstico mais aprofundado ou durante a intervenção de substituição, poderá verificar-se a necessidade de adquirir peças ou componentes adicionais não identificados nesta fase. Nessa eventualidade, a Arpuro & Redemóvel, Lda. entrará em contacto para solicitar nova autorização antes de qualquer encomenda adicional.

— Não é possível garantir que a substituição das peças aqui orçamentadas assegure o pleno e definitivo restabelecimento do funcionamento do equipamento, podendo existir outras avarias ou degradação de componentes apenas detetáveis após a intervenção. Em caso de inoperacionalidade persistente, será apresentado novo relatório técnico com as opções disponíveis, incluindo a possibilidade de substituição do equipamento.

— As peças encomendadas junto do fabricante são de uso específico para o equipamento identificado e, uma vez encomendadas com autorização do cliente, não são passíveis de devolução ou cancelamento.` },
};
const IVA_TEXTO = { normal: 'Preços sujeitos ao IVA de 23%.', autoliq: 'IVA em Autoliquidação (art.º 2.º n.º 1 al. j) do CIVA).' };
const PAGAMENTOS_ORC = ['A combinar.', 'As habituais.', '30% de sinal no momento da encomenda; 30% com entrega dos equipamentos; restante 30 dias após conclusão dos trabalhos.',
  '30% de sinal no momento da encomenda; 70% na conclusão dos trabalhos.', '50% de sinal no momento da encomenda; 50% na conclusão dos trabalhos.',
  '100% no momento da encomenda.', '100% na conclusão dos trabalhos.', '30 dias após conclusão dos trabalhos.', 'A pronto pagamento.', 'Conforme contrato de manutenção em vigor.'];
const VALIDADES_ORC = [8, 15, 30, 45, 60, 90];
// referência como na ferramenta anterior: prefixo-ssMM-DDmm
function referenciaOrc(tipologia, d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${(TIPOLOGIAS_ORC[tipologia] || TIPOLOGIAS_ORC.INS).prefixo}-${p(d.getSeconds())}${p(d.getMonth() + 1)}-${p(d.getDate())}${p(d.getMinutes())}`;
}
const grupoInst = (l) => l.grupo === 'inst';
function totaisARP(p) {
  const ls = p.linhas || [];
  const eq = ls.filter((l) => !grupoInst(l)), inst = ls.filter(grupoInst);
  const r2 = (x) => Math.round(x * 100) / 100;
  const pvp = r2(eq.reduce((s, l) => s + (Number(l.qtd) || 0) * (Number(l.preco) || 0), 0));
  const equip = r2(eq.reduce((s, l) => s + totalLinha(l), 0));
  const instal = r2(inst.reduce((s, l) => s + totalLinha(l), 0));
  const t = totaisProposta(ls, p.ivaTaxa);
  return { pvp, desconto: r2(pvp - equip), equip, instal, base: t.base, iva: t.iva, total: t.total };
}
function htmlPropostaARP(p) {
  const e = esc, C = '#008689';
  const t = totaisARP(p);
  const tip = TIPOLOGIAS_ORC[p.tipologia] || TIPOLOGIAS_ORC.INS;
  const autoliq = p.ivaRegime === 'autoliq';
  const nl = (x) => e(x || '').replace(/\n/g, '<br>');
  const eq = (p.linhas || []).filter((l) => !grupoInst(l)), inst = (p.linhas || []).filter(grupoInst);
  const S = 'padding:6px 8px;font-size:11px;border-bottom:1px solid #eef2f6;';
  const TH = 'padding:6px 8px;color:#666;font-weight:600;border-bottom:1px solid #dde5f5;font-size:11px;';
  let n = 0;
  const sec = (titulo) => `<div style="background:${C};color:#fff;padding:5px 12px;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;border-radius:3px 3px 0 0;margin-top:14px">${++n}. ${e(titulo)}</div>`;
  const bloco = (titulo, texto) => texto ? `<div style="margin-bottom:12px">${sec(titulo)}<div style="border:1px solid #dde5f5;border-top:none;border-radius:0 0 3px 3px;padding:10px 12px;font-size:12px;color:#333;line-height:1.7">${nl(texto)}</div></div>` : '';
  const cab = (p.cabecalho && p.cabecalho.length ? p.cabecalho : ['Arpuro & Redemóvel, Lda', 'Av. Liberdade, 261B — 3700-153 S. João da Madeira', 'Tel: 256 833 111']);
  const data = p.data ? fmtData(p.data) : fmtData(new Date());
  return `<div class="doc-proposta" style="font-family:'Segoe UI',Arial,sans-serif;max-width:820px;margin:0 auto;padding:18px;color:#1a1a2e;background:#fff">
    <div style="display:flex;align-items:flex-start;justify-content:space-between;padding-bottom:14px;border-bottom:2.5px solid ${C};margin-bottom:18px;gap:12px;flex-wrap:wrap">
      <div>${cab.map((l, i) => `<div style="font-size:${i ? 11 : 13}px;color:${i ? '#777' : '#333'};${i ? '' : 'font-weight:600'}">${e(l)}</div>`).join('')}
        <div style="font-size:12px;color:${C};font-weight:700;margin-top:3px">S. João da Madeira, ${e(data)}</div></div>
      <img src="${e(new URL('img/logo-arpuro.png', location.href).href)}" alt="ARPURO" style="height:46px;width:auto">
    </div>
    <div style="display:flex;gap:20px;margin-bottom:16px;flex-wrap:wrap">
      <div><div style="font-size:10px;color:#999;font-weight:700;letter-spacing:.06em;text-transform:uppercase;margin-bottom:3px">Referência</div>
        <div style="font-size:12px;font-weight:700;color:${C};font-family:monospace">${e(p.referencia || p.numero)}</div>
        <div style="font-size:10px;color:#999;margin-top:2px">${e(tip.label)}</div></div>
      <div style="flex:1;min-width:180px;text-align:right">
        <div style="font-size:10px;color:#999;font-weight:700;letter-spacing:.06em;text-transform:uppercase;margin-bottom:3px">Exmos. Senhores</div>
        <div style="font-size:13px;font-weight:700">${e(p.clienteNome)}</div>
        ${p.morada ? `<div style="font-size:12px;color:#555">${e(p.morada)}</div>` : ''}
        ${p.codigoPostal || p.localidade ? `<div style="font-size:12px;color:#555">${e([p.codigoPostal, p.localidade].filter(Boolean).join(' '))}</div>` : ''}
        ${p.clienteNif ? `<div style="font-size:11px;color:#888">NIF: ${e(p.clienteNif)}</div>` : ''}
        ${p.clienteTelefone ? `<div style="font-size:11px;color:#888">Tel: ${e(p.clienteTelefone)}</div>` : ''}
        ${p.clienteEmail ? `<div style="font-size:11px;color:#888">${e(p.clienteEmail)}</div>` : ''}</div>
    </div>
    ${p.assunto ? `<div style="margin-bottom:14px"><div style="font-size:10px;color:#999;font-weight:700;letter-spacing:.06em;text-transform:uppercase;margin-bottom:4px">Projeto</div>
      <div style="border-left:3px solid ${C};padding:8px 12px;font-size:12px;color:#333;line-height:1.6;background:#edf7f7">${nl(p.assunto)}</div></div>` : ''}
    ${eq.length ? `${sec('Equipamentos')}
    <div style="overflow-x:auto;border:1px solid #dde5f5;border-top:none;margin-bottom:14px"><table style="width:100%;border-collapse:collapse;min-width:520px">
      <thead><tr style="background:#f0f8f8"><th style="${TH}text-align:left">Qtd.</th><th style="${TH}text-align:left">Referência</th><th style="${TH}text-align:left">Descrição</th>
        <th style="${TH}text-align:right;white-space:nowrap">PVP/un</th><th style="${TH}text-align:right">Desc.</th><th style="${TH}text-align:right;white-space:nowrap">Líq./un</th><th style="${TH}text-align:right;white-space:nowrap">Total s/IVA</th></tr></thead>
      <tbody>${eq.map((l) => { const d = Number(l.desconto) || 0, liq = Math.round((Number(l.preco) || 0) * (1 - d / 100) * 100) / 100; return `<tr>
        <td style="${S}font-weight:600">${Number(l.qtd) ? e(qtdP(l.qtd)) + (l.unidade && l.unidade !== 'un' ? ' ' + e(l.unidade) : '×') : '<span style="color:#b45309;font-size:10px">OPÇÃO</span>'}</td><td style="${S}font-weight:700;color:${C}">${e(l.ref || '—')}</td><td style="${S}">${e(l.descricao)}</td>
        <td style="${S}text-align:right;white-space:nowrap;${d ? 'color:#aaa;text-decoration:line-through' : ''}">${e(eurP(l.preco))}</td><td style="${S}text-align:right;color:${C};font-weight:600">${d ? e(qtdP(d)) + '%' : '—'}</td>
        <td style="${S}text-align:right;white-space:nowrap;font-weight:600">${e(eurP(liq))}</td><td style="${S}text-align:right;white-space:nowrap;font-weight:700;color:${C}">${Number(l.qtd) ? e(eurP(totalLinha(l))) : '—'}</td></tr>`; }).join('')}</tbody>
      <tfoot>${t.desconto > 0 ? `<tr><td colspan="6" style="padding:5px 8px;text-align:right;color:#777;font-size:11px">PVP total tabela s/IVA:</td><td style="padding:5px 8px;text-align:right;color:#555;font-size:11px;white-space:nowrap">${e(eurP(t.pvp))}</td></tr>
        <tr><td colspan="6" style="padding:5px 8px;text-align:right;color:#777;font-size:11px">Desconto s/IVA:</td><td style="padding:5px 8px;text-align:right;color:#555;font-size:11px;white-space:nowrap">− ${e(eurP(t.desconto))}</td></tr>` : ''}
        <tr style="background:#e6f4f4"><td colspan="6" style="padding:7px 8px;text-align:right;font-size:12px;font-weight:700;color:${C};border-top:1.5px solid ${C}">Subtotal equipamentos${t.desconto > 0 ? ' c/desconto' : ''}:</td><td style="padding:7px 8px;text-align:right;font-size:12px;font-weight:700;color:${C};border-top:1.5px solid ${C};white-space:nowrap">${e(eurP(t.equip))}</td></tr></tfoot>
    </table></div>` : ''}
    ${p.textoInstalacao || inst.length ? `${sec(p.tituloInstalacao || 'Instalação')}
    <div style="border:1px solid #dde5f5;border-top:none;margin-bottom:14px">
      ${p.textoInstalacao ? `<div style="padding:10px 12px;font-size:12px;color:#333;line-height:1.7;border-bottom:1px solid #eef2f6">${nl(p.textoInstalacao)}</div>` : ''}
      <table style="width:100%;border-collapse:collapse">
        ${inst.map((l) => `<tr><td style="${S}">${e(l.descricao)}${Number(l.qtd) !== 1 ? ` <span style="color:#888">(${e(qtdP(l.qtd))} ${e(l.unidade || '')} × ${e(eurP(l.preco))})</span>` : ''}</td><td style="${S}text-align:right;white-space:nowrap;font-weight:700;color:${C}">${e(eurP(totalLinha(l)))}</td></tr>`).join('')}
        <tr style="background:#e6f4f4"><td style="padding:7px 8px;font-size:12px;font-weight:700;color:${C};border-top:1.5px solid ${C}">Valor da proposta (instalação) s/IVA:</td><td style="padding:7px 8px;text-align:right;font-size:12px;font-weight:700;color:${C};border-top:1.5px solid ${C};white-space:nowrap">${e(eurP(t.instal))}</td></tr>
      </table></div>` : ''}
    ${sec('Resumo financeiro')}
    <table style="width:100%;border-collapse:collapse;border:1px solid #dde5f5;border-top:none;margin-bottom:14px;font-size:12px">
      ${eq.length ? `<tr><td style="padding:6px 10px;color:#666;border-bottom:1px solid #eef2f6">Total equipamentos${t.desconto > 0 ? ' c/desconto' : ''} s/IVA</td><td style="padding:6px 10px;text-align:right;border-bottom:1px solid #eef2f6;white-space:nowrap">${e(eurP(t.equip))}</td></tr>` : ''}
      ${p.textoInstalacao || inst.length ? `<tr><td style="padding:6px 10px;color:#666;border-bottom:1px solid #eef2f6">Total instalação s/IVA</td><td style="padding:6px 10px;text-align:right;border-bottom:1px solid #eef2f6;white-space:nowrap">${e(eurP(t.instal))}</td></tr>` : ''}
      <tr style="background:#e6f4f4"><td style="padding:8px 10px;font-size:13px;font-weight:700;color:${C}">Total s/IVA</td><td style="padding:8px 10px;text-align:right;font-size:13px;font-weight:700;color:${C};white-space:nowrap">${e(eurP(t.base))}</td></tr>
      <tr><td style="padding:6px 10px;color:#666;border-bottom:1px solid #eef2f6">${autoliq ? 'IVA (Autoliquidação)' : 'IVA ' + e(qtdP(p.ivaTaxa)) + '%'}</td><td style="padding:6px 10px;text-align:right;border-bottom:1px solid #eef2f6;white-space:nowrap">${e(eurP(t.iva))}</td></tr>
      <tr style="background:${C}"><td style="padding:10px;font-size:15px;font-weight:700;color:#fff">${autoliq ? 'TOTAL (c/Autoliquidação de IVA)' : 'TOTAL c/IVA'}</td><td style="padding:10px;text-align:right;font-size:15px;font-weight:700;color:#fff;white-space:nowrap">${e(eurP(t.total))}</td></tr>
    </table>
    ${bloco('Garantia', p.garantia)}${bloco('Nota — Exclusões', p.exclusoes)}${bloco('IVA', IVA_TEXTO[autoliq ? 'autoliq' : 'normal'])}
    ${bloco('Condições de pagamento', p.pagamento)}${bloco('Validade da proposta', p.validadeTexto || (p.validadeDias ? p.validadeDias + ' Dias.' : ''))}${bloco('Condições', p.condicoes)}
    ${p.textoFinal ? `<div style="border-top:2px solid ${C};margin-top:18px;padding-top:14px;font-size:11px;color:#555;line-height:1.9;white-space:pre-line">${e(p.textoFinal)}</div>` : ''}
  </div>`;
}
