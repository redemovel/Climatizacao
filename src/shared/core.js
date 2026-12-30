// ===== core.js — código partilhado por todas as páginas (inserido pelo build.js) =====
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, createUserWithEmailAndPassword,
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, getDocs, setDoc, updateDoc, collection, query, where, orderBy,
  limit, startAfter, startAt, endAt, serverTimestamp, Timestamp, runTransaction, writeBatch, arrayUnion, arrayRemove, deleteDoc, onSnapshot,
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { getStorage, ref as sRef, uploadBytesResumable, getDownloadURL, deleteObject } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-storage.js';
import { getMessaging, getToken, onMessage, isSupported as fcmSuportado } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging.js';

const ENV = '@@ENV@@';          // 'prod' ou 'dev'
const BUILD = '@@BUILD@@';
const PAGINA = '@@PAGINA@@';

const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDFAu5HWTkNOMX79TGbk14HJ-37wywVUyA',
  authDomain: 'climatizacao-c482a.firebaseapp.com',
  projectId: 'climatizacao-c482a',
  storageBucket: 'climatizacao-c482a.firebasestorage.app',
  messagingSenderId: '31045556625',
  appId: '1:31045556625:web:a03ccd9fe4d2b141542230',
};

const fbApp = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(fbApp);
auth.languageCode = 'pt';
// Cache local persistente: a agenda continua visível sem rede e poupa leituras repetidas.
const db = initializeFirestore(fbApp, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// Ficheiros (documentos das folhas de obra): Firebase Storage (plano Blaze)
const storage = getStorage(fbApp);

// ---------- Constantes de negócio ----------
const PERFIS = { master: 'Master', backoffice: 'Backoffice', tecnico: 'Técnico', comercial: 'Comercial' };
const ESTADOS = ['Por agendar', 'Agendada', 'Em curso', 'Pendente', 'Concluída', 'Revista', 'Aguarda NE', 'Faturada', 'Anulada'];
const ESTADOS_ABERTOS = ['Por agendar', 'Agendada', 'Em curso', 'Pendente'];
const ESTADOS_MASTER = ['Revista', 'Aguarda NE', 'Faturada', 'Anulada'];   // revisão, NE, faturação e anulação: só o Master
const DIAS_ATRASO = 60;   // «Em atraso» na agenda: só os últimos 60 dias; mais antigas vão para a lista de folhas antigas
const MOTIVOS_PENDENCIA = ['Peças', 'Orçamento', 'Cliente', 'Outro'];
const TIPOS = ['Instalação', 'Manutenção', 'AT'];
const TIPO_NOME = { 'Instalação': 'Instalação', 'Manutenção': 'Manutenção', AT: 'Assistência técnica' };
// Transições "normais" (botões principais). Têm de bater com firestore.rules.
const TRANSICOES = {
  'Por agendar': ['Agendada'],
  'Agendada': ['Em curso'],
  'Em curso': ['Pendente', 'Concluída'],
  'Pendente': ['Em curso', 'Agendada'],
  'Concluída': ['Revista'],
  'Revista': ['Aguarda NE', 'Faturada'],
  'Aguarda NE': ['Faturada'],
  'Faturada': [],
  'Anulada': [],
};
const TRANSICOES_TECNICO = {
  'Agendada': ['Em curso'],
  'Em curso': ['Pendente', 'Concluída'],
  'Pendente': ['Em curso'],
};
const PAGINA_TAM = 20;

const ehStaff = (p) => p === 'master' || p === 'backoffice';

// Um ou vários emails (até 5) separados por «;» ou «,» — ex.: o campo de email da ficha do cliente no PHC.
const RE_EMAIL_1 = '[^@\\s,;]+@[^@\\s,;]+\\.[^@\\s,;]+';
function emailValido(e) { return new RegExp(`^${RE_EMAIL_1}(\\s*[;,]\\s*${RE_EMAIL_1}){0,4}$`).test(String(e || '').trim()); }
function normalizarEmails(e) { return String(e || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean).join('; '); }

// Estados para onde o perfil pode mudar a folha (o servidor valida o mesmo nas regras).
function transicoesPermitidas(perfil, estado) {
  if (perfil === 'tecnico') return TRANSICOES_TECNICO[estado] || [];
  if (perfil === 'master') return ESTADOS.filter((e) => e !== estado);
  if (perfil === 'backoffice') return ESTADOS_MASTER.includes(estado) ? [] : ESTADOS.filter((e) => e !== estado && !ESTADOS_MASTER.includes(e));
  return [];
}

// ---------- Utilitários ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pagina(nome, params) {
  let u = nome + (ENV === 'dev' ? '-dev' : '') + '.html';
  if (params) {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
    if ([...q].length) u += '?' + q;
  }
  return u;
}

function paraData(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === 'function') return v.toDate();
  return new Date(v);
}
const fmtData = (v, o = { day: '2-digit', month: '2-digit', year: 'numeric' }) => { const d = paraData(v); return d ? d.toLocaleDateString('pt-PT', o) : '—'; };
const fmtHora = (v) => { const d = paraData(v); return d ? d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }) : ''; };
const fmtDataHora = (v) => { const d = paraData(v); return d ? fmtData(d) + ' ' + fmtHora(d) : '—'; };
const fmtDiaSemana = (d) => { const t = d.toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1); };
function inicioDia(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDias(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function inicioSemana(d) { const x = inicioDia(d); const dow = (x.getDay() + 6) % 7; return addDias(x, -dow); } // segunda-feira
function isoLocal(d) { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
function deIsoLocal(s, hora = '00:00') { const [y, m, d] = s.split('-').map(Number); const [h, mi] = hora.split(':').map(Number); return new Date(y, m - 1, d, h || 0, mi || 0); }

function linkMapa(f) {
  const q = [f.morada, f.codigoPostal, f.localidade].filter(Boolean).join(', ');
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
}
const linkTel = (t) => (t ? 'tel:' + String(t).replace(/[^\d+]/g, '') : '');
const classeEstado = (e) => 'estado-' + String(e || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '-');
const badgeEstado = (e) => `<span class="badge ${classeEstado(e)}">${esc(e)}</span>`;

// NIF: português com dígito de controlo; estrangeiro com indicativo do país (ex.: ES B12345678).
function validarNIF(entrada) {
  const v = String(entrada || '').toUpperCase().replace(/[\s.\-/]/g, '');
  if (!v) return { ok: false, erro: 'O NIF é obrigatório.' };
  const pt = v.startsWith('PT') ? v.slice(2) : v;
  if (/^\d+$/.test(pt)) {
    if (pt.length !== 9) return { ok: false, erro: 'O NIF português tem 9 dígitos.' };
    if (!/^([1235689]|45|7[0-9])/.test(pt)) return { ok: false, erro: 'NIF português com início inválido.' };
    let soma = 0;
    for (let i = 0; i < 8; i++) soma += Number(pt[i]) * (9 - i);
    let ctrl = 11 - (soma % 11);
    if (ctrl >= 10) ctrl = 0;
    if (ctrl !== Number(pt[8])) return { ok: false, erro: 'NIF inválido (dígito de controlo errado).' };
    return { ok: true, nif: pt, pais: 'PT' };
  }
  const m = v.match(/^([A-Z]{2})([A-Z0-9]{2,13})$/);
  if (m && m[1] !== 'PT' && /\d/.test(m[2])) return { ok: true, nif: v, pais: m[1] };
  return { ok: false, erro: 'NIF inválido. Estrangeiro: indicativo do país + número (ex.: ES B12345678).' };
}

// O que, numa folha, as regras do Firestore (folhaValida) não aceitam — para explicar um «sem permissão» ao gravar.
function motivosRecusaFolha(d) {
  const m = [];
  const ts = (x) => x && (typeof x.toDate === 'function' || x instanceof Date);
  for (const k of ['numero', 'clienteId', 'clienteNome', 'tipo', 'tecnicoUid', 'tecnicoNome', 'dataPrevista', 'estado', 'historico', 'criadoEm', 'criadoPor']) if (!(k in d)) m.push('falta o campo «' + k + '»');
  if (typeof d.numero === 'string' && !/^FO-[0-9]{4}-[0-9]{4,}$/.test(d.numero)) m.push('n.º «' + d.numero + '» fora do formato FO-AAAA-NNNN');
  if (!d.clienteNome) m.push('sem nome do cliente');
  if (!['Instalação', 'Manutenção', 'AT'].includes(d.tipo)) m.push('tipo «' + d.tipo + '» inválido');
  if (typeof d.tecnicoUid !== 'string') m.push('técnico inválido');
  if (d.dataPrevista != null && !ts(d.dataPrevista)) m.push('data prevista inválida');
  if (!['Por agendar', 'Pendente', 'Anulada'].includes(d.estado) && (!d.tecnicoUid || !ts(d.dataPrevista))) m.push('sem técnico responsável ou sem data prevista (obrigatórios fora de «Por agendar» e «Pendente»)');
  if (d.estado === 'Pendente' && !(d.pendencia && ['Peças', 'Orçamento', 'Cliente', 'Outro'].includes(d.pendencia.motivo))) m.push('pendente sem motivo');
  if (Array.isArray(d.historico) && d.historico.length > 500) m.push('histórico com mais de 500 registos');
  const tam = [['observacoesTecnico', 5000], ['descricao', 5000], ['clienteEmail', 200], ['relatorio', 10000]];
  for (const [k, n] of tam) if (k in d && (typeof d[k] !== 'string' || d[k].length > n)) m.push('«' + k + '» com ' + String(d[k] || '').length + ' caracteres (máx. ' + n + ')');
  const lis = [['pesquisa', 400], ['maquinas', 100], ['tarefasExtra', 30], ['tempos', 200], ['materiais', 300]];
  for (const [k, n] of lis) if (k in d && (!Array.isArray(d[k]) || d[k].length > n)) m.push('«' + k + '» com ' + (Array.isArray(d[k]) ? d[k].length : '?') + ' entradas (máx. ' + n + ')');
  if ('duracaoPrevista' in d && !(typeof d.duracaoPrevista === 'number' && d.duracaoPrevista >= 0 && d.duracaoPrevista <= 200)) m.push('duração prevista ' + d.duracaoPrevista + ' (0 a 200 h)');
  if ('contratoId' in d && !(typeof d.contratoId === 'string' && typeof d.contratoNumero === 'string')) m.push('contrato sem n.º');
  if ('orcamentoId' in d && !(typeof d.orcamentoId === 'string' && typeof d.orcamentoNumero === 'string')) m.push('orçamento sem n.º');
  if ('ne' in d && d.ne != null && !(typeof d.ne.numero === 'string' && d.ne.numero.length > 0 && d.ne.numero.length <= 60)) m.push('nota de encomenda sem n.º');
  if ('tarefas' in d && (d.tarefas === null || typeof d.tarefas !== 'object' || Array.isArray(d.tarefas))) m.push('«tarefas» inválidas');
  if ('assinatura' in d && d.assinatura != null && !(typeof d.assinatura.imagem === 'string' && d.assinatura.imagem.length <= 200000)) m.push('assinatura inválida');
  return m;
}
// erro de gravação de uma folha: «sem permissão» com o motivo, quando se consegue saber
function erroFolha(e, d) {
  const base = erroFirebase(e);
  if (!(e && e.code === 'permission-denied') || !d) return base;
  const m = motivosRecusaFolha(d);
  return m.length ? base + ' A folha tem: ' + m.join('; ') + '.' : base;
}

function erroFirebase(e) {
  const c = (e && e.code) || '';
  const mapa = {
    'auth/invalid-credential': 'Email ou palavra-passe incorretos.',
    'auth/wrong-password': 'Email ou palavra-passe incorretos.',
    'auth/user-not-found': 'Email ou palavra-passe incorretos.',
    'auth/invalid-email': 'Email inválido.',
    'auth/too-many-requests': 'Demasiadas tentativas. Aguarde uns minutos.',
    'auth/network-request-failed': 'Sem ligação à internet.',
    'auth/email-already-in-use': 'Já existe uma conta com este email.',
    'auth/user-disabled': 'Esta conta está desativada.',
    'permission-denied': 'Sem permissão para esta operação.',
    'unavailable': 'Sem ligação ao servidor. Tente de novo.',
    'failed-precondition': 'Falta um índice na base de dados (ver consola do browser).',
  };
  if (c === 'failed-precondition') console.error('[Firestore] índice em falta:', e.message);
  return mapa[c] || (e && e.message) || 'Erro inesperado.';
}

function toast(msg, tipo = 'info', ms = 3500) {
  const el = document.createElement('div');
  el.className = 'toast toast-' + tipo;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// Modal genérico (folha inferior no telemóvel). Devolve o elemento do conteúdo.
function abrirModal(titulo, html, { aoFechar, fixo = false } = {}) {
  fecharModal();
  const fundo = document.createElement('div');
  fundo.className = 'modal-fundo';
  fundo.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(titulo)}">
    <div class="modal-topo"><h2>${esc(titulo)}</h2>${fixo ? '' : '<button class="btn-icone" data-fechar aria-label="Fechar">✕</button>'}</div>
    <div class="modal-corpo">${html}</div></div>`;
  // fixo: só fecha pelos botões do próprio conteúdo
  if (!fixo) fundo.addEventListener('click', (ev) => { if (ev.target === fundo || ev.target.closest('[data-fechar]')) { fecharModal(); aoFechar && aoFechar(); } });
  document.body.appendChild(fundo);
  document.body.classList.add('com-modal');
  return $('.modal-corpo', fundo);
}
function fecharModal() { $$('.modal-fundo').forEach((m) => m.remove()); document.body.classList.remove('com-modal'); }

function confirmar(msg, { ok = 'Confirmar', perigo = false } = {}) {
  return new Promise((resolve) => {
    const c = abrirModal('Confirmar', `<p>${esc(msg)}</p><div class="acoes">
      <button class="btn" data-r="0">Cancelar</button>
      <button class="btn ${perigo ? 'btn-perigo' : 'btn-primario'}" data-r="1">${esc(ok)}</button></div>`,
    { aoFechar: () => resolve(false) });
    c.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-r]');
      if (!b) return;
      fecharModal();
      resolve(b.dataset.r === '1');
    });
  });
}

async function comBotao(btn, fn) {
  if (btn.disabled) return;
  const txt = btn.textContent;
  btn.disabled = true; btn.classList.add('a-carregar');
  try { return await fn(); }
  finally { btn.disabled = false; btn.classList.remove('a-carregar'); btn.textContent = txt; }
}

// ---------- Sessão, cabeçalho e menu ----------
let SESSAO = null;

const ICONES = {
  registos: '<svg viewBox="0 0 24 24"><path d="M7 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm10 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM1 2v2h2l3.6 7.6-1.4 2.4A2 2 0 0 0 7 17h12v-2H7.4l1.1-2h7.5a2 2 0 0 0 1.7-1l3.6-6.5A1 1 0 0 0 20.4 4H5.2l-.9-2z"/></svg>',
  maquinas: '<svg viewBox="0 0 24 24"><path d="M2 4h20v9H2zm2 2v2h16V6zm1 4v1h14v-1zM7 15h2v3H7zm4 0h2v5h-2zm4 0h2v3h-2z"/></svg>',
  agenda: '<svg viewBox="0 0 24 24"><path d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2zM5 9h14v11H5zm2 2v2h2v-2zm4 0v2h2v-2zm4 0v2h2v-2z"/></svg>',
  folhas: '<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5zM8 12v2h8v-2zm0 4v2h8v-2z"/></svg>',
  clientes: '<svg viewBox="0 0 24 24"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-8 1.7-8 5v1h16v-1c0-3.3-4.7-5-8-5z"/></svg>',
  orcamentos: '<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6zm8 1.5V8h4.5zM9 12v1.6h8V12zm0 4v1.6h8V16zm0-8v1.6h4V8z"/></svg>',
  faturacao: '<svg viewBox="0 0 24 24"><path d="M5 2h14v20l-2.5-1.5L14 22l-2-1.5L10 22l-2.5-1.5L5 22zm3 5v1.6h8V7zm0 4v1.6h8V11zm0 4v1.6h5V15z"/></svg>',
  contratos: '<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6zm8 1v5h5M9 12h8v1.5H9zm0 3h8v1.5H9zm0 3h5v1.5H9z"/></svg>',
  guias: '<svg viewBox="0 0 24 24"><path d="M1 5h13v11H1zm14 4h4l4 4v3h-8zM5 19.5a2 2 0 1 1 0-.01zm13 0a2 2 0 1 1 0-.01z"/></svg>',
  contagens: '<svg viewBox="0 0 24 24"><path d="M4 3h16v4H4zm1 6h14v12H5zm3 3v2h8v-2zm0 4v2h5v-2z"/></svg>',
  indicadores: '<svg viewBox="0 0 24 24"><path d="M3 3h2v16h16v2H3zm4 9h3v6H7zm5-5h3v11h-3zm5 3h3v8h-3z"/></svg>',
  mensagens: '<svg viewBox="0 0 24 24"><path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2zm2 5v2h12V8zm0 4v2h8v-2z"/></svg>',
  ajuda: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 17h-2v-2h2zm2.1-7.7-.9.9c-.8.7-1.2 1.3-1.2 2.8h-2v-.5c0-1.1.4-2.1 1.2-2.8l1.2-1.3a1.9 1.9 0 0 0-1.4-3.3A2 2 0 0 0 10 9H8a4 4 0 0 1 8 0c0 .9-.4 1.6-.9 2.3z"/></svg>',
  utilizadores: '<svg viewBox="0 0 24 24"><path d="M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5zm0 6a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 8c2 0 6 1 6 3v.5A10 10 0 0 1 12 21a10 10 0 0 1-6-2.5V18c0-2 4-3 6-3z"/></svg>',
};
const MENU = [
  { id: 'agenda', label: 'Agenda', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'folhas', label: 'Folhas de obra', curto: 'Folhas', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'guias', label: 'Guias', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'registos', label: 'Compras', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'maquinas', label: 'Máquinas', curto: 'Máquinas', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'mensagens', label: 'Mensagens', curto: 'Mensag.', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'indicadores', label: 'Indicadores', curto: 'Indicad.', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'contagens', label: 'Contagens', curto: 'Contag.', perfis: ['master', 'backoffice', 'tecnico'] },
  { id: 'contratos', label: 'Contratos', perfis: ['master', 'backoffice'] },
  { id: 'clientes', label: 'Clientes', perfis: ['master', 'backoffice'] },
  { id: 'orcamentos', label: 'Orçamentos', curto: 'Orçam.', perfis: ['master'] },
  { id: 'faturacao', label: 'Faturação', perfis: ['master'] },
  { id: 'utilizadores', label: 'Utilizadores', curto: 'Utiliz.', perfis: ['master'] },
  { id: 'ajuda', label: 'Ajuda', perfis: ['master', 'backoffice', 'tecnico', 'comercial'] },
];

function montarCabecalho() {
  const nome = (SESSAO.nome || SESSAO.email || '').split(' ')[0];
  $('#topo').innerHTML = `
    <a class="marca" href="${pagina('agenda')}"><img src="img/arvore-branca.png" alt="">Climatização${ENV === 'dev' ? ' <span class="tag-dev">DEV</span>' : ''}</a>
    <div class="utilizador"><span class="u-nome">${esc(nome)}</span><span class="u-perfil">${esc(PERFIS[SESSAO.perfil] || SESSAO.perfil)}</span></div>
    <button class="btn-sair" id="btnSair" title="Terminar sessão">Sair</button>`;
  $('#btnSair').onclick = async () => { await signOut(auth); location.replace(pagina('index')); };
  $('#nav').innerHTML = MENU.filter((m) => m.perfis.includes(SESSAO.perfil)).map((m) =>
    `<a href="${pagina(m.id)}" class="${m.id === PAGINA ? 'ativo' : ''}" data-menu="${m.id}">${ICONES[m.id]}<span>${esc(m.curto || m.label)}</span>${m.id === 'mensagens' ? '<b class="nav-badge oculto" id="navMsg"></b>' : ''}</a>`).join('');
}

// Garante sessão iniciada com perfil ativo. Sem sessão → login. Sem perfil → login (mostra o UID).
function iniciarPagina({ perfis = null } = {}) {
  return new Promise((resolve) => {
    let feito = false;
    onAuthStateChanged(auth, async (user) => {
      if (feito) return;
      feito = true;
      if (!user) { location.replace(pagina('index')); return; }
      try {
        const snap = await getDoc(doc(db, 'utilizadores', user.uid));
        if (!snap.exists() || snap.data().ativo !== true) { location.replace(pagina('index')); return; }
        SESSAO = { uid: user.uid, email: user.email, ...snap.data() };
      } catch (e) {
        $('#main').innerHTML = `<div class="vazio">Não foi possível carregar o perfil: ${esc(erroFirebase(e))}</div>`;
        return;
      }
      montarCabecalho();
      if (perfis && !perfis.includes(SESSAO.perfil)) {
        $('#main').innerHTML = '<div class="vazio">Não tem acesso a esta página.</div>';
        return;
      }
      document.body.classList.add('perfil-' + SESSAO.perfil);
      if (['master', 'backoffice', 'tecnico'].includes(SESSAO.perfil)) { vigiarMensagens(); if (SESSAO.perfil === 'master') atualizarEscritorio(); }
      // fecho do dia: técnicos e backoffice que também é técnico (ficha do utilizador: «Também é técnico»)
      if ((SESSAO.perfil === 'tecnico' || (SESSAO.perfil === 'backoffice' && SESSAO.tecnico === true)) && !window.__SEM_FECHO_TESTE) setTimeout(() => verificarFechoDia(), 300);
      resolve(SESSAO);
    });
  });
}

// ---------- Pesquisa de clientes ----------
// Cada cliente guarda `pesquisa`: prefixos (2+ letras) de cada palavra do nome e da localidade.
// Assim "hot" encontra "Hotel Meliá" e "meli" também, com uma só consulta (array-contains).
const normalizar = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function tokensPesquisa(...textos) {
  const set = new Set();
  for (const t of textos) {
    for (const p of normalizar(t).split(/[^a-z0-9]+/)) {
      for (let i = 2; i <= Math.min(p.length, 15); i++) set.add(p.slice(0, i));
    }
  }
  return [...set];
}

async function pesquisarClientes(texto, { soAtivos = false } = {}) {
  const t = String(texto || '').trim();
  const n = validarNIF(t);
  const palavras = normalizar(t).split(/[^a-z0-9]+/).filter((p) => p.length >= 2).map((p) => p.slice(0, 15));
  let docs = [];
  if (n.ok) {
    docs = (await getDocs(query(collection(db, 'clientes'), where('nif', '==', n.nif), limit(10)))).docs;
  } else {
    const consultas = [];
    if (palavras.length) {
      const chave = palavras.reduce((a, b) => (b.length > a.length ? b : a));
      consultas.push(getDocs(query(collection(db, 'clientes'), where('pesquisa', 'array-contains', chave), limit(PAGINA_TAM)))
        .then((sn) => sn.docs.filter((d) => palavras.every((p) => (d.data().pesquisa || []).includes(p)))));
    }
    // início do nome, também para siglas («M. D.», «MDA» → «m. d. a. - moldes…» / «m.d.a.»)
    for (const pre of prefixosNome(t)) {
      consultas.push(getDocs(query(collection(db, 'clientes'), orderBy('nomePesquisa'), startAt(pre), endAt(pre + '\uf8ff'), limit(PAGINA_TAM))).then((sn) => sn.docs));
    }
    const vistos = new Set();
    for (const l of await Promise.all(consultas)) for (const d of l) if (!vistos.has(d.id)) { vistos.add(d.id); docs.push(d); }
  }
  return docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((c) => !soAtivos || c.ativo !== false)
    .sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt') || (a.estab || 0) - (b.estab || 0));
}
// Estabelecimentos do cliente no PHC (clientes/phc-<n.º>-<estab>): a morada é a do estabelecimento
const clienteBase = (id) => String(id || '').replace(/^(phc-\d+)-\d+$/, '$1');
function etiquetaEstab(c) {
  if (!c || !c.estab) return '';
  return ` <span class="badge estab">Estab. ${esc(String(c.estab))}</span>${c.morada ? ` <span class="muted">${esc(c.morada)}</span>` : ''}`;
}
function prefixosNome(t) {
  const base = normalizar(t).replace(/\s+/g, ' ').trim();
  if (base.length < 2) return [];
  const l = new Set([base]);
  const letras = base.replace(/[^a-z0-9]/g, '');
  // parece uma sigla: letras soltas com pontos/espaços, ou uma palavra curta
  if (letras.length >= 2 && letras.length <= 5 && (/^([a-z0-9][. ]*)+$/.test(base) && (base.includes('.') || base.includes(' ') || letras.length <= 4))) {
    const c = letras.split('');
    l.add(c.join('. ') + '.'); l.add(c.join('.') + '.'); l.add(c.join(' '));
  }
  return [...l].slice(0, 4);
}

// ---------- Duração prevista: real (mediana do PHC, calculada pela PontePHC em listas/duracoes) ou por omissão ----------
// duração habitual de um tipo, sem esperar (depois de duracaoSugerida já ter sido chamada uma vez)
function duracaoTipo(tipo) {
  const t = ((_duracoesDados || {}).porTipo || {})[tipo];
  return t && t.n >= 5 ? t.h : (DURACAO_PADRAO[tipo] || 2);
}
const fmtHorasD = (h) => String(Number(h) || 0).replace('.', ',') + ' h';
const DURACAO_PADRAO = { AT: 2, 'Manutenção': 1.5, 'Instalação': 4 };
let _duracoes = null, _duracoesDados = null;
async function duracaoSugerida(clienteId, tipo) {
  if (!_duracoes) {
    _duracoes = getDoc(doc(db, 'listas', 'duracoes')).then((s) => (s.exists() ? s.data() : {})).catch(() => ({}));
  }
  const d = await _duracoes;
  _duracoesDados = d;
  const c = ((d.porCliente || {})[clienteId] || {})[tipo];
  if (c && c.n >= 2) return { h: c.h, n: c.n, fonte: 'cliente' };
  const t = (d.porTipo || {})[tipo];
  if (t && t.n >= 5) return { h: t.h, n: t.n, fonte: 'tipo' };
  return { h: DURACAO_PADRAO[tipo] || 2, n: 0, fonte: 'padrao' };
}

// ---------- Emails ao cliente: cabeçalho sóbrio com a cor Arpuro (RGB 0·134·137, Pantone 321C) ----------
const COR_ARPURO = '#008689';
function cabecalhoEmail(subtitulo) {
  const e = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-bottom:3px solid ${COR_ARPURO}"><tr>
    <td style="font-family:Arial,Helvetica,sans-serif;padding:14px 18px 10px"><img src="${e(new URL('img/logo-arpuro.png', location.href).href)}" alt="ARPURO" width="140" style="height:auto;vertical-align:middle;border:0">
      <span style="font-size:13px;color:#64748b;white-space:nowrap">&nbsp;Climatização e Ventilação</span>
      <div style="font-size:14px;color:#334155;margin-top:4px">${e(subtitulo)}</div></td></tr></table>`;
}

// ---------- Artigos (stock do armazém da climatização, vindo do PHC) ----------
// disponível = stock − reservado em FO abertas no PHC − ainda em guias abertas no PHC
//              − reservado em folhas da plataforma − em guias abertas da plataforma
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
function disponivel(a) {
  return r3((a.stock || 0) - (a.reservadoPHC || 0) - (a.emGuiasPHC || 0) - (a.resFolhas || 0) - (a.resGuias || 0));
}
const fmtQtd = (n) => r3(n).toLocaleString('pt-PT', { maximumFractionDigits: 3 });
async function pesquisarArtigos(texto) {
  const palavras = normalizar(texto).split(/[^a-z0-9]+/).filter((p) => p.length >= 2).map((p) => p.slice(0, 15));
  if (!palavras.length) return [];
  const chave = palavras.reduce((a, b) => (b.length > a.length ? b : a));
  // Texto sem espaços também é procurado como início da referência (ex.: «Vent+» → VENT+CONTROL):
  // uma palavra curta e comum («vent») pode ter mais de 20 artigos e deixar de fora o que se procura.
  const ref = String(texto || '').trim().toUpperCase();
  const porRef = ref.length >= 2 && !/\s/.test(ref)
    ? getDocs(query(collection(db, 'artigos'), where('ref', '>=', ref), where('ref', '<=', ref + '\uf8ff'), limit(10))).catch(() => null)
    : null;
  const [snap, snapRef] = await Promise.all([
    getDocs(query(collection(db, 'artigos'), where('pesquisa', 'array-contains', chave), limit(PAGINA_TAM))), porRef]);
  const vistos = new Set();
  const lista = (sn) => (sn ? sn.docs : []).filter((d) => !vistos.has(d.id) && vistos.add(d.id)).map((d) => ({ id: d.id, ...d.data() }));
  const exatos = lista(snapRef).filter((a) => a.ativo !== false);
  const resto = lista(snap).filter((a) => a.ativo !== false && palavras.every((p) => (a.pesquisa || []).includes(p)));
  const ordem = (a, b) => disponivel(b) - disponivel(a) || (a.ref || '').localeCompare(b.ref || '');
  return [...exatos.sort(ordem), ...resto.sort(ordem)];
}
// Acumula movimentos de reserva por artigo e aplica-os dentro de uma transação (lê primeiro, escreve depois).
// mov: { artigoId: { resFolhas: +x, resGuias: -y } }; exigeDisponivel: artigos que não podem ficar negativos.
async function aplicarReservas(tx, mov, exigeDisponivel = new Set()) {
  const ids = Object.keys(mov);
  const docs = {};
  for (const id of ids) {
    const s = await tx.get(doc(db, 'artigos', id));
    if (!s.exists()) throw Object.assign(new Error('Artigo não encontrado: ' + id), { code: 'artigo' });
    docs[id] = s.data();
  }
  return () => {
    for (const id of ids) {
      const a = docs[id];
      const novo = { resFolhas: r3((a.resFolhas || 0) + (mov[id].resFolhas || 0)), resGuias: r3((a.resGuias || 0) + (mov[id].resGuias || 0)) };
      if (novo.resFolhas < 0) novo.resFolhas = 0;
      if (novo.resGuias < 0) novo.resGuias = 0;
      if (exigeDisponivel.has(id) && disponivel({ ...a, ...novo }) < -0.0005) {
        throw Object.assign(new Error(`Sem stock disponível de ${a.ref} (disponível: ${fmtQtd(disponivel(a))} ${a.unidade || ''}).`), { code: 'stock' });
      }
      tx.update(doc(db, 'artigos', id), { ...novo, resAtualizadoEm: serverTimestamp() });
    }
  };
}
// N.º de série → id do documento em series/ (maiúsculas, sem espaços; «/» e outros trocados por ~XX)
function idSerie(sr) {
  return String(sr || '').toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9._-]/g, (c) => '~' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}
function limparSerie(sr) { return String(sr || '').trim().toUpperCase().replace(/\s+/g, ''); }

// Procura um n.º de série: onde está a ser usado na plataforma (series/) e, se estiver no armazém AC do PHC
// (equipamentos/, vindo da tabela MA pela PontePHC), o artigo a que pertence. Só a pedido (2–3 leituras).
async function procurarSerie(texto) {
  const t = limparSerie(texto);
  if (t.length < 3 || /\s/.test(String(texto).trim())) return null;
  const id = idSerie(t);
  const [so, se] = await Promise.all([getDoc(doc(db, 'series', id)), getDoc(doc(db, 'equipamentos', id)).catch(() => null)]);
  const r = { serie: t, uso: so.exists() ? so.data() : null, equip: se && se.exists() ? se.data() : null, artigo: null };
  if (r.equip) r.serie = r.equip.serie || t;
  if (r.equip && r.equip.artigoId) {
    try { const a = await getDoc(doc(db, 'artigos', r.equip.artigoId)); if (a.exists()) r.artigo = { id: a.id, ...a.data() }; } catch (e) { /* sem artigo */ }
  }
  return r.uso || r.equip ? r : null;
}

// Local de carga das guias: armazém de Climatização (99), em Oliveira de Azeméis.
const ARMAZEM_AC = { nome: 'Armazém Climatização (99)', morada: 'AV. DR. ANIBAL BELEZA, EDIFICIO VIA ROMANA, C', codigoPostal: '3720-251', localidade: 'OLIVEIRA DE AZEMEIS' };
function moradaCarga() { return `${ARMAZEM_AC.morada}\n${ARMAZEM_AC.codigoPostal} ${ARMAZEM_AC.localidade}`; }

// N.º de série em armazém (equipamentos/, vindos da MA do PHC pela PontePHC) de um artigo, para escolher em vez de escrever.
// Uma consulta por artigo e por página (fica em memória).
const _seriesArmazem = {};
function limparCacheSeries() { for (const k of Object.keys(_seriesArmazem)) delete _seriesArmazem[k]; }
function seriesEmArmazem(artigoId) {
  if (!artigoId) return Promise.resolve([]);
  if (!_seriesArmazem[artigoId]) {
    // em armazém no PHC (MA), tirando os que já estão numa guia ou aplicados numa folha da plataforma
    _seriesArmazem[artigoId] = Promise.all([
      getDocs(query(collection(db, 'equipamentos'), where('artigoId', '==', artigoId), limit(80))),
      getDocs(query(collection(db, 'series'), where('artigoId', '==', artigoId), limit(200))).catch(() => null),
    ]).then(([s, u]) => {
      const usados = new Set(u ? u.docs.filter((d) => ['guia', 'folha'].includes(d.data().estado)).map((d) => idSerie(d.data().serie || d.id)) : []);
      return s.docs.map((d) => d.data().serie).filter((x) => x && !usados.has(idSerie(x))).sort();
    }).catch(() => []);
  }
  return _seriesArmazem[artigoId];
}
// Botões com os n.º de série em armazém que ainda não foram escolhidos.
function htmlChipsSeries(lista, usados, atributo) {
  const ja = new Set((usados || []).map((x) => idSerie(x)));
  const livres = lista.filter((x) => !ja.has(idSerie(x)));
  if (!lista.length) return '<span class="muted">Sem n.º de série deste artigo em armazém (PHC).</span>';
  if (!livres.length) return '<span class="muted">Todos os n.º de série em armazém já foram escolhidos.</span>';
  return `<span class="muted">Em armazém (toque para escolher):</span> ${livres.map((x) => `<button type="button" class="serie-chip" ${atributo}="${esc(x)}">${esc(x)}</button>`).join('')}`;
}

// Ao faturar/anular uma folha, o material dela deixa de estar reservado na plataforma.
function movLibertarFolha(f) {
  const mov = {};
  for (const m of f.materiais || []) if (m.artigoId) (mov[m.artigoId] = mov[m.artigoId] || { resFolhas: 0 }).resFolhas -= Number(m.qtd) || 0;
  return mov;
}

// ---------- «Campainha» da PontePHC: depois de criar guias, compras, emails ou avisos, a ponte (que lê só este documento
// de 10 em 10 s) trata-os logo. Sem campainha também são tratados, no ciclo de 10 min. Erros ignorados.
function tocarCampainha() {
  if (!SESSAO) return;
  setDoc(doc(db, 'controlo', 'campainha'), { em: serverTimestamp(), por: SESSAO.uid }).catch(() => {});
}

// ---------- «Sincronizar com o PHC agora» (staff): a PontePHC vê o pedido em ~30 s e corre um ciclo completo ----------
async function pedirSincronizacao(btn, aoConcluir) {
  await comBotao(btn, async () => {
    const ref = doc(db, 'controlo', 'sincronizar');
    try {
      await setDoc(ref, { estado: 'Pedido', pedidoEm: serverTimestamp(), pedidoPor: SESSAO.uid, pedidoPorNome: SESSAO.nome || SESSAO.email });
      tocarCampainha();
    } catch (e) { toast(erroFirebase(e), 'erro'); return; }
    toast('Pedido enviado ao servidor. A sincronização demora 1 a 2 minutos…', 'ok', 6000);
    for (let i = 0; i < 24; i++) {   // até 4 minutos, uma leitura a cada 10 s
      await new Promise((r) => setTimeout(r, 10000));
      let d;
      try { d = (await getDoc(ref)).data() || {}; } catch (e) { continue; }
      if (d.estado === 'Concluído') {
        toast('Sincronização com o PHC concluída' + (d.resultado && d.resultado !== 'OK' ? ': ' + d.resultado : '.'), d.resultado === 'OK' ? 'ok' : 'erro', 6000);
        if (aoConcluir) aoConcluir();
        return;
      }
    }
    toast('O servidor ainda não respondeu. Confirme que o serviço PontePHC está a correr.', 'erro', 8000);
  });
}

// ---------- Folhas de obra: criação (partilhada pela página Folhas e pela geração dos contratos) ----------
// Prefixos para a pesquisa (n.º, cliente, NIF, avaria) — iguais aos que a PontePHC grava nas folhas do PHC.
// N.º da folha para mostrar: só o sequencial («FO-2026-0005» → «FO 5»); guardado continua com o ano (único e pesquisável).
// ---------- Contagem até à gravação no PHC (PontePHC) ----------
// Mostra quanto falta, em princípio, para o documento estar gravado no PHC; depois confirma de 30 em 30 s (máx. 15 min).
const PRAZO_PHC_MIN = { registo: 2, guia: 8 };
let _contagem = null;
function pararContagem() { if (_contagem) { clearInterval(_contagem); _contagem = null; } }
// Estado da gravação no PHC (produção: campo «phc» escrito pela PontePHC). Só para o staff.
function htmlPHC(p, tipo, id = 'detPhc') {
  if (!p) return '';
  const n = p.obrano ? `${tipo} n.º ${p.obrano}/${p.ano}` : '';
  return `<p class="${p.erro ? 'aviso-phc erro' : 'muted'}" id="${id}" style="margin-top:0">${p.erro ? `Erro ao gravar no PHC: ${esc(p.erro)}` : `PHC: ${esc(n)}`}${p.em ? ' · ' + esc(fmtDataHora(p.em)) : ''}${p.avisos ? `<br><span class="aviso-phc-txt">${esc(p.avisos)}</span>` : ''}</p>`;
}

function contagemPHC(el, desde, minutos, texto, verificar) {
  pararContagem();
  if (!el) return;
  const fim = (paraData(desde) || new Date()).getTime() + minutos * 60000;
  let proxima = 0, ocupado = false;
  const mmss = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  const tick = async () => {
    if (!el.isConnected) { pararContagem(); return; }
    const falta = Math.ceil((fim - Date.now()) / 1000);
    if (falta > 0) { el.innerHTML = `${esc(texto)} <b class="contagem-tempo">${mmss(falta)}</b>`; return; }
    if (Date.now() - fim > 15 * 60000) { el.innerHTML = 'Ainda não gravado no PHC. Se demorar, avise o escritório (a PontePHC pode estar parada).'; pararContagem(); return; }
    el.innerHTML = 'A confirmar a gravação no PHC… <span class="muted">(volta a ver de 30 em 30 s)</span>';
    if (ocupado || Date.now() < proxima) return;
    ocupado = true; proxima = Date.now() + 30000;
    try { await verificar(); } catch (e) { /* tenta de novo */ } finally { ocupado = false; }
  };
  tick();
  _contagem = setInterval(tick, 1000);
}

function nFO(numero) { return String(numero || '').replace(/^FO-\d{4}-0*(\d+)$/, 'FO $1'); }
function tokensFolha(numero, clienteNome, nif, descricao) {
  const n = String(numero || '');
  return tokensPesquisa(n, n.split('-').pop().replace(/^0+/, ''), clienteNome, String(nif || '').replace(/\D/g, ''), descricao).slice(0, 400);
}
// Numeração FO-AAAA-NNNN no contador do ano; toda a folha nova nasce «Por agendar». extraTx(tx, fRef, numero) corre na mesma transação.
async function criarFolhaNova(cliente, dados, extraTx = null) {
  const ano = new Date().getFullYear();
  const cRef = doc(db, 'contadores', 'folhas-' + ano);
  const fRef = doc(collection(db, 'folhas'));
  let numero = '';
  await runTransaction(db, async (tx) => {
    const c = await tx.get(cRef);
    const pre = extraTx ? await extraTx(tx, null, null) : null;   // leituras extra (antes das escritas)
    const n = (c.exists() ? c.data().valor : 0) + 1;
    numero = `FO-${ano}-${String(n).padStart(4, '0')}`;
    tx.set(cRef, { valor: n });
    // técnico que cria uma folha para si, com data: já nasce «Agendada» (pode começar logo)
    const estadoIni = SESSAO.perfil === 'tecnico' && dados.tecnicoUid === SESSAO.uid && dados.dataPrevista ? 'Agendada' : 'Por agendar';
    tx.set(fRef, {
      ...dados,
      numero,
      clienteId: cliente.id, clienteNome: cliente.nome, clienteNif: cliente.nif || '', clienteEmail: dados.clienteEmail || cliente.email || '',
      pesquisa: tokensFolha(numero, cliente.nome, cliente.nif, dados.descricao),
      estado: estadoIni,
      historico: [{ estado: estadoIni, de: null, uid: SESSAO.uid, nome: SESSAO.nome || SESSAO.email, em: Timestamp.now(), ...(dados.contratoId ? { nota: 'Gerada pelo contrato ' + dados.contratoNumero } : {}) }],
      observacoesTecnico: '',
      criadoEm: serverTimestamp(), criadoPor: SESSAO.uid, criadoPorNome: SESSAO.nome || SESSAO.email,
      estadoAlteradoEm: serverTimestamp(),
    });
    if (pre) pre(fRef, numero);
  });
  return fRef.id;
}

// ---------- Contratos de manutenção ----------
const PERIODICIDADES = { Mensal: 1, Bimestral: 2, Trimestral: 3, Semestral: 6, Anual: 12 };
function addMeses(d, n) {
  const x = new Date(d);
  const dia = x.getDate();
  x.setDate(1); x.setMonth(x.getMonth() + n);
  const ult = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(dia, ult));
  return x;
}
// Quando gerar a folha da visita: «antecedência» dias antes da data da visita.
function dataGeracao(proxima, antecedencia) { return addDias(inicioDia(proxima), -(Number(antecedencia) || 0)); }
function descricaoVisita(ct) {
  const eq = (ct.equipamentos || []).map((e) => [e.descricao, e.marca, e.serie ? 'n.º ' + e.serie : '', e.local].filter(Boolean).join(' · '));
  return [`Manutenção ${String(ct.periodicidade || '').toLowerCase()} — contrato ${ct.numero}.`, ct.ambito || '', eq.length ? 'Equipamentos:\n- ' + eq.join('\n- ') : '']
    .filter(Boolean).join('\n');
}
// Gera a folha da próxima visita de um contrato e avança a próxima data, numa só transação (nunca duplica).
async function gerarVisitaContrato(ctId, { forcar = false } = {}) {
  const ctRef = doc(db, 'contratos', ctId);
  const ct0 = (await getDoc(ctRef)).data();
  if (!ct0 || ct0.estado !== 'Ativo' || !ct0.proximaData) return null;
  const prox = paraData(ct0.proximaData);
  if (!forcar && dataGeracao(prox, ct0.antecedenciaDias) > new Date()) return null;
  if (ct0.dataFim && prox > paraData(ct0.dataFim) && !ct0.renovacaoAutomatica) return null;
  const [h, m] = String(ct0.horaPreferida || '09:00').split(':').map(Number);
  const quando = new Date(prox); quando.setHours(h || 9, m || 0, 0, 0);
  const cliente = { id: ct0.clienteId, nome: ct0.clienteNome, nif: ct0.clienteNif || '', email: ct0.clienteEmail || '' };
  const dados = {
    tipo: 'Manutenção', tecnicoUid: ct0.tecnicoUid || '', tecnicoNome: ct0.tecnicoNome || '',
    dataPrevista: Timestamp.fromDate(quando), duracaoPrevista: Number(ct0.duracaoPrevista) || 0,
    morada: ct0.morada || '', codigoPostal: ct0.codigoPostal || '', localidade: ct0.localidade || '', contacto: ct0.contacto || '', telefone: ct0.telefone || '',
    descricao: descricaoVisita(ct0), tarefasExtra: (ct0.tarefas || []).slice(0, 30),
    origem: 'contrato', contratoId: ctId, contratoNumero: ct0.numero, atualizadoEm: serverTimestamp(), atualizadoPor: SESSAO.uid,
  };
  // máquinas com gases fluorados do contrato: a folha leva-as, para o técnico registar a verificação de fugas em todas de uma vez
  const maqs = (ct0.equipamentos || []).map((e) => e.maquinaId).filter(Boolean).slice(0, 100);
  if (maqs.length) dados.maquinas = maqs;
  let gerada = null;
  const id = await criarFolhaNova(cliente, dados, async (tx) => {
    const s = await tx.get(ctRef);
    const ct = s.data();
    // outro utilizador gerou entretanto?
    if (!ct || ct.estado !== 'Ativo' || !ct.proximaData || paraData(ct.proximaData).getTime() !== prox.getTime()) throw Object.assign(new Error('já gerada'), { code: 'ja-gerada' });
    return (fRef, numero) => {
      let nova = addMeses(prox, PERIODICIDADES[ct.periodicidade] || 12);
      const alt = { proximaData: Timestamp.fromDate(nova), geracaoEm: Timestamp.fromDate(dataGeracao(nova, ct.antecedenciaDias)),
        ultimaVisita: Timestamp.fromDate(prox), atualizadoEm: serverTimestamp(), atualizadoPor: SESSAO.uid,
        folhas: [{ folhaId: fRef.id, numero, data: Timestamp.fromDate(quando) }, ...(ct.folhas || [])].slice(0, 24) };
      // fim do contrato: renova por mais um ano, ou deixa de gerar
      if (ct.dataFim && nova > paraData(ct.dataFim)) {
        if (ct.renovacaoAutomatica) alt.dataFim = Timestamp.fromDate(addMeses(paraData(ct.dataFim), 12));
        else alt.geracaoEm = Timestamp.fromDate(new Date(2999, 0, 1));
      }
      tx.update(ctRef, alt);
      gerada = numero;
    };
  }).catch((e) => { if (e.code === 'ja-gerada') return null; throw e; });
  return id ? { id, numero: gerada } : null;
}
// Gera todas as visitas em falta (contratos ativos com data de geração já passada). Corre ao abrir as páginas (staff), no máx. 1 vez por hora neste aparelho.
async function gerarManutencoesPendentes({ forcar = false } = {}) {
  if (!ehStaff(SESSAO.perfil)) return [];
  const chave = 'manut.ultima.' + SESSAO.uid;
  try { if (!forcar && Date.now() - Number(localStorage.getItem(chave) || 0) < 3600e3) return []; } catch (e) { /* sem storage */ }
  const feitas = [];
  try {
    for (let volta = 0; volta < 3; volta++) {   // até 3 visitas em atraso por contrato
      const snap = await getDocs(query(collection(db, 'contratos'), where('estado', '==', 'Ativo'), where('geracaoEm', '<=', Timestamp.now()), orderBy('geracaoEm'), limit(20)));
      if (snap.empty) break;
      let nesta = 0;
      for (const d of snap.docs) { const r = await gerarVisitaContrato(d.id); if (r) { feitas.push(r); nesta++; } }
      if (!nesta) break;
    }
    try { localStorage.setItem(chave, String(Date.now())); } catch (e) { /* sem storage */ }
  } catch (e) { console.warn('Contratos:', e); }
  return feitas;
}

// Lista de técnicos ativos (coleção pequena; lida uma vez por página).
let _tecnicos = null;
async function carregarTecnicos() {
  if (_tecnicos) return _tecnicos;
  const col = collection(db, 'utilizadores');
  const [a, b] = await Promise.all([
    getDocs(query(col, where('perfil', '==', 'tecnico'), where('ativo', '==', true), limit(50))),
    getDocs(query(col, where('tecnico', '==', true), where('ativo', '==', true), limit(50))),
  ]);
  const mapa = new Map();
  for (const d of [...a.docs, ...b.docs]) mapa.set(d.id, { uid: d.id, ...d.data() });
  _tecnicos = [...mapa.values()].sort((x, y) => (x.nome || '').localeCompare(y.nome || '', 'pt'));
  return _tecnicos;
}


// ===================== Mensagens nas folhas de obra =====================
// folhas/{id}/mensagens/{m}: {texto, etiqueta, autorUid, autorNome, autorPerfil, criadoEm} — não se alteram nem apagam.
// conversas/{folhaId}: resumo da conversa da folha — quem participa (toda a equipa: Master, backoffice e técnicos) e
// `porLer` (quem ainda não leu a última mensagem). «Marcar como não lida» volta a pôr o próprio uid em `porLer`.
// listas/equipa: uids de todos os utilizadores ativos (Master, backoffice, técnicos) e emailsAviso (emails do Master),
// atualizada pelo Master ao entrar. Mensagem de um técnico → email ao Master. Avisos no telemóvel: avisos/{id} (PontePHC → FCM).
const ETIQUETAS_MSG = ['Pedido de orçamento', 'Material', 'Agendamento', 'Urgente'];
let MSG_POR_LER = new Map();   // folhaId → conversa por ler (atualizado em tempo real)
let _msgUnsub = null;
function vigiarMensagens() {
  if (_msgUnsub) return;
  try {
    _msgUnsub = onSnapshot(query(collection(db, 'conversas'), where('porLer', 'array-contains', SESSAO.uid), orderBy('ultimaEm', 'desc'), limit(50)), (sn) => {
      MSG_POR_LER = new Map(sn.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
      const b = document.getElementById('navMsg');
      if (b) { b.textContent = MSG_POR_LER.size > 9 ? '9+' : String(MSG_POR_LER.size); b.classList.toggle('oculto', !MSG_POR_LER.size); }
      marcarListaMsg();
      document.dispatchEvent(new CustomEvent('mensagens', { detail: MSG_POR_LER }));
    }, (e) => console.warn('mensagens:', e.message));
  } catch (e) { console.warn('mensagens:', e.message); }
  avisosAoEntrar();
}
// assinala nas listas (folhas, agenda) as folhas com mensagens por ler
function marcarListaMsg() {
  for (const el of document.querySelectorAll('#lista [data-id], #equipa [data-id]')) el.classList.toggle('li-porler', MSG_POR_LER.has(el.dataset.id));
}
// os scripts de módulo correm com a página já lida: ligar já
for (const id of ['lista', 'equipa']) {
  const el = document.getElementById(id);
  if (el) new MutationObserver(() => { if (MSG_POR_LER.size) marcarListaMsg(); }).observe(el, { childList: true, subtree: id === 'equipa' });
}
async function atualizarEscritorio() {
  try {
    if (sessionStorage.getItem('equipaOk') === SESSAO.uid) return;
    const sn = await getDocs(query(collection(db, 'utilizadores'), where('perfil', 'in', ['master', 'backoffice', 'tecnico']), limit(60)));
    const ativos = sn.docs.filter((d) => d.data().ativo === true);
    const uids = ativos.map((d) => d.id).sort();
    const emailsAviso = ativos.filter((d) => d.data().perfil === 'master').map((d) => d.data().email).filter(Boolean).sort();
    const staffUids = ativos.filter((d) => ['master', 'backoffice'].includes(d.data().perfil)).map((d) => d.id).sort();
    const atual = await getDoc(doc(db, 'listas', 'equipa'));
    const a = atual.exists() ? atual.data() : {};
    if (JSON.stringify((a.uids || []).slice().sort()) !== JSON.stringify(uids) || JSON.stringify((a.emailsAviso || []).slice().sort()) !== JSON.stringify(emailsAviso)
      || JSON.stringify((a.staffUids || []).slice().sort()) !== JSON.stringify(staffUids)) {
      await setDoc(doc(db, 'listas', 'equipa'), { uids, emailsAviso, staffUids, atualizadoEm: serverTimestamp() });
    }
    sessionStorage.setItem('equipaOk', SESSAO.uid);
  } catch (e) { console.warn('equipa:', e.message); }
}
let _equipa = null;
async function listaEquipa() {
  if (_equipa) return _equipa;
  try {
    const s = await getDoc(doc(db, 'listas', 'equipa'));
    _equipa = s.exists() ? { uids: s.data().uids || [], emailsAviso: s.data().emailsAviso || [], staffUids: s.data().staffUids || [] } : { uids: [], emailsAviso: [], staffUids: [] };
  } catch (e) { _equipa = { uids: [], emailsAviso: [], staffUids: [] }; }
  return _equipa;
}
// Aviso no telemóvel sobre uma folha (nova, atribuída, reagendada). Nunca para quem fez a alteração. Falhar não impede nada.
// para: lista de uids, ou 'escritorio' (Master e backoffice)
async function avisoFolha(f, para, titulo, texto) {
  try {
    let uids = para === 'escritorio' ? (await listaEquipa()).staffUids : para;
    uids = [...new Set((uids || []).filter((u) => u && u !== SESSAO.uid))].slice(0, 30);
    if (!uids.length) return false;
    await setDoc(doc(collection(db, 'avisos')), { uids, titulo: String(titulo).slice(0, 120), texto: String(texto).slice(0, 200),
      link: urlAbsoluto('folhas', { id: f.id }), folhaId: f.id, estado: 'Pendente', criadoPor: SESSAO.uid, criadoEm: serverTimestamp() });
    tocarCampainha();
    return true;
  } catch (e) { console.warn('aviso:', e.message); return false; }
}
function textoAvisoFolha(f) {
  const quando = f.dataPrevista ? fmtData(f.dataPrevista, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'por agendar';
  return [f.clienteNome, f.localidade, quando, (f.descricao || '').split('\n')[0]].filter(Boolean).join(' · ');
}
// endereço absoluto de uma página (para emails e avisos no telemóvel)
function urlAbsoluto(nome, params) { return new URL(pagina(nome, params), location.href).href; }
// envia uma mensagem na folha: avisa toda a equipa (por ler + aviso no telemóvel) e, se for de um técnico, o Master por email
// f: { id, numero, clienteNome, tecnicoUid }
async function enviarMensagem(f, texto, etiqueta = '') {
  const t = String(texto || '').trim().slice(0, 2000);
  if (!t) throw new Error('Escreva a mensagem.');
  const etq = ETIQUETAS_MSG.includes(etiqueta) ? etiqueta : '';
  const conv = await getDoc(doc(db, 'conversas', f.id)).catch(() => null);
  const ant = conv && conv.exists() ? conv.data() : null;
  const eq = await listaEquipa();
  const participantes = [...new Set([...eq.uids, ...(ant ? ant.participantes || [] : []), f.tecnicoUid, SESSAO.uid].filter(Boolean))].slice(0, 30);
  const porLer = participantes.filter((u) => u !== SESSAO.uid);
  const nome = SESSAO.nome || SESSAO.email;
  const folhaNumero = f.numero || f.folhaNumero || (ant && ant.folhaNumero) || '';
  const clienteNome = f.clienteNome || (ant && ant.clienteNome) || '';
  const titulo = `${nFO(folhaNumero) || 'Folha'} · ${clienteNome}`.slice(0, 120);
  const link = urlAbsoluto('mensagens', { f: f.id });
  const b = writeBatch(db);
  b.set(doc(collection(db, 'folhas', f.id, 'mensagens')), { texto: t, etiqueta: etq, autorUid: SESSAO.uid, autorNome: nome, autorPerfil: SESSAO.perfil, criadoEm: serverTimestamp() });
  b.set(doc(db, 'conversas', f.id), {
    folhaId: f.id, folhaNumero, clienteNome, tecnicoUid: f.tecnicoUid || (ant && ant.tecnicoUid) || '',
    participantes, porLer, n: ((ant && ant.n) || 0) + 1, ultimaEm: serverTimestamp(), ultimaTexto: t.slice(0, 160),
    ultimaPorUid: SESSAO.uid, ultimaPorNome: nome, ultimaEtiqueta: etq,
  });
  if (porLer.length) {
    b.set(doc(collection(db, 'avisos')), { uids: porLer, titulo, texto: `${etq ? etq + ' · ' : ''}${nome}: ${t}`.slice(0, 200), link, folhaId: f.id,
      estado: 'Pendente', criadoPor: SESSAO.uid, criadoEm: serverTimestamp() });
  }
  if (SESSAO.perfil === 'tecnico') {
    for (const para of eq.emailsAviso.slice(0, 3)) {
      const html = `${cabecalhoEmail()}<p><b>${esc(nome)}</b> escreveu na <b>${esc(titulo)}</b>${etq ? ` <span style="background:#fff3cd;padding:1px 6px;border-radius:8px">${esc(etq)}</span>` : ''}:</p>
        <blockquote style="border-left:4px solid #008689;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(t)}</blockquote>
        <p><a href="${esc(link)}">Abrir a conversa na plataforma</a></p>`;
      b.set(doc(collection(db, 'emails')), { tipo: 'mensagem', estado: 'Pendente', para, assunto: `Mensagem de ${nome} — ${titulo}`.slice(0, 200),
        html, texto: `${nome} escreveu na ${titulo}:\n\n${t}\n\n${link}`, assinaturaPng: '', folhaId: '', criadoPor: SESSAO.uid, criadoEm: serverTimestamp() });
    }
  }
  await b.commit();
  if (porLer.length || SESSAO.perfil === 'tecnico') tocarCampainha();
}
async function marcarConversa(folhaId, lida) {
  await updateDoc(doc(db, 'conversas', folhaId), { porLer: lida ? arrayRemove(SESSAO.uid) : arrayUnion(SESSAO.uid) });
}

// ---------- Avisos no telemóvel (Firebase Cloud Messaging; a PontePHC envia) ----------
// Chave pública «Web Push» (Definições do projeto › Cloud Messaging › Certificados Web Push). Pública: pode estar no código.
const VAPID_KEY = window.__VAPID_TESTE || 'BFzZ0WuEyUd1zff42N6lK1FTH1q80Ne6iNQZk7MfM-zwYFOo4T7aEFKCAX5YHrNwB5hfYM-C8bYlNL2iUKJDVe0';
const ehIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const emModoApp = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// 'ativo' | 'desligado' | 'bloqueado' | 'instalar' (iPhone fora do ecrã principal) | 'indisponivel'
async function estadoAvisos() {
  if (!VAPID_KEY) return 'indisponivel';
  if (ehIOS() && !emModoApp()) return 'instalar';
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'indisponivel';
  try { if (!(await fcmSuportado())) return 'indisponivel'; } catch (e) { return 'indisponivel'; }
  if (Notification.permission === 'denied') return 'bloqueado';
  if (Notification.permission === 'granted' && localStorage.getItem('avisosToken')) return 'ativo';
  return 'desligado';
}
async function idDispositivo(token) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(h)].slice(0, 20).map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function registarDispositivo(pedir) {
  if (pedir) {
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error(p === 'denied' ? 'Os avisos foram bloqueados neste telemóvel. Autorize-os nas definições do browser.' : 'Sem autorização para avisos.');
  }
  const reg = await navigator.serviceWorker.register('firebase-messaging-sw.js', { scope: './' }).catch(() => null);
  const token = await getToken(getMessaging(fbApp), { vapidKey: VAPID_KEY, ...(reg ? { serviceWorkerRegistration: reg } : {}) });
  if (!token) throw new Error('Não foi possível ativar os avisos.');
  if (localStorage.getItem('avisosToken') !== token || localStorage.getItem('avisosUid') !== SESSAO.uid) {
    const id = await idDispositivo(token);
    await setDoc(doc(db, 'dispositivos', id), { uid: SESSAO.uid, token, aparelho: navigator.userAgent.slice(0, 200), atualizadoEm: serverTimestamp() });
    const ant = localStorage.getItem('avisosToken');
    if (ant && ant !== token) { try { await deleteDoc(doc(db, 'dispositivos', await idDispositivo(ant))); } catch (e) { /* de outro utilizador */ } }
    localStorage.setItem('avisosToken', token);
    localStorage.setItem('avisosUid', SESSAO.uid);
  }
  return token;
}
async function desligarAvisos() {
  const t = localStorage.getItem('avisosToken');
  if (t) { try { await deleteDoc(doc(db, 'dispositivos', await idDispositivo(t))); } catch (e) { /* já não existe */ } }
  localStorage.removeItem('avisosToken');
}
// ao entrar: se os avisos já estão ativos neste telemóvel, confirma o registo (o token pode mudar) e mostra avisos com a app aberta
async function avisosAoEntrar() {
  try {
    if ((await estadoAvisos()) !== 'ativo') return;
    if (localStorage.getItem('avisosUid') !== SESSAO.uid) { localStorage.removeItem('avisosToken'); return; }
    await registarDispositivo(false);
    onMessage(getMessaging(fbApp), (m) => { const n = m.notification || {}; toast(`${n.title || 'Mensagem'}: ${n.body || ''}`, 'info', 6000); });
  } catch (e) { console.warn('avisos:', e.message); }
}
// quadro «Avisos no telemóvel» (página Mensagens e Agenda)
async function htmlAvisos(compacto = false) {
  const e = await estadoAvisos();
  if (e === 'indisponivel' || e === 'ativo' && compacto) return '';
  if (compacto && localStorage.getItem('avisosDispensado') === SESSAO.uid) return '';
  const txt = {
    ativo: 'Os avisos estão ligados neste telemóvel: recebe uma notificação quando houver mensagens novas.',
    desligado: 'Receba uma notificação no telemóvel quando houver mensagens novas, mesmo com a app fechada.',
    bloqueado: 'Os avisos estão bloqueados neste telemóvel. Autorize as notificações nas definições do browser (ou da app) e volte a carregar.',
    instalar: 'No iPhone, os avisos só funcionam com a app no ecrã principal: Safari › Partilhar › «Adicionar ao ecrã principal». Depois abra a app pelo ícone e volte aqui.',
  }[e];
  return `<div class="cartao avisos-cartao" id="cartaoAvisos">
    <div class="cab-cartao"><h3 style="margin:0">Avisos no telemóvel</h3>${compacto ? '<button class="btn btn-peq" id="btnAvisosNao" type="button">Agora não</button>' : ''}</div>
    <p class="muted" style="margin:6px 0 8px">${esc(txt)}</p>
    ${e === 'desligado' ? '<button class="btn btn-primario" id="btnAvisos" type="button">Ativar avisos</button>' : ''}
    ${e === 'ativo' ? '<button class="btn" id="btnAvisosOff" type="button">Desligar avisos</button>' : ''}
  </div>`;
}
function ligarAvisos(redesenhar) {
  const b = $('#btnAvisos'), off = $('#btnAvisosOff'), nao = $('#btnAvisosNao');
  if (b) b.onclick = () => comBotao(b, async () => {
    try { await registarDispositivo(true); toast('Avisos ligados neste telemóvel.', 'ok'); } catch (e) { toast(e.message || erroFirebase(e), 'erro', 6000); }
    redesenhar();
  });
  if (off) off.onclick = () => comBotao(off, async () => { await desligarAvisos(); toast('Avisos desligados neste telemóvel.', 'ok'); redesenhar(); });
  if (nao) nao.onclick = () => { localStorage.setItem('avisosDispensado', SESSAO.uid); redesenhar(); };
}


// ===================== Fecho do dia (técnicos) =====================
// Na 1.ª entrada de cada dia útil, o técnico confirma o dia útil anterior: total de horas registadas nas folhas
// (se ≠ 8 h, justifica) e o material das guias desse dia que não foi aplicado em folhas (visto em cada linha).
// Fica em fechos/{uid}_{AAAA-MM-DD} e segue um email ao Master com o resumo.
const HORAS_DIA = 8;
const fmtHorasDia = (h) => (Math.round((Number(h) || 0) * 100) / 100).toLocaleString('pt-PT') + ' h';
function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(ano, mes - 1, dia);
}
// feriados nacionais (Portugal)
function feriadosPT(ano) {
  const p = pascoa(ano), f = (d) => isoLocal(d);
  return new Set(['01-01', '04-25', '05-01', '06-10', '08-15', '10-05', '11-01', '12-01', '12-08', '12-25'].map((x) => `${ano}-${x}`)
    .concat([f(addDias(p, -2)), f(p), f(addDias(p, 60))]));
}
function diaUtil(d) { const w = d.getDay(); return w !== 0 && w !== 6 && !feriadosPT(d.getFullYear()).has(isoLocal(d)); }
function diaUtilAnterior(d) { let x = addDias(inicioDia(d), -1); for (let n = 0; n < 10 && !diaUtil(x); n++) x = addDias(x, -1); return x; }
async function resumoDia(dia) {
  const iso = isoLocal(dia);
  const mesmoDia = (t) => t && isoLocal(paraData(t)) === iso;
  let colabId = null;
  try { const c = await getDocs(query(collection(db, 'colaboradores'), where('uid', '==', SESSAO.uid), limit(1))); colabId = c.docs[0] ? c.docs[0].id : null; } catch (e) { /* sem ficha de colaborador */ }
  // horas: tempos desse dia em qualquer folha (alterada desde esse dia) em que ele esteve na equipa
  const fs = await getDocs(query(collection(db, 'folhas'), where('atualizadoEm', '>=', Timestamp.fromDate(inicioDia(dia))), orderBy('atualizadoEm', 'desc'), limit(150)));
  const folhas = [];
  for (const d of fs.docs) {
    const f = d.data();
    const h = (f.tempos || []).filter((t) => mesmoDia(t.data) && ((t.equipa || []).length ? t.equipa.some((p) => p.id === colabId) : t.uid === SESSAO.uid))
      .reduce((s, t) => s + (Number(t.horas) || 0), 0);
    if (h > 0) folhas.push({ id: d.id, numero: f.numero, cliente: f.clienteNome, horas: Math.round(h * 100) / 100 });
  }
  const total = Math.round(folhas.reduce((s, f) => s + f.horas, 0) * 100) / 100;
  // material: guias que saíram nesse dia, ainda abertas, com linhas por aplicar
  // só igualdades (sem orderBy): o Firestore serve com os índices simples, não precisa de índice composto
  const gs = await getDocs(query(collection(db, 'guias'), where('tecnicoUid', '==', SESSAO.uid), where('estado', '==', 'Comunicada'), limit(60)));
  const materiais = [];
  for (const d of gs.docs) {
    const g = d.data();
    if (!mesmoDia(g.dataSaida)) continue;
    for (const l of g.linhas || []) {
      const falta = Math.round(((Number(l.qtd) || 0) - (Number(l.consumido) || 0) - (Number(l.devolvido) || 0)) * 1000) / 1000;
      if (falta > 0) materiais.push({ guiaId: d.id, guia: g.numero || '', linha: l.id, ref: l.ref, design: l.design, unidade: l.unidade || '', qtd: Number(l.qtd) || 0, porAplicar: falta });
    }
  }
  return { iso, folhas, total, materiais };
}
async function verificarFechoDia(forcar = false) {
  try {
    const hoje = new Date();
    if (!forcar && !diaUtil(hoje) && !window.__FECHO_TESTE) return;
    const dia = diaUtilAnterior(hoje), iso = isoLocal(dia), chave = `fecho_${SESSAO.uid}`;
    if (!forcar && localStorage.getItem(chave) === iso) return;
    const ja = await getDoc(doc(db, 'fechos', `${SESSAO.uid}_${iso}`));
    if (ja.exists()) { localStorage.setItem(chave, iso); return; }
    const r = await resumoDia(dia);
    const precisaJust = Math.abs(r.total - HORAS_DIA) > 0.01;
    const nomeDia = dia.toLocaleDateString('pt-PT', { weekday: 'long' });
    const c = abrirModal(`Fecho de ${nomeDia}, ${fmtData(dia)}`, `
      <p style="margin-top:0">Antes de começar o dia, confirme o dia útil anterior.</p>
      <h3 style="margin:8px 0 4px">Horas registadas</h3>
      ${r.folhas.length ? `<ul class="fecho-lista">${r.folhas.map((f) => `<li><span>${esc(nFO(f.numero))} · ${esc(f.cliente || '')}</span><b>${esc(fmtHorasDia(f.horas))}</b></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">Nenhuma hora registada nas suas folhas.</p>'}
      <p style="margin:6px 0" id="fechoTotal"><b>Total: ${esc(fmtHorasDia(r.total))}</b>${precisaJust ? ` <span class="etq urgente">≠ ${HORAS_DIA} h</span>` : ' ✓'}</p>
      ${precisaJust ? `<label class="campo"><span>Porque não tem ${HORAS_DIA} horas? *</span><textarea id="fechoJust" maxlength="1000" rows="3" placeholder="ex.: manhã na oficina; ajudei o colega na FO 1830; consulta médica…"></textarea></label>` : ''}
      <h3 style="margin:12px 0 4px">Material das guias por aplicar</h3>
      ${r.materiais.length ? `<p class="muted" style="margin:0 0 6px">Saiu nas guias desse dia e não foi aplicado em nenhuma folha. Se foi aplicado, registe-o na folha antes de confirmar.</p>
        <div class="fecho-mat">${r.materiais.map((m, k) => `<label class="tarefa"><input type="checkbox" data-mat="${k}"> <span><b>${esc(fmtQtd(m.porAplicar))} ${esc(m.unidade)}</b> ${esc(m.ref)} — ${esc(m.design)}<br><span class="muted">Guia ${esc(m.guia || '')} · confirmo que <b>não foi aplicado</b></span></span></label>`).join('')}</div>`
        : '<p class="muted" style="margin:0">Nada por aplicar. ✓</p>'}
      <div class="msg-erro" id="fechoErro"></div>
      <div class="acoes">${r.materiais.length ? '<button class="btn" id="fechoDepois" type="button">Registar primeiro nas folhas</button>' : ''}<button class="btn btn-primario" id="fechoOk" type="button">Confirmar e enviar</button></div>`, { fixo: true });
    const depois = $('#fechoDepois', c);
    if (depois) depois.onclick = () => { fecharModal(); location.href = pagina('folhas'); };
    $('#fechoOk', c).onclick = () => comBotao($('#fechoOk', c), async () => {
      const erro = (m) => { $('#fechoErro', c).textContent = m; };
      const just = precisaJust ? $('#fechoJust', c).value.trim() : '';
      if (precisaJust && just.length < 5) return erro(`Justifique porque não tem ${HORAS_DIA} horas.`);
      if ($$('[data-mat]', c).some((x) => !x.checked)) return erro('Confirme cada linha de material (visto), ou registe-o primeiro na folha.');
      const nome = SESSAO.nome || SESSAO.email;
      const dados = {
        uid: SESSAO.uid, nome, dia: iso, horas: r.total, horasPrevistas: HORAS_DIA, justificacao: just.slice(0, 1000),
        folhas: r.folhas.slice(0, 30).map((f) => ({ id: f.id, numero: f.numero || '', cliente: (f.cliente || '').slice(0, 120), horas: f.horas })),
        materiais: r.materiais.slice(0, 60).map((m) => ({ guiaId: m.guiaId, guia: m.guia, ref: m.ref || '', design: (m.design || '').slice(0, 120), unidade: m.unidade, porAplicar: m.porAplicar })),
        criadoEm: serverTimestamp(),
      };
      try {
        const eq = await listaEquipa();
        const b = writeBatch(db);
        b.set(doc(db, 'fechos', `${SESSAO.uid}_${iso}`), dados);
        const td = 'style="border-bottom:1px solid #ddd;padding:4px 8px"';
        const html = `${cabecalhoEmail()}<p><b>${esc(nome)}</b> — fecho de ${esc(nomeDia)}, ${esc(fmtData(dia))}</p>
          <p style="font-size:16px">Total de horas: <b>${esc(fmtHorasDia(r.total))}</b>${precisaJust ? ` <span style="color:#b42318">(≠ ${HORAS_DIA} h)</span>` : ''}</p>
          ${r.folhas.length ? `<table style="border-collapse:collapse">${r.folhas.map((f) => `<tr><td ${td}>${esc(nFO(f.numero))}</td><td ${td}>${esc(f.cliente || '')}</td><td ${td}><b>${esc(fmtHorasDia(f.horas))}</b></td></tr>`).join('')}</table>` : '<p>Sem horas registadas nas folhas.</p>'}
          ${precisaJust ? `<p><b>Justificação:</b></p><blockquote style="border-left:4px solid #b42318;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(just)}</blockquote>` : ''}
          <p><b>Material das guias desse dia não aplicado em folhas</b> (confirmado pelo técnico):</p>
          ${r.materiais.length ? `<table style="border-collapse:collapse">${r.materiais.map((m) => `<tr><td ${td}>Guia ${esc(m.guia)}</td><td ${td}>${esc(m.ref)}</td><td ${td}>${esc(m.design)}</td><td ${td}><b>${esc(fmtQtd(m.porAplicar))} ${esc(m.unidade)}</b></td></tr>`).join('')}</table>` : '<p>Nenhum.</p>'}`;
        const texto = `${nome} — fecho de ${fmtData(dia)}\nTotal: ${fmtHorasDia(r.total)}\n${r.folhas.map((f) => `${nFO(f.numero)} ${f.cliente}: ${fmtHorasDia(f.horas)}`).join('\n')}${precisaJust ? `\nJustificação: ${just}` : ''}\nMaterial não aplicado:\n${r.materiais.map((m) => `Guia ${m.guia} ${m.ref} ${m.design}: ${fmtQtd(m.porAplicar)} ${m.unidade}`).join('\n') || 'Nenhum'}`;
        for (const para of eq.emailsAviso.slice(0, 3)) {
          b.set(doc(collection(db, 'emails')), { tipo: 'fecho', estado: 'Pendente', para, assunto: `Fecho do dia ${fmtData(dia)} — ${nome}: ${fmtHorasDia(r.total)}${precisaJust ? ' (justificado)' : ''}`.slice(0, 200),
            html, texto, assinaturaPng: '', folhaId: '', criadoPor: SESSAO.uid, criadoEm: serverTimestamp() });
        }
        await b.commit();
        tocarCampainha();
        localStorage.setItem(chave, iso);
        fecharModal();
        toast('Fecho do dia enviado. Bom trabalho!', 'ok');
      } catch (e) { erro(e.code === 'permission-denied' ? 'Sem permissão (o fecho deste dia já foi enviado?).' : erroFirebase(e)); }
    });
  } catch (e) {
    // não falhar em silêncio: avisa quem entra (e tenta outra vez na próxima página)
    console.warn('fecho do dia:', e.message);
    toast('Não foi possível preparar o fecho do dia: ' + erroFirebase(e) + '. Avise o escritório.', 'erro');
  }
}


// ===================== Atualização automática =====================
// Cada página sabe com que versão foi gerada (@@BUILD@@). De 10 em 10 minutos e sempre que volta a ficar visível,
// compara com versao.json; se mudou (nova publicação) ou se está aberta há mais de 20 horas, recarrega —
// mas só quando ninguém está a escrever nem tem uma janela aberta, para não perder trabalho.
const VERSAO_APP = '@@BUILD@@';
const ABERTA_EM = Date.now();
let _recarregar = null;
function ocupado() {
  const a = document.activeElement;
  if (document.querySelector('.modal-fundo')) return true;
  if (a && /^(TEXTAREA|INPUT|SELECT)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio') return true;
  return document.visibilityState !== 'visible';
}
function recarregarQuandoLivre(v) {
  if (_recarregar) return;
  const tentar = () => {
    if (ocupado()) { _recarregar = setTimeout(tentar, 30000); return; }
    const u = new URL(location.href);
    u.searchParams.set('_v', (v || '').replace(/\D/g, '') || String(Date.now()));
    location.replace(u.href);
  };
  _recarregar = setTimeout(tentar, 1500);
}
async function verificarVersao() {
  if (VERSAO_APP.startsWith('@@')) return;
  try {
    const r = await fetch('versao.json?t=' + Date.now(), { cache: 'no-store' });
    const v = r.ok ? (await r.json()).build : null;
    if ((v && v !== VERSAO_APP) || Date.now() - ABERTA_EM > 20 * 3600 * 1000) recarregarQuandoLivre(v);
  } catch (e) { /* sem rede: tenta mais tarde */ }
}
setInterval(verificarVersao, 10 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verificarVersao(); });
