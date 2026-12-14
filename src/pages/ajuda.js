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

  { id: 'mensagens', perfis: ['master', 'backoffice', 'tecnico'], titulo: 'Mensagens nas folhas de obra', html: `
    <ul>
      <li>Em cada folha há o quadro <b>Mensagens</b>: escreva sobre essa obra — pedir orçamento, material, mudar a data… Pode marcar uma etiqueta: <b>Pedido de orçamento</b>, <b>Material</b>, <b>Agendamento</b> ou <b>Urgente</b>.</li>
      <li>Toda a equipa vê e pode responder: técnicos, backoffice e Master. Fica tudo registado na folha. Quem não tem a folha abre a conversa em <b>Mensagens</b>.</li>
      <li>Quando um técnico escreve, o Master recebe também um email com a mensagem.</li>
      <li><b>Avisos no telemóvel:</b> em <b>Mensagens</b> carregue em <b>Ativar avisos</b> e autorize as notificações. No iPhone, primeiro ponha a app no ecrã principal (Safari › Partilhar › «Adicionar ao ecrã principal») e abra-a pelo ícone.</li>
      <li>Quando há mensagens novas, o menu <b>Mensagens</b> mostra um número vermelho e a <b>Agenda</b> mostra-as no topo, ao entrar. As folhas com mensagens por ler têm uma barra vermelha nas listas.</li>
      <li>Abrir a folha marca a conversa como lida. Se não puder tratar já, carregue em <b>«Marcar como não lida»</b>: continua no menu até a voltar a abrir.</li>
      <li>Em <b>Mensagens › Todas</b> encontra o registo de todas as conversas, da mais recente para a mais antiga.</li>
    </ul>` },

  { id: 'todasfolhas', perfis: ['master', 'tecnico'], titulo: 'Folhas dos colegas', html: `
    <ul>
      <li>Em <b>Folhas</b> vê as folhas de toda a equipa. Para ver só as suas, escolha <b>«As minhas folhas»</b>. A pesquisa procura em todas.</li>
      <li>Em qualquer folha, seja de quem for, pode registar tempos e material, mudar o estado, juntar fotos e documentos, recolher a assinatura e escrever <b>mensagens</b>.</li>
      <li><b>Criar uma folha:</b> Folhas › <b>+ Nova</b> › cliente, tipo e descrição. Com o técnico = <b>você</b> e a data de hoje, a folha fica logo <b>Agendada</b> e pode carregar em «Em curso». Com «Por atribuir», fica para o escritório agendar. Cliente novo: peça ao escritório.</li>
      <li><b>AIPOR:</b> em Máquinas › «Intervenções por lançar na AIPOR» vê as de toda a equipa; pode preencher na AIPOR e «Marcar como lançada» qualquer uma.</li>
    </ul>` },

  { id: 'fecho', perfis: ['master', 'backoffice', 'tecnico'], titulo: 'Fecho do dia', html: `
    <ul>
      <li>Para os técnicos (e o escritório marcado como «Também é técnico»): na primeira vez que abre a app em cada dia útil, aparece o <b>Fecho</b> do dia útil anterior: as horas que registou em cada folha e o total.</li>
      <li>Se o total não for <b>8 horas</b>, escreva porquê (oficina, ajuda a um colega noutra folha, consulta…).</li>
      <li>Aparece também o material das guias desse dia que <b>não foi aplicado</b> em nenhuma folha. Se o aplicou, carregue em «Registar primeiro nas folhas» e registe-o; se não, confirme cada linha com o visto.</li>
      <li>Ao carregar em «Confirmar e enviar», o Master recebe um email com o resumo. Só aparece uma vez por dia.</li>
    </ul>` },

  { id: 'indicadores', perfis: ['master', 'backoffice', 'tecnico'], titulo: 'Indicadores', html: `
    <ul>
      <li>Menu <b>Indicadores</b>: os números do mês, calculados todos os dias às <b>3h</b> (o que fizer hoje aparece amanhã). Escolha o mês em cima.</li>
      <li><b>Técnico:</b> vê só os seus números — horas registadas e média por dia, folhas concluídas, duração real vs prevista, folhas com relatório e com assinatura, guias fechadas no dia e com material por gastar, fechos do dia.</li>
      <li><b>Escritório:</b> vê a equipa (total e cada pessoa) e a situação de hoje: <b>trabalho por faturar</b> (as mais antigas primeiro), <b>pendentes</b> por motivo, folhas por agendar e em atraso. Os valores em euros só o Master vê.</li>
      <li>Cores: verde = bem; laranja = a vigiar; rosa = a corrigir. Carregue no n.º de uma folha para a abrir.</li>
    </ul>` },
  { id: 'contagens', perfis: ['master', 'backoffice', 'tecnico'], titulo: 'Contagens de stock (armazém)', html: `
    <ol>
      <li><b>Escritório:</b> Contagens › <b>+ Nova contagem</b> › todos os artigos com stock no PHC (ou só os que contêm um texto) › escolha quem conta (rotativo).</li>
      <li><b>Quem conta:</b> abre a contagem no telemóvel e escreve a quantidade de cada artigo <b>que está no armazém</b> (não o que está nas carrinhas nem nos clientes). Grava sozinho; pode parar e continuar. Use «Por contar» para ver o que falta e «Procurar na lista» para ir direto a um artigo.</li>
      <li>Não está lá? Botão <b>⋯</b> › «Não encontrei nenhum (0)». Também dá para pôr uma nota e, nos equipamentos, os n.º de série encontrados.</li>
      <li>Está na prateleira mas não na lista? <b>+ Artigo não listado</b>.</li>
      <li>No fim: <b>Entregar contagem</b>.</li>
      <li><b>Escritório:</b> vê o contado ao lado do que <b>devia estar</b> (stock do PHC − material nas FO por faturar − material nas carrinhas), só com as diferenças. Marque «recontar» nos duvidosos › <b>Pedir recontagem</b> (volta ao técnico só com esses). Depois <b>Aprovar</b> e <b>Descarregar lista de acertos (CSV)</b> para fazer o acerto do stock no PHC.</li>
    </ol>
    <p class="muted">Quem conta não vê o que «devia estar» — conta o que vê. Não há valores nas contagens.</p>` },
  { id: 'documentos', perfis: ['master', 'backoffice', 'tecnico'], titulo: 'Documentos na folha de obra', html: `
    <ul>
      <li>No quadro <b>Documentos</b> da folha, carregue em <b>+ Documento</b> e escolha um ou vários ficheiros: fotografia de uma peça, manual de instruções, projeto, PDF, Word, Excel… (até 25 MB cada). No telemóvel pode tirar a fotografia na hora.</li>
      <li>Quando escolhe um só ficheiro, pode escrever uma descrição (ex.: «manual da unidade exterior»).</li>
      <li>Carregue no nome para abrir ou descarregar. Veem os documentos todos os técnicos e o escritório.</li>
      <li>Apaga quem juntou o documento, ou o escritório. Depois de faturada, a folha já não aceita documentos.</li>
    </ul>` },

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
      <li><b>Gases fluorados:</b> se fez carga, recuperação, deteção ou reparação de fugas, carregue em «Máquinas do cliente», escolha a máquina (ou crie-a) e «Registar intervenção». Marque o que fez; na pesquisa de fugas e no acompanhamento indique <b>Sem fuga</b> ou <b>Com fuga</b> (e onde). As observações para a AIPOR escrevem-se sozinhas, a começar pelo código da máquina no cliente; pode acrescentar ou corrigir. <b>Várias máquinas de uma vez</b> (ex.: verificação de fugas de todo o parque): «Escolher várias», marque as máquinas, «Registar intervenção»; indique sem/com fuga em cada uma (ou «Todas sem fuga»). Se a folha já trouxer máquinas (do contrato, do escritório ou guardadas por si com «Guardar na folha»), abrem já escolhidas. Cada máquina fica com a sua ficha para lançar na AIPOR.</li>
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
  { id: 'fecharguia', perfis: T, titulo: '6. No regresso: o que sobrou da guia', html: `
    <p>Tudo o que levou na guia tem de acabar <b>numa folha</b> (se gastou) ou <b>de volta ao armazém</b> (se sobrou). Enquanto a guia estiver aberta, o material conta como «fora do armazém» e ninguém o pode usar.</p>
    <ol>
      <li><b>Gastou:</b> na folha, quadro Material › <b>Importar da guia</b> › escolha só o que gastou e a quantidade. Não use «+ Material» para material que veio na guia (fica a contar duas vezes).</li>
      <li><b>Sobrou e voltou ao armazém:</b> pouse o material no armazém e, em <b>Guias</b>, abra a guia › <b>Fechar guia (devolver o que sobrou)</b>. O que não foi gasto volta a ficar disponível.</li>
      <li><b>Sobrou e fica na carrinha para outra obra amanhã:</b> deixe a guia aberta e importe o resto na folha seguinte (do mesmo cliente). Para outro cliente faça guia nova: devolva primeiro (feche esta) e leve com a guia nova.</li>
      <li>Feche a guia <b>no próprio dia</b> do regresso. O <b>Fecho do dia</b> da manhã seguinte mostra o material ainda por aplicar.</li>
    </ol>` },
  { id: 'compras', perfis: T, titulo: '7. Comprei material num fornecedor', html: `
    <ol>
      <li><b>Compras</b> › <b>+ Novo registo</b>.</li>
      <li>Escolha o fornecedor, o n.º e a data da fatura ou VD.</li>
      <li>Junte os artigos: procure o que já existe ou use «referência nova» (descrição, unidade e, se for equipamento, os n.º de série).</li>
      <li>Quantidade, preço e desconto de cada linha. Guarde.</li>
      <li>Fica «Por gravar» e passa a «Gravado» quando entrar no PHC (1–3 min). Os preços só o Master os vê depois.</li>
      <li>Enganou-se? Enquanto estiver «Por gravar», pode anular.</li>
    </ol>` },
  { id: 'aipormarcador', perfis: [...T, ...S], titulo: '8. AIPOR: instalar o marcador «Preencher AIPOR» (só uma vez)', html: `
    <p>O marcador é um favorito do browser que preenche sozinho a ficha da AIPOR com os dados da plataforma. Instala-se <b>uma vez em cada telemóvel ou computador</b>.</p>
    <p><b>Onde está o código do marcador:</b> abra uma intervenção ainda «Por lançar» (técnico: Máquinas › «As minhas intervenções»; escritório: Máquinas › «Intervenções por lançar na AIPOR»). No quadro «Lançar na AIPOR», toque em <b>«Instalar o marcador «Preencher AIPOR»»</b>.</p>
    <p><b>Android (Chrome)</b></p>
    <ol>
      <li>Toque em <b>Copiar código do marcador</b>.</li>
      <li>Toque em ⋮ (canto de cima, à direita) e na estrela ☆: fica criado um favorito desta página.</li>
      <li>Toque outra vez em ⋮ › <b>Marcadores</b>, mantenha o dedo no favorito que acabou de criar e escolha <b>Editar</b>.</li>
      <li>Em <b>Nome</b> escreva: <b>Preencher AIPOR</b>.</li>
      <li>Em <b>URL</b>: apague tudo, mantenha o dedo no campo e escolha <b>Colar</b>. Deve começar por <i>javascript:</i>.</li>
      <li>Volte atrás para gravar.</li>
    </ol>
    <p><b>iPhone (Safari)</b></p>
    <ol>
      <li>Toque em <b>Copiar código do marcador</b>.</li>
      <li>Toque no botão de partilhar (quadrado com seta para cima) › <b>Adicionar marcador</b> › Guardar.</li>
      <li>Toque no ícone do livro (Marcadores) › <b>Editar</b> e toque no marcador que acabou de criar.</li>
      <li>Mude o nome para <b>Preencher AIPOR</b>.</li>
      <li>No endereço: apague tudo, toque no campo e escolha <b>Colar</b>. Deve começar por <i>javascript:</i>. Toque em OK/Feito.</li>
    </ol>
    <p><b>Computador (Chrome ou Edge)</b></p>
    <ol>
      <li>Mostre a barra de favoritos com <b>Ctrl+Shift+B</b>.</li>
      <li>Arraste o botão <b>Preencher AIPOR</b> (com moldura tracejada) para a barra de favoritos.</li>
    </ol>` },
  { id: 'aipor', perfis: [...T, ...S], titulo: '9. AIPOR: lançar uma intervenção', html: `
    <ol>
      <li><b>Abra a intervenção</b> na plataforma. Logo a seguir a gravá-la já está nela. Mais tarde: Máquinas › «As minhas intervenções» (técnico) ou «Intervenções por lançar na AIPOR» (escritório).</li>
      <li>No quadro «Lançar na AIPOR», toque em <b>Copiar dados</b>. Aparece «Dados copiados».</li>
      <li>Toque no link <b>nova intervenção na AIPOR</b> e entre com a <b>sua</b> conta da AIPOR. Fica na página da nova intervenção (o formulário vazio).</li>
      <li>Use o marcador:
        <ul>
          <li><b>Android:</b> toque na barra de endereço, escreva <b>Preencher</b> e toque em «Preencher AIPOR» na lista que aparece (abrir pelos Marcadores não funciona no Android).</li>
          <li><b>iPhone:</b> ícone do livro › Preencher AIPOR.</li>
          <li><b>Computador:</b> clique em Preencher AIPOR na barra de favoritos.</li>
        </ul></li>
      <li>Se o telemóvel perguntar se a página pode ver a área de transferência: <b>Permitir</b>. Se aparecer uma caixa a pedir os dados: toque nela, <b>Colar</b> e OK.</li>
      <li>Aparece «Ficha preenchida». <b>Confira tudo antes de gravar</b>: a data, o cliente, a marca, o fluido e os kg. Se a mensagem disser «Falta preencher à mão: …», preencha esses campos (por exemplo a marca, quando não existe na lista da AIPOR).</li>
      <li>Grave na AIPOR.</li>
      <li>Volte à plataforma e toque em <b>Marcar como lançada</b>. A intervenção sai da lista «Por lançar».</li>
    </ol>
    <p><b>Se o marcador não preencher nada</b>: confirme que está na página da nova intervenção da AIPOR e que copiou os dados primeiro. Se mesmo assim não funcionar, preencha a ficha à mão com os dados da intervenção (estão todos na plataforma), grave na AIPOR, marque como lançada e avise o escritório, para corrigirmos.</p>
    <p class="muted">O preenchimento automático é novo: nas primeiras fichas, confira com atenção e diga ao escritório o que não ficou bem preenchido.</p>` },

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
      <li><b>Máquinas na folha</b>: na folha, «Máquinas do cliente» › «Escolher várias» › «Guardar na folha»: o técnico encontra-as já escolhidas. <b>Nos contratos</b>, «+ Máquinas do cliente» junta várias de uma vez; cada visita gerada leva essas máquinas na folha.</li>
      <li><b>Código da máquina no cliente</b> (ex.: ACN-0056): na ficha da máquina, «Editar». Aparece na lista, encontra-se na procura e abre as observações de cada intervenção na AIPOR.</li>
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
