// Dados de exemplo para a simulação do Firebase (testes).
// Datas relativas a "hoje" no fuso de Lisboa.
process.env.TZ = 'Europe/Lisbon';

const PASS = 'teste123';
const USERS = {
  master: { uid: 'u-master', email: 'rbastos@redemovel.pt', nome: 'Ricardo Bastos', perfil: 'master' },
  backoffice: { uid: 'u-bo', email: 'backoffice@redemovel.pt', nome: 'Ana Ferreira', perfil: 'backoffice', tecnico: true },
  tecnico1: { uid: 'u-tec1', email: 'joao.silva@redemovel.pt', nome: 'João Silva', perfil: 'tecnico' },
  tecnico2: { uid: 'u-tec2', email: 'pedro.costa@redemovel.pt', nome: 'Pedro Costa', perfil: 'tecnico' },
  inativo: { uid: 'u-tec9', email: 'rui.antigo@redemovel.pt', nome: 'Rui Antigo', perfil: 'tecnico', ativo: false },
  semPerfil: { uid: 'u-novo', email: 'novo@redemovel.pt', semPerfil: true },
};

const normalizar = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function tokens(...t) {
  const set = new Set();
  for (const x of t) for (const p of normalizar(x).split(/[^a-z0-9]+/)) for (let i = 2; i <= Math.min(p.length, 15); i++) set.add(p.slice(0, i));
  return [...set];
}
function nif(prefixo8) {
  let s = 0;
  for (let i = 0; i < 8; i++) s += Number(prefixo8[i]) * (9 - i);
  let c = 11 - (s % 11);
  if (c >= 10) c = 0;
  return prefixo8 + c;
}
const ts = (d) => ({ __ts: d.getTime() });

const CLIENTES = [
  ['Hotel Meliá Ria', 'Aveiro', 'Cais da Fonte Nova, Lote 5', '3810-200', '234401000', 'Eng. Marta Lopes'],
  ['Clínica Dentária Sorriso', 'Ílhavo', 'Rua Dr. Manuel Pinto 12', '3830-100', '234321111', 'Dra. Inês'],
  ['Restaurante O Moliceiro', 'Aveiro', 'Rua João Mendonça 8', '3800-200', '234422222', 'Sr. Carlos'],
  ['Farmácia Central de Ovar', 'Ovar', 'Praça da República 3', '3880-200', '256572333', 'Dra. Paula'],
  ['Ginásio FitPorto', 'Porto', 'Rua de Santa Catarina 400', '4000-447', '222000444', 'Rui Mota'],
  ['Escritórios Boavista Center', 'Porto', 'Av. da Boavista 1200', '4100-130', '226000555', 'Receção'],
  ['Maria Fernanda Oliveira', 'Espinho', 'Rua 19 n.º 210', '4500-255', '912345678', ''],
  ['Padaria São João', 'São João da Madeira', 'Rua Visconde 45', '3700-200', '256200666', 'D. Rosa'],
  ['Auto Reparadora Feira', 'Santa Maria da Feira', 'Zona Industrial Lote 7', '4520-115', '256300777', 'Sr. Vítor'],
  ['Colégio Nossa Senhora', 'Oliveira de Azeméis', 'Rua do Colégio 1', '3720-300', '256600888', 'Irmã Teresa'],
];
// mais clientes genéricos para testar paginação
for (let i = 1; i <= 15; i++) CLIENTES.push([`Condomínio Edifício ${String(i).padStart(2, '0')}`, i % 2 ? 'Gaia' : 'Matosinhos', `Rua Exemplo ${i}`, '4400-000', '22' + String(1000000 + i), 'Administração']);

function gerar() {
  const tokens = (...t) => { const set = new Set(); for (const x of t) for (const p of String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/)) for (let k = 2; k <= Math.min(p.length, 15); k++) set.add(p.slice(0, k)); return [...set]; };
  const db = {};
  const users = [];
  for (const u of Object.values(USERS)) {
    users.push({ uid: u.uid, email: u.email, password: PASS });
    if (u.semPerfil) continue;
    db['utilizadores/' + u.uid] = { nome: u.nome, email: u.email, perfil: u.perfil, ativo: u.ativo !== false, telefone: '', ...(u.tecnico ? { tecnico: true } : {}) };
  }
  const clientes = CLIENTES.map((c, i) => {
    const id = 'cli' + String(i + 1).padStart(3, '0');
    const n = i === 0 ? '503198749' : nif('5' + String(10000000 + i * 7919).slice(-7));
    db['clientes/' + id] = {
      nome: c[0], nomePesquisa: normalizar(c[0]), pesquisa: tokens(c[0], c[1]), nif: n, nifPais: 'PT',
      morada: c[2], codigoPostal: c[3], localidade: c[1], telefone: c[4], contacto: c[5], email: '', observacoes: '',
      origem: 'manual', phcId: null,
    };
    return { id, nome: c[0], nif: n, morada: c[2], cp: c[3], loc: c[1], tel: c[4], contacto: c[5] };
  });

  // clientes sincronizados do PHC pela PontePHC
  db['clientes/phc-1234'] = { nome: 'Lar de Idosos Santa Clara', nomePesquisa: 'lar de idosos santa clara', pesquisa: tokens('Lar de Idosos Santa Clara', 'Feira'),
    nif: '506000001', nifPais: 'PT', nifValido: true, morada: 'Rua do Lar 5', codigoPostal: '4520-000', localidade: 'Feira', telefone: '256111222',
    email: '', contacto: 'Diretora', ativo: true, origem: 'phc', phcId: '1234' };
  db['clientes/phc-28'] = { nome: 'M. D. A. - Moldes de Azeméis, SA', nomePesquisa: 'm. d. a. - moldes de azemeis, sa', pesquisa: tokens('M. D. A. - Moldes de Azeméis, SA', 'Santiago de Riba-Ul'),
    nif: '502546646', nifPais: 'PT', nifValido: true, morada: 'R António Silva Rodrigues, 285', codigoPostal: '3720-502', localidade: 'SANTIAGO DE RIBA-UL', telefone: '912520696',
    email: '', contacto: 'S. Armando', ativo: true, origem: 'phc', phcId: '28' };
  db['clientes/phc-999'] = { nome: 'Santa Clara Antiga Lda', nomePesquisa: 'santa clara antiga lda', pesquisa: tokens('Santa Clara Antiga Lda', 'Feira'),
    nif: '123456780', nifPais: 'PT', nifValido: false, morada: '', codigoPostal: '', localidade: 'Feira', telefone: '', email: '', contacto: '',
    ativo: false, origem: 'phc', phcId: '999' };
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dia = (n, h, m = 0) => { const d = new Date(hoje); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; };
  const T1 = USERS.tecnico1, T2 = USERS.tecnico2;
  // [dias a partir de hoje, hora, técnico, cliente, tipo, estado]
  const F = [
    [0, 9, T1, 0, 'Manutenção', 'Agendada'],
    [0, 11, T1, 1, 'AT', 'Agendada'],
    [0, 15, T1, 2, 'Instalação', 'Em curso'],
    [0, 10, T2, 3, 'Manutenção', 'Agendada'],
    [0, 14, T2, 4, 'AT', 'Pendente'],
    [1, 9, T1, 5, 'Instalação', 'Agendada'],
    [1, 14, T2, 6, 'Manutenção', 'Agendada'],
    [2, 9, T1, 7, 'AT', 'Agendada'],
    [3, 10, T2, 8, 'Instalação', 'Agendada'],
    [-1, 9, T1, 9, 'Manutenção', 'Concluída'],
    [-2, 9, T2, 0, 'AT', 'Faturada'],
    [-3, 14, T1, 3, 'Instalação', 'Concluída'],
  ];
  for (let i = 0; i < 14; i++) F.push([-(4 + i), 9 + (i % 6), i % 2 ? T1 : T2, 10 + (i % 15), 'Manutenção', 'Concluída']);
  F.push([-5, 10, T1, 4, 'AT', 'Pendente']); // fo027: em atraso do João
  F.push([null, 0, null, 5, 'Instalação', 'Por agendar']); // fo028: sem técnico nem data

  const ano = new Date().getFullYear();
  F.forEach((f, i) => {
    const [n, h, tec0, ci, tipo, estado] = f;
    const tec = tec0 || { uid: '', nome: '' };
    const c = clientes[ci];
    const id = 'fo' + String(i + 1).padStart(3, '0');
    const criado = new Date(Date.now() - (F.length - i) * 3600e3);
    const hist = [{ estado: estado === 'Por agendar' ? 'Por agendar' : 'Agendada', de: null, uid: 'u-bo', nome: 'Ana Ferreira', em: ts(criado) }];
    const seq = ['Agendada', 'Em curso', 'Concluída', 'Faturada'];
    if (estado === 'Pendente') hist.push({ estado: 'Em curso', de: 'Agendada', uid: tec.uid, nome: tec.nome, em: ts(criado) }, { estado: 'Pendente', de: 'Em curso', uid: tec.uid, nome: tec.nome, em: ts(criado), motivo: 'Peças' });
    else for (let k = 1; k <= seq.indexOf(estado); k++) hist.push({ estado: seq[k], de: seq[k - 1], uid: seq[k] === 'Faturada' ? 'u-bo' : tec.uid, nome: seq[k] === 'Faturada' ? 'Ana Ferreira' : tec.nome, em: ts(criado) });
    const numero = `FO-${ano}-${String(i + 1).padStart(4, '0')}`;
    const descricao = tipo === 'Manutenção' ? 'Manutenção preventiva: limpeza de filtros e verificação de pressões.' : tipo === 'AT' ? 'Equipamento não arranca, erro E5 na unidade exterior.' : 'Instalação de split 12000 BTU na sala.';
    db['folhas/' + id] = { pesquisa: tokens(numero, String(i + 1), c.nome, c.nif, descricao),
      numero: `FO-${ano}-${String(i + 1).padStart(4, '0')}`,
      clienteId: c.id, clienteNome: c.nome, clienteNif: c.nif,
      morada: c.morada, codigoPostal: c.cp, localidade: c.loc, telefone: c.tel, contacto: c.contacto,
      tipo, tecnicoUid: tec.uid, tecnicoNome: tec.nome, dataPrevista: n === null ? null : ts(dia(n, h)),
      descricao: tipo === 'Manutenção' ? 'Manutenção preventiva: limpeza de filtros e verificação de pressões.' : tipo === 'AT' ? 'Equipamento não arranca, erro E5 na unidade exterior.' : 'Instalação de split 12000 BTU na sala.',
      estado, historico: hist, observacoesTecnico: '',
      ...(estado === 'Pendente' ? { pendencia: { motivo: 'Peças', nota: 'Falta placa eletrónica', reverEm: null, uid: tec.uid, nome: tec.nome, em: ts(criado) } } : {}),
      criadoEm: ts(criado), criadoPor: 'u-bo', criadoPorNome: 'Ana Ferreira', estadoAlteradoEm: ts(criado),
    };
  });
  // folha importada do PHC pela PontePHC
  db['folhas/phc-' + ano + '-1785'] = { ...db['folhas/fo003'], numero: `FO-${ano}-1785`, origem: 'phc', phcStamp: 'NW1', phcNumero: 1785,
    phcEstado: '3-Em Execução', phcFechada: false, criadoPor: 'phc', criadoPorNome: 'PHC (Paulo Duarte)',
    linhasPHC: [{ ref: 'ST2', descricao: 'Serviço Técnico (Equipa)', qtd: 8, unidade: 'h' }, { ref: 'ST1', descricao: 'Serviço Técnico', qtd: 7, unidade: 'h' }],
    criadoEm: ts(new Date(Date.now() - 400 * 864e5)), dataPrevista: ts(dia(20, 9)),
    temposPHC: [{ data: ts(dia(-3, 0)), horas: 8, funcionario: 'Ricardo Pereira' }, { data: ts(dia(-3, 0)), horas: 7, funcionario: 'Paulo Duarte' }],
    tarefasPHC: ['Cliente no local', 'Limpeza do local', 'Ficha fluorados'],
    relatorioPHC: 'Substituído o ligador do compressor.', encomendaCliente: '2146895', observacoesInternasPHC: 'Cliente paga a 60 dias', situacaoPHC: 'Em garantia',
    historicoPHC: [{ em: ts(dia(-3, 12)), texto: 'NOVA FO Nº:1785' }, { em: ts(dia(-3, 18)), texto: 'Estado:3-Em Execução' }] };
  db['folhas/phc-' + ano + '-1785/privado/phc'] = { totalVenda: 958.8,
    linhas: [{ ref: 'ST2', descricao: 'Serviço Técnico (Equipa)', qtd: 8, preco: 40.8, total: 326.4 }],
    valorHora: [{ data: ts(dia(-3, 0)), horas: 8, tipoIntervencao: 'Manutenção', tipoTecnico: 'Técnico-Técnico', preco: 40.8, total: 326.4 }] };
  // orçamentos: fo027 parada à espera de orçamento; ORC-0001 enviado (proposta pública); tabela de preço/hora
  db['folhas/fo027'].pendencia = { ...db['folhas/fo027'].pendencia, motivo: 'Orçamento', nota: 'Trocar placa eletrónica da unidade exterior' };
  db['config/precosHora'] = { linhas: [{ tipo: 'Assistência Técnica', composicao: 'Técnico', tecnicos: 1, ajudantes: 0, aprendizes: 0, preco: 34 }], primeiraHora: 20, segundaHora: 10, fimDeSemana: 100 };
  db['artigos/PLACA1/privado/custo'] = { custo: 100 };
  const COD = 'Ab3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c';
  const linhasO = [{ id: 'l1', tipo: 'livre', ref: '', artigoId: '', descricao: 'Substituição de compressor', qtd: 1, unidade: 'un', preco: 850, desconto: 0, custo: 520 },
    { id: 'l2', tipo: 'mo', ref: 'MO', artigoId: '', descricao: 'Mão de obra — Técnico', qtd: 4, unidade: 'h', preco: 34, desconto: 0, custo: null }];
  db['orcamentos/o1'] = { numero: `ORC-${ano}-0001`, estado: 'Enviado', codigo: COD, clienteId: clientes[2].id, clienteNome: clientes[2].nome, clienteNif: clientes[2].nif, clienteEmail: 'compras@cliente.pt',
    morada: clientes[2].morada, codigoPostal: clientes[2].cp, localidade: clientes[2].loc, assunto: 'Substituição do compressor da UE da cozinha', introducao: '', linhas: linhasO, ivaTaxa: 23,
    validadeDias: 30, validade: ts(dia(25, 0)), condicoes: 'Validade: 30 dias.', notasInternas: '', folhaId: '', folhaNumero: '', total: 1213.62, enviadoPara: 'compras@cliente.pt', enviadoEm: ts(dia(-5, 10)),
    pesquisa: tokens(`ORC-${ano}-0001`, clientes[2].nome), criadoEm: ts(dia(-5, 9)), criadoPor: 'u-master', criadoPorNome: 'Ricardo Bastos' };
  db['propostas/' + COD] = { orcamentoId: 'o1', numero: `ORC-${ano}-0001`, estado: 'Enviado', clienteNome: clientes[2].nome, clienteNif: clientes[2].nif, morada: clientes[2].morada, codigoPostal: clientes[2].cp,
    localidade: clientes[2].loc, assunto: 'Substituição do compressor da UE da cozinha', introducao: '', condicoes: 'Validade: 30 dias.', ivaTaxa: 23,
    linhas: linhasO.map((l) => ({ ref: '', descricao: l.descricao, qtd: l.qtd, unidade: l.unidade, preco: l.preco, desconto: 0 })), validade: ts(dia(25, 0)), data: ts(dia(-5, 10)), notificar: 'nao' };
  const COD2 = 'Zz3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c';
  db['propostas/' + COD2] = { ...db['propostas/' + COD], orcamentoId: 'o2', numero: `ORC-${ano}-0002`, validade: ts(dia(-1, 0)) };
  // proposta no formato novo (tipologia, secções, autoliquidação) — dados inventados
  const COD3 = 'Nv3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c';
  db['propostas/' + COD3] = { orcamentoId: 'o3', numero: `ORC-${ano}-0003`, estado: 'Enviado', formato: 'arp', tipologia: 'INS', referencia: 'ARP-INS-1212-0930', ivaRegime: 'autoliq', ivaTaxa: 0,
    clienteNome: clientes[2].nome, clienteNif: clientes[2].nif, morada: clientes[2].morada, codigoPostal: clientes[2].cp, localidade: clientes[2].loc, clienteEmail: 'compras@cliente.pt', clienteTelefone: '',
    assunto: 'Climatização do escritório — 2 unidades murais', introducao: '', condicoes: '', textoInstalacao: 'Instalação dos equipamentos acima descritos.', garantia: 'Garantia de exemplo.', exclusoes: 'Exclusões de exemplo.',
    pagamento: 'A combinar.', validadeDias: 8, textoFinal: 'Atentamente,\nEquipa de exemplo',
    linhas: [{ grupo: 'eq', ref: 'EX-UI-25', descricao: 'Unidade interior mural 2,5 kW (exemplo)', qtd: 2, unidade: 'un', preco: 500, desconto: 10 },
      { grupo: 'eq', ref: 'EX-OPC', descricao: 'Comando por cabo (opção)', qtd: 0, unidade: 'un', preco: 80, desconto: 0 },
      { grupo: 'inst', ref: '', descricao: 'Instalação de 2 unidades', qtd: 1, unidade: 'vg', preco: 300, desconto: 0 }],
    validade: ts(dia(8, 0)), data: ts(dia(-1, 10)), notificar: 'nao' };
  db['contadores/orcamentos-' + ano] = { valor: 3 };
  // equipamentos em armazém (PontePHC, tabela MA)
  db['equipamentos/K777888'] = { serie: 'K777888', ref: 'FTXP35', artigoId: 'FTXP35', design: 'Ar Condicionado Daikin FTXP35', marca: 'Daikin', modelo: 'FTXP35M', armazem: 99, emArmazem: true };
  db['equipamentos/K777889'] = { ...db['equipamentos/K777888'], serie: 'K777889' };
  // fornecedores (PontePHC, tabela FL do PHC)
  db['fornecedores/409'] = { no: 409, nome: '3 Fases JOSE ANTONIO DA SILVA ANDRADE UNIPESSOAL LDA', nif: '510552048', morada: 'RUA DR ARTUR CORREIA BARBOSA 40', local: 'OLIVEIRA DE AZEMÉIS', codpost: '3720-247', pesquisa: tokens('3 Fases JOSE ANTONIO DA SILVA ANDRADE UNIPESSOAL LDA', 'Oliveira de Azeméis') };
  db['fornecedores/510'] = { no: 510, nome: 'CONDUCTAIR - FABRICO DE CONDUTAS DE AR, LDA', nif: '515374504', local: 'SÃO JOÃO DE VER', codpost: '4520-632', pesquisa: tokens('CONDUCTAIR - FABRICO DE CONDUTAS DE AR, LDA', 'São João de Ver') };
  // máquinas com gases fluorados: R-410A 6 kg = 12,528 t CO2eq → verificação anual; última há 13 meses (em atraso)
  const ult = dia(-395, 10);
  const prox = new Date(ult); prox.setMonth(prox.getMonth() + 12);
  db['maquinas/maq1'] = { clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara', proprietario: '', local: 'Cobertura', morada: 'Rua do Lar 5', codigoPostal: '4520-000', localidade: 'Feira',
    marca: 'Daikin', modelo: 'RZAG140', serie: 'DK9900123', ano: '2019', tipoInstalacao: '1', hermetico: false, potE: 4.1, potC: 15.5, potF: 13.4,
    fluido: '43', cargaKg: 6, detecaoFugas: false, tco2: 12.528, periodicidadeMeses: 12, ultimaVerificacao: ts(ult), acompanhamentoAte: null, proximaVerificacao: ts(prox), ativo: true,
    pesquisa: tokens('Lar de Idosos Santa Clara', 'Daikin', 'RZAG140', 'DK9900123', 'Cobertura', 'Feira'), criadoEm: ts(dia(-400, 9)), criadoPor: 'u-master', atualizadoPor: 'u-master' };
  db['maquinas/maq2'] = { clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara', proprietario: '', local: 'Refeitório', morada: 'Rua do Lar 5', codigoPostal: '4520-000', localidade: 'Feira',
    codigoCliente: 'ACN-0057', marca: 'Mitsubishi Electric', modelo: 'PUZ-ZM100', serie: 'ME5544', ano: '2021', tipoInstalacao: '1', hermetico: false, potE: 3, potC: 11, potF: 10,
    fluido: '3', cargaKg: 8, detecaoFugas: false, tco2: 5.4, periodicidadeMeses: 12, ultimaVerificacao: null, acompanhamentoAte: null, proximaVerificacao: ts(dia(0, 0)), ativo: true,
    pesquisa: tokens('Lar de Idosos Santa Clara', 'Mitsubishi Electric', 'PUZ-ZM100', 'ME5544', 'Refeitório', 'Feira', 'ACN-0057', 'ACN0057', 'ACN-57'), criadoEm: ts(dia(-300, 9)), criadoPor: 'u-master', atualizadoPor: 'u-master' };
  // duração real (PontePHC): cli006 em Instalação 3 h (4 intervenções); por tipo AT 1,5 h
  db['listas/duracoes'] = { porTipo: { AT: { h: 1.5, n: 40 }, 'Manutenção': { h: 2, n: 30 }, 'Instalação': { h: 5, n: 12 } },
    porCliente: { cli006: { 'Instalação': { h: 3, n: 4 } } }, folhas: 82 };
  // faturação: cli002 exige nota de encomenda
  db['clientes/cli002'].exigeNE = true;
  const fat = (id, base, extra) => {
    const b = db['folhas/' + base];
    const hist = [...b.historico, { estado: extra.estado, de: 'Concluída', uid: 'u-master', nome: 'Ricardo Bastos', em: ts(dia(-20, 9)) }];
    db['folhas/' + id] = { ...b, historico: hist, estadoAlteradoEm: ts(dia(-20, 9)), ...extra };
  };
  fat('fr1', 'fo015', { numero: `FO-${ano}-0901`, clienteId: clientes[1].id, clienteNome: clientes[1].nome, estado: 'Revista' });
  // valores da FO no PHC (inventados): as linhas somam o total
  db['folhas/fr1/privado/phc'] = { totalVenda: 81.25, linhas: [{ ref: 'ST2', descricao: 'Serviço Técnico', qtd: 2, preco: 35, total: 70 }, { ref: 'EX-FILTRO', descricao: 'Filtro de exemplo', qtd: 1, preco: 12.5, total: 11.25 }], valorHora: [] };
  fat('fr2', 'fo016', { numero: `FO-${ano}-0902`, clienteId: clientes[2].id, clienteNome: clientes[2].nome, estado: 'Revista' });
  fat('fa1', 'fo017', { numero: `FO-${ano}-0903`, clienteId: clientes[1].id, clienteNome: clientes[1].nome, estado: 'Aguarda NE' });
  fat('fa2', 'fo018', { numero: `FO-${ano}-0904`, clienteId: clientes[1].id, clienteNome: clientes[1].nome, estado: 'Aguarda NE' });
  // folhas antigas ainda abertas (importadas do PHC e nunca fechadas): não aparecem em «Em atraso»
  db['folhas/phc-' + (ano - 1) + '-0900'] = { ...db['folhas/fo004'], numero: `FO-${ano - 1}-0900`, origem: 'phc', phcNumero: 900,
    estado: 'Agendada', historico: [db['folhas/fo004'].historico[0]], dataPrevista: ts(dia(-200, 9)), criadoPor: 'phc', criadoPorNome: 'PHC' };
  db['folhas/phc-' + (ano - 1) + '-0901'] = { ...db['folhas/fo001'], numero: `FO-${ano - 1}-0901`, origem: 'phc', phcNumero: 901,
    estado: 'Em curso', historico: [db['folhas/fo001'].historico[0], { estado: 'Em curso', de: 'Agendada', uid: 'u-tec1', nome: 'João Silva', em: ts(dia(-90, 9)) }],
    dataPrevista: ts(dia(-90, 9)), criadoPor: 'phc', criadoPorNome: 'PHC' };
  // colaboradores (registos de tempo)
  [['col1', 'João Silva', 'Técnico', 'u-tec1'], ['col2', 'Pedro Costa', 'Técnico', 'u-tec2'], ['col3', 'Ana Ferreira', 'Técnico', 'u-bo'],
    ['col4', 'Equipa externa — ajudante', 'Ajudante', ''], ['col5', 'Aprendiz', 'Aprendiz', '']]
    .forEach(([id, nome, funcao, uid]) => { db['colaboradores/' + id] = { nome, funcao, uid, externo: id === 'col4', ativo: true }; });
  db['colaboradores/col9'] = { nome: 'Antigo Colaborador', funcao: 'Técnico', uid: '', externo: false, ativo: false };
  db['folhas/fo001'].clienteEmail = 'geral@cliente-teste.pt';
  // artigos do armazém 99 (vindos do PHC pela PontePHC) — disponível = stock − reservadoPHC − emGuiasPHC − resFolhas − resGuias
  db['artigos/TC14'] = { ref: 'TC14', design: 'Tubo cobre 1/4"', unidade: 'm', familia: 'Ar Condicionado', ativo: true, stock: 120, reservadoPHC: 10, emGuiasPHC: 0,
    resFolhas: 0, resGuias: 50, origem: 'phc', pesquisa: ['tc', 'tc1', 'tc14', 'tu', 'tub', 'tubo', 'co', 'cob', 'cobr', 'cobre', '14'] };
  db['artigos/TC14/privado/custo'] = { custo: 2.77 };
  db['artigos/TC38'] = { ref: 'TC38', design: 'Tubo cobre 3/8"', unidade: 'm', familia: 'Ar Condicionado', ativo: true, stock: 80, reservadoPHC: 0, emGuiasPHC: 0,
    origem: 'phc', pesquisa: ['tc', 'tc3', 'tc38', 'tu', 'tub', 'tubo', 'co', 'cob', 'cobr', 'cobre', '38'] };
  db['artigos/SOLDESINFECTANTE'] = { ref: 'SOLDESINFECTANTE', design: 'Desinfectante Liquido', unidade: 'l', familia: 'Ar Condicionado', ativo: true, stock: 5, reservadoPHC: 4.5, emGuiasPHC: 0,
    origem: 'phc', pesquisa: ['so', 'sol', 'sold', 'solde', 'soldes', 'soldesi', 'soldesin', 'soldesinf', 'de', 'des', 'desi', 'desin', 'desinf', 'desinfe', 'desinfec', 'desinfect', 'li', 'liq', 'liqu', 'liqui', 'liquid', 'liquido'] };
  db['artigos/ANTIGO1'] = { ref: 'ANTIGO1', design: 'Tubo cobre antigo', unidade: 'm', ativo: false, stock: 0, origem: 'phc', pesquisa: ['tu', 'tub', 'tubo', 'co', 'cob', 'cobr', 'cobre'] };
  db['artigos/FTXP35'] = { ref: 'FTXP35', design: 'Ar Condicionado Daikin FTXP35 (uni. int.)', unidade: 'un', familia: 'Ar Condicionado', ativo: true, comSerie: true,
    stock: 3, reservadoPHC: 0, emGuiasPHC: 0, resGuias: 1, origem: 'phc', pesquisa: ['ft', 'ftx', 'ftxp', 'ftxp3', 'ftxp35', 'ar', 'co', 'con', 'cond', 'da', 'dai', 'daik', 'daiki', 'daikin'] };
  db['series/K123456'] = { serie: 'K123456', artigoId: 'FTXP35', ref: 'FTXP35', estado: 'guia', guiaId: 'g1', guiaNumero: '353/' + ano, folhaId: '', folhaNumero: '', uid: 'u-bo' };
  db['listas/viaturas'] = { itens: ['AV-78-ER', 'BB-86-IN'] };
  db['listas/equipa'] = { uids: ['u-bo', 'u-master', 'u-tec1', 'u-tec2'], emailsAviso: ['rbastos@redemovel.pt'], staffUids: ['u-bo', 'u-master'] };
  // indicadores (calculados pela PontePHC às 3h)
  {
    const mes = (k) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
    const p = (nome, uid, horas, dias, concl, extra = {}) => ({ nome, uid, horas, dias, concluidas: concl, comPrevista: concl, horasReais: concl * 3.4, horasPrevistas: concl * 3,
      previstas: concl + 4, comRelatorio: concl - 1, comAssinatura: concl, guias: 6, guiasNoDia: 5, guiasPorGastar: 1, fechos: dias, fechosJustificados: 2, fechosHoras: horas, ...extra });
    for (let k = 0; k < 6; k++) {
      const joao = p('João Silva', 'u-tec1', 150 - k * 6, 20, 18 - k), pedro = p('Pedro Costa', 'u-tec2', 120 + k * 3, 18, 12 + k, { guiasPorGastar: 0 });
      db['estatisticas/' + mes(k)] = { mes: mes(k), geradoEm: ts(new Date()), pessoas: { c_joao: joao, c_pedro: pedro },
        totais: p('Total', '', joao.horas + pedro.horas, 22, joao.concluidas + pedro.concluidas, { dias: 38, guias: 12, guiasNoDia: 10, guiasPorGastar: 1, fechos: 38, fechosJustificados: 4 }) };
      db[`estatisticas/${mes(k)}/tecnicos/u-tec1`] = { ...joao, mes: mes(k), geradoEm: ts(new Date()) };
      db[`estatisticas/${mes(k)}/tecnicos/u-tec2`] = { ...pedro, mes: mes(k), geradoEm: ts(new Date()) };
    }
    db['estatisticas/atual'] = { geradoEm: ts(new Date()), porFaturar: 23, porFaturarEstados: { Concluida: 15, Revista: 5, AguardaNE: 3 }, porFaturarDiasMedio: 41, porFaturarMais30: 9,
      porFaturarLista: [{ id: 'fo001', numero: 'FO-' + ano + '-0001', cliente: 'Restaurante O Moliceiro, Lda', estado: 'Concluída', tecnico: 'João Silva', dias: 412 },
        { id: 'fo002', numero: 'FO-' + ano + '-0002', cliente: 'Clínica Dentária Sorriso', estado: 'Aguarda NE', tecnico: 'Pedro Costa', dias: 18 }],
      pendentes: 4, pendentesMotivos: [{ motivo: 'Peças', n: 2 }, { motivo: 'Cliente', n: 1 }, { motivo: 'Orçamento', n: 1 }], pendentesLista: [{ id: 'fo003', numero: 'FO-' + ano + '-0003', cliente: 'Escola', motivo: 'Peças', tecnico: 'João Silva', dias: 12 }],
      porAgendar: 7, emAtraso: 2 };
    db['estatisticas/atual/privado/valores'] = { porFaturarValor: 18450.5, porEstado: { Concluida: 11000, Revista: 5200, AguardaNE: 2250.5 }, folhas: { fo001: 1260.4 }, geradoEm: ts(new Date()) };
  }
  // guia comunicada (com código AT) do João para o cliente da fo003, com 50 m de tubo
  const c3 = clientes[2];
  db['guias/g1'] = { numero: '353/' + ano, codigoAT: '19948614006', estado: 'Comunicada', armazem: 99,
    phcTeste: { bostamp: 'G1', obrano: 3, ano: 2026, base: 'TESTE', em: ts(new Date()), erro: '', linhas: {} },
    clienteId: c3.id, clienteNome: c3.nome, clienteNif: c3.nif, morada: c3.morada, codigoPostal: c3.cp, localidade: c3.loc,
    folhaId: 'fo003', folhaNumero: `FO-${ano}-0003`, tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', viatura: 'BB-86-IN', dataSaida: ts(dia(0, 8)),
    linhas: [{ id: 'l1', artigoId: 'TC14', ref: 'TC14', design: 'Tubo cobre 1/4"', unidade: 'm', qtd: 50, consumido: 0, devolvido: 0, consumos: [] },
      { id: 'l2', artigoId: 'FTXP35', ref: 'FTXP35', design: 'Ar Condicionado Daikin FTXP35 (uni. int.)', unidade: 'un', qtd: 1, consumido: 0, devolvido: 0, consumos: [], series: ['K123456'], seriesUsadas: [] }],
    historico: [{ estado: 'Por comunicar', de: null, uid: 'u-bo', nome: 'Ana Ferreira', em: ts(dia(0, 7)) }, { estado: 'Comunicada', de: 'Por comunicar', uid: 'phc', nome: 'PHC (código AT)', em: ts(dia(0, 7)) }],
    criadoEm: ts(dia(0, 7)), criadoPor: 'u-bo', criadoPorNome: 'Ana Ferreira' };
  // contratos de manutenção: ct1 com a folha da próxima visita por gerar (geração já devida), ct2 a terminar sem renovação, ct3 suspenso
  const c1 = clientes[0], c2 = clientes[1];
  const baseCt = (c, extra) => ({ clienteId: c.id, clienteNome: c.nome, clienteNif: c.nif, clienteEmail: 'manut@cliente.pt', morada: c.morada, codigoPostal: c.cp, localidade: c.loc,
    contacto: c.contacto, telefone: c.tel, horaPreferida: '10:00', duracaoPrevista: 2, antecedenciaDias: 30, tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva',
    dataInicio: ts(dia(-200, 0)), dataFim: null, renovacaoAutomatica: true, ambito: 'Limpeza de filtros e verificação geral.', folhas: [],
    criadoEm: ts(dia(-200, 9)), criadoPor: 'u-bo', criadoPorNome: 'Ana Ferreira', ...extra,
    pesquisa: tokens(extra.numero, extra.numero.split('-').pop(), c.nome, c.nif, c.loc, ...(extra.equipamentos || []).flatMap((e) => [e.descricao, e.marca, e.serie])) });
  db['contratos/ct1'] = baseCt(c1, { numero: `CM-${ano}-001`, estado: 'Ativo', periodicidade: 'Trimestral', proximaData: ts(dia(10, 0)), geracaoEm: ts(dia(-20, 0)),
    equipamentos: [{ id: 'e1', descricao: 'Split Daikin 3,5 kW', marca: 'Daikin FTXP35', serie: 'KX998877', local: 'Sala de reuniões' }, { id: 'e2', descricao: 'Recuperador de calor', marca: 'Sodeca', serie: '', local: 'Cobertura' }],
    tarefas: ['Limpeza de filtros', 'Verificação de pressões', 'Limpeza do condensador'] });
  db['contratos/ct1/privado/valores'] = { valorAnual: 480 };
  db['contratos/ct2'] = baseCt(c2, { numero: `CM-${ano}-002`, estado: 'Ativo', periodicidade: 'Anual', proximaData: ts(dia(120, 0)), geracaoEm: ts(dia(90, 0)),
    dataFim: ts(dia(40, 0)), renovacaoAutomatica: false, equipamentos: [{ id: 'e1', descricao: 'VRV Mitsubishi', marca: 'Mitsubishi', serie: 'MZ123', local: 'Telhado' }], tarefas: [] });
  db['contratos/ct3'] = baseCt(clientes[3], { numero: `CM-${ano}-003`, estado: 'Suspenso', periodicidade: 'Mensal', proximaData: ts(dia(-5, 0)), geracaoEm: ts(dia(-35, 0)), equipamentos: [], tarefas: [] });
  db['contadores/contratos-' + ano] = { valor: 3 };
  db['contadores/folhas-' + ano] = { valor: F.length };
  return { db, users };
}

module.exports = { gerar, USERS, PASS };
