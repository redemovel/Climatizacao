// Simulação de firebase-firestore.js (só para testes).
// - Dados em localStorage['__fake_db'] (mapa caminho → documento), persistem entre páginas.
// - Conta leituras em localStorage['__fake_reads'] (1 por documento devolvido, mínimo 1 por consulta).
// - Recusa consultas que no Firestore real exigiriam um índice composto não declarado
//   em firestore.indexes.json (window.__fakeIndexes, injetado pelo teste).
// - Emula as regras de segurança principais (aproximação de firestore.rules) para apanhar
//   consultas/escritas que o servidor recusaria.
const LS_DB = '__fake_db';
const LS_READS = '__fake_reads';
const LS_WRITES = '__fake_writes';
const ATRASO = 15;

const erro = (code, msg) => Object.assign(new Error(msg || code), { code });
const espera = () => new Promise((r) => setTimeout(r, ATRASO));

// ---------- Timestamp e sentinelas ----------
export class Timestamp {
  constructor(seconds, nanoseconds) { this.seconds = seconds; this.nanoseconds = nanoseconds; }
  static fromDate(d) { return Timestamp.fromMillis(d.getTime()); }
  static fromMillis(ms) { return new Timestamp(Math.floor(ms / 1000), Math.round((ms - Math.floor(ms / 1000) * 1000) * 1e6)); }
  static now() { return Timestamp.fromMillis(Date.now()); }
  toDate() { return new Date(this.toMillis()); }
  toMillis() { return this.seconds * 1000 + Math.round(this.nanoseconds / 1e6); }
  isEqual(o) { return o instanceof Timestamp && o.toMillis() === this.toMillis(); }
  valueOf() { return String(this.toMillis()).padStart(16, '0'); }
}
const SENT = '__sentinela';
export const serverTimestamp = () => ({ [SENT]: 'serverTimestamp' });
export const arrayUnion = (...v) => ({ [SENT]: 'arrayUnion', v });
export const increment = (n) => ({ [SENT]: 'increment', n });
export const arrayRemove = (...v) => ({ [SENT]: 'arrayRemove', v });
export const deleteField = () => ({ [SENT]: 'delete' });

// ---------- (de)serialização ----------
function cod(v) {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (v instanceof Date) return { __ts: v.getTime() };
  if (Array.isArray(v)) return v.map(cod);
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = cod(v[k]); return o; }
  return v;
}
function dec(v) {
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    if ('__ts' in v && Object.keys(v).length === 1) return Timestamp.fromMillis(v.__ts);
    const o = {}; for (const k in v) o[k] = dec(v[k]); return o;
  }
  return v;
}
function resolverSentinelas(novo, antigo, agora) {
  const out = {};
  for (const k in novo) {
    const v = novo[k];
    if (v && v[SENT] === 'serverTimestamp') out[k] = agora;
    else if (v && v[SENT] === 'arrayUnion') { const base = (antigo && antigo[k]) || []; out[k] = [...base, ...v.v.filter((x) => !base.some((b) => JSON.stringify(cod(b)) === JSON.stringify(cod(x))))]; }
    else if (v && v[SENT] === 'arrayRemove') { const base = (antigo && antigo[k]) || []; out[k] = base.filter((b) => !v.v.some((x) => JSON.stringify(cod(b)) === JSON.stringify(cod(x)))); }
    else if (v && v[SENT] === 'increment') out[k] = ((antigo && antigo[k]) || 0) + v.n;
    else if (v && v[SENT] === 'delete') out[k] = undefined;
    else {
      if (Array.isArray(v) && v.some((x) => x && x[SENT])) throw erro('invalid-argument', 'serverTimestamp() não é suportado dentro de arrays.');
      out[k] = v;
    }
  }
  return out;
}

const lerDB = () => { try { return JSON.parse(localStorage.getItem(LS_DB)) || {}; } catch { return {}; } };
const gravarDB = (d) => localStorage.setItem(LS_DB, JSON.stringify(d));
const contarLeituras = (n) => localStorage.setItem(LS_READS, String(Number(localStorage.getItem(LS_READS) || 0) + n));
const contarEscritas = (n) => localStorage.setItem(LS_WRITES, String(Number(localStorage.getItem(LS_WRITES) || 0) + n));

// ---------- Instância ----------
export function initializeFirestore(app, settings) { return { type: 'firestore', app, settings }; }
export function getFirestore(app) { return { type: 'firestore', app }; }
export const persistentLocalCache = (o) => ({ kind: 'persistent', ...o });
export const persistentMultipleTabManager = () => ({ kind: 'multiTab' });
export const memoryLocalCache = () => ({ kind: 'memory' });

// ---------- Referências ----------
const novoId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('').slice(0, 20);
function juntar(base, segs) { return [base, ...segs].filter(Boolean).join('/').replace(/\/+/g, '/'); }
function refDoc(path) {
  const partes = path.split('/');
  return { type: 'document', path, id: partes[partes.length - 1], parent: { type: 'collection', path: partes.slice(0, -1).join('/'), id: partes[partes.length - 2] } };
}
export function collection(base, ...segs) {
  const path = juntar(base.type === 'firestore' ? '' : base.path, segs);
  return { type: 'collection', path, id: path.split('/').pop() };
}
export function doc(base, ...segs) {
  if (base.type === 'collection' && segs.length === 0) return refDoc(base.path + '/' + novoId());
  return refDoc(juntar(base.type === 'firestore' ? '' : base.path, segs));
}

// ---------- Consultas ----------
export const where = (campo, op, valor) => ({ k: 'where', campo, op, valor });
export const orderBy = (campo, dir = 'asc') => ({ k: 'orderBy', campo, dir });
export const limit = (n) => ({ k: 'limit', n });
export const startAfter = (cur) => ({ k: 'startAfter', cur });
export const startAt = (v) => ({ k: 'startAt', v });
export const endAt = (v) => ({ k: 'endAt', v });
export function query(ref, ...cs) {
  const base = ref.type === 'query' ? ref : { type: 'query', path: ref.path, cs: [] };
  return { type: 'query', path: base.path, cs: [...base.cs, ...cs] };
}

function cmp(a, b) {
  const n = (v) => (v instanceof Timestamp ? v.toMillis() : v);
  a = n(a); b = n(b);
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : 1;
  return a < b ? -1 : 1;
}
function testa(v, op, x) {
  const n = (y) => (y instanceof Timestamp ? y.toMillis() : y);
  switch (op) {
    case '==': return n(v) === n(x);
    case '!=': return n(v) !== n(x);
    case '<': return v != null && cmp(v, x) < 0;
    case '<=': return v != null && cmp(v, x) <= 0;
    case '>': return v != null && cmp(v, x) > 0;
    case '>=': return v != null && cmp(v, x) >= 0;
    case 'in': return x.some((y) => n(y) === n(v));
    case 'not-in': return !x.some((y) => n(y) === n(v));
    case 'array-contains': return Array.isArray(v) && v.some((y) => n(y) === n(x));
    case 'array-contains-any': return Array.isArray(v) && v.some((y) => x.some((z) => n(z) === n(y)));
    default: throw erro('invalid-argument', 'Operador ' + op);
  }
}

// Verifica se a consulta precisaria de um índice composto e se ele está declarado.
function verificarIndice(colecao, cs) {
  const ws = cs.filter((c) => c.k === 'where');
  const ords = cs.filter((c) => c.k === 'orderBy');
  const igual = ws.filter((w) => ['==', 'in'].includes(w.op)).map((w) => w.campo);
  const arr = ws.filter((w) => w.op.startsWith('array-contains')).map((w) => w.campo);
  const desig = [...new Set(ws.filter((w) => ['<', '<=', '>', '>=', '!=', 'not-in'].includes(w.op)).map((w) => w.campo))];
  if (desig.length > 1) throw erro('invalid-argument', 'Desigualdades em mais de um campo.');
  if (desig.length && ords.length && ords[0].campo !== desig[0]) throw erro('invalid-argument', 'O primeiro orderBy tem de ser o campo da desigualdade (' + desig[0] + ').');
  const ordem = ords.length ? ords.map((o) => ({ campo: o.campo, dir: o.dir })) : desig.map((c) => ({ campo: c, dir: 'asc' }));
  const todos = new Set([...igual, ...arr, ...ordem.map((o) => o.campo)]);
  if (todos.size <= 1) return;
  if (!ordem.length) return; // só igualdades: o Firestore junta índices simples
  const idx = (window.__fakeIndexes || []).filter((i) => i.collectionGroup === colecao);
  const ok = idx.some((i) => {
    const f = i.fields;
    const nEq = igual.length + arr.length;
    if (f.length !== nEq + ordem.length) return false;
    const pre = f.slice(0, nEq);
    const preOk = pre.every((x) => (arr.includes(x.fieldPath) ? x.arrayConfig === 'CONTAINS' : igual.includes(x.fieldPath)))
      && new Set(pre.map((x) => x.fieldPath)).size === nEq;
    const posOk = f.slice(nEq).every((x, j) => x.fieldPath === ordem[j].campo && x.order === (ordem[j].dir === 'desc' ? 'DESCENDING' : 'ASCENDING'));
    return preOk && posOk;
  });
  if (!ok) {
    const desc = [...igual.map((c) => c + ' ASC'), ...arr.map((c) => c + ' CONTAINS'), ...ordem.map((o) => o.campo + ' ' + o.dir.toUpperCase())].join(', ');
    throw erro('failed-precondition', `The query requires an index (${colecao}: ${desc}). Falta em firestore.indexes.json.`);
  }
}

// ---------- Emulação das regras (aproximação de firestore.rules) ----------
function sessaoAtual(db) {
  const uid = localStorage.getItem('__fake_auth_cur');
  if (!uid) return { uid: null, perfil: null };
  const p = db['utilizadores/' + uid];
  return { uid, perfil: p && p.ativo === true ? p.perfil : null };
}
const STAFF = ['master', 'backoffice'];
const TRANS_TEC = { 'Agendada': ['Em curso'], 'Em curso': ['Pendente', 'Concluída'], 'Pendente': ['Em curso'] };
const ESTADOS_MASTER = ['Revista', 'Aguarda NE', 'Faturada', 'Anulada'];
const negar = (m) => { throw erro('permission-denied', 'Missing or insufficient permissions. (' + m + ')'); };

function regraLer(dbRaw, colecao, id, docRaw, consulta) {
  const s = sessaoAtual(dbRaw);
  if (colecao === 'pedidosNE') {
    if (!consulta && id && id.length === 32) return;
    if (s.perfil === 'master') return;
    negar('pedidosNE: só pelo link');
  }
  if (colecao === 'propostas') {
    if (!consulta && id && id.length === 32) return;
    if (s.perfil === 'master') return;
    negar('propostas: só pelo link');
  }
  if (!s.uid) negar('sem sessão');
  const mf = /^folhas\/([^/]+)\/fotos$/.exec(colecao);
  if (mf) { if (STAFF.includes(s.perfil) || s.perfil === 'tecnico') return; negar('fotos'); }
  const md = /^folhas\/([^/]+)\/documentos$/.exec(colecao);
  if (md) { if (STAFF.includes(s.perfil) || s.perfil === 'tecnico') return; negar('documentos'); }
  const mm = /^folhas\/([^/]+)\/mensagens$/.exec(colecao);
  if (mm) { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar('mensagens'); }
  if (colecao === 'conversas') { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar('conversas'); }
  if (colecao === 'avisos') { if (STAFF.includes(s.perfil)) return; negar('avisos'); }
  // contagens: staff; quem conta (contadores) lê a sua e as linhas
  const mcl = /^contagens\/([^/]+)\/linhas$/.exec(colecao);
  if (mcl) { if (STAFF.includes(s.perfil)) return; const cab = dbRaw['contagens/' + mcl[1]]; if (s.perfil && cab && (cab.contadores || []).includes(s.uid)) return; negar('linhas da contagem'); }
  if (colecao === 'contagens') {
    if (STAFF.includes(s.perfil)) return;
    if (consulta) { if (s.perfil && consulta.some((c) => c.k === 'where' && c.campo === 'contadores' && c.op === 'array-contains' && c.valor === s.uid)) return; negar('contagens: só as suas'); }
    if (s.perfil && docRaw && (docRaw.contadores || []).includes(s.uid)) return;
    negar('contagens');
  }
  // indicadores: estatisticas (staff); /tecnicos/{uid} o próprio; /privado só master
  if (/^estatisticas\/[^/]+\/privado$/.test(colecao)) { if (s.perfil === 'master') return; negar('estatisticas privado'); }
  if (/^estatisticas\/[^/]+\/tecnicos$/.test(colecao)) { if (STAFF.includes(s.perfil)) return; if (!consulta && s.perfil === 'tecnico' && id === s.uid) return; negar('estatisticas técnico'); }
  if (colecao === 'estatisticas') { if (STAFF.includes(s.perfil)) return; negar('estatisticas'); }
  if (colecao === 'fechos') { if (STAFF.includes(s.perfil)) return; if (!consulta && ['master', 'backoffice', 'tecnico'].includes(s.perfil) && new RegExp('^' + s.uid + '_').test(id || '')) return; negar('fechos'); }
  if (colecao === 'dispositivos') { if (!consulta && docRaw && docRaw.uid === s.uid) return; if (!docRaw && !consulta) return; negar('dispositivos'); }
  if (colecao === 'orcamentos') { if (s.perfil === 'master') return; negar('orçamentos só master'); }
  if (colecao === 'config') { if (s.perfil === 'master') return; negar('config só master'); }
  if (colecao === 'colaboradores') { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar('colaboradores'); }
  if (colecao === 'artigos' || colecao === 'listas') { if (s.perfil) return; negar(colecao); }
  if (colecao === 'emails') {
    if (s.perfil === 'master') return;
    if (s.perfil === 'backoffice' && !consulta && docRaw && !['orcamento', 'pedidoNE'].includes(docRaw.tipo)) return;
    negar('emails');
  }
  if (colecao === 'controlo') { if (STAFF.includes(s.perfil)) return; negar('controlo'); }
  if (colecao === 'series') { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar('series'); }
  if (colecao === 'contratos') { if (STAFF.includes(s.perfil)) return; negar('contratos só staff'); }
  if (colecao === 'equipamentos') { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar('equipamentos'); }
  if (colecao === 'fornecedores') { if (s.perfil) return; negar('fornecedores'); }
  if (colecao === 'maquinas' || colecao === 'intervencoes') { if (['master', 'backoffice', 'tecnico'].includes(s.perfil)) return; negar(colecao); }
  if (colecao === 'registos') {
    if (id && id.includes('/privado')) { if (s.perfil === 'master') return; negar('valores da compra só master'); }
    if (STAFF.includes(s.perfil)) return;
    if (consulta) { if (consulta.some((c) => c.k === 'where' && c.campo === 'tecnicoUid' && c.op === '==' && c.valor === s.uid)) return; negar('técnico tem de filtrar registos por tecnicoUid'); }
    if (docRaw && docRaw.tecnicoUid === s.uid) return;
    negar('registo de outro técnico');
  }
  if (colecao === 'guias' && s.perfil === 'tecnico') {
    if (consulta) { if (consulta.some((c) => c.k === 'where' && c.campo === 'tecnicoUid' && c.op === '==' && c.valor === s.uid)) return; negar('técnico tem de filtrar guias por tecnicoUid'); }
    if (docRaw && docRaw.tecnicoUid === s.uid) return;
    negar('guia de outro técnico');
  }
  if (colecao === 'utilizadores') {
    if (!consulta && id === s.uid) return;
    if (STAFF.includes(s.perfil)) return;
    negar('utilizadores');
  }
  if (!s.perfil) negar('sem perfil ativo');
  if (STAFF.includes(s.perfil)) return;
  if (colecao === 'folhas' && s.perfil === 'tecnico') return;   // todos os técnicos consultam todas as folhas
  if (colecao === 'clientes' && s.perfil === 'tecnico') return;  // para criarem folhas
  if (colecao === 'contadores' && s.perfil === 'tecnico' && /^folhas-\d{4}$/.test(id || '')) return;
  negar(colecao);
}

function regraEscrever(dbRaw, path, antes, depois) {
  const s = sessaoAtual(dbRaw);
  const [colecao, id] = path.split('/');
  if (colecao === 'contagens') {
    if (STAFF.includes(s.perfil)) return;
    const cab = dbRaw['contagens/' + id] ? dec(dbRaw['contagens/' + id]) : null;
    const contador = s.perfil && cab && (cab.contadores || []).includes(s.uid);
    const mud = Object.keys({ ...(antes || {}), ...(depois || {}) }).filter((k) => JSON.stringify((antes || {})[k]) !== JSON.stringify((depois || {})[k]));
    if (path.split('/').length === 4) {   // linha
      if (!contador || cab.estado !== 'Em contagem' || !depois) negar('linha: só quem conta, com a contagem aberta');
      if (!antes) { if (depois.extra === true && depois.contado == null) return; negar('linha nova só «extra»'); }
      const ok = ['contado', 'naoEncontrado', 'series', 'nota', 'esperado', 'contadoPor', 'contadoPorNome', 'contadoEm', 'recontar'];
      if (!mud.every((k) => ok.includes(k))) negar('linha: campos não permitidos ' + mud.join());
      if (mud.includes('recontar') && depois.recontar !== false) negar('recontar só o escritório');
      return;
    }
    if (!contador || !antes || antes.estado !== 'Em contagem' || depois.estado !== 'Para aprovar') negar('contagem: quem conta só entrega');
    const ok = ['estado', 'historico', 'nContadas', 'nLinhas', 'entregueEm', 'entreguePor', 'entreguePorNome', 'atualizadoEm', 'atualizadoPor'];
    if (!mud.every((k) => ok.includes(k))) negar('contagem: campos ' + mud.join());
    return;
  }
  if (colecao === 'pedidosNE') {
    if (s.perfil === 'master') return;
    if (!antes || !depois || id.length !== 32) negar('pedidosNE: só o master cria');
    const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    if (mud.length === 1 && mud[0] === 'vistoEm' && !antes.vistoEm) return;
    const ok = ['estado', 'neNumero', 'respostaNome', 'respostaNota', 'anexo', 'respondidoEm', 'notificar'];
    if (antes.estado !== 'Enviado') negar('pedido já respondido');
    const an = depois.anexo;
    const anOk = an == null || (typeof an === 'object' && Object.keys(an).every((k) => ['caminho', 'nome', 'tipo', 'tamanho'].includes(k)) && new RegExp('^ne/' + id + '/[^/]+$').test(an.caminho || '') && typeof an.nome === 'string' && an.nome.length <= 150);
    if (!mud.every((k) => ok.includes(k)) || depois.estado !== 'Respondido' || typeof depois.neNumero !== 'string' || depois.neNumero.length > 60 || typeof depois.respostaNome !== 'string' || depois.respostaNome.length < 2
      || typeof depois.respostaNota !== 'string' || !anOk || (!depois.neNumero && !an) || depois.notificar !== 'sim') negar('resposta ao pedido de NE inválida');
    return;
  }
  if (colecao === 'propostas') {
    if (s.perfil === 'master') return;
    if (!antes || !depois || id.length !== 32) negar('propostas: só o master cria');
    const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    if (mud.length === 1 && mud[0] === 'vistoEm' && !antes.vistoEm) return;
    const ok = ['estado', 'respostaNome', 'respostaNota', 'respostaNE', 'respondidoEm', 'notificar'];
    if (antes.estado !== 'Enviado') negar('proposta já respondida');
    if (antes.validade && antes.validade.toMillis() < Date.now()) negar('proposta expirada');
    if (!mud.every((k) => ok.includes(k)) || !['Aceite', 'Rejeitado'].includes(depois.estado) || typeof depois.respostaNome !== 'string' || depois.respostaNome.length < 2 || depois.notificar !== 'sim') negar('resposta inválida');
    return;
  }
  if (!s.perfil) negar('sem perfil ativo');
  if (colecao === 'orcamentos') { if (s.perfil !== 'master') negar('orçamentos só master'); return; }
  if (colecao === 'equipamentos') negar('equipamentos: só a PontePHC escreve');
  if (colecao === 'fornecedores') negar('fornecedores: só a PontePHC escreve');
  if (colecao === 'maquinas' || colecao === 'intervencoes') {
    if (!['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar(colecao);
    if (!depois) negar('apagar ' + colecao);
    const mud = antes ? Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k])) : [];
    const staffW = STAFF.includes(s.perfil);
    if (colecao === 'maquinas') {
      const ok = depois.clienteId && depois.clienteNome && depois.marca && typeof depois.serie === 'string' && typeof depois.local === 'string' && depois.fluido
        && typeof depois.cargaKg === 'number' && typeof depois.hermetico === 'boolean' && typeof depois.detecaoFugas === 'boolean' && typeof depois.ativo === 'boolean'
        && Number.isInteger(depois.periodicidadeMeses) && depois.periodicidadeMeses >= 0 && depois.periodicidadeMeses <= 24
        && (!('codigoCliente' in depois) || (typeof depois.codigoCliente === 'string' && depois.codigoCliente.length <= 40));
      if (!ok) negar('máquina inválida');
      if (!antes) { if ((depois.ativo !== true && s.perfil !== 'master') || depois.criadoPor !== s.uid || depois.atualizadoPor !== s.uid || !dbRaw['clientes/' + depois.clienteId]) negar('máquina nova inválida'); return; }
      if (mud.some((k) => ['criadoEm', 'criadoPor', 'criadoPorNome'].includes(k))) negar('máquina: campos imutáveis');
      if (mud.includes('atualizadoPor') && depois.atualizadoPor !== s.uid) negar('atualizadoPor');
      if (!staffW && mud.some((k) => ['ativo', 'clienteId'].includes(k))) negar('técnico não desativa máquinas');
      return;
    }
    const ok = depois.maquinaId && depois.clienteId && depois.data && depois.maquina && typeof depois.tecnicoUid === 'string' && Array.isArray(depois.tipos) && depois.tipos.length >= 1
      && ['Por lançar', 'Lançada', 'Anulada'].includes(depois.aiporEstado)
      && (!('fuga' in depois) || depois.fuga === null || typeof depois.fuga === 'boolean')
      && (!('fugaLocal' in depois) || (typeof depois.fugaLocal === 'string' && depois.fugaLocal.length <= 150));
    if (!ok) negar('intervenção inválida');
    if (!antes && depois.importado === true && s.perfil === 'master' && depois.aiporEstado === 'Lançada' && depois.criadoPor === s.uid) return;
    if (!antes) { if (depois.aiporEstado !== 'Por lançar' || depois.tecnicoUid !== s.uid || depois.criadoPor !== s.uid || !dbRaw['maquinas/' + depois.maquinaId]) negar('intervenção nova inválida'); return; }
    if (!mud.every((k) => ['aiporEstado', 'aiporEm', 'aiporPor', 'atualizadoEm', 'atualizadoPor'].includes(k)) || antes.aiporEstado !== 'Por lançar') negar('intervenção: só o estado na AIPOR');
    if (staffW || (s.perfil === 'tecnico' && depois.aiporEstado === 'Lançada')) return;
    negar('intervenção de outro técnico');
  }
  if (colecao === 'registos') {
    if (path.includes('/privado/')) {
      if (s.perfil === 'master' && antes) return;
      const pai = dbRaw['registos/' + id];
      if (!antes && depois && depois.criadoPor === s.uid && pai && pai.criadoPor === s.uid) return;
      negar('valores da compra');
    }
    if (!depois) negar('apagar registo');
    const ok = depois.fornecedorId && depois.fornecedorNome && depois.documento && depois.data && Array.isArray(depois.linhas) && depois.linhas.length >= 1 && depois.tecnicoUid
      && ['Por gravar', 'Gravado', 'Anulado'].includes(depois.estado);
    if (!ok) negar('registo inválido');
    if (!antes) {
      if (depois.estado !== 'Por gravar' || depois.tecnicoUid !== s.uid || depois.criadoPor !== s.uid) negar('registo novo inválido');
      return;
    }
    const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    if (s.perfil === 'master' && ['Por gravar', 'Gravado'].includes(antes.estado) && depois.estado === antes.estado
      && mud.every((k) => ['porValorizar', 'precosPendentes', 'atualizadoEm', 'atualizadoPor'].includes(k)) && typeof depois.porValorizar === 'boolean' && depois.precosPendentes === 'sim') return;
    if (antes.estado !== 'Por gravar' || depois.estado !== 'Anulado' || !mud.every((k) => ['estado', 'atualizadoEm', 'atualizadoPor'].includes(k))) negar('registo: só anular');
    if (STAFF.includes(s.perfil) || antes.tecnicoUid === s.uid) return;
    negar('registo de outro técnico');
  }
  const staff = STAFF.includes(s.perfil);
  if (colecao === 'utilizadores') {
    if (s.perfil !== 'master') negar('só master gere utilizadores');
    if (!depois) negar('apagar utilizador');
    if (!['master', 'backoffice', 'tecnico', 'comercial'].includes(depois.perfil) || typeof depois.ativo !== 'boolean' || !depois.nome || !depois.email) negar('utilizador inválido');
    if (id === s.uid && antes && (depois.perfil !== antes.perfil || depois.ativo !== antes.ativo)) negar('alterar o próprio perfil');
    return;
  }
  if (colecao === 'clientes') {
    if (!staff) negar('clientes');
    if (!depois) { if (s.perfil !== 'master') negar('apagar cliente'); return; }
    if (antes) {
      const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
      if (mud.length && mud.every((k) => ['exigeNE', 'exigeNEPor', 'exigeNEEm'].includes(k))) {
        if (s.perfil !== 'master' || typeof depois.exigeNE !== 'boolean' || depois.exigeNEPor !== s.uid) negar('exigeNE só o master');
        return;
      }
      if (s.perfil !== 'master' && mud.some((k) => ['exigeNE', 'exigeNEPor', 'exigeNEEm'].includes(k))) negar('exigeNE só o master');
    }
    if ((antes && antes.origem === 'phc') || depois.origem === 'phc') negar('cliente do PHC só é escrito pela PontePHC');
    if (typeof depois.nome !== 'string' || depois.nome.length < 2 || !/^([0-9]{9}|[A-Z]{2}[A-Z0-9]{2,13})$/.test(depois.nif || '')) negar('cliente inválido');
    return;
  }
  if (colecao === 'contadores') { if (!staff && !(s.perfil === 'tecnico' && /^folhas-\d{4}$/.test(id))) negar('contadores'); return; }
  if (colecao === 'contratos') {
    if (!staff) negar('contratos só staff');
    if (path.includes('/privado/')) { if (s.perfil !== 'master') negar('valor do contrato só master'); return; }
    if (!depois) negar('apagar contrato');
    if (!/^CM-[0-9]{4}-[0-9]{3,}$/.test(depois.numero || '') || !depois.clienteId || !depois.clienteNome || !['Ativo', 'Suspenso', 'Terminado'].includes(depois.estado)
      || !['Mensal', 'Bimestral', 'Trimestral', 'Semestral', 'Anual'].includes(depois.periodicidade) || !depois.proximaData || !depois.geracaoEm) negar('contrato inválido');
    if (antes && (antes.numero !== depois.numero || antes.clienteId !== depois.clienteId)) negar('contrato: campo imutável');
    if (antes && antes.estado === 'Terminado' && depois.estado !== 'Terminado') negar('contrato terminado');
    if (!antes && depois.estado !== 'Ativo') negar('contrato novo tem de estar Ativo');
    return;
  }
  if (colecao === 'config') { if (s.perfil !== 'master') negar('config só master'); return; }
  if (colecao === 'listas') { if (s.perfil !== 'master') negar('listas só master'); return; }
  if (colecao === 'series') {
    if (!['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar('series');
    if (depois && (!['guia', 'folha'].includes(depois.estado) || !depois.serie || depois.uid !== s.uid)) negar('série inválida');
    return;
  }
  if (colecao === 'controlo' && id === 'campainha') {
    if (!['master', 'backoffice', 'tecnico'].includes(s.perfil) || !depois || depois.por !== s.uid || Object.keys(depois).some((k) => !['em', 'por'].includes(k))) negar('campainha');
    return;
  }
  if (colecao === 'controlo') {
    if (!staff || id !== 'sincronizar' || !depois || depois.estado !== 'Pedido' || depois.pedidoPor !== s.uid) negar('controlo');
    return;
  }
  if (colecao === 'fechos') {
    if (antes || !depois || !['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar('fechos só se criam');
    if (depois.uid !== s.uid || id !== s.uid + '_' + depois.dia || typeof depois.horas !== 'number' || (depois.justificacao || '').length > 1000) negar('fecho inválido');
    return;
  }
  if (colecao === 'avisos') {
    if (antes || !depois || !['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar('avisos só se criam (equipa)');
    if (depois.estado !== 'Pendente' || depois.criadoPor !== s.uid || !Array.isArray(depois.uids) || !depois.uids.length || depois.uids.length > 30 || (depois.texto || '').length > 200 || (depois.titulo || '').length > 120) negar('aviso inválido');
    return;
  }
  if (colecao === 'dispositivos') {
    if (!['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar('dispositivos');
    if (!depois) { if (!antes || antes.uid !== s.uid) negar('dispositivo de outro'); return; }
    if (depois.uid !== s.uid || typeof depois.token !== 'string') negar('dispositivo inválido');
    return;
  }
  if (colecao === 'emails') {
    if (antes || !depois) negar('emails só se criam');
    if (depois.tipo === 'mensagem' || depois.tipo === 'fecho') {
      const eq = dbRaw['listas/equipa'];
      if (!['master', 'backoffice', 'tecnico'].includes(s.perfil) || depois.folhaId !== '' || !eq || !(eq.emailsAviso || []).includes(depois.para) || depois.criadoPor !== s.uid || depois.estado !== 'Pendente') negar('email de mensagem inválido');
      return;
    }
    if (['orcamento', 'pedidoNE'].includes(depois.tipo) && s.perfil !== 'master') negar('email de orçamento/pedido de NE só master');
    if (!['relatorio', 'agendamento', 'orcamento', 'pedidoNE'].includes(depois.tipo) || depois.estado !== 'Pendente' || !/^[^@ ,;]+@[^@ ,;]+[.][^@ ,;]+( *[;,] *[^@ ,;]+@[^@ ,;]+[.][^@ ,;]+){0,4}$/.test(depois.para || '') || depois.criadoPor !== s.uid) negar('email inválido');
    if (staff) return;
    const fo = dbRaw['folhas/' + depois.folhaId];
    if (s.perfil === 'tecnico' && depois.tipo === 'relatorio' && fo) return;
    negar('email de folha de outro técnico');
  }
  if (colecao === 'artigos') {
    if (path.includes('/privado/')) negar('privado');
    if (!antes || !depois) negar('artigos: só a PontePHC cria/apaga');
    const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    if (mud.some((k) => !['resFolhas', 'resGuias', 'resAtualizadoEm'].includes(k))) negar('artigos: só reservas ' + mud);
    if ((depois.resFolhas || 0) < 0 || (depois.resGuias || 0) < 0) negar('reserva negativa');
    return;
  }
  if (colecao === 'guias') {
    if (!depois) negar('apagar guia');
    const okBase = depois.clienteId && depois.clienteNome && depois.tecnicoUid && depois.viatura && depois.viatura.length >= 6
      && ['Por comunicar', 'Comunicada', 'Fechada', 'Anulada'].includes(depois.estado) && Array.isArray(depois.linhas) && depois.linhas.length >= 1 && depois.dataSaida;
    if (!okBase) negar('guia inválida');
    if (!antes) {
      if (!(staff || (s.perfil === 'tecnico' && depois.tecnicoUid === s.uid))) negar('criar guia');
      if (depois.estado !== 'Por comunicar' || depois.codigoAT !== '' || depois.numero !== '' || depois.criadoPor !== s.uid) negar('guia nova inválida');
      return;
    }
    if (['Fechada', 'Anulada'].includes(antes.estado)) negar('guia fechada');
    const mud = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    if (mud.some((k) => ['codigoAT', 'numero', 'criadoEm', 'criadoPor', 'clienteId', 'dataSaida', 'viatura'].includes(k))) negar('guia: campo protegido');
    const okT = antes.estado === depois.estado || (antes.estado === 'Comunicada' && depois.estado === 'Fechada') || (antes.estado === 'Por comunicar' && depois.estado === 'Anulada');
    if (!okT) negar('transição de guia');
    if (staff) return;
    if (s.perfil === 'tecnico' && antes.tecnicoUid === s.uid && mud.every((k) => ['linhas', 'estado', 'historico', 'atualizadoEm', 'atualizadoPor'].includes(k))) return;
    negar('guia de outro técnico');
  }
  if (colecao === 'colaboradores') {
    if (s.perfil !== 'master' || !depois) negar('colaboradores só master');
    if (!depois.nome || !['Técnico', 'Ajudante', 'Aprendiz'].includes(depois.funcao) || typeof depois.ativo !== 'boolean') negar('colaborador inválido');
    return;
  }
  if (colecao === 'folhas' && path.includes('/documentos/')) {
    const fo = dbRaw['folhas/' + id];
    const podeD = fo && ((s.perfil === 'master' && !['Faturada', 'Anulada'].includes(fo.estado)) || (STAFF.includes(s.perfil) && !ESTADOS_MASTER.includes(fo.estado))
      || (s.perfil === 'tecnico' && !ESTADOS_MASTER.includes(fo.estado)));
    if (!podeD) negar('documentos: folha fechada ou de outro técnico');
    if (antes && depois) negar('documentos não se alteram');
    if (depois) {
      const docId = path.split('/')[3];
      if (depois.criadoPor !== s.uid || typeof depois.nome !== 'string' || !depois.nome || !new RegExp('^folhas/' + id + '/' + docId + '/[^/]+$').test(depois.caminho) || !(depois.tamanho <= 26214400)) negar('documento inválido');
    } else if (!STAFF.includes(s.perfil) && antes.criadoPor !== s.uid) negar('só o autor apaga');
    return;
  }
  if (colecao === 'folhas' && path.includes('/mensagens/')) {
    if (!['master', 'backoffice', 'tecnico'].includes(s.perfil)) negar('mensagens: só a equipa');
    if (antes) negar('mensagens não se alteram nem apagam');
    if (depois.autorUid !== s.uid || typeof depois.texto !== 'string' || !depois.texto.trim() || depois.texto.length > 2000) negar('mensagem inválida');
    return;
  }
  if (colecao === 'conversas') {
    const membro = ['master', 'backoffice', 'tecnico'].includes(s.perfil);
    if (!depois) negar('conversas não se apagam');
    const mud = Object.keys({ ...(antes || {}), ...depois }).filter((k) => JSON.stringify(cod((antes || {})[k])) !== JSON.stringify(cod(depois[k])));
    if (antes && mud.every((k) => k === 'porLer')) {
      const a = new Set(antes.porLer || []), d = new Set(depois.porLer || []);
      const dif = [...a].filter((x) => !d.has(x)).concat([...d].filter((x) => !a.has(x)));
      if (!dif.every((x) => x === s.uid)) negar('só marca lida/não lida para si');
      if (!membro) negar('não é da equipa');
      return;
    }
    if (!membro) negar('conversa: só quem vê a folha');
    if (depois.ultimaPorUid !== s.uid || depois.folhaId !== id || !Array.isArray(depois.participantes) || !depois.participantes.includes(s.uid) || (depois.porLer || []).includes(s.uid)) negar('conversa inválida');
    return;
  }
  if (colecao === 'folhas' && path.includes('/fotos/')) {
    const fo = dbRaw['folhas/' + id];
    if (!fo) negar('folha não existe');
    const podeF = (s.perfil === 'master' && !['Faturada', 'Anulada'].includes(fo.estado)) || (s.perfil === 'backoffice' && !['Revista', 'Aguarda NE', 'Faturada', 'Anulada'].includes(fo.estado))
      || (s.perfil === 'tecnico' && ['Em curso', 'Pendente'].includes(fo.estado));
    if (!podeF) negar('fotos: folha fechada ou de outro técnico');
    if (antes && depois) negar('fotos não se alteram');
    if (depois && (typeof depois.imagem !== 'string' || depois.imagem.length > 750000 || depois.criadoPor !== s.uid)) negar('foto inválida');
    if (!depois && !STAFF.includes(s.perfil) && antes.criadoPor !== s.uid) negar('foto de outro');
    return;
  }
  if (colecao === 'folhas') {
    if (!depois) { if (s.perfil === 'master' && ['Por agendar', 'Agendada'].includes(antes.estado)) return; negar('apagar folha'); }
    for (const k of ['clienteId', 'clienteNome', 'tipo', 'estado', 'historico', 'numero']) if (depois[k] === undefined || depois[k] === null || depois[k] === '') negar('folha sem ' + k);
    if (typeof depois.tecnicoUid !== 'string' || depois.dataPrevista === undefined) negar('folha sem tecnicoUid/dataPrevista');
    if (!['Por agendar', 'Anulada'].includes(depois.estado) && (!depois.tecnicoUid || !depois.dataPrevista)) negar('só «Por agendar» pode estar sem técnico ou data');
    if (depois.estado === 'Pendente' && !(depois.pendencia && ['Peças', 'Orçamento', 'Cliente', 'Outro'].includes(depois.pendencia.motivo))) negar('pendente sem motivo');
    if (!['Instalação', 'Manutenção', 'AT'].includes(depois.tipo)) negar('tipo inválido');
    if (depois.tempos && (!Array.isArray(depois.tempos) || depois.tempos.length > 200)) negar('tempos');
    if (depois.materiais && (!Array.isArray(depois.materiais) || depois.materiais.length > 300)) negar('materiais');
    if (depois.assinatura && (typeof depois.assinatura.imagem !== 'string' || depois.assinatura.imagem.length > 200000)) negar('assinatura');
    if (!antes) {
      if (!staff && s.perfil !== 'tecnico') negar('criar folha');
      if (!staff && !['', s.uid].includes(depois.tecnicoUid)) negar('técnico só cria folhas suas ou por atribuir');
      const agendadaPeloTec = depois.estado === 'Agendada' && s.perfil === 'tecnico' && depois.tecnicoUid === s.uid && depois.dataPrevista;
      if ((depois.estado !== 'Por agendar' && !agendadaPeloTec) || depois.historico.length !== 1 || depois.historico[0].estado !== depois.estado || depois.historico[0].uid !== s.uid) negar('folha nova inválida');
      if (!dbRaw['clientes/' + depois.clienteId]) negar('cliente inexistente');
      if (depois.tecnicoUid && !dbRaw['utilizadores/' + depois.tecnicoUid]) negar('técnico inexistente');
      return;
    }
    const mudou = Object.keys({ ...antes, ...depois }).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(depois[k]));
    for (const k of ['numero', 'criadoEm', 'criadoPor']) if (mudou.includes(k)) negar('campo imutável ' + k);
    if (mudou.includes('clienteId') && !(STAFF.includes(s.perfil) && ['Por agendar', 'Agendada'].includes(antes.estado) && depois.estado === antes.estado
        && !(antes.tempos || []).length && !(antes.materiais || []).length && antes.origem !== 'phc' && dbRaw['clientes/' + depois.clienteId])) negar('trocar cliente');
    const mudouEstado = antes.estado !== depois.estado;
    if (mudouEstado) {
      if (depois.historico.length !== antes.historico.length + 1) negar('histórico tem de crescer 1');
      const ult = depois.historico[depois.historico.length - 1];
      if (ult.estado !== depois.estado || ult.uid !== s.uid) negar('histórico inconsistente');
    } else if (mudou.includes('historico')) negar('histórico só muda com o estado');
    if (staff) {
      if (s.perfil !== 'master' && (ESTADOS_MASTER.includes(antes.estado) || ESTADOS_MASTER.includes(depois.estado))) negar('revisão/NE/faturação só o master');
      return;
    }
    if (s.perfil === 'tecnico') {
      const trabalho = ['tempos', 'materiais', 'tarefas', 'relatorio', 'assinatura'];
      const permitidos = ['estado', 'historico', 'estadoAlteradoEm', 'pendencia', 'observacoesTecnico', 'atualizadoEm', 'atualizadoPor', 'relatorioCliente', 'maquinas', ...trabalho];
      const proibidos = mudou.filter((k) => !permitidos.includes(k));
      if (proibidos.length) negar('técnico não pode alterar ' + proibidos.join(','));
      if (mudou.some((k) => trabalho.includes(k)) && !['Em curso', 'Pendente'].includes(antes.estado)) negar('trabalho só em curso/pendente');
      if (mudouEstado && depois.estado === 'Concluída' && !(depois.assinatura && typeof depois.assinatura === 'object')) negar('concluir sem assinatura');
      if (mudouEstado && !(TRANS_TEC[antes.estado] || []).includes(depois.estado)) negar('transição ' + antes.estado + '→' + depois.estado);
      if (ESTADOS_MASTER.includes(antes.estado)) negar('folha em revisão/faturação');
      return;
    }
  }
  negar(colecao);
}

// ---------- Snapshots ----------
function snapDoc(path, raw) {
  const r = refDoc(path);
  const dados = raw ? dec(raw) : undefined;
  return { id: r.id, ref: r, exists: () => !!raw, data: () => (dados ? structuredCloneTs(dados) : undefined), get: (c) => (dados ? dados[c] : undefined), _raw: raw };
}
function structuredCloneTs(o) { return dec(cod(o)); }

function executarConsulta(q) {
  const db = lerDB();
  const cs = q.cs;
  regraLer(db, q.path, null, null, cs);
  verificarIndice(q.path, cs);
  const prof = q.path.split('/').length + 1;
  let docs = Object.keys(db).filter((p) => p.startsWith(q.path + '/') && p.split('/').length === prof).map((p) => ({ path: p, raw: db[p], d: dec(db[p]) }));
  for (const w of cs.filter((c) => c.k === 'where')) docs = docs.filter((x) => testa(x.d[w.campo], w.op, w.valor));
  const ords = cs.filter((c) => c.k === 'orderBy');
  for (const o of ords) docs = docs.filter((x) => x.d[o.campo] !== undefined);
  docs.sort((a, b) => {
    for (const o of ords) { const c = cmp(a.d[o.campo], b.d[o.campo]); if (c) return o.dir === 'desc' ? -c : c; }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  // startAt/endAt por valor (só sobre o 1.º orderBy)
  const st = cs.find((c) => c.k === 'startAt'), en = cs.find((c) => c.k === 'endAt');
  if (ords.length && st) docs = docs.filter((x) => cmp(x.d[ords[0].campo], st.v) >= 0);
  if (ords.length && en) docs = docs.filter((x) => cmp(x.d[ords[0].campo], en.v) <= 0);
  const sa = cs.find((c) => c.k === 'startAfter');
  if (sa) {
    const i = docs.findIndex((x) => x.path === sa.cur.ref.path);
    docs = i >= 0 ? docs.slice(i + 1) : docs;
  }
  const lim = cs.find((c) => c.k === 'limit');
  if (lim) docs = docs.slice(0, lim.n);
  contarLeituras(Math.max(1, docs.length));
  const lista = docs.map((x) => snapDoc(x.path, x.raw));
  return { docs: lista, size: lista.length, empty: !lista.length, forEach: (f) => lista.forEach(f) };
}

export async function getDocs(q) {
  await espera();
  return executarConsulta(q.type === 'query' ? q : query(q));
}

export async function getDoc(ref) {
  await espera();
  const db = lerDB();
  const [col, id] = [ref.parent.path, ref.id];
  if (ref.path.includes('/privado/')) { if (sessaoAtual(db).perfil !== 'master') negar('privado só master'); }
  else regraLer(db, col.startsWith('estatisticas/') || col.startsWith('contagens/') ? col : col.split('/')[0], id, db[ref.path], null);
  contarLeituras(1);
  return snapDoc(ref.path, db[ref.path]);
}

// ---------- Escritas ----------
function aplicar(db, op, agora) {
  const antes = db[op.ref.path] ? dec(db[op.ref.path]) : null;
  let depois;
  if (op.tipo === 'delete') depois = null;
  else if (op.tipo === 'update') {
    if (!antes) throw erro('not-found', 'No document to update: ' + op.ref.path);
    depois = { ...antes, ...resolverSentinelas(op.dados, antes, agora) };
  } else if (op.tipo === 'set') {
    depois = op.merge ? { ...(antes || {}), ...resolverSentinelas(op.dados, antes, agora) } : resolverSentinelas(op.dados, null, agora);
  }
  if (depois) for (const k of Object.keys(depois)) if (depois[k] === undefined) delete depois[k];
  regraEscrever(db, op.ref.path, antes, depois);
  if (depois) db[op.ref.path] = cod(depois); else delete db[op.ref.path];
}
const ouvintes = new Set();
function commit(ops) {
  const db = lerDB();
  const agora = Timestamp.now();
  for (const op of ops) aplicar(db, op, agora); // lança antes de gravar → atómico
  gravarDB(db);
  contarEscritas(ops.length);
  setTimeout(() => { for (const o of [...ouvintes]) o(); }, 0);
}
// onSnapshot: corre já e depois de cada escrita (nesta página)
export function onSnapshot(alvo, cb, cbErro) {
  let ativo = true, ultimo = null;
  const correr = () => {
    if (!ativo) return;
    try {
      if (alvo.type !== 'query' && alvo.type !== 'collection') {   // documento
        const db = lerDB();
        regraLer(db, alvo.parent.path.split('/')[0], alvo.id, db[alvo.path], null);
        const chave = JSON.stringify(db[alvo.path] || null);
        if (chave === ultimo) return;
        ultimo = chave; contarLeituras(1);
        cb(snapDoc(alvo.path, db[alvo.path]));
        return;
      }
      const sn = executarConsulta(alvo.type === 'query' ? alvo : query(alvo));
      const chave = JSON.stringify(sn.docs.map((d) => [d.id, cod(d.data())]));
      if (chave === ultimo) return;
      ultimo = chave;
      cb(sn);
    } catch (e) { ativo = false; ouvintes.delete(correr); if (cbErro) cbErro(e); }
  };
  ouvintes.add(correr);
  setTimeout(correr, 0);
  return () => { ativo = false; ouvintes.delete(correr); };
}
export async function setDoc(ref, dados, opcoes = {}) { await espera(); commit([{ tipo: 'set', ref, dados, merge: !!opcoes.merge }]); }
export async function updateDoc(ref, dados) { await espera(); commit([{ tipo: 'update', ref, dados }]); }
export async function deleteDoc(ref) { await espera(); commit([{ tipo: 'delete', ref }]); }
export async function addDoc(colRef, dados) { const ref = doc(colRef); await setDoc(ref, dados); return ref; }

export function writeBatch() {
  const ops = [];
  return {
    set(ref, dados, o = {}) { ops.push({ tipo: 'set', ref, dados, merge: !!o.merge }); return this; },
    update(ref, dados) { ops.push({ tipo: 'update', ref, dados }); return this; },
    delete(ref) { ops.push({ tipo: 'delete', ref }); return this; },
    async commit() { await espera(); commit(ops); },
  };
}

export async function runTransaction(_db, fn) {
  await espera();
  const ops = [];
  const tx = {
    async get(ref) { const db = lerDB(); regraLer(db, ref.parent.path.split('/')[0], ref.id, db[ref.path], null); contarLeituras(1); return snapDoc(ref.path, db[ref.path]); },
    set(ref, dados, o = {}) { ops.push({ tipo: 'set', ref, dados, merge: !!o.merge }); return tx; },
    update(ref, dados) { ops.push({ tipo: 'update', ref, dados }); return tx; },
    delete(ref) { ops.push({ tipo: 'delete', ref }); return tx; },
  };
  const r = await fn(tx);
  commit(ops);
  return r;
}

// Utilitários para os testes
window.__fake = {
  db: () => lerDB(),
  doc: (p) => { const d = lerDB()[p]; return d ? dec(d) : null; },
  leituras: () => Number(localStorage.getItem(LS_READS) || 0),
  zerarLeituras: () => localStorage.setItem(LS_READS, '0'),
  emails: () => JSON.parse(localStorage.getItem('__fake_emails') || '[]'),
  // grava em bruto (sem regras) — preparar dados de teste
  set: (p, raw) => { const db = lerDB(); db[p] = raw; gravarDB(db); setTimeout(() => { for (const o of [...ouvintes]) o(); }, 0); },
  // como o utilizador com sessão, passando pelas regras (simula quem contorna o ecrã)
  lerComoUtilizador: async (p) => { const i = p.lastIndexOf('/'); return getDoc({ path: p, id: p.slice(i + 1), parent: { path: p.slice(0, i) } }); },
  escreverComoUtilizador: async (p, dados) => { const i = p.lastIndexOf('/'); commit([{ tipo: 'set', ref: { path: p, id: p.slice(i + 1) }, dados }]); },
  atualizarComoUtilizador: async (p, alt) => { const i = p.lastIndexOf('/'); commit([{ tipo: 'update', ref: { path: p, id: p.slice(i + 1) }, dados: alt }]); },
};
