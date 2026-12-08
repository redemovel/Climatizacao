// Manual da plataforma, por perfil: primeiro o que cada um usa; o Master vê tudo.
const sessao = await iniciarPagina({ perfis: ['master', 'backoffice', 'tecnico', 'comercial'] });
const P = sessao.perfil;

const T = ['tecnico'], S = ['master', 'backoffice'], M = ['master'], TODOS = ['master', 'backoffice', 'tecnico', 'comercial'];
const SECCOES = [
  { id: 'inicio', perfis: TODOS, titulo: 'Começar: entrar e pôr no telemóvel', html: `
    <ol>
      <li>Abra <b>redemovel.github.io/Climatizacao</b> e entre com o seu email e a sua palavra-passe.</li>
      <li>Ponha a plataforma no ecrã do telemóvel, para abrir como uma aplicação:
        <ul><li><b>Android (Chrome):</b> ⋮ › «Adicionar ao ecrã principal».</li>
        <li><b>iPhone (Safari):</b> botão de partilhar › «Adicionar ao ecrã principal».</li></ul></li>
      <li>O menu está em baixo (no telemóvel desliza para o lado). Só aparece o que o seu perfil pode usar.</li>
      <li>Se algo parecer desatualizado: puxe o ecrã para baixo, ou no computador carregue <b>Ctrl+F5</b>.</li>
    </ol>` },

  // ---------- Técnico ----------
  { id: 'agenda', perfis: T, titulo: '1. A minha agenda', html: `
    <ul>
      <li><b>Agenda</b> mostra as suas folhas de obra do dia ou da semana. «Em atraso» são as que ficaram por fazer.</li>
      <li>Carregue numa folha para a abrir: cliente, morada, contacto, o que é pedido e as tarefas.</li>
      <li>Em <b>Folhas</b> pode procurar qualquer folha sua pelo n.º, cliente ou avaria.</li>
    </ul>` },
  { id: 'guia', perfis: T, titulo: '2. Antes de sair com material: guia de transporte', html: `
    <ol>
      <li>Abra a folha de obra e, no quadro <b>Material</b>, carregue em <b>Nova guia de transporte</b>.</li>
      <li>Escolha a viatura, a hora de saída e junte os artigos (com o n.º de série dos equipamentos).</li>
      <li>Grave. A guia fica <b>«Por comunicar»</b> e mostra quanto falta para ter o código AT.</li>
      <li><b>Só pode sair quando a guia estiver «Comunicada»</b> (com código AT). Se demorar mais de 15 minutos, avise o escritório.</li>
      <li>Uma guia serve uma viatura e um cliente. Para levar material para outro cliente, faça outra guia.</li>
    </ol>` },
  { id: 'trabalho', perfis: T, titulo: '3. No cliente: registar o trabalho', html: `
    <ol>
      <li>Na folha, carregue em <b>Iniciar trabalho</b> (a folha passa a «Em curso»).</li>
      <li><b>Tempos:</b> «+ Tempo» — quem esteve (técnico, ajudante…), das … às …. Registe cada ida.</li>
      <li><b>Material:</b> «Importar da guia» para o que levou na guia (escolha só o que gastou), ou «+ Material» para outro artigo do armazém. Os equipamentos pedem o n.º de série (aparecem os que estão em armazém).</li>
      <li><b>Tarefas:</b> marque as que fez.</li>
      <li><b>Fotos:</b> «+ Foto» abre a câmara (pode pôr uma legenda: «antes», «unidade exterior»…). Até 20 por folha.</li>
      <li><b>Gases fluorados:</b> se fez carga, recuperação, deteção ou reparação de fugas, carregue em «Máquinas do cliente», escolha a máquina (ou crie-a) e «Registar intervenção».</li>
      <li><b>Relatório:</b> escreva o que fez e carregue em «Guardar relatório».</li>
    </ol>
    <p class="muted">Não vê preços: só regista quantidades e horas.</p>` },
  { id: 'pendente', perfis: T, titulo: '4. Não deu para acabar: pendente', html: `
    <ul>
      <li>Carregue em <b>Pendente…</b> e escolha o motivo: Peças, Orçamento, Cliente ou Outro (com uma nota).</li>
      <li>Quando voltar ao cliente: <b>Retomar trabalho</b>.</li>
      <li>«Orçamento» avisa o escritório para fazer a proposta ao cliente.</li>
    </ul>` },
  { id: 'concluir', perfis: T, titulo: '5. Concluir a folha (assinatura)', html: `
    <ol>
      <li>Confirme tempos, material e relatório.</li>
      <li>Carregue em <b>Concluir</b>: o cliente assina no ecrã e escreve o nome. Se não estiver ninguém, marque <b>Cliente ausente</b>.</li>
      <li>O relatório segue sozinho por email para o cliente.</li>
      <li>Depois de concluída já não pode alterar a folha: peça ao escritório.</li>
    </ol>` },
  { id: 'fecharguia', perfis: T, titulo: '6. No regresso: fechar a guia', html: `
    <ul><li>Abra a guia em <b>Guias</b> e carregue em <b>Fechar guia (devolver o que sobrou)</b>. O que não gastou volta a ficar disponível no armazém.</li></ul>` },
  { id: 'compras', perfis: T, titulo: '7. Comprei material num fornecedor', html: `
    <ol>
      <li><b>Compras</b> › <b>+ Novo registo</b>.</li>
      <li>Escolha o fornecedor, o n.º e a data da fatura ou VD.</li>
      <li>Junte os artigos: procure o que já existe ou use «referência nova» (descrição, unidade e, se for equipamento, os n.º de série).</li>
      <li>Quantidade, preço e desconto de cada linha. Guarde.</li>
      <li>Fica «Por gravar» e passa a «Gravado» quando entrar no PHC (1–3 min). Os preços só o Master os vê depois.</li>
      <li>Enganou-se? Enquanto estiver «Por gravar», pode anular.</li>
    </ol>` },
  { id: 'aipor', perfis: [...T, ...S], titulo: '8. Lançar a intervenção na AIPOR', html: `
    <ol>
      <li>Uma vez em cada telemóvel/computador: na intervenção, abra «Instalar o marcador «Preencher AIPOR»» e siga os passos (Android, iPhone ou computador).</li>
      <li>Na intervenção: <b>Copiar dados</b>.</li>
      <li>Abra a nova intervenção na AIPOR (com a sua conta) e use o marcador <b>Preencher AIPOR</b>.</li>
      <li>Confira tudo (sobretudo a data) e grave na AIPOR.</li>
      <li>Volte à plataforma e carregue em <b>Marcar como lançada</b>.</li>
    </ol>` },

  // ---------- Escritório ----------
  { id: 'novafolha', perfis: S, titulo: 'Folhas: criar, agendar, acompanhar', html: `
    <ol>
      <li><b>Folhas</b> › <b>+ Nova</b>: cliente (do PHC), tipo (Instalação, Manutenção, AT), descrição do pedido, contacto e email do cliente, duração prevista.</li>
      <li>A folha nasce <b>«Por agendar»</b>. <b>Agendar</b>: técnico, dia e hora — o cliente recebe aviso por email.</li>
      <li><b>Agenda › Equipa</b>: grelha por técnico; arraste (computador) ou ⇄ (telemóvel) para mudar; a coluna «Por agendar» tem o que falta marcar.</li>
      <li>Estados: Por agendar → Agendada → Em curso → Pendente → Concluída → Revista → Aguarda NE → Faturada. Cada mudança fica no histórico.</li>
      <li>Em 1–3 minutos a folha está no PHC com o mesmo n.º (linha «PHC: FO n.º …»). <b>Se aparecer um erro a vermelho</b>, a folha não foi gravada no PHC: avise o Ricardo.</li>
      <li>«↻ PHC» pede uma sincronização imediata com o PHC.</li>
    </ol>` },
  { id: 'guiasesc', perfis: S, titulo: 'Guias de transporte', html: `
    <ul>
      <li>Pode criar guias para qualquer técnico (Guias › + Nova, ou a partir da folha).</li>
      <li>A guia vai para o PHC (série 111), o GuiasAT comunica-a e o código AT volta sozinho: a guia fica «Comunicada».</li>
      <li>Depois de estar no PHC, a guia já não se anula na plataforma: anule-a no PHC.</li>
    </ul>` },
  { id: 'contratos', perfis: S, titulo: 'Contratos de manutenção', html: `
    <ul>
      <li><b>Contratos</b> › <b>+ Novo</b>: cliente, periodicidade, técnico, equipamentos e tarefas.</li>
      <li>Com <b>«Ativar já»</b>, as folhas de manutenção são criadas sozinhas antes de cada data. Sem ele, o contrato fica «Suspenso».</li>
      <li>Um contrato não se apaga: suspende-se ou termina.</li>
    </ul>` },
  { id: 'maquinas', perfis: S, titulo: 'Máquinas e gases fluorados', html: `
    <ul>
      <li><b>A verificar</b>: máquinas com a verificação de fugas em atraso ou nos próximos 60 dias.</li>
      <li><b>Máquinas com dados a confirmar</b>: cada uma diz o motivo. «Dados conferidos» (está certo), «Editar» (corrigir) ou «Desinstalada (já não existe)».</li>
      <li><b>Intervenções por lançar na AIPOR</b>: o que os técnicos registaram e falta lançar.</li>
      <li>A periodicidade é calculada sozinha pelas t CO₂eq (Reg. UE 2024/573).</li>
    </ul>` },
  { id: 'clientes', perfis: S, titulo: 'Clientes', html: `
    <ul><li>Os clientes vêm do PHC (não se duplicam). Para mudar um nome, mude-o no PHC. Clientes criados à mão pedem NIF válido.</li></ul>` },

  // ---------- Master ----------
  { id: 'master', perfis: M, titulo: 'Master: revisão, faturação, orçamentos e valores', html: `
    <ul>
      <li><b>Revisão</b>: folhas concluídas → «Marcar como revista»; se o cliente exige NE → «Aguarda nota de encomenda».</li>
      <li><b>Faturação</b>: Por rever → Pedir NE → Aguarda NE → A faturar. Quando a FO é faturada (fechada) no PHC, a folha passa sozinha a «Faturada».</li>
      <li><b>Orçamentos</b>: proposta por email com link; o cliente aceita ou recusa online; aceite → folha de obra.</li>
      <li><b>Valores e rentabilidade</b> (só Master): na folha, «Ver valores» e o quadro Rentabilidade; preços de custo nos artigos e nas compras.</li>
      <li><b>Utilizadores</b>: utilizadores e perfis, colaboradores (custo/hora), viaturas e tabela de preço/hora.</li>
    </ul>` },
];

const meus = P === 'master' ? SECCOES : SECCOES.filter((s) => s.perfis.includes(P));
const outros = P === 'master' ? [] : SECCOES.filter((s) => !s.perfis.includes(P) && S.includes(P) && !s.perfis.every((x) => x === 'master'));
const html = (s, aberto) => `<details class="cartao ajuda-sec" id="aj-${s.id}" ${aberto ? 'open' : ''}><summary>${esc(s.titulo)}</summary><div class="ajuda-txt">${s.html}</div></details>`;
$('#ajudaSub').textContent = { tecnico: 'Para técnicos', backoffice: 'Para o escritório', master: 'Todos os perfis', comercial: 'Geral' }[P] || '';
$('#ajuda').innerHTML = meus.map((s, i) => html(s, i < 2)).join('') + (outros.length ? '<h2 class="ajuda-grupo">O que os técnicos fazem</h2>' + outros.map((s) => html(s, false)).join('') : '');
$('#btnImprimir').onclick = () => { $$('details.ajuda-sec').forEach((d) => d.open = true); window.print(); };
