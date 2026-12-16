// Simulação do Firebase Storage para os testes: ficheiros guardados no localStorage (data URL) e regras de storage.rules.
const LS = '__fake_storage';
const ler = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } };
const gravar = (d) => localStorage.setItem(LS, JSON.stringify(d));
const erro = (code, msg) => Object.assign(new Error(msg || code), { code });
const espera = () => new Promise((r) => setTimeout(r, 20));
function sessao() {
  const uid = localStorage.getItem('__fake_auth_cur');
  const db = JSON.parse(localStorage.getItem('__fake_db') || '{}');
  const u = uid && db['utilizadores/' + uid];
  return { uid, perfil: u && u.ativo === true ? u.perfil : null, db };
}
function permitido(path, op, meta, tipo, tam) {
  const s = sessao();
  const mn = /^ne\/([^/]+)\/([^/]+)$/.exec(path);
  if (mn) {
    if (op === 'read') return s.perfil === 'master';
    const p = s.db['pedidosNE/' + mn[1]];
    if (op === 'create') return mn[1].length === 32 && ((!!p && p.estado === 'Enviado') || s.perfil === 'master') && tam > 0 && tam <= 10 * 1048576 && /^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/.test(tipo) && !ler()[path];
    return false;
  }
  const m = /^folhas\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (!s.perfil || !m) return false;
  const f = s.db['folhas/' + m[1]];
  const staff = ['master', 'backoffice'].includes(s.perfil);
  const tec = s.perfil === 'tecnico' && !!f;
  if (op === 'read') return staff || s.perfil === 'tecnico';
  const aberta = f && (!['Revista', 'Aguarda NE', 'Faturada', 'Anulada'].includes(f.estado) || (s.perfil === 'master' && !['Faturada', 'Anulada'].includes(f.estado)));
  if (op === 'create') return (staff || tec) && aberta && tam > 0 && tam <= 25 * 1048576 && !/text\/html|javascript|image\/svg|xhtml/i.test(tipo) && meta && meta.criadoPor === s.uid;
  if (op === 'delete') { const o = ler()[path]; return aberta && (staff || (tec && o && o.meta && o.meta.criadoPor === s.uid)); }
  return false;
}
export function getStorage(app) { return { type: 'storage', app }; }
export function ref(st, path) { return { type: 'sref', path, fullPath: path, name: path.split('/').pop() }; }
export function uploadBytesResumable(r, ficheiro, metadata = {}) {
  const obs = [];
  const tarefa = {
    on(_ev, next, errorCb, complete) { obs.push({ next, errorCb, complete }); },
    then(a, b) { return prom.then(a, b); },
    snapshot: { bytesTransferred: 0, totalBytes: ficheiro.size },
  };
  const prom = (async () => {
    await espera();
    const tipo = metadata.contentType || ficheiro.type || 'application/octet-stream';
    if (!permitido(r.path, 'create', metadata.customMetadata, tipo, ficheiro.size)) {
      const e = erro('storage/unauthorized', 'User does not have permission to access ' + r.path);
      obs.forEach((o) => o.errorCb && o.errorCb(e));
      throw e;
    }
    const meio = { bytesTransferred: Math.floor(ficheiro.size / 2), totalBytes: ficheiro.size };
    obs.forEach((o) => o.next && o.next(meio));
    const dados = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(ficheiro); });
    const d = ler(); d[r.path] = { dados, tipo, tam: ficheiro.size, meta: metadata.customMetadata || {} }; gravar(d);
    const fim = { bytesTransferred: ficheiro.size, totalBytes: ficheiro.size, ref: r };
    obs.forEach((o) => o.next && o.next(fim));
    obs.forEach((o) => o.complete && o.complete());
    return fim;
  })();
  prom.catch(() => {});
  return tarefa;
}
export async function getDownloadURL(r) {
  await espera();
  if (!permitido(r.path, 'read')) throw erro('storage/unauthorized');
  const o = ler()[r.path];
  if (!o) throw erro('storage/object-not-found');
  return 'about:blank#fake-storage/' + encodeURIComponent(r.path);
}
export async function deleteObject(r) {
  await espera();
  if (!ler()[r.path]) throw erro('storage/object-not-found');
  if (!permitido(r.path, 'delete')) throw erro('storage/unauthorized');
  const d = ler(); delete d[r.path]; gravar(d);
}
window.__fakeStorage = { ler, existe: (p) => !!ler()[p] };
