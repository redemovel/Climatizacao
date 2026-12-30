#!/usr/bin/env node
// Testes automáticos: node test/run.js  (ou npm test)
//   1) gera as páginas (build.js)
//   2) verifica a sintaxe do JavaScript de cada página
//   3) abre as páginas no Chromium (Playwright) com o Firebase simulado e dados de exemplo,
//      com cada perfil, em telemóvel (375px e 414px) e desktop
//   4) (opcional) confirma que o SDK real do Firebase exporta tudo o que o código importa
// Opções: --so=texto (corre só os testes cujo nome contém o texto), --capturas (grava PNG em test/capturas)
process.env.TZ = 'Europe/Lisbon';
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const seed = require('./seed');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const SO = (args.find((a) => a.startsWith('--so=')) || '').slice(5);
const CAPTURAS = args.includes('--capturas');
const DIR_CAP = path.join(__dirname, 'capturas');
const INDICES = JSON.parse(fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8')).indexes;
const PAGINAS = ['index', 'agenda', 'folhas', 'guias', 'contratos', 'clientes', 'orcamentos', 'faturacao', 'utilizadores', 'proposta', 'encomenda'];

// ---------- 1 e 2: build + sintaxe ----------
execFileSync('node', [path.join(ROOT, 'build.js')], { stdio: 'inherit' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-'));
for (const p of PAGINAS) for (const suf of ['', '-dev']) {
  const html = fs.readFileSync(path.join(ROOT, p + suf + '.html'), 'utf8');
  const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Sem <script type="module"> em ' + p + suf);
  const f = path.join(tmp, p + suf + '.mjs');
  fs.writeFileSync(f, m[1]);
  execFileSync('node', ['--check', f]);
  if (/@@[A-Z]+@@|\{\{[A-Z]+\}\}/.test(html)) throw new Error('Marcador por substituir em ' + p + suf);
}
console.log('✔ sintaxe OK (' + PAGINAS.length * 2 + ' páginas)');

// ---------- servidor estático ----------
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const servidor = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(ROOT, u === '/' ? 'index.html' : u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

// ---------- mini framework ----------
const resultados = [];
const testes = [];
const teste = (nome, fn) => testes.push({ nome, fn });
function assert(c, msg) { if (!c) throw new Error('Falhou: ' + msg); }
function igual(a, b, msg) { if (a !== b) throw new Error(`Falhou: ${msg} (esperado ${JSON.stringify(b)}, obtido ${JSON.stringify(a)})`); }

let BASE;
let browser;
const MOVEIS = [{ width: 375, height: 740 }, { width: 414, height: 860 }];
const DESKTOP = { width: 1280, height: 860 };

async function contexto({ viewport = MOVEIS[0], sdkReal = false, fecho = false } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'Europe/Lisbon', locale: 'pt-PT', hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  const { db, users } = seed.gerar();
  await ctx.addInitScript(({ db, users, idx, fecho }) => {
    window.__fakeIndexes = idx;
    if (!fecho) window.__SEM_FECHO_TESTE = true;   // o fecho do dia só aparece no teste dele
    if (!localStorage.getItem('__fake_seeded')) {
      localStorage.setItem('__fake_db', JSON.stringify(db));
      localStorage.setItem('__fake_auth_users', JSON.stringify(users));
      localStorage.setItem('__fake_seeded', '1');
    }
  }, { db, users, idx: INDICES, fecho });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    const url = route.request().url();
    const m = url.match(/^https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\/(firebase-[a-z]+\.js)$/);
    if (m) {
      const f = sdkReal ? path.join(ROOT, 'node_modules', 'firebase', m[1]) : path.join(__dirname, 'fake', m[1]);
      return route.fulfill({ path: f, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  global.__ultimaPagina = page;
  page._erros = [];
  page.on('pageerror', (e) => page._erros.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_FAILED/.test(m.text())) page._erros.push('console: ' + m.text()); });
  page.on('dialog', (d) => { page._erros.push('dialog nativo: ' + d.message()); d.dismiss(); });
  return { ctx, page };
}

async function entrar(page, quem, { dev = false } = {}) {
  const u = seed.USERS[quem];
  await page.goto(`${BASE}/index${dev ? '-dev' : ''}.html`);
  await page.fill('#email', u.email);
  await page.fill('#pass', seed.PASS);
  await page.click('#btnEntrar');
  if (!u.semPerfil && u.ativo !== false) await page.waitForURL(new RegExp(`agenda${dev ? '-dev' : ''}\\.html`));
}
const fake = (page, expr, arg) => page.evaluate(expr, arg);
async function semOverflow(page, rotulo) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  assert(r.sw <= r.w + 1, `${rotulo}: conteúdo mais largo que o ecrã (${r.sw}px > ${r.w}px)`);
}
async function captura(page, nome) {
  if (!CAPTURAS) return;
  fs.mkdirSync(DIR_CAP, { recursive: true });
  await page.screenshot({ path: path.join(DIR_CAP, nome + '.png'), fullPage: true });
}
const semErros = (page) => assert(!page._erros.length, 'erros na página:\n  ' + page._erros.join('\n  '));
const contar = (page, sel) => page.locator(sel).count();

// =====================================================================
// LOGIN
// =====================================================================
teste('login: palavra-passe errada mostra erro', async () => {
  const { ctx, page } = await contexto();
  await page.goto(BASE + '/index.html');
  await page.fill('#email', 'rbastos@redemovel.pt');
  await page.fill('#pass', 'errada');
  await page.click('#btnEntrar');
  await page.waitForFunction(() => document.querySelector('#erro').textContent.length > 0);
  igual(await page.textContent('#erro'), 'Email ou palavra-passe incorretos.', 'mensagem de erro');
  assert(await page.$eval('.login .logo img', (i) => i.complete && i.naturalWidth > 0), 'logótipo carregado');
  for (const href of await page.$$eval('link[rel~=icon], link[rel=apple-touch-icon], link[rel=manifest]', (l) => l.map((x) => x.href))) {
    const r = await page.request.get(href);
    igual(r.status(), 200, 'ícone/manifest ' + href);
  }
  await semOverflow(page, 'login');
  await captura(page, 'login-375');
  semErros(page); await ctx.close();
});

teste('login: utilizador sem perfil vê o UID para enviar ao administrador', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'semPerfil');
  await page.waitForSelector('#uid');
  igual(await page.textContent('#uid'), 'u-novo', 'UID mostrado');
  // e não consegue abrir páginas internas
  await page.goto(BASE + '/agenda.html');
  await page.waitForURL(/index\.html/);
  semErros(page); await ctx.close();
});

teste('login: utilizador inativo é bloqueado', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'inativo');
  await page.waitForSelector('#uid');
  assert((await page.textContent('#caixa')).includes('desativada'), 'mensagem de conta desativada');
  semErros(page); await ctx.close();
});

teste('sessão: sem login, páginas internas redirecionam para o login', async () => {
  const { ctx, page } = await contexto();
  for (const p of ['agenda', 'folhas', 'guias', 'clientes', 'utilizadores']) {
    await page.goto(`${BASE}/${p}.html`);
    await page.waitForURL(/index\.html/);
  }
  semErros(page); await ctx.close();
});

// =====================================================================
// MENU POR PERFIL
// =====================================================================
for (const [quem, menus] of [['master', ['agenda', 'folhas', 'guias', 'registos', 'maquinas', 'mensagens', 'indicadores', 'contagens', 'contratos', 'clientes', 'orcamentos', 'faturacao', 'utilizadores', 'ajuda']], ['backoffice', ['agenda', 'folhas', 'guias', 'registos', 'maquinas', 'mensagens', 'indicadores', 'contagens', 'contratos', 'clientes', 'ajuda']], ['tecnico1', ['agenda', 'folhas', 'guias', 'registos', 'maquinas', 'mensagens', 'indicadores', 'contagens', 'ajuda']]]) {
  teste(`menu: ${quem} vê ${menus.join(', ')}`, async () => {
    const { ctx, page } = await contexto();
    await entrar(page, quem);
    await page.waitForSelector('#nav a');
    const ids = await page.$$eval('#nav a', (as) => as.map((a) => a.dataset.menu));
    igual(ids.join(','), menus.join(','), 'itens do menu');
    await semOverflow(page, 'menu ' + quem);
    const cortados = await page.$$eval('#nav a', (as) => as.filter((a) => a.scrollWidth > a.clientWidth + 1).map((a) => a.dataset.menu));
    assert(!cortados.length, 'rótulos do menu cortados: ' + cortados);
    await captura(page, 'menu-' + quem);
    semErros(page); await ctx.close();
  });
}

teste('acesso: técnico não entra em Clientes nem Utilizadores; backoffice não entra em Utilizadores', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  for (const p of ['clientes', 'utilizadores']) {
    await page.goto(`${BASE}/${p}.html`);
    await page.waitForSelector('text=Não tem acesso a esta página.');
  }
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'backoffice');
  await page.goto(`${BASE}/utilizadores.html`);
  await page.waitForSelector('text=Não tem acesso a esta página.');
  semErros(page); await ctx.close();
});

// =====================================================================
// AGENDA
// =====================================================================
teste('agenda técnico: hoje mostra só os seus 3 trabalhos, ordenados por hora, poucas leituras', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.evaluate(() => localStorage.setItem('agenda.vista', 'dia'));
  await page.waitForSelector('#lista .lista-item');
  await fake(page, () => window.__fake.zerarLeituras());
  await page.reload();
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#lista .lista-item'), 3, 'n.º de trabalhos hoje');
  const horas = await page.$$eval('#lista .hora', (h) => h.map((x) => x.textContent));
  igual(horas.join(' '), '09:00 11:00 15:00', 'ordem por hora');
  assert(await page.locator('#barraTec').isHidden(), 'técnico não vê seletor de técnicos');
  const leituras = await fake(page, () => window.__fake.leituras());
  assert(leituras <= 6, 'leituras ao abrir a agenda: ' + leituras);
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'agenda ' + vp.width); await captura(page, 'agenda-tecnico-' + vp.width); }
  semErros(page); await ctx.close();
});

teste('agenda: trabalhos em atraso aparecem no topo quando o período inclui hoje', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.evaluate(() => localStorage.setItem('agenda.vista', 'dia'));
  await page.reload();
  await page.waitForSelector('#atrasos .atrasos');
  igual(await contar(page, '#atrasos .lista-item'), 1, 'um trabalho em atraso do João');
  assert((await page.textContent('#atrasos')).includes('Ginásio FitPorto'), 'é a folha pendente');
  await semOverflow(page, 'agenda com atrasos');
  await captura(page, 'agenda-atrasos-375');
  await page.click('#seg');
  await page.waitForFunction(() => document.querySelector('#atrasos').innerHTML === '');
  await page.click('#hoje');
  await page.waitForSelector('#atrasos .atrasos');
  await page.click('#atrasos .lista-item .li-titulo');
  await page.waitForURL(/folhas\.html\?id=fo027/);
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'tecnico2');
  await page.waitForSelector('#lista .lista-item');
  await page.waitForTimeout(200);
  igual(await contar(page, '#atrasos .lista-item'), 0, 'Pedro sem atrasos');
  semErros(page); await ctx.close();
});

teste('agenda técnico: vista semana e navegação', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'tecnico1');
  await page.click('#segVista button[data-v=semana]');
  await page.waitForSelector('.dia-cab');
  const n = await contar(page, '#lista .lista-item');
  const esperado = await fake(page, () => {
    const db = window.__fake.db();
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const seg = new Date(hoje); seg.setDate(seg.getDate() - ((seg.getDay() + 6) % 7));
    const fim = new Date(seg); fim.setDate(fim.getDate() + 7);
    return Object.entries(db).filter(([k, v]) => k.startsWith('folhas/') && v.tecnicoUid === 'u-tec1' && ['Por agendar', 'Agendada', 'Em curso', 'Pendente'].includes(v.estado) && v.dataPrevista.__ts >= seg.getTime() && v.dataPrevista.__ts < fim.getTime()).length;
  });
  igual(n, esperado, 'trabalhos da semana (só por fazer)');
  await semOverflow(page, 'agenda semana');
  await captura(page, 'agenda-semana-414');
  await page.click('#seg');
  await page.waitForFunction(() => !document.querySelector('#lista').textContent.includes('A carregar'));
  await page.click('#hoje');
  await page.waitForSelector('.dia-cab.hoje');
  semErros(page); await ctx.close();
});

teste('agenda backoffice: todos os técnicos e filtro por técnico', async () => {
  const { ctx, page } = await contexto({ viewport: DESKTOP });
  await entrar(page, 'backoffice');
  await page.evaluate(() => localStorage.setItem('agenda.vista', 'dia'));
  await page.reload();
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#lista .lista-item'), 5, 'todos hoje');
  await page.waitForFunction(() => document.querySelectorAll('#selTec option').length > 1);
  await page.selectOption('#selTec', 'u-tec2');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 2);
  await captura(page, 'agenda-backoffice-desktop');
  semErros(page); await ctx.close();
});


teste('agenda: só trabalho por fazer; «Mostrar concluídas» mostra o resto; atrasos só dos últimos 60 dias', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.evaluate(() => localStorage.setItem('agenda.vista', 'semana'));
  await page.reload();
  await page.waitForSelector('#lista .lista-item');
  await page.click('#ant');
  await page.waitForFunction(() => !document.querySelector('#lista').textContent.includes('A carregar'));
  assert(!(await page.locator('#lista .estado-concluida').count()), 'semana passada sem concluídas');
  await page.check('#mostrarConcl');
  await page.waitForSelector('#lista .estado-concluida');
  await page.click('#hoje');
  await page.waitForSelector('#atrasos .atrasos');
  igual(await contar(page, '#atrasos .lista-item'), 1, 'só o atraso recente (a folha de há 90 dias fica de fora)');
  assert(!(await page.textContent('#atrasos')).includes('Ver folhas abertas'), 'técnico não vê a ligação às antigas');
  await page.uncheck('#mostrarConcl');
  semErros(page); await ctx.close();
});

teste('folhas master: abertas há mais de 60 dias e fecho em lote com histórico', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.evaluate(() => localStorage.setItem('agenda.vista', 'dia'));
  await page.reload();
  await page.waitForSelector('#atrasos a[href*="filtro=antigas"]');
  await page.click('#atrasos a[href*="filtro=antigas"]');
  await page.waitForSelector('#barraLote');
  igual(await contar(page, '#lista .lista-item'), 2, 'duas folhas antigas abertas');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'lote ' + vp.width); await captura(page, 'folhas-antigas-' + vp.width); }
  await page.click('#selTodas');
  igual(await page.textContent('#nSel'), '2 selecionadas', 'selecionadas');
  await page.selectOption('#loteEstado', 'Concluída');
  await page.click('#btnLote');
  await page.click('[data-r="1"]');
  await page.waitForSelector('.toast-ok');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('Não há folhas'));
  const ano = new Date().getFullYear() - 1;
  const f = await fake(page, (id) => window.__fake.doc('folhas/' + id), `phc-${ano}-0901`);
  igual(f.estado, 'Concluída', 'estado');
  const h = f.historico[f.historico.length - 1];
  igual(h.de + '→' + h.estado + ' ' + h.uid, 'Em curso→Concluída u-master', 'histórico');
  semErros(page); await ctx.close();
});

teste('folhas backoffice: vê as antigas mas sem fecho em lote', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html?filtro=antigas');
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#lista .lista-item'), 2, 'antigas');
  igual(await contar(page, '#barraLote'), 0, 'sem barra de lote');
  semErros(page); await ctx.close();
});

// =====================================================================
// FOLHAS DE OBRA
// =====================================================================
teste('folhas técnico: vê todas; «As minhas folhas» filtra; muda estados pelo fluxo e fica registado', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  igual(await page.inputValue('#fTec'), '', 'abre em «Todos os técnicos»');
  const todos = await page.$$eval('#lista [data-id]', (a) => a.map((x) => x.dataset.id));
  const tecsTodos = await fake(page, (ids) => ids.map((i) => window.__fake.doc('folhas/' + i).tecnicoUid), todos);
  assert(tecsTodos.some((t) => t !== 'u-tec1'), 'mostra folhas de outros técnicos');
  await page.selectOption('#fTec', '__meu');
  await page.waitForFunction(() => document.querySelectorAll('#lista [data-id]').length > 0);
  await page.waitForTimeout(300);
  const ids = await page.$$eval('#lista [data-id]', (a) => a.map((x) => x.dataset.id));
  const tecs = await fake(page, (ids) => ids.map((i) => window.__fake.doc('folhas/' + i).tecnicoUid), ids);
  assert(tecs.length > 0 && tecs.every((t) => t === 'u-tec1'), 'todas do técnico');
  assert(await page.locator('#btnNova').isVisible(), 'técnico também cria folhas');
  await semOverflow(page, 'folhas lista');
  await captura(page, 'folhas-tecnico-375');

  // abre a folha fo001 (Agendada) a partir da agenda
  await page.goto(BASE + '/folhas.html?id=fo001');
  await page.waitForSelector('#detNumero');
  const botoes = await page.$$eval('[data-estado]', (b) => b.map((x) => x.dataset.estado));
  igual(botoes.join(','), 'Em curso', 'ações em Agendada');
  assert(!(await page.locator('#selCorrigir').count()), 'técnico não corrige estados');
  assert(!(await page.locator('#btnEditar').count()), 'técnico não edita a folha');
  await semOverflow(page, 'folha detalhe');
  await captura(page, 'folha-detalhe-tecnico-375');
  await page.click('[data-estado="Em curso"]');
  await page.waitForSelector('.badge.estado-em-curso');
  // pendente exige motivo
  await page.click('[data-estado="Pendente"]');
  await page.click('#pOk');
  igual(await page.textContent('#pErro'), 'Escolha o motivo.', 'motivo obrigatório');
  await page.check('input[name=motivo][value="Orçamento"]', { force: true });
  await page.fill('#pNota', 'Compressor avariado, orçamentar.');
  await captura(page, 'folha-pendente-modal-375');
  await page.click('#pOk');
  await page.waitForSelector('#pendencia');
  assert((await page.textContent('#pendencia')).includes('Pendente — Orçamento'), 'mostra motivo');
  await page.click('[data-estado="Em curso"]');
  await page.waitForSelector('.det-cab .estado-em-curso');
  igual(await contar(page, '#pendencia'), 0, 'pendência fechada ao retomar');
  // Fase 2: tempos, material, tarefas e relatório
  await page.click('#btnTempo');
  await page.waitForSelector('#tEquipa');
  assert(await page.locator('#tEquipa input[value=col1]').isChecked(), 'o próprio técnico vem marcado');
  assert(!(await page.textContent('#tEquipa')).includes('Antigo Colaborador'), 'inativos não aparecem');
  await page.fill('#tIni', '09:00');
  await page.fill('#tFim', '08:00');
  await page.click('#tGuardar');
  igual(await page.textContent('#tErro'), 'A hora de fim tem de ser depois da de início.', 'valida horas');
  await page.fill('#tFim', '11:30');
  await page.uncheck('#tEquipa input[value=col1]');
  await page.check('#tEquipa input[value=col4]');
  await page.click('#tGuardar');
  igual(await page.textContent('#tErro'), 'Tem de estar pelo menos um técnico.', 'pelo menos um técnico');
  await page.check('#tEquipa input[value=col1]');
  await page.check('#tEquipa input[value=col2]');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'modal tempo ' + vp.width); }
  await captura(page, 'folha-tempo-modal-414');
  await page.setViewportSize(MOVEIS[0]);
  await page.click('#tGuardar');
  await page.waitForSelector('.toast-ok >> text=Tempo registado.');
  assert((await page.textContent('#cartaoTempos')).includes('João Silva, Pedro Costa, Equipa externa — ajudante'), 'nomes da equipa');
  assert((await page.textContent('#cartaoTempos')).includes('09:00–11:30'), 'horas');
  assert((await page.textContent('#totalHoras')).includes('7,5 h'), 'total 2,5 h × 3 pessoas');
  await page.click('#btnMaterial');
  await page.click('#mGuardar');
  igual(await page.textContent('#mErro'), 'Indique a descrição do material.', 'valida material');
  await page.fill('#mDesc', 'Tubo de cobre 1/4"');
  assert(!(await page.isVisible('#mRef')), 'sem referência livre fora do stock');
  await page.fill('#mQtd', '3,5'.replace(',', '.'));
  await page.selectOption('#mUn', 'm');
  await page.click('#mGuardar');
  await page.waitForSelector('.toast-ok >> text=Material registado.');
  await page.check('[data-tarefa="Limpeza do local"]');
  await page.waitForFunction(() => window.__fake.doc('folhas/fo001').tarefas?.['Limpeza do local'] === true);
  await page.fill('#relatorio', 'Limpeza de filtros e verificação de pressões.');
  await page.click('#btnRelatorio');
  await page.waitForSelector('.toast-ok >> text=Relatório guardado.');
  assert(!(await page.textContent('#vDetalhe')).includes('€'), 'técnico não vê valores');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'folha trabalho ' + vp.width); await captura(page, 'folha-trabalho-' + vp.width); }
  await page.setViewportSize(MOVEIS[0]);
  // concluir: relatório + assinatura obrigatórios
  await page.click('[data-estado="Concluída"]');
  await page.waitForSelector('#cAss');
  await page.fill('#cNome', 'Sr. Manuel');
  await page.click('#cOk');
  igual(await page.textContent('#cErro'), 'Peça ao cliente para assinar, ou marque «Cliente ausente».', 'assinatura obrigatória');
  const box = await page.locator('#cAss').boundingBox();
  await page.mouse.move(box.x + 30, box.y + 60);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 30 + i * 25, box.y + 60 + (i % 2 ? 30 : -20));
  await page.mouse.up();
  igual(await page.inputValue('#cEmail'), 'geral@cliente-teste.pt', 'email do cliente');
  await page.fill('#cEmail', '');
  await page.click('#cOk');
  igual(await page.textContent('#cErro'), 'Indique o email do cliente: o relatório é sempre enviado.', 'relatório obrigatório');
  await page.fill('#cEmail', 'geral@cliente-teste.pt');
  await semOverflow(page, 'modal concluir');
  await captura(page, 'folha-concluir-375');
  await page.click('#cOk');
  await page.waitForSelector('.det-cab .estado-concluida');
  await page.waitForSelector('#assinaturaCli img');
  igual(await contar(page, '#btnTempo'), 0, 'técnico já não regista tempos depois de concluída');
  await page.fill('#obs', 'Filtros limpos. Pressões OK.');
  await page.click('#btnObs');
  await page.waitForSelector('.toast-ok >> text=Observações guardadas.');
  const f = await fake(page, () => window.__fake.doc('folhas/fo001'));
  igual(f.estado, 'Concluída', 'estado final');
  igual(f.historico.length, 5, 'histórico com 5 registos');
  igual(f.historico[2].motivo, 'Orçamento', 'motivo no histórico');
  igual(f.historico[4].uid, 'u-tec1', 'quem mudou');
  assert(f.historico[4].em && f.historico[4].em.seconds > 0, 'timestamp no histórico');
  igual(f.pendencia, null, 'pendência limpa');
  igual(f.observacoesTecnico, 'Filtros limpos. Pressões OK.', 'observações');
  igual(f.tempos.length + ' ' + f.tempos[0].horas + ' ' + f.tempos[0].tecnicos + ' ' + f.tempos[0].ajudantes + ' ' + f.tempos[0].aprendizes, '1 2.5 2 1 0', 'tempo gravado');
  igual(f.tempos[0].equipa.map((p) => p.nome + '/' + p.funcao).join(','), 'João Silva/Técnico,Pedro Costa/Técnico,Equipa externa — ajudante/Ajudante', 'equipa gravada');
  igual(f.materiais[0].descricao + ' ' + f.materiais[0].qtd + ' ' + f.materiais[0].unidade, 'Tubo de cobre 1/4" 3.5 m', 'material gravado');
  igual(f.assinatura.nome, 'Sr. Manuel', 'assinatura');
  assert(f.assinatura.imagem.startsWith('data:image/png') && f.assinatura.imagem.length < 200000, 'imagem da assinatura pequena: ' + f.assinatura.imagem.length);
  igual(f.relatorio, 'Limpeza de filtros e verificação de pressões.', 'relatório');
  const em = await fake(page, () => Object.values(window.__fake.db()).filter((v) => v.tipo === 'relatorio'));
  igual(em.length + ' ' + em[0].para + ' ' + em[0].estado + ' ' + em[0].folhaId, '1 geral@cliente-teste.pt Pendente fo001', 'email do relatório em fila');
  assert(em[0].html.includes('cid:assinatura') && em[0].html.includes('Tubo de cobre') && !em[0].html.includes('€') && em[0].assinaturaPng.startsWith('data:image/png'), 'relatório com material, assinatura e sem preços');
  igual(f.relatorioCliente.para, 'geral@cliente-teste.pt', 'folha regista o pedido de envio');
  assert((await page.textContent('#estadoRelatorio')).includes('A enviar para geral@cliente-teste.pt'), 'mostra estado do envio');
  // concluída: técnico já não tem ações (Faturada é só backoffice/master)
  igual(await contar(page, '[data-estado]'), 0, 'sem ações após concluída');
  semErros(page); await ctx.close();
});

teste('fase 2: técnico não regista trabalho em folha agendada; regras recusam concluir sem assinatura', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html?id=fo002');
  await page.waitForSelector('#detNumero');
  igual(await contar(page, '#btnTempo'), 0, 'sem «+ Tempo» em Agendada');
  assert(await page.locator('[data-tarefa]').first().isDisabled(), 'tarefas só de leitura');
  const tenta = (id, alt) => page.evaluate(async ([id, alt]) => {
    try { await window.__fake.atualizarComoUtilizador('folhas/' + id, alt); return 'ok'; } catch (e) { return e.code; }
  }, [id, alt]);
  igual(await tenta('fo002', { relatorio: 'x' }), 'permission-denied', 'relatório em Agendada');
  const f3 = await fake(page, () => window.__fake.db()['folhas/fo003']);
  const hist = [...f3.historico, { estado: 'Concluída', de: 'Em curso', uid: 'u-tec1', nome: 'João Silva', em: { seconds: 1 } }];
  igual(await tenta('fo003', { estado: 'Concluída', historico: hist }), 'permission-denied', 'concluir sem assinatura');
  igual(await tenta('fo003', { tempos: [{ id: 'a', horas: 1 }] }), 'ok', 'tempo em curso');
  igual(await tenta('fo003', { tecnicoUid: 'u-tec2' }), 'permission-denied', 'técnico não muda o responsável');
  semErros(page); await ctx.close();
});

teste('colaboradores: master cria lista inicial e edita; técnico só lê', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.evaluate(() => { const db = window.__fake.db(); for (const k of Object.keys(db)) if (k.startsWith('colaboradores/')) delete db[k]; localStorage.setItem('__fake_db', JSON.stringify(db)); });
  await page.goto(BASE + '/utilizadores.html');
  await page.click('#btnColIniciais');
  await page.waitForSelector('[data-col]');
  igual(await contar(page, '[data-col]'), 6, 'seis colaboradores');
  assert((await page.textContent('#listaCol')).includes('Pascoal Rodrigues'), 'Pascoal');
  await page.click('[data-col] >> text=Aprendiz');
  await page.selectOption('#cFuncao', 'Ajudante');
  await page.click('#cGuardar');
  await page.waitForSelector('.toast-ok >> text=Colaborador guardado.');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'colaboradores ' + vp.width); await captura(page, 'colaboradores-' + vp.width); }
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'tecnico1');
  const r = await page.evaluate(async () => {
    const k = Object.keys(window.__fake.db()).find((x) => x.startsWith('colaboradores/'));
    try { await window.__fake.atualizarComoUtilizador(k, { funcao: 'Ajudante' }); return 'ok'; } catch (e) { return e.code; }
  });
  igual(r, 'permission-denied', 'técnico não altera colaboradores');
  semErros(page); await ctx.close();
});

teste('fase 2: master define preço/hora e vê o valor da mão de obra; backoffice não', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/utilizadores.html');
  await page.click('#btnPrecos');
  await page.fill('#pTab', 'Tipo_inter\tTipo_tecni\tPreco_hora\tA_hora\tA_hora1\nManutenção;Técnico;20,40\nManutenção;Técnico-Técnico-Ajudante;51,00\nAT/Instalação;Técnico-Aprendiz;30,00\nlinha errada\nAssistência Técnica   \tTécnico   \t   22,800000\t   27,360000\t   25,080000\t 50,000000\t 100,000000\nManutenção\tAjudante\t14,400000\t17,280000\t15,840000\t50\t100');
  await semOverflow(page, 'preço/hora');
  await captura(page, 'precos-hora-375');
  await page.click('#pGuardar');
  await page.waitForSelector('.toast >> text=5 linhas, 1 ignoradas');
  const t = await fake(page, () => window.__fake.doc('config/precosHora'));
  igual(t.linhas.length, 5, 'linhas (cabeçalho saltado; equipa só de ajudante aceite)');
  igual(JSON.stringify(t.linhas[3]), JSON.stringify({ tipo: 'Assistência Técnica', composicao: 'Técnico', tecnicos: 1, ajudantes: 0, aprendizes: 0, preco: 22.8, hora1: 27.36, hora2: 25.08 }), 'linha colada do PHC com A_hora e A_hora1');
  igual(JSON.stringify(t.linhas[1]), JSON.stringify({ tipo: 'Manutenção', composicao: 'Técnico-Técnico-Ajudante', tecnicos: 2, ajudantes: 1, aprendizes: 0, preco: 51 }), 'linha equipa');
  igual(t.linhas[2].aprendizes, 1, 'aprendiz contado');
  // folha de manutenção com 2,5 h de 2 técnicos + 1 ajudante num dia útil
  await fake(page, () => {
    const db = window.__fake.db();
    const d = new Date(); d.setHours(12, 0, 0, 0);
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
    window.__fake.set('folhas/fo006', { ...db['folhas/fo006'], tipo: 'Manutenção', estado: 'Em curso',
      tempos: [{ id: 'x1', data: { __ts: d.getTime() }, inicio: '09:00', fim: '11:30', horas: 2.5, tecnicos: 2, ajudantes: 1, aprendizes: 0, uid: 'u-tec1', nome: 'João Silva',
        equipa: [{ id: 'col1', nome: 'João Silva', funcao: 'Técnico' }, { id: 'col2', nome: 'Pedro Costa', funcao: 'Técnico' }, { id: 'col4', nome: 'Equipa externa — ajudante', funcao: 'Ajudante' }] }] });
  });
  await page.goto(BASE + '/folhas.html?id=fo006');
  await page.waitForSelector('#totalMO');   // automático, sem botão
  assert((await page.textContent('#valorMO')).includes('Técnico-Técnico-Ajudante'), 'linha da tabela usada');
  // 2,5 h no dia (mais de 2 h): tudo ao preço/hora sem agravamento: 2,5 × 51 = 127,50
  assert((await page.textContent('#totalMO')).includes('127,50'), 'total MO: ' + await page.textContent('#totalMO'));
  await captura(page, 'valor-mo-375');
  // manhã + tarde no mesmo dia: a deslocação (acréscimo da 1.ª/2.ª hora) conta só uma vez
  const temposOrig = await fake(page, () => window.__fake.db()['folhas/fo006'].tempos);
  await fake(page, () => {
    const f = window.__fake.db()['folhas/fo006'], t = f.tempos[0];
    window.__fake.set('folhas/fo006', { ...f, tempos: [{ ...t, id: 'm', inicio: '09:00', fim: '12:30', horas: 3.5 }, { ...t, id: 't', inicio: '14:00', fim: '18:00', horas: 4 }] });
  });
  await page.goto(BASE + '/folhas.html?id=fo006&r=2');
  await page.waitForSelector('#totalMO');
  // manhã + tarde = 7,5 h no dia: 7,5 × 51 = 382,50
  assert((await page.textContent('#totalMO')).includes('382,50'), 'horas do dia somadas: ' + await page.textContent('#totalMO'));
  // 3 técnicos registam cada um o seu tempo, no mesmo horário: é UMA equipa (Técnico-Técnico-Técnico) e a deslocação é sobre a equipa
  const tabOrig = await fake(page, () => window.__fake.db()['config/precosHora']);
  await fake(page, () => {
    const db = window.__fake.db(), tab = db['config/precosHora'], f = db['folhas/fo006'], t = f.tempos[0];
    window.__fake.set('config/precosHora', { ...tab, linhas: [...tab.linhas, { tipo: 'Manutenção', composicao: 'Técnico-Técnico-Técnico', tecnicos: 3, ajudantes: 0, aprendizes: 0, preco: 68.4, hora1: 82.08, hora2: 75.24 }] });
    const p = (id, nome) => ({ ...t, id: 'e' + id, inicio: '09:00', fim: '11:00', horas: 2, tecnicos: 1, ajudantes: 0, aprendizes: 0, equipa: [{ id, nome, funcao: 'Técnico' }] });
    window.__fake.set('folhas/fo006', { ...f, tempos: [p('col1', 'João Silva'), p('col2', 'Pedro Costa'), p('col3', 'Rui Alves')] });
  });
  await page.goto(BASE + '/folhas.html?id=fo006&r=3');
  await page.waitForSelector('#totalMO');
  const vmo = await page.textContent('#valorMO');
  // 2 h no dia (a equipa conta uma vez): as 2 h ao preço da 2.ª hora da equipa: 2 × 75,24 = 150,48
  assert(vmo.includes('Técnico-Técnico-Técnico') && vmo.includes('75,24') && vmo.includes('2.ª hora') && !vmo.includes('Deslocação'), 'equipa, preço da 2.ª hora: ' + vmo);
  assert((await page.textContent('#totalMO')).includes('150,48'), 'total equipa: ' + await page.textContent('#totalMO'));
  // 1 h só: preço da 1.ª hora (82,08)
  await fake(page, () => { const f = window.__fake.db()['folhas/fo006']; window.__fake.set('folhas/fo006', { ...f, tempos: f.tempos.map((t) => ({ ...t, fim: '10:00', horas: 1 })) }); });
  await page.goto(BASE + '/folhas.html?id=fo006&r=4');
  await page.waitForSelector('#totalMO');
  assert((await page.textContent('#totalMO')).includes('82,08'), '1 h: preço da 1.ª hora: ' + await page.textContent('#totalMO'));
  await captura(page, 'valor-mo-equipa-375');
  await fake(page, (tb) => window.__fake.set('config/precosHora', tb), tabOrig);
  await fake(page, (t) => window.__fake.set('folhas/fo006', { ...window.__fake.db()['folhas/fo006'], tempos: t }), temposOrig);
  // rentabilidade: custo/hora por pessoa (definido em Colaboradores) + material com custo e PVP
  await page.goto(BASE + '/utilizadores.html');
  await page.waitForSelector('[data-col]');
  for (const [nome, v] of [['João Silva', '15'], ['Pedro Costa', '14'], ['Equipa externa — ajudante', '10']]) {
    await page.click(`[data-col]:has-text("${nome}")`);
    await page.fill('#cCusto', v);
    await page.click('#cGuardar');
    await page.waitForFunction((n) => !document.querySelector('.modal') && [...document.querySelectorAll('[data-col]')].some((e) => e.textContent.includes(n) && e.textContent.includes('/h')), nome);
  }
  igual(JSON.stringify((await fake(page, () => window.__fake.doc('config/custos'))).hora), JSON.stringify({ col1: 15, col2: 14, col4: 10 }), 'custos/hora');
  await fake(page, () => {
    window.__fake.set('artigos/TC14/privado/custo', { custo: 2.77, pvp: 6 });
    const f = window.__fake.doc('folhas/fo006');
    window.__fake.set('folhas/fo006', { ...f, materiais: [{ id: 'm1', artigoId: 'TC14', ref: 'TC14', descricao: 'Tubo cobre 1/4"', qtd: 10, unidade: 'm' }],
      phcTeste: { bostamp: 'X1', obrano: 7, ano: 2026, base: 'TESTE', em: new Date(), erro: '', avisos: '' } });
  });
  await page.goto(BASE + '/folhas.html?id=fo006');
  await page.waitForSelector('#rentMargem');
  // venda 127,50 + 60 = 187,50; custo 2,5×(15+14+10)=97,50 + 27,70 = 125,20; margem 62,30 (33%)
  assert((await page.textContent('#rentMargem')).includes('62,30'), 'margem: ' + await page.textContent('#cartaoRent'));
  assert((await page.textContent('#detPhcTeste')).includes('FO n.º 7/2026'), 'n.º na base de testes (master)');
  await semOverflow(page, 'rentabilidade 375');
  await captura(page, 'rentabilidade-375');
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html?id=fo006');
  await page.waitForSelector('#cartaoTempos');
  await page.waitForTimeout(200);
  igual(await contar(page, '#valorMO'), 0, 'backoffice sem valores');
  igual(await contar(page, '#cartaoRent'), 0, 'backoffice sem rentabilidade');
  igual(await contar(page, '#detPhcTeste'), 0, 'backoffice não vê a base de testes');
  assert(!(await page.textContent('#vDetalhe')).includes('€'), 'backoffice não vê euros');
  const negado = await page.evaluate(async () => {
    try { await window.__fake.lerComoUtilizador('config/precosHora'); return 'lido'; } catch (e) { return e.code; }
  });
  igual(negado, 'permission-denied', 'backoffice não lê a tabela');
  semErros(page); await ctx.close();
});

teste('folhas importadas do PHC: mostram dossier, estado PHC e linhas (sem preços)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html?id=phc-' + new Date().getFullYear() + '-1785');
  await page.waitForSelector('#cartaoPhc');
  const t = await page.textContent('#cartaoPhc');
  assert(t.includes('Dossier 1785') && t.includes('3-Em Execução') && t.includes('Serviço Técnico (Equipa)') && t.includes('8 h'), 'conteúdo: ' + t);
  assert(!/€|preço/i.test(t), 'sem preços');
  assert(t.includes('Ficha fluorados'), 'tarefas');
  assert((await page.textContent('#temposPhcFolha')).includes('Ricardo Pereira'), 'tempos do PHC no registo de tempos');
  assert(t.includes('Substituído o ligador') && t.includes('2146895') && t.includes('Em garantia'), 'relatório, V/Encomenda e situação');
  assert(!t.includes('paga a 60 dias'), 'observações internas não aparecem ao técnico');
  igual(await contar(page, '#btnValores'), 0, 'técnico sem botão de valores');
  const neg = await page.evaluate(async () => {
    const m = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
    try { await m.getDoc(m.doc({ type: 'firestore' }, 'folhas', 'phc-' + new Date().getFullYear() + '-1785', 'privado', 'phc')); return 'leu'; } catch (e) { return e.code; }
  });
  igual(neg, 'permission-denied', 'técnico não lê os valores (regras)');
  await page.click('[data-estado="Pendente"]');
  await page.check('input[name=motivo][value="Peças"]', { force: true });
  await page.click('#pOk');
  await page.waitForSelector('#pendencia');
  await semOverflow(page, 'folha importada');
  await captura(page, 'folha-importada-375');
  semErros(page); await ctx.close();
});

teste('folhas importadas do PHC: Master vê valores; backoffice não', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/folhas.html?id=phc-' + new Date().getFullYear() + '-1785');
  await page.click('#btnValores');
  await page.waitForSelector('#totalVenda');
  assert((await page.textContent('#totalVenda')).includes('958,80'), 'total venda');
  assert((await page.textContent('#valoresPhc')).includes('Técnico-Técnico'), 'valor hora');
  await captura(page, 'folha-valores-master-375');
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html?id=phc-' + new Date().getFullYear() + '-1785');
  await page.waitForSelector('#cartaoPhc');
  igual(await contar(page, '#btnValores'), 0, 'backoffice sem valores');
  semErros(page); await ctx.close();
});

teste('folhas técnico: trabalha nas folhas dos outros técnicos (estados, tempos, documentos)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  const outra = await fake(page, () => Object.keys(window.__fake.db()).find((k) => /^folhas\/fo\d+$/.test(k) && window.__fake.db()[k].tecnicoUid === 'u-tec2' && ['Agendada', 'Em curso'].includes(window.__fake.db()[k].estado)).split('/')[1]);
  await fake(page, (id) => window.__fake.set('folhas/' + id, { ...window.__fake.db()['folhas/' + id], estado: 'Em curso' }), outra);
  // lista: «Todos os técnicos» mostra-a
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.waitForSelector(`#lista [data-id="${outra}"]`);
  await page.goto(BASE + '/folhas.html?id=' + outra);
  await page.waitForSelector('#btnTempo');
  igual(await contar(page, '#soConsulta'), 0, 'não é só consulta');
  assert(await contar(page, '[data-estado]') > 0, 'botões de estado');
  igual(await contar(page, '#btnDoc'), 1, 'junta documentos');
  await page.waitForSelector('#cartaoMsg');
  const r = await page.evaluate(async (id) => {
    const fs = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
    try { await fs.updateDoc(fs.doc(fs.getFirestore(), 'folhas', id), { observacoesTecnico: 'x' }); return 'ok'; } catch (e) { return e.code; }
  }, outra);
  igual(r, 'ok', 'altera a folha de outro técnico');
  semErros(page); await ctx.close();
});

teste('folhas: agenda → detalhe → voltar regressa à agenda', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.waitForSelector('#lista .lista-item');
  await page.click('#lista .lista-item .li-titulo');
  await page.waitForSelector('#detNumero');
  await page.click('#btnVoltar');
  await page.waitForURL(/agenda\.html/);
  semErros(page); await ctx.close();
});

teste('folhas backoffice: filtros, paginação e pesquisa por número', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  const abertas = await fake(page, () => Object.entries(window.__fake.db()).filter(([k, v]) => k.startsWith('folhas/') && ['Por agendar', 'Agendada', 'Em curso', 'Pendente'].includes(v.estado)).length);
  igual(await contar(page, '#lista .lista-item'), abertas, 'abertas');
  assert((await page.textContent('#lista')).includes('Equipamento não arranca'), 'descrição do trabalho na lista');
  await page.selectOption('#fEstado', '');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 20);
  assert(await page.locator('#maisWrap').isVisible(), 'botão carregar mais');
  await page.click('#btnMais');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 35);
  await page.selectOption('#fEstado', 'Concluída');
  await page.waitForFunction(() => [...document.querySelectorAll('#lista .badge')].every((b) => b.textContent === 'Concluída'));
  await page.selectOption('#fTec', 'u-tec2');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length > 0);
  await page.fill('#pNum', '3');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 1);
  assert((await page.textContent('#lista')).includes('FO 3 '), 'encontrou a FO 3 (n.º sem o ano)');
  await semOverflow(page, 'folhas backoffice');
  semErros(page); await ctx.close();
});

teste('folhas técnico: cria folha para si (já Agendada, começa logo) ou por atribuir; lança na AIPOR intervenção de outro técnico', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/folhas.html');
    await page.click('#btnNova');
    await page.waitForSelector('#fFolha');
    await page.fill('#cliQ', 'meli');
    await page.click('#cliProcurar');
    await page.click('#cliRes [data-i="0"]');
    igual(await page.inputValue('#ffTec'), 'u-tec1', 'técnico = o próprio');
    await page.check('input[name=tipo][value=AT]', { force: true });
    await page.fill('#ffDesc', 'Avaria encontrada no local.');
    await semOverflow(page, 'nova folha técnico ' + vp.width);
    if (vp.width === 375) await captura(page, 'folha-nova-tecnico-375');
    await page.click('#ffGuardar');
    await page.waitForSelector('.toast-ok >> text=Folha criada.');
    await page.waitForSelector('[data-estado="Em curso"]');
    const id = new URL(page.url()).searchParams.get('id');
    const f = await fake(page, (i) => window.__fake.doc('folhas/' + i), id);
    igual(f.estado + ' ' + f.tecnicoUid + ' ' + f.historico[0].uid, 'Agendada u-tec1 u-tec1', 'nasce Agendada para o próprio técnico');
    assert(/^FO-\d{4}-\d{4}$/.test(f.numero), 'número sequencial');
    // por atribuir: fica «Por agendar» para o escritório
    await page.goto(BASE + '/folhas.html');
    await page.click('#btnNova');
    await page.fill('#cliQ', 'meli');
    await page.click('#cliProcurar');
    await page.click('#cliRes [data-i="0"]');
    await page.selectOption('#ffTec', '');
    await page.click('#ffGuardar');
    await page.waitForSelector('.toast-ok >> text=Folha criada.');
    const id2 = new URL(page.url()).searchParams.get('id');
    igual((await fake(page, (i) => window.__fake.doc('folhas/' + i), id2)).estado, 'Por agendar', 'por atribuir fica Por agendar');
    // aviso no telemóvel: para si próprio não; por atribuir vai para o escritório
    await page.waitForFunction((i) => Object.values(window.__fake.db()).some((d) => d && d.folhaId === i && Array.isArray(d.uids) && d.titulo), id2);
    const av = await fake(page, (ids) => Object.values(window.__fake.db()).filter((d) => d && Array.isArray(d.uids) && d.titulo && ids.includes(d.folhaId)), [id, id2]);
    igual(av.length + ' ' + av[0].uids.join(',') + ' ' + /por agendar/.test(av[0].titulo), '1 u-bo,u-master true', 'aviso ao escritório, não ao próprio');
    // não pode criar folhas para outro técnico
    const r = await page.evaluate(async () => {
      const fs = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
      const db = fs.getFirestore();
      return fs.setDoc(fs.doc(fs.collection(db, 'folhas')), { numero: 'FO-2026-9999', clienteId: 'phc-1234', clienteNome: 'X', tipo: 'AT', tecnicoUid: 'u-tec2', tecnicoNome: 'Pedro',
        dataPrevista: fs.Timestamp.now(), estado: 'Agendada', historico: [{ estado: 'Agendada', uid: 'u-tec1', em: fs.Timestamp.now() }], criadoEm: fs.serverTimestamp(), criadoPor: 'u-tec1' }).then(() => 'ok', (e) => e.code);
    });
    igual(r, 'permission-denied', 'não cria folha para outro técnico');
    semErros(page); await ctx.close();
  }
  // AIPOR: técnico vê as por lançar de todos e lança a de outro técnico
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'tecnico1');
  await fake(page, () => window.__fake.set('intervencoes/int-outro', { maquinaId: 'maq1', clienteId: 'phc-1234', clienteNome: 'Restaurante O Moliceiro, Lda', data: new Date(), maquina: { marca: 'Daikin', fluido: '17', cargaKg: 2 },
    tecnicoUid: 'u-tec2', tecnicoNome: 'Pedro Costa', tipos: ['verification_test'], aiporEstado: 'Por lançar', criadoPor: 'u-tec2' }));
  await page.goto(BASE + '/maquinas.html');
  await page.selectOption('#fModo', 'aipor');
  await page.waitForSelector('#lista [data-i="int-outro"]');
  await page.goto(BASE + '/maquinas.html?i=int-outro');
  await page.click('#btnLancada');
  await page.waitForFunction(() => (window.__fake.doc('intervencoes/int-outro') || {}).aiporEstado === 'Lançada');
  igual(await contar(page, '#cartaoLote'), 0, 'lote continua só para o escritório');
  semErros(page); await ctx.close();
});

teste('máquinas: intervenção anulada deixa de contar para a próxima verificação (e botão recalcular)', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  await fake(page, () => {
    const m = window.__fake.doc('maquinas/maq1');
    const ant = new Date(2026, 0, 10, 10), hoje = new Date();
    window.__fake.set('intervencoes/int-ant', { maquinaId: 'maq1', clienteId: m.clienteId, clienteNome: m.clienteNome, data: ant, maquina: { marca: 'Daikin', fluido: '43' }, tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', tipos: ['search_or_leak_detection'], fuga: false, aiporEstado: 'Lançada', criadoPor: 'u-tec1' });
    window.__fake.set('intervencoes/int-erro', { maquinaId: 'maq1', clienteId: m.clienteId, clienteNome: m.clienteNome, data: hoje, maquina: { marca: 'Daikin', fluido: '43' }, tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', tipos: ['search_or_leak_detection'], fuga: false, aiporEstado: 'Por lançar', criadoPor: 'u-tec1' });
    window.__fake.set('maquinas/maq1', { ...m, ultimaVerificacao: hoje, proximaVerificacao: new Date(hoje.getFullYear() + 1, hoje.getMonth(), hoje.getDate()) });
  });
  await page.goto(BASE + '/maquinas.html?i=int-erro');
  await page.click('#btnAnularInt');
  await page.click('.modal [data-r="1"]');
  await page.waitForSelector('.toast-ok >> text=Intervenção anulada.');
  await page.waitForFunction(() => { const m = window.__fake.doc('maquinas/maq1'); return m.ultimaVerificacao && new Date(m.ultimaVerificacao.seconds * 1000).getMonth() === 0; });
  const m = await fake(page, () => window.__fake.doc('maquinas/maq1'));
  const p = new Date(m.proximaVerificacao.seconds * 1000);
  igual(p.getFullYear() + '-' + (p.getMonth() + 1) + '-' + p.getDate(), '2027-1-10', 'próxima verificação volta a contar da intervenção anterior');
  // botão recalcular (staff) na máquina
  await page.goto(BASE + '/maquinas.html?m=maq1');
  await page.waitForSelector('#btnRecalc');
  await page.click('#btnRecalc');
  await page.waitForSelector('.toast-ok >> text=Próxima verificação');
  semErros(page); await ctx.close();
});

teste('folhas backoffice: cria folha (cliente, tipo, técnico, data) com número sequencial', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.click('#btnNova');
  await page.waitForSelector('#fFolha');
  // validação: sem cliente
  await page.click('#ffGuardar');
  igual(await page.textContent('#ffErro'), 'Escolha o cliente.', 'valida cliente');
  await page.fill('#cliQ', 'meli');
  await page.click('#cliProcurar');
  await page.waitForSelector('#cliRes [data-i]');
  await page.click('#cliRes [data-i="0"]');
  igual(await page.inputValue('#ffLoc'), 'Aveiro', 'morada preenchida do cliente');
  await page.waitForFunction(() => document.querySelectorAll('#ffTec option').length > 1);
  const opts = await page.$$eval('#ffTec option', (o) => o.map((x) => x.textContent));
  assert(!opts.includes('Rui Antigo'), 'técnico inativo não aparece');
  await page.selectOption('#ffTec', 'u-tec2');
  await page.check('input[name=tipo][value=AT]', { force: true });
  await page.fill('#ffHora', '16:30');
  await page.fill('#ffDesc', 'Fuga de água na unidade interior.');
  await semOverflow(page, 'form nova folha');
  await captura(page, 'folha-nova-375');
  await page.click('#ffGuardar');
  await page.waitForSelector('#detNumero');
  const num = await page.textContent('#detNumero');
  igual(num, 'FO 29', 'número sequencial (sem o ano)');
  const id = new URL(page.url()).searchParams.get('id');
  const f = await fake(page, (id) => window.__fake.doc('folhas/' + id), id);
  igual(f.estado, 'Por agendar', 'estado inicial: Por agendar mesmo com técnico e data');
  igual(f.tecnicoNome, 'Pedro Costa', 'técnico');
  igual(f.tipo, 'AT', 'tipo');
  igual(f.clienteId, 'cli001', 'cliente');
  igual(f.historico.length, 1, 'histórico inicial');
  igual(new Date(f.dataPrevista.seconds * 1000).getHours(), 16, 'hora prevista');
  await page.click('[data-estado="Agendada"]');
  await page.waitForSelector('#aEmail');
  await page.click('#aOk');
  igual(await page.textContent('#aErro'), 'Indique o email do cliente, ou marque «Não enviar aviso desta vez».', 'email do aviso obrigatório');
  await page.fill('#aEmail', 'obra@cliente.pt');
  await captura(page, 'aviso-agendamento-375');
  await page.click('#aOk');
  await page.waitForSelector('.det-cab .estado-agendada');
  const av = await fake(page, () => Object.values(window.__fake.db()).filter((v) => v.tipo === 'agendamento'));
  igual(av.length + ' ' + av[0].para + ' ' + av[0].folhaId, '1 obra@cliente.pt ' + id, 'aviso de agendamento em fila');
  assert(av[0].html.includes('agendada para') && av[0].assunto.includes('Intervenção agendada'), 'conteúdo do aviso');
  assert((await page.textContent('#estadoAviso')).includes('a enviar para obra@cliente.pt'), 'mostra o aviso na folha');
  // backoffice não faz revisão nem faturação (só o Master)
  await page.goto(BASE + '/folhas.html?id=fo010');
  await page.waitForSelector('#detNumero');
  igual(await contar(page, '[data-estado]'), 0, 'backoffice sem ações numa concluída');
  const optsC = await page.$$eval('#selCorrigir option', (o) => o.map((x) => x.value).filter(Boolean));
  assert(!optsC.some((o) => ['Revista', 'Aguarda NE', 'Faturada'].includes(o)), 'backoffice não corrige para estados do Master: ' + optsC);
  semErros(page); await ctx.close();
});

teste('sincronizar PHC agora: staff faz o pedido; técnico não vê o botão', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#btnSincPHC:not(.oculto)');
  await semOverflow(page, 'folhas com botão PHC');
  await page.click('#btnSincPHC');
  await page.waitForSelector('.toast-ok >> text=Pedido enviado');
  const c = await fake(page, () => window.__fake.doc('controlo/sincronizar'));
  igual(c.estado + ' ' + c.pedidoPor, 'Pedido u-bo', 'pedido gravado');
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  assert(await page.locator('#btnSincPHC').isHidden(), 'técnico sem botão');
  semErros(page); await ctx.close();
});

teste('relatório ao cliente: ver/imprimir e reenviar por email (staff)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  // horas registadas antes no PHC também vão no relatório
  await fake(page, () => window.__fake.set('folhas/fo010', { ...window.__fake.doc('folhas/fo010'), temposPHC: [{ data: new Date('2026-06-22T00:00:00Z'), horas: 6, funcionario: 'Paulo Duarte' }],
    linhasPHC: [{ ref: 'RESCARTER', descricao: 'Resistência de cárter 40W', qtd: 1, unidade: 'UN' }, { ref: 'ST2', descricao: 'Serviço Técnico (Equipa)', qtd: 4, unidade: 'h' }, { ref: '', descricao: 'Fichas de intervenção 1; 2', qtd: 2, unidade: '' }] }));
  await page.goto(BASE + '/folhas.html?id=fo010');
  await page.waitForSelector('#cartaoRelCliente');
  await page.click('#btnVerRelatorio');
  await page.waitForSelector('#vRelatorio');
  const txt = await page.textContent('#vRelatorio');
  assert(txt.includes('Relatório de intervenção') && txt.includes('Documento informativo, para conferência'), 'abre o relatório com o aviso de conferência');
  assert(txt.includes('Paulo Duarte') && txt.includes('registo anterior'), 'ver/imprimir também com as horas do PHC');
  assert(txt.includes('Resistência de cárter 40W') && !txt.includes('Serviço Técnico (Equipa)') && txt.includes('Fichas de intervenção 1; 2'), 'material do PHC (com as linhas sem referência), sem mão de obra');
  await semOverflow(page, 'relatório no telemóvel');
  await captura(page, 'relatorio-cliente-375');
  await page.click('#relFechar');
  await page.waitForSelector('#vRelatorio', { state: 'detached' });
  await page.click('#btnEnviarRelatorio');
  await page.fill('#eRel', 'x');
  await page.click('#eOk');
  igual(await page.textContent('#eErro'), 'Email inválido.', 'valida email');
  await page.fill('#eRel', 'cliente@exemplo.pt');
  await page.click('#eOk');
  await page.waitForSelector('.toast-ok >> text=Relatório em fila');
  const em = await fake(page, () => Object.values(window.__fake.db()).filter((v) => v.tipo === 'relatorio'));
  igual(em.length + ' ' + em[0].para + ' ' + em[0].folhaId, '1 cliente@exemplo.pt fo010', 'email em fila');
  assert(em[0].html.includes('Paulo Duarte') && em[0].html.includes('registo anterior') && em[0].html.includes('Total') && em[0].texto.includes('(registo anterior)'), 'relatório com as horas do PHC e total');
  semErros(page); await ctx.close();
});

teste('folhas master: revê; quadro da NE (já pedi sem email, voltar a por pedir, registar NE com PDF); fatura pelo «Corrigir estado»', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  const cid = await fake(page, () => window.__fake.doc('folhas/fo010').clienteId);
  await fake(page, (c) => { const d = window.__fake.db(); window.__fake.set('clientes/' + c, { ...d['clientes/' + c], exigeNE: false }); }, cid);
  await page.goto(BASE + '/folhas.html?id=fo010');
  await page.click('[data-estado="Revista"]');
  await page.waitForSelector('#quadroNE:has-text("Pronta a faturar no PHC")');
  assert(!(await page.$('[data-estado="Aguarda NE"]')) && !(await page.$('[data-estado="Faturada"]')), 'sem botões de estado soltos');
  // cliente passa a exigir NE
  await fake(page, (c) => { const d = window.__fake.db(); window.__fake.set('clientes/' + c, { ...d['clientes/' + c], exigeNE: true }); }, cid);
  await page.reload();
  await page.waitForSelector('#neSemEmail');
  assert((await page.textContent('#quadroNE')).includes('exige nota de encomenda'), 'texto do quadro');
  await semOverflow(page, 'quadro NE');
  await page.click('#neSemEmail');
  await page.waitForSelector('#nePorPedir');
  assert((await page.textContent('#quadroNE')).includes('pedida sem email'), 'pedida sem email');
  await page.click('#nePorPedir');
  await page.click('.modal .btn-primario');
  await page.waitForSelector('#neSemEmail');
  igual((await fake(page, () => window.__fake.doc('folhas/fo010'))).estado, 'Revista', 'voltou a por pedir');
  await page.click('#neRecebida');
  await page.fill('#neNum', 'NE 77');
  assert(/Folha de obra desta NE/.test(await page.textContent('#neFolhas')) && await contar(page, '#neFolhas input[type=checkbox]:visible') === 0, 'uma só folha: sem visto');
  await page.setInputFiles('#neFich', { name: 'ne77.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 exemplo') });
  await page.click('#neOk');
  await page.waitForSelector('#neVer');
  const f0 = await fake(page, () => window.__fake.doc('folhas/fo010'));
  igual(f0.estado + ' ' + f0.ne.numero + ' ' + f0.ne.temAnexo, 'Aguarda NE NE 77 true', 'NE registada com documento');
  assert((await page.textContent('#quadroNE')).includes('Pronta a faturar'), 'pronta a faturar');
  await captura(page, 'folha-ne-recebida-375');
  await page.click('#vDetalhe details summary');
  await page.selectOption('#selCorrigir', 'Faturada');
  await page.fill('#tVal', 'FT 2026/123');
  await page.click('#tOk');
  await page.waitForSelector('.det-cab .estado-faturada');
  assert((await page.textContent('#vDetalhe')).includes('Fatura FT 2026/123'), 'mostra n.º da fatura');
  const f = await fake(page, () => window.__fake.doc('folhas/fo010'));
  igual(f.historico.map((h) => h.estado).slice(-3).join(','), 'Revista,Aguarda NE,Faturada', 'histórico');
  igual(f.numeroFatura, 'FT 2026/123', 'n.º da fatura gravado');
  await captura(page, 'folha-faturada-375');
  semErros(page); await ctx.close();
});

teste('folhas: «Por agendar» sem técnico/data; agendar ao atribuir técnico e data', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html?id=fo028');
  await page.waitForSelector('#detNumero');
  assert((await page.textContent('#vDetalhe')).includes('Por atribuir'), 'mostra técnico por atribuir');
  await page.click('[data-estado="Agendada"]');
  await page.waitForSelector('#fFolha');
  await page.waitForFunction(() => document.querySelectorAll('#ffTec option').length > 2);
  const nomes = await page.$$eval('#ffTec option', (o) => o.map((x) => x.textContent));
  assert(nomes.includes('Ana Ferreira'), 'backoffice marcado como técnico aparece na lista');
  await page.selectOption('#ffTec', 'u-tec2');
  await page.fill('#ffData', '2030-02-01');
  await page.click('#ffGuardar');
  await page.waitForSelector('#aSem');
  await page.check('#aSem');
  await page.click('#aOk');
  await page.waitForSelector('.det-cab .estado-agendada');
  const f = await fake(page, () => window.__fake.doc('folhas/fo028'));
  igual(f.estado, 'Agendada', 'agendada');
  igual(f.historico[f.historico.length - 1].de, 'Por agendar', 'histórico');
  // nova folha sem técnico fica «Por agendar»
  await page.goto(BASE + '/folhas.html?nova=1&cliente=cli003');
  await page.waitForSelector('.cliente-escolhido');
  await page.fill('#ffData', '');
  await page.click('#ffGuardar');
  await page.waitForSelector('.det-cab .estado-por-agendar');
  semErros(page); await ctx.close();
});

teste('folhas master: edita folha (reagendar) e corrige estado de faturada', async () => {
  const { ctx, page } = await contexto({ viewport: DESKTOP });
  await entrar(page, 'master');
  await page.goto(BASE + '/folhas.html?id=fo011');
  await page.waitForSelector('#selCorrigir');
  await page.selectOption('#selCorrigir', 'Concluída');
  await page.click('.modal [data-r="1"]');
  await page.waitForSelector('.det-cab .estado-concluida');
  await page.click('#btnEditar');
  await page.waitForFunction(() => document.querySelector('#ffTec')?.value === 'u-tec2');
  await page.fill('#ffData', '2030-01-15');
  await page.fill('#ffHora', '10:15');
  await page.click('#ffGuardar');
  await page.waitForSelector('.toast-ok >> text=Folha atualizada.');
  const f = await fake(page, () => window.__fake.doc('folhas/fo011'));
  const d = new Date(f.dataPrevista.seconds * 1000);
  igual(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`, '2030-1-15 10:15', 'nova data');
  igual(f.historico[f.historico.length - 1].de, 'Faturada', 'histórico regista origem');
  await captura(page, 'folha-detalhe-master-desktop');
  semErros(page); await ctx.close();
});

// =====================================================================
// CLIENTES
// =====================================================================
teste('clientes: lista paginada, pesquisa por nome/localidade/NIF', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/clientes.html');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 20);
  await page.click('#btnMais');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 28);
  await page.fill('#q', 'ovar');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 1);
  await page.fill('#q', 'clin sorr');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('Clínica Dentária Sorriso'));
  await page.fill('#q', '503 198 749');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('Hotel Meliá Ria'));
  await semOverflow(page, 'clientes');
  await captura(page, 'clientes-375');
  semErros(page); await ctx.close();
});

teste('clientes: NIF obrigatório, validado e único; criar e editar', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/clientes.html');
  await page.click('#btnNovo');
  await page.fill('#cNome', 'Teste Climatização Lda');
  await page.click('#cGuardar');
  igual(await page.textContent('#cErro'), 'O NIF é obrigatório.', 'NIF obrigatório');
  await page.fill('#cNif', '503198748');
  await page.click('#cGuardar');
  igual(await page.textContent('#cErro'), 'NIF inválido (dígito de controlo errado).', 'dígito de controlo');
  await page.fill('#cNif', '503198749');
  await page.click('#cGuardar');
  await page.waitForFunction(() => document.querySelector('#cErro').textContent.includes('Já existe'));
  await page.fill('#cNif', 'es b12345678');
  await page.fill('#cCP', '3700-123');
  await page.fill('#cLoc', 'São João da Madeira');
  await captura(page, 'cliente-novo-414');
  await page.click('#cGuardar');
  await page.waitForSelector('#fichaNome');
  igual(await page.textContent('#fichaNome'), 'Teste Climatização Lda', 'ficha aberta');
  const id = new URL(page.url()).searchParams.get('id');
  const c = await fake(page, (id) => window.__fake.doc('clientes/' + id), id);
  igual(c.nif, 'ESB12345678', 'NIF estrangeiro normalizado');
  assert(c.pesquisa.includes('joa') && c.pesquisa.includes('te'), 'tokens de pesquisa');
  // NIF português válido gerado
  await page.click('#btnEditar');
  await page.fill('#cNif', '123456789');
  await page.click('#cGuardar');
  await page.waitForSelector('.toast-ok >> text=Cliente atualizado.');
  igual((await fake(page, (id) => window.__fake.doc('clientes/' + id), id)).nif, '123456789', 'NIF editado');
  // ficha → folhas do cliente → nova folha com cliente pré-escolhido
  await page.click('#btnVerFolhas');
  await page.waitForSelector('text=Sem folhas de obra.');
  await page.click('text=+ Folha de obra');
  await page.waitForSelector('.cliente-escolhido');
  assert((await page.textContent('.cliente-escolhido')).includes('Teste Climatização Lda'), 'cliente pré-escolhido');
  await semOverflow(page, 'ficha cliente');
  semErros(page); await ctx.close();
});

teste('clientes: importação de CSV do PHC (ignora existentes, inválidos e repetidos)', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/clientes.html');
  await page.waitForSelector('#lista .lista-item');
  const csv = [
    'Nº;Nome;Nº Contribuinte;Morada;Cód.Postal;Local;Telefone;Email',
    '101;"Café Central, Lda";501234560;Rua A 1;3700-001;São João da Madeira;256000001;cafe@x.pt',
    '102;Oficina Ribeiro;504000004;Rua B;3800-002;Aveiro;;',
    '103;Hotel Meliá Ria (repetido na BD);503198749;;;;;',
    '104;NIF errado;123456780;;;;;',
    '105;Consumidor final;999999990;;;;;',
    '106;Café Central filial;501234560;;;;;',
    '107;Empresa Espanhola;ES B12345678;;;Vigo;;',
    ';;;;;;;',
  ].join('\r\n');
  // ficheiro em Windows-1252 (como o Excel/PHC costumam gravar)
  const buf = Buffer.from(csv, 'latin1');
  await page.click('#btnImportar');
  await page.setInputFiles('#impFich', { name: 'clientes.csv', mimeType: 'text/csv', buffer: buf });
  await page.waitForSelector('#impNovos');
  igual(await page.textContent('#impNovos'), '3', 'clientes novos');
  igual(await contar(page, '#impErros li'), 2, 'linhas com problemas (NIF errado + consumidor final)');
  await captura(page, 'clientes-importar-414');
  await page.click('#impOk');
  await page.waitForSelector('.toast-ok >> text=3 clientes importados.');
  const r = await fake(page, () => Object.values(window.__fake.db()).filter((c) => c.origem === 'importacao'));
  igual(r.length, 3, 'gravados');
  const cafe = r.find((c) => c.nif === '501234560');
  igual(cafe.nome, 'Café Central, Lda', 'acentos e vírgula entre aspas');
  igual(cafe.localidade, 'São João da Madeira', 'localidade');
  igual(cafe.phcId, '101', 'n.º PHC');
  assert(r.some((c) => c.nif === 'ESB12345678'), 'NIF estrangeiro');
  await page.fill('#q', 'oficina');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('Oficina Ribeiro'));
  semErros(page); await ctx.close();
});

teste('clientes do PHC: só leitura na plataforma; inativos não aparecem ao criar folha', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/clientes.html');
  await page.fill('#q', 'santa clara');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length === 2);
  assert((await page.textContent('#lista')).includes('Inativo'), 'inativo assinalado na lista');
  await page.goto(BASE + '/clientes.html?id=phc-1234');
  await page.waitForSelector('#avisoPhc');
  igual(await contar(page, '#btnEditar'), 0, 'sem botão Editar');
  assert((await page.textContent('.det-cab')).includes('PHC 1234'), 'mostra n.º PHC');
  await captura(page, 'cliente-phc-375');
  // as regras (simuladas) também recusam alterar um cliente do PHC
  const erro = await page.evaluate(async () => {
    const m = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
    try { await m.updateDoc(m.doc({ type: 'firestore' }, 'clientes', 'phc-1234'), { nome: 'Alterado' }); return 'gravou'; } catch (e) { return e.code; }
  });
  igual(erro, 'permission-denied', 'regras recusam editar cliente do PHC');
  // ao criar folha, o inativo não aparece
  await page.goto(BASE + '/folhas.html?nova=1');
  await page.waitForSelector('#cliQ');
  await page.fill('#cliQ', 'santa clara');
  await page.click('#cliProcurar');
  await page.waitForSelector('#cliRes [data-i]');
  igual(await contar(page, '#cliRes [data-i]'), 1, 'só o cliente ativo');
  assert((await page.textContent('#cliRes')).includes('Lar de Idosos'), 'é o Lar de Idosos');
  semErros(page); await ctx.close();
});

teste('clientes: ficha mostra folhas do cliente (índice clienteId + criadoEm)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/clientes.html?id=cli001');
  await page.click('#btnVerFolhas');
  await page.waitForFunction(() => document.querySelectorAll('#folhasCli .lista-item').length === 3);
  await captura(page, 'cliente-ficha-375');
  semErros(page); await ctx.close();
});

// =====================================================================
// FASE 3: STOCK E GUIAS DE TRANSPORTE AC
// =====================================================================
teste('fase 3: importar da guia só o gasto (10 de 50); apagar devolve à guia', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnImportarGuia');
  await page.waitForSelector('input[type=number][data-g=g1]');
  assert((await page.textContent('.modal')).includes('por gastar 50'), 'mostra 50 por gastar');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'importar ' + vp.width); await captura(page, 'importar-guia-' + vp.width); }
  await page.fill('input[type=number][data-g=g1]', '60');
  await page.click('#iOk');
  await page.waitForSelector('#iErro >> text=só há 50');
  await page.fill('input[type=number][data-g=g1]', '10');
  await page.click('#iOk');
  await page.waitForSelector('.toast-ok >> text=Material importado da guia.');
  assert((await page.textContent('#cartaoMateriais')).includes('guia 353/'), 'material com referência à guia');
  let g = await fake(page, () => window.__fake.doc('guias/g1'));
  let a = await fake(page, () => window.__fake.doc('artigos/TC14'));
  const f = await fake(page, () => window.__fake.doc('folhas/fo003'));
  igual(g.linhas[0].consumido + ' ' + a.resGuias + ' ' + a.resFolhas, '10 40 10', 'guia 10 gastos; reservas passam da guia para a folha');
  igual(f.materiais[0].qtd + ' ' + f.materiais[0].guiaId + ' ' + g.linhas[0].consumos[0].numero, `10 g1 FO-${new Date().getFullYear()}-0003`, 'ligação folha ↔ guia');
  await page.click('[data-apagar-mat]');
  await page.click('[data-r="1"]');
  await page.waitForSelector('.toast-ok >> text=Material apagado.');
  g = await fake(page, () => window.__fake.doc('guias/g1'));
  a = await fake(page, () => window.__fake.doc('artigos/TC14'));
  igual(g.linhas[0].consumido + ' ' + a.resGuias + ' ' + a.resFolhas, '0 50 0', 'apagar devolve à guia');
  semErros(page); await ctx.close();
});

teste('fase 3: material do stock na folha respeita o disponível e reserva; faturar liberta', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnMaterial');
  await page.fill('#mProc', 'cobre');
  await page.click('#mProcBtn');
  await page.waitForSelector('.artigo-op');
  const txt = await page.textContent('#mRes');
  assert(txt.includes('TC38') && txt.includes('80 m disp.') && txt.includes('60 m disp.') && !txt.includes('ANTIGO1'), 'disponíveis (TC14: 120−10−50 = 60) e sem inativos: ' + txt);
  await captura(page, 'material-stock-375');
  await page.click('.artigo-op >> text=TC38');
  await page.fill('#mQtd', '81');
  await page.click('#mGuardar');
  igual(await page.textContent('#mErro'), 'Só há 80 m disponíveis.', 'não passa do disponível');
  await page.fill('#mQtd', '5');
  await page.click('#mGuardar');
  await page.waitForSelector('.toast-ok >> text=Material registado.');
  igual((await fake(page, () => window.__fake.doc('artigos/TC38'))).resFolhas, 5, 'reservado na folha');
  await page.selectOption('#selCorrigir', 'Faturada');
  await page.fill('#tVal', 'FT 1');
  await page.click('#tOk');
  await page.waitForSelector('.det-cab .estado-faturada');
  igual((await fake(page, () => window.__fake.doc('artigos/TC38'))).resFolhas, 0, 'faturada liberta a reserva');
  semErros(page); await ctx.close();
});

teste('fase 3: técnico cria guia a partir da folha (por comunicar, sem impressão); master fecha guia comunicada', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnNovaGuia');
  await page.waitForSelector('#gViatura');
  assert((await page.textContent('#gCliente')).includes(await fake(page, () => window.__fake.doc('folhas/fo003').clienteNome)), 'cliente da folha');
  await page.selectOption('#gViatura', 'AV-78-ER');
  await page.fill('#gProc', 'desinf');
  await page.click('#gProcBtn');
  await page.click('[data-a="0"]');
  await page.fill('[data-q="0"]', '1');
  await page.click('#gGuardar');
  igual(await page.textContent('#gErro'), 'SOLDESINFECTANTE: só há 0,5 l disponíveis.', 'limite do disponível');
  await page.fill('[data-q="0"]', '0.5');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'nova guia ' + vp.width); await captura(page, 'guia-nova-' + vp.width); }
  await page.click('#gGuardar');
  await page.waitForSelector('#avisoAT');
  igual(await contar(page, '#btnImprimir'), 0, 'sem código AT não imprime');
  const gs = await fake(page, () => Object.entries(window.__fake.db()).filter(([k, v]) => k.startsWith('guias/') && v.estado === 'Por comunicar').map(([, v]) => v));
  igual(gs.length + ' ' + gs[0].viatura + ' ' + gs[0].tecnicoUid + ' ' + gs[0].folhaId, '1 AV-78-ER u-tec1 fo003', 'guia gravada');
  igual((await fake(page, () => window.__fake.doc('artigos/SOLDESINFECTANTE'))).resGuias, 0.5, 'reservado na guia');
  await page.waitForFunction(() => window.__fake.doc('controlo/campainha'));
  igual((await fake(page, () => window.__fake.doc('controlo/campainha'))).por, 'u-tec1', 'guia nova toca a campainha da PontePHC');
  await captura(page, 'guia-por-comunicar-375');
  await page.goto(BASE + '/guias.html');
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#lista .lista-item'), 2, 'técnico vê as suas guias abertas');
  await semOverflow(page, 'lista guias');
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'master');
  await page.goto(BASE + '/guias.html?id=g1');
  await page.waitForSelector('#codigoAT');
  assert((await page.textContent('#detPhcTeste')).includes('Guia n.º 3/2026'), 'n.º da guia na base de testes (master)');
  assert((await page.textContent('#detCarga')).includes('3720-251 OLIVEIRA DE AZEMEIS'), 'local de carga = armazém de Oliveira de Azeméis');
  assert(await page.locator('#btnImprimir').isVisible(), 'com código AT pode imprimir');
  await page.click('#btnFechar');
  assert((await page.textContent('.modal')).includes('50 m de TC14'), 'avisa o que é devolvido');
  await page.click('[data-r="1"]');
  await page.waitForSelector('.det-cab .estado-fechada');
  const g = await fake(page, () => window.__fake.doc('guias/g1'));
  igual(g.linhas[0].devolvido + ' ' + (await fake(page, () => window.__fake.doc('artigos/TC14'))).resGuias, '50 0', 'sobra devolvida e reserva libertada');
  await captura(page, 'guia-fechada-375');
  semErros(page); await ctx.close();
});

teste('pesquisa de folhas funciona mesmo sem o índice criado na consola', async () => {
  const { ctx, page } = await contexto();
  await ctx.addInitScript(() => { window.__fakeIndexes = (window.__fakeIndexes || []).filter((i) => !(i.collectionGroup === 'folhas' && i.fields.some((f) => f.fieldPath === 'pesquisa'))); });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.fill('#pNum', 'erro e5');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelectorAll('#lista .lista-item').length > 0 && [...document.querySelectorAll('#lista .lista-item')].every((x) => x.textContent.includes('erro E5')));
  page._erros = page._erros.filter((e) => !e.includes('requires an index'));
  semErros(page); await ctx.close();
});

teste('pesquisa de folhas: por cliente, NIF e descrição da avaria (técnico só as suas)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.fill('#pNum', 'erro e5');
  await page.click('#fPesq button');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('erro E5'));
  const tipos = await page.$$eval('#lista .li-desc, #lista .lista-item', (x) => x.length);
  assert(tipos > 0, 'encontrou por descrição');
  const nif = await fake(page, () => window.__fake.doc('folhas/fo003').clienteNif);
  await page.fill('#pNum', nif);
  await page.click('#fPesq button');
  const nome = await fake(page, () => window.__fake.doc('folhas/fo003').clienteNome);
  await page.waitForFunction((n) => document.querySelector('#lista').textContent.includes(n) && !document.querySelector('#lista').textContent.includes('erro E5'), nome);
  await page.fill('#pNum', nome.split(' ').slice(-1)[0]);
  await page.click('#fPesq button');
  await page.waitForFunction((n) => document.querySelector('#lista').textContent.includes(n), nome);
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await entrar(page, 'tecnico2');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.fill('#pNum', 'manutencao');
  await page.click('#fPesq button');
  await page.waitForTimeout(400);
  const ids = await page.$$eval('#lista [data-id]', (a) => a.map((x) => x.dataset.id));
  const tecs = await fake(page, (ids) => ids.map((i) => window.__fake.doc('folhas/' + i).tecnicoUid), ids);
  assert(ids.length > 0 && tecs.some((t) => t !== 'u-tec2'), 'técnico encontra as de todos');
  semErros(page); await ctx.close();
});

teste('guias: aplicar todo o material fecha a guia sozinha; guia com material por gastar a rosa na lista', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'tecnico1');
  // g1 só com a linha do TC14 (50 por gastar)
  await fake(page, () => { const g = window.__fake.doc('guias/g1'); window.__fake.set('guias/g1', { ...g, linhas: [g.linhas[0]] }); });
  await page.goto(BASE + '/guias.html');
  await page.waitForSelector('#lista [data-id="g1"]');
  assert(await page.$eval('#lista [data-id="g1"]', (e) => e.classList.contains('b-por-gastar')), 'guia com material por gastar a rosa');
  await captura(page, 'guias-por-gastar-375');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnImportarGuia');
  await page.waitForSelector('input[type=number][data-g=g1]');
  await page.fill('input[type=number][data-g=g1]', '50');
  await page.click('#iOk');
  await page.waitForSelector('.toast-ok >> text=Material importado da guia.');
  const g = await fake(page, () => window.__fake.doc('guias/g1'));
  igual(g.estado + ' ' + g.historico[g.historico.length - 1].nota, 'Fechada Fechada automaticamente: todo o material aplicado', 'guia fechada sozinha');
  // guia antiga já toda gasta mas ainda «Comunicada»: fecha ao abrir
  await fake(page, () => { const g = window.__fake.doc('guias/g1'); window.__fake.set('guias/g1', { ...g, estado: 'Comunicada' }); });
  await page.goto(BASE + '/guias.html?id=g1');
  await page.waitForSelector('.toast-ok >> text=Guia fechada');
  igual((await fake(page, () => window.__fake.doc('guias/g1'))).estado, 'Fechada', 'fecha ao abrir');
  semErros(page); await ctx.close();
});

teste('guias técnico: sem o índice composto na base de dados, a lista abre na mesma', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await ctx.addInitScript(() => {
    Object.defineProperty(window, '__fakeIndexes', { configurable: true, set(v) { this.__ix = v.filter((i) => !(i.collectionGroup === 'guias' && i.fields.some((f) => f.fieldPath === 'tecnicoUid'))); }, get() { return this.__ix; } });
  });
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/guias.html');
  await page.waitForSelector('#lista [data-id="g1"]');
  igual(await contar(page, '#lista .vazio'), 0, 'sem «Falta um índice»');
  semErros(page); await ctx.close();
});

teste('indicadores: Master vê equipa, por faturar e valores; backoffice sem valores; técnico só os seus', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'master');
    await page.goto(BASE + '/indicadores.html');
    await page.waitForSelector('#cartaoFaturar');
    const t = await page.textContent('#conteudo');
    assert(t.includes('Trabalho por faturar') && t.includes('18450') === false && /18\s?451\s?€|18\s?450/.test(t), 'valor por faturar (Master): ' + t.slice(0, 300));
    assert(t.includes('João Silva') && t.includes('Pedro Costa') && t.includes('Total da equipa'), 'equipa');
    assert(t.includes('Peças 2'), 'pendentes por motivo');
    await semOverflow(page, 'indicadores master ' + vp.width);
    await captura(page, 'indicadores-master-' + vp.width);
    // mês anterior: sem «por faturar» (é a situação de hoje)
    const ant = await page.$eval('#fMes', (s) => s.options[1].value);
    await page.selectOption('#fMes', ant);
    await page.waitForFunction(() => !document.querySelector('#cartaoFaturar'));
    assert((await page.textContent('#conteudo')).includes('João Silva'), 'mês anterior');
    semErros(page); await ctx.close();
  }
  { const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
    await entrar(page, 'backoffice');
    await page.goto(BASE + '/indicadores.html');
    await page.waitForSelector('#cartaoFaturar');
    assert(!(await page.textContent('#conteudo')).includes('€'), 'backoffice não vê euros');
    semErros(page); await ctx.close(); }
  { const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/indicadores.html');
    await page.waitForSelector('.ind-pessoa');
    const t = await page.textContent('#conteudo');
    assert(t.includes('O meu mês') && !t.includes('Pedro Costa') && !t.includes('por faturar'), 'técnico só os seus');
    await captura(page, 'indicadores-tecnico-375');
    const r = await page.evaluate(async () => {
      const fs = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
      const d = new Date(); const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const a = await fs.getDoc(fs.doc(fs.getFirestore(), 'estatisticas', m, 'tecnicos', 'u-tec2')).then(() => 'ok', (e) => e.code);
      const b = await fs.getDoc(fs.doc(fs.getFirestore(), 'estatisticas', m)).then(() => 'ok', (e) => e.code);
      return a + ' ' + b;
    });
    igual(r, 'permission-denied permission-denied', 'técnico não lê os dos colegas nem os da equipa');
    semErros(page); await ctx.close(); }
});

teste('contagens: só artigos com disponível no armazém; tirar os sem disponível de uma contagem já criada', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  // TC38: todo o stock reservado (em FO por faturar e nas carrinhas) -> nada para contar no armazém
  await fake(page, () => { const a = window.__fake.db()['artigos/TC38']; window.__fake.set('artigos/TC38', { ...a, reservadoPHC: a.stock, emGuiasPHC: 0, resFolhas: 0, resGuias: 0 }); });
  await page.goto(BASE + '/contagens.html');
  await page.click('#btnNova');
  await page.selectOption('#nAmbito', 'texto');
  await page.fill('#nTexto', 'tubo');
  await page.check('#nTecs input[value="u-tec1"]');
  await page.click('#nCriar');
  await page.waitForSelector('.cont-linha');
  igual(await contar(page, '[data-qtd="TC38"]') + ' ' + await contar(page, '[data-qtd="TC14"]'), '0 1', 'sem disponível fica de fora');
  // contagem antiga (com todos os que têm stock): tirar
  const cid = new URL(page.url()).searchParams.get('id');
  await fake(page, (id) => window.__fake.set('contagens/' + id + '/linhas/TC38', { artigoId: 'TC38', ref: 'TC38', design: 'Tubo', unidade: 'm', comSerie: false, contado: null, naoEncontrado: false, series: [], nota: '', extra: false, recontar: false }), cid);
  await page.reload();
  await page.click('#cLimpar');
  assert(/Tirar da contagem 1 artigo/.test(await page.textContent('.modal')), 'pergunta');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction((id) => !window.__fake.doc('contagens/' + id + '/linhas/TC38'), cid);
  igual((await fake(page, (id) => window.__fake.doc('contagens/' + id), cid)).nLinhas, 1, 'n.º de linhas acertado');
  // para aprovar: nos por contar, o escritório vê o que devia estar agora
  await fake(page, (id) => window.__fake.set('contagens/' + id, { ...window.__fake.doc('contagens/' + id), estado: 'Para aprovar' }), cid);
  await page.reload();
  await page.waitForSelector('[data-dev="TC14"]:has-text("devia")');
  semErros(page); await ctx.close();
});

teste('contagens: escritório cria; técnico conta às cegas e entrega; recontagem; Master aprova; outro técnico não vê', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/contagens.html');
  await page.click('#btnNova');
  await page.selectOption('#nAmbito', 'texto');
  await page.fill('#nTexto', 'tubo');
  await page.check('#nTecs input[value="u-tec1"]');
  await page.click('#nCriar');
  await page.waitForSelector('.cont-linha');
  const cid = new URL(page.url()).searchParams.get('id');
  igual(await contar(page, '.cont-linha'), 2, 'só os tubos com stock (o inativo fica de fora)');
  await page.click('#btnSair'); await page.waitForURL(/index\.html/);
  // técnico conta (não vê o «devia»)
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/contagens.html');
  await page.waitForSelector(`#lista [data-id="${cid}"]`);
  await page.goto(BASE + '/contagens.html?id=' + cid);
  await page.waitForSelector('[data-qtd="TC14"]');
  assert(!(await page.textContent('#vDetalhe')).includes('devia'), 'técnico não vê o esperado');
  await page.fill('[data-qtd="TC14"]', '60'); await page.press('[data-qtd="TC14"]', 'Enter');
  await page.waitForFunction((id) => (window.__fake.doc('contagens/' + id + '/linhas/TC14') || {}).contado === 60, cid);
  await page.fill('[data-qtd="TC38"]', '75,5'); await page.press('[data-qtd="TC38"]', 'Enter');
  await page.waitForFunction((id) => (window.__fake.doc('contagens/' + id + '/linhas/TC38') || {}).contado === 75.5, cid);
  // artigo que está na prateleira mas não na lista
  await page.click('#cExtra');
  await page.fill('#eProc', 'daikin'); await page.click('#eProcBtn');
  await page.click('.artigo-op >> text=FTXP35');
  await page.waitForSelector('[data-qtd="FTXP35"]');
  await page.fill('[data-qtd="FTXP35"]', '2'); await page.press('[data-qtd="FTXP35"]', 'Enter');
  await page.waitForFunction((id) => (window.__fake.doc('contagens/' + id + '/linhas/FTXP35') || {}).contado === 2, cid);
  await semOverflow(page, 'contagem técnico 375');
  await captura(page, 'contagem-tecnico-375');
  const l = await fake(page, (id) => window.__fake.doc('contagens/' + id + '/linhas/TC14'), cid);
  igual(l.esperado + ' ' + l.contadoPor, '60 u-tec1', 'esperado fotografado (120 − 10 FO − 50 guias)');
  await page.click('#cEntregar');
  await page.click(".modal [data-r=\"1\"]");
  await page.waitForSelector('.toast-ok >> text=Contagem entregue.');
  igual((await fake(page, (id) => window.__fake.doc('contagens/' + id), cid)).estado, 'Para aprovar', 'entregue');
  await page.click('#btnSair'); await page.waitForURL(/index\.html/);
  // outro técnico não lê
  await entrar(page, 'tecnico2');
  const r = await page.evaluate(async (id) => {
    const fs = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js');
    return fs.getDoc(fs.doc(fs.getFirestore(), 'contagens', id)).then(() => 'ok', (e) => e.code);
  }, cid);
  igual(r, 'permission-denied', 'outro técnico não lê a contagem');
  await page.click('#btnSair'); await page.waitForURL(/index\.html/);
  // Master: diferenças, recontagem, aprovação
  await entrar(page, 'master');
  await page.goto(BASE + '/contagens.html?id=' + cid);
  await page.waitForSelector('[data-sel="TC38"]');
  const t = await page.textContent('#cLinhas');
  assert(t.includes('-4,5') && !t.includes('TC14'), 'mostra só as diferenças (TC38 −4,5; TC14 certo): ' + t);
  await page.check('[data-sel="TC38"]');
  await page.click('#cRecontar');
  await page.click(".modal [data-r=\"1\"]");
  await page.waitForSelector('.toast-ok >> text=Recontagem pedida.');
  igual((await fake(page, (id) => window.__fake.doc('contagens/' + id), cid)).estado, 'Em contagem', 'volta a contagem');
  await page.click('#btnSair'); await page.waitForURL(/index\.html/);
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/contagens.html?id=' + cid);
  await page.waitForSelector('[data-qtd="TC38"]');
  igual(await contar(page, '[data-qtd]'), 1, 'só o artigo a recontar');
  await page.fill('[data-qtd="TC38"]', '80'); await page.press('[data-qtd="TC38"]', 'Enter');
  await page.waitForFunction((id) => (window.__fake.doc('contagens/' + id + '/linhas/TC38') || {}).contado === 80, cid);
  await page.click('#cEntregar');
  await page.click(".modal [data-r=\"1\"]");
  await page.waitForSelector('.toast-ok >> text=Contagem entregue.');
  await page.click('#btnSair'); await page.waitForURL(/index\.html/);
  await entrar(page, 'master');
  await page.goto(BASE + '/contagens.html?id=' + cid);
  await page.waitForSelector('#cAprovar');
  await captura(page, 'contagem-aprovar-375');
  await page.click('#cAprovar');
  await page.click(".modal [data-r=\"1\"]");
  await page.waitForSelector('.toast-ok >> text=Contagem aprovada.');
  const cab = await fake(page, (id) => window.__fake.doc('contagens/' + id), cid);
  igual(cab.estado + ' ' + cab.nDiferencas, 'Aprovada 0', 'aprovada sem diferenças depois da recontagem (FTXP35: 3 − 1 na guia = 2)');
  await page.waitForSelector('#cCSV');
  semErros(page); await ctx.close();
});

teste('n.º de série: vários n.º de série do stock → uma linha por n.º de série; os já usados deixam de aparecer', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'tecnico1');
  // FTXP35: 3 em stock, 1 na guia → 2 disponíveis; em armazém (PHC) K777888 e K777889; a K123456 está na guia g1
  await fake(page, () => window.__fake.set('equipamentos/K123456', { serie: 'K123456', ref: 'FTXP35', artigoId: 'FTXP35', armazem: 99, emArmazem: true }));
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnMaterial');
  await page.fill('#mProc', 'daikin');
  await page.click('#mProcBtn');
  await page.waitForSelector('[data-chip="K777888"]');
  igual(await contar(page, '[data-chip="K123456"]'), 0, 'a que está na guia não aparece');
  await page.click('[data-chip="K777888"]');
  await page.click('[data-chip="K777889"]');
  igual(await page.inputValue('#mQtd'), '2', 'quantidade = n.º de série escolhidos');
  await page.click('#mGuardar');
  await page.waitForSelector('.toast-ok >> text=Material registado.');
  const ms = (await fake(page, () => window.__fake.doc('folhas/fo003'))).materiais.filter((m) => m.artigoId === 'FTXP35');
  igual(ms.map((m) => m.qtd + ':' + m.series.join()).join(' '), '1:K777888 1:K777889', 'uma linha por n.º de série');
  await page.click('#btnMaterial');
  await page.fill('#mProc', 'daikin');
  await page.click('#mProcBtn');
  await page.waitForSelector('#mChips .muted');
  igual(await contar(page, '[data-chip]'), 0, 'os já aplicados deixam de aparecer');
  semErros(page); await ctx.close();
});

teste('n.º de série: importar equipamento da guia pelo n.º de série; não se repete', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnImportarGuia');
  await page.waitForSelector('input[data-s="K123456"]');
  await page.check('input[data-s="K123456"]');
  await page.click('#iOk');
  await page.waitForSelector('.toast-ok >> text=Material importado da guia.');
  assert((await page.textContent('#cartaoMateriais')).includes('K123456'), 'n.º de série na folha');
  const sr = await fake(page, () => window.__fake.doc('series/K123456'));
  igual(sr.estado + ' ' + sr.folhaId, 'folha fo003', 'série passa para a folha');
  const g = await fake(page, () => window.__fake.doc('guias/g1'));
  igual(g.linhas[1].consumido + ' ' + g.linhas[1].seriesUsadas.join(), '1 K123456', 'guia regista a série usada');
  // procurar pelo n.º de série no «+ Material»
  await page.click('#btnMaterial');
  await page.fill('#mProc', 'k123456');
  await page.click('#mProcBtn');
  await page.waitForSelector('#mRes .aviso-concl');
  assert((await page.textContent('#mRes')).includes('já foi aplicado'), 'avisa que já foi aplicado');
  // equipamento do stock exige n.º de série
  await page.fill('#mProc', 'daikin');
  await page.click('#mProcBtn');
  // um só artigo encontrado: fica escolhido sem tocar
  await page.waitForSelector('#mDisp');
  assert((await page.inputValue('#mRef')) === 'FTXP35', 'artigo único escolhido sozinho');
  await page.fill('#mQtd', '1');
  await page.dispatchEvent('#mQtd', 'input');
  await page.click('#mGuardar');
  igual(await page.textContent('#mErro'), 'Indique o n.º de série de cada unidade.', 'série obrigatória');
  await page.fill('input[data-serie="0"]', 'k123456');
  await page.click('#mGuardar');
  await page.waitForSelector('.toast-erro >> text=já foi aplicado');
  for (const vp of MOVEIS) { await page.setViewportSize(vp); await semOverflow(page, 'material com série ' + vp.width); }
  await captura(page, 'material-serie-414');
  await page.fill('input[data-serie="0"]', 'K999888');
  await page.click('#mGuardar');
  await page.waitForSelector('.toast-ok >> text=Material registado.');
  igual((await fake(page, () => window.__fake.doc('series/K999888'))).estado, 'folha', 'nova série registada');
  semErros(page); await ctx.close();
});

teste('n.º de série: procurar pelo n.º de um equipamento em armazém (PHC/MA) acrescenta logo o artigo — guia e folha', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/folhas.html?id=fo003');
    await page.click('#btnNovaGuia');
    await page.waitForSelector('#gViatura');
    await page.fill('#gProc', 'k777888');
    await page.click('#gProcBtn');
    await page.waitForSelector('input[data-sl="0"][data-sk="0"]');
    igual(await page.inputValue('input[data-sl="0"][data-sk="0"]'), 'K777888', 'n.º de série preenchido');
    assert((await page.textContent('#gLinhas, .guia-linhas, body')).includes('FTXP35'), 'artigo do n.º de série');
    // lista dos n.º em armazém: K777888 já escolhido, K777889 para tocar
    await page.waitForSelector('[data-chip="K777889"]');
    igual(await contar(page, '[data-chip="K777888"]'), 0, 'o já escolhido não aparece');
    await page.click('[data-chip="K777889"]');
    await page.waitForSelector('input[data-sl="0"][data-sk="1"]');
    igual(await page.inputValue('input[data-sl="0"][data-sk="1"]'), 'K777889', 'segundo n.º escolhido da lista');
    igual(await page.inputValue('[data-q="0"]'), '2', 'quantidade passou a 2');
    await semOverflow(page, 'guia por n.º de série ' + vp.width);
    await captura(page, 'guia-serie-' + vp.width);
    semErros(page); await ctx.close();
  }
  // na folha (material): o mesmo n.º escolhe o artigo e preenche a série
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnMaterial');
  await page.fill('#mProc', 'K777888');
  await page.click('#mProcBtn');
  await page.waitForSelector('input[data-serie="0"]');
  igual(await page.inputValue('#mRef'), 'FTXP35', 'artigo escolhido');
  igual(await page.inputValue('input[data-serie="0"]'), 'K777888', 'série preenchida');
  await page.waitForSelector('#mChips [data-chip="K777889"]');
  await page.click('#mChips [data-chip="K777889"]');
  await page.waitForSelector('input[data-serie="1"]');
  igual(await page.inputValue('input[data-serie="1"]'), 'K777889', 'segunda série da lista');
  igual(await page.inputValue('#mQtd'), '2', 'quantidade 2');
  await captura(page, 'folha-series-lista-375');
  semErros(page); await ctx.close();
});

teste('folha da plataforma escrita no PHC: horas registadas no PHC aparecem no registo de tempos (só consulta)', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'backoffice');
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), estado: 'Em curso', tempos: [],
      temposPHC: [{ data: new Date('2026-12-09T00:00:00Z'), horas: 3, funcionario: 'Paulo Duarte' }, { data: new Date('2026-12-09T00:00:00Z'), horas: 3, funcionario: 'João Silva' }] }));
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#temposPhcFolha');
    const t = await page.textContent('#cartaoTempos');
    assert(t.includes('Paulo Duarte') && t.includes('Total no PHC: 6 h'), 'horas do PHC: ' + t);
    await semOverflow(page, 'tempos PHC');
    if (vp.width === 375) await captura(page, 'folha-tempos-phc-375');
    // folha importada do PHC (phc-…): as horas do PHC também aparecem no registo de tempos
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), origem: 'phc', phcNumero: 1807 }));
    await page.goto(BASE + '/folhas.html?id=fo001&r=2');
    await page.waitForSelector('#temposPhcFolha');
    assert((await page.textContent('#cartaoTempos')).includes('Total no PHC: 6 h'), 'phc-: horas no registo de tempos');
    semErros(page); await ctx.close();
  }
});

teste('pesquisa de artigos: «Vent+» encontra VENT+CONTROL pela referência, mesmo com mais de 20 artigos «vent…»', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/registos.html');
  await page.waitForSelector('#lista .vazio');
  await page.evaluate(() => {
    const tk = ['ve', 'ven', 'vent', 'venti', 'ventil', 'ventila', 'ventilad', 'ventilado', 'ventilador'];
    for (let i = 0; i < 25; i++) window.__fake.set('artigos/VT' + i, { ref: 'VT' + i, design: 'Ventilador ' + i, unidade: 'un', ativo: true, stock: 5, origem: 'phc', pesquisa: tk });
    window.__fake.set('artigos/VENT+CONTROL', { ref: 'VENT+CONTROL', design: 'ELUTENG Ventilador USB 120mm con Controlador Digital de Temp', unidade: 'un', ativo: true, stock: 0, origem: 'phc',
      pesquisa: ['ve', 'ven', 'vent', 'co', 'con', 'cont', 'contr', 'contro', 'control', 'el', 'te', 'tem', 'temp'] });
  });
  await page.click('#btnNovo');
  await page.waitForSelector('#rProc');
  await page.fill('#rProc', 'Vent+');
  await page.click('#rProcBtn');
  await page.waitForSelector('#rRes [data-a="0"]');
  assert((await page.textContent('#rRes [data-a="0"]')).includes('VENT+CONTROL'), 'VENT+CONTROL aparece primeiro');
  semErros(page); await ctx.close();
});

teste('compras de material: técnico regista compra (artigo existente + referência nova com n.º de série); preços só o Master vê', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/registos.html');
    await page.waitForSelector('#lista .vazio');
    await page.click('#btnNovo');
    await page.waitForSelector('#rFProc');
    await page.fill('#rFProc', '3 fases');
    await page.click('#rFBtn');
    await page.click('[data-f="0"]');
    await page.waitForSelector('.cliente-escolhido');
    await page.fill('#rDoc', 'FAC 2/43976');
    await page.fill('#rProc', 'TC14');
    await page.click('#rProcBtn');
    await page.click('[data-a="0"]');
    await page.fill('[data-q="0"]', '10');
    await page.fill('[data-p="0"]', '2.5');
    await page.fill('[data-desc="0"]', '20');
    await page.click('#rNovoArt');
    await page.fill('[data-d="1"]', 'Casquilho duplo latão 1" x 3/4"');
    await page.check('[data-eq="1"]');
    await page.fill('[data-q="1"]', '2');
    await page.dispatchEvent('[data-q="1"]', 'change');
    await page.waitForSelector('input[data-sl="1"][data-sk="1"]');
    await page.fill('input[data-sl="1"][data-sk="0"]', 'CS-001');
    await page.fill('input[data-sl="1"][data-sk="1"]', 'CS-002');
    await page.fill('[data-p="1"]', '3.29');
    assert((await page.textContent('#rTotal')).includes('26,58'), 'total: ' + await page.textContent('#rTotal'));   // 10×2,5×0,8 + 2×3,29
    await semOverflow(page, 'nova compra ' + vp.width);
    await captura(page, 'compra-nova-' + vp.width);
    await page.click('#rGuardar');
    await page.waitForSelector('#detLinhas');
    const id = new URL(page.url()).searchParams.get('id');
    const r = await fake(page, (id) => window.__fake.doc('registos/' + id), id);
    igual(r.estado + ' ' + r.fornecedorNo + ' ' + r.documento, 'Por gravar 409 FAC 2/43976', 'registo');
    await page.waitForFunction(() => window.__fake.doc('controlo/campainha'));
    igual(r.linhas.map((l) => (l.ref || 'NOVA') + ':' + l.qtd + ':' + l.series.join(',')).join(' '), 'TC14:10: NOVA:2:CS-001,CS-002', 'linhas');
    assert(!JSON.stringify(r).includes('3.29'), 'preços fora do registo');
    const v = await fake(page, (id) => window.__fake.doc('registos/' + id + '/privado/valores'), id);
    igual(v.total, 26.58, 'valores no privado');
    igual(await contar(page, '#detTotal'), 0, 'técnico não vê valores');
    assert((await page.textContent('#detLinhas')).includes('nova'), 'marca referência nova');
    await semOverflow(page, 'compra ' + vp.width);
    if (vp.width === 375) {
      // o técnico anula enquanto não foi gravado no PHC
      await page.click('#btnAnular');
      await page.click('.modal .btn-perigo');
      await page.waitForSelector('.toast-ok >> text=Registo anulado.');
      igual((await fake(page, (id) => window.__fake.doc('registos/' + id), id)).estado, 'Anulado', 'anulado');
    }
    semErros(page); await ctx.close();
  }
  // Master vê os valores de um registo
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await fake(page, () => {
    window.__fake.set('registos/rmx', { estado: 'Por gravar', fornecedorId: '409', fornecedorNo: 409, fornecedorNome: '3 Fases', fornecedorNif: '510552048', documento: 'VD 1', data: new Date(),
      linhas: [{ id: 'l1', artigoId: 'TC14', ref: 'TC14', design: 'Tubo', unidade: 'm', qtd: 4, comSerie: false, series: [] }], tecnicoUid: 'x', tecnicoNome: 'João', criadoEm: new Date(), criadoPor: 'x' });
    window.__fake.set('registos/rmx/privado/valores', { linhas: { l1: { preco: 2, desconto: 0 } }, total: 8, criadoPor: 'x' });
  });
  await page.goto(BASE + '/registos.html?id=rmx');
  await page.waitForSelector('#detTotal');
  assert((await page.textContent('#detTotal')).includes('8,00'), 'master vê o total');
  // lista: por omissão os últimos 30 dias
  await fake(page, () => window.__fake.set('registos/rmvelho', { ...window.__fake.doc('registos/rmx'), documento: 'VD VELHO', criadoEm: { __ts: Date.now() - 60 * 86400000 } }));
  await page.goto(BASE + '/registos.html');
  await page.waitForSelector('#lista a[data-id="rmx"]');
  igual(await page.inputValue('#fPeriodo'), '30', 'período por omissão');
  igual(await contar(page, '#lista a[data-id="rmvelho"]'), 0, 'antigo fora dos 30 dias');
  await page.selectOption('#fPeriodo', '90');
  await page.waitForSelector('#lista a[data-id="rmvelho"]');
  await semOverflow(page, 'lista compras');
  semErros(page); await ctx.close();
});

teste('folha por agendar (sem técnico) fica pendente por orçamento e aparece nos pedidos de orçamento', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    const id = Object.keys(window.__fake.db()).find((k) => /^folhas\/[^/]+$/.test(k) && window.__fake.db()[k].estado === 'Por agendar');
    const f = window.__fake.db()[id];
    window.__fake.set('folhas/fpa', { ...f, numero: 'FO-2026-1836', tecnicoUid: '', tecnicoNome: '', dataPrevista: null, orcamentoId: undefined });
  });
  await page.goto(BASE + '/folhas.html?id=fpa');
  await page.selectOption('#selCorrigir', 'Pendente');
  await page.check('input[name=motivo][value="Orçamento"]', { force: true });
  await page.fill('#pNota', 'Orçamentar substituição do equipamento');
  await page.click('#pOk');
  await page.waitForFunction(() => window.__fake.doc('folhas/fpa').estado === 'Pendente');
  await page.goto(BASE + '/orcamentos.html?s=pedidos');
  await page.waitForSelector('[data-pedido="fpa"]');
  semErros(page); await ctx.close();
});

teste('compras: total da linha calcula o preço unitário; linhas sem preço (guia não valorizada); Master acerta os preços depois', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/registos.html?novo=1');
    await page.waitForSelector('#rFProc');
    await page.fill('#rFProc', '3 fases');
    await page.click('#rFBtn');
    await page.click('[data-f="0"]');
    await page.fill('#rDoc', 'GT 77');
    await page.fill('#rProc', 'TC14');
    await page.click('#rProcBtn');
    await page.click('[data-a="0"]');
    await page.fill('[data-q="0"]', '7');
    await page.fill('[data-t="0"]', '123.45');            // total da linha da fatura
    igual(await page.inputValue('[data-p="0"]'), '17.635714', 'preço unitário calculado');
    await page.fill('[data-desc="0"]', '10');              // com o total fixo, o desconto muda o preço, não o total
    igual(await page.inputValue('[data-t="0"]'), '123.45', 'total mantém-se');
    await page.fill('[data-q="0"]', '5');
    assert((await page.textContent('#rTotal')).includes('123,45'), await page.textContent('#rTotal'));
    await page.fill('[data-p="0"]', '2');                  // preço unitário → total
    igual(await page.inputValue('[data-t="0"]'), '9.00', 'total calculado (5 × 2 − 10 %)');
    await page.click('#rNovoArt');
    await page.fill('[data-d="1"]', 'Suporte parede 450 mm');
    await page.fill('[data-q="1"]', '4');                  // sem preço
    assert(/Sem preço/.test(await page.textContent('[data-sp="1"]')), 'aviso sem preço');
    assert((await page.textContent('#rTotal')).includes('1 sem preço'), await page.textContent('#rTotal'));
    await semOverflow(page, 'compra sem preço ' + vp.width);
    await page.click('#rGuardar');
    assert(/1 artigo não tem preço/.test(await page.textContent('.modal')), 'pede confirmação');
    await page.click('.modal [data-r="1"]');
    await page.waitForSelector('#detLinhas');
    const id = new URL(page.url()).searchParams.get('id');
    const r = await fake(page, (id) => window.__fake.doc('registos/' + id), id);
    igual(r.porValorizar, true, 'por valorizar');
    const v = await fake(page, (id) => window.__fake.doc('registos/' + id + '/privado/valores'), id);
    igual(JSON.stringify(v.linhas[r.linhas[1].id]), JSON.stringify({ preco: 0, desconto: 0, semPreco: true }), 'linha sem preço');
    igual(v.linhas[r.linhas[0].id].total, 9, 'total da linha guardado');
    await page.waitForSelector('#porValorizar');
    igual(await contar(page, '#btnPrecos'), 0, 'técnico não edita preços');
    semErros(page); await ctx.close();
  }
  // Master: chegou a fatura -> edita os preços de um registo já gravado no PHC
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await fake(page, () => {
    window.__fake.set('registos/rmv', { estado: 'Gravado', fornecedorId: '409', fornecedorNo: 409, fornecedorNome: '3 Fases', fornecedorNif: '', documento: 'GT 77', data: new Date(), porValorizar: true,
      linhas: [{ id: 'l1', artigoId: 'TC14', ref: 'TC14', design: 'Tubo', unidade: 'm', qtd: 3, comSerie: false, series: [] }, { id: 'l2', artigoId: '', ref: '', design: 'Suporte', unidade: 'un', qtd: 4, comSerie: false, series: [] }],
      tecnicoUid: 'u-tec1', tecnicoNome: 'João', criadoEm: new Date(), criadoPor: 'u-tec1', phc: { bostamp: 'B1', obrano: 5, ano: 2026, refs: { l2: 'RMAC26-5-2' }, em: new Date(), erro: '' } });
    window.__fake.set('registos/rmv/privado/valores', { linhas: { l1: { preco: 2, desconto: 0, total: 6 }, l2: { preco: 0, desconto: 0, semPreco: true } }, total: 6, criadoPor: 'u-tec1' });
  });
  await page.goto(BASE + '/registos.html?id=rmv');
  await page.waitForSelector('#porValorizar');
  assert((await page.textContent('#detLinhas')).includes('sem preço'), 'linha sem preço visível');
  await page.click('#btnPrecos');
  await page.waitForSelector('[data-t="1"]');
  assert((await page.textContent('.rm-linha[data-l="1"]')).includes('RMAC26-5-2'), 'referência criada no PHC');
  await page.fill('[data-t="1"]', '50');
  igual(await page.inputValue('[data-p="1"]'), '12.5', 'preço unitário');
  await page.click('#pGuardar');
  await page.waitForSelector('#precosPHC');
  const r = await fake(page, () => window.__fake.doc('registos/rmv'));
  igual(r.porValorizar + ' ' + r.precosPendentes, 'false sim', 'assinalado para a ponte');
  const v = await fake(page, () => window.__fake.doc('registos/rmv/privado/valores'));
  igual(JSON.stringify(v.linhas.l2), JSON.stringify({ preco: 12.5, desconto: 0, total: 50 }), 'valores novos');
  igual(v.total, 56, 'total');
  assert((await page.textContent('#detTotal')).includes('56,00'), 'total no detalhe');
  igual(await contar(page, '#porValorizar'), 0, 'já valorizado');
  // regras: o backoffice não mexe nos preços; o técnico não marca precosPendentes
  const neg = await page.evaluate(async () => { try { await window.__fake.escreverComoUtilizador('registos/rmv', { ...window.__fake.doc('registos/rmv'), estado: 'Anulado' }); return 'ok'; } catch (e) { return e.code || e.message; } });
  igual(neg, 'permission-denied', 'gravado não se anula');
  semErros(page); await ctx.close();  // técnico vê as compras de todos (sem preços; não anula as dos outros)
  const t = await contexto();
  await entrar(t.page, 'tecnico1');
  await fake(t.page, () => window.__fake.set('registos/rmo', { estado: 'Por gravar', fornecedorId: '409', fornecedorNo: 409, fornecedorNome: '3 Fases', fornecedorNif: '', documento: 'VD OUTRO', data: { __ts: Date.now() },
    linhas: [{ id: 'l1', artigoId: 'TC14', ref: 'TC14', design: 'Tubo', unidade: 'm', qtd: 3, comSerie: false, series: [] }], tecnicoUid: 'u-outro', tecnicoNome: 'Outro', criadoEm: { __ts: Date.now() }, criadoPor: 'u-outro' }));
  await t.page.goto(BASE + '/registos.html');
  await t.page.click('#lista a[data-id="rmo"]');
  await t.page.waitForSelector('#detLinhas');
  igual(await contar(t.page, '#detTotal') + await contar(t.page, '#btnAnular'), 0, 'sem preços nem anular');
  semErros(t.page); await t.ctx.close();
});

teste('compras e guias por gravar: contagem do tempo até ao PHC', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await fake(page, () => {
    window.__fake.set('registos/rmc', { estado: 'Por gravar', fornecedorId: '409', fornecedorNo: 409, fornecedorNome: '3 Fases', fornecedorNif: '', documento: 'VD 2', data: new Date(),
      linhas: [{ id: 'l1', artigoId: 'TC14', ref: 'TC14', design: 'Tubo', unidade: 'm', qtd: 1, comSerie: false, series: [] }], tecnicoUid: 'x', tecnicoNome: 'João', criadoEm: new Date(), criadoPor: 'x' });
  });
  await page.goto(BASE + '/registos.html?id=rmc');
  await page.waitForSelector('#aguardaPHC .contagem-tempo');
  assert(/Gravação no PHC prevista dentro de [12]:\d\d/.test(await page.textContent('#aguardaPHC')), 'contagem: ' + await page.textContent('#aguardaPHC'));
  // gravado na base de testes: deixa de contar e explica porque continua «Por gravar»
  await fake(page, () => window.__fake.set('registos/rmc', { ...window.__fake.doc('registos/rmc'), criadoEm: new Date(Date.now() - 5 * 60000), phcTeste: { obrano: 7, ano: 2026, erro: '', em: new Date() } }));
  await page.goto(BASE + '/registos.html?id=rmc');
  await page.waitForSelector('#aguardaPHC.ok');
  assert((await page.textContent('#aguardaPHC')).includes('base de testes'), 'explica testes');
  // guia por comunicar
  const gid = 'guias/gpc';
  await fake(page, () => window.__fake.set('guias/gpc', { ...window.__fake.doc('guias/g1'), estado: 'Por comunicar', codigoAT: '', numero: '', phcTeste: null, criadoEm: new Date() }));
  await page.goto(BASE + '/guias.html?id=' + gid.split('/')[1]);
  await page.waitForSelector('#aguardaPHC .contagem-tempo');
  assert((await page.textContent('#aguardaPHC')).includes('Código AT previsto dentro de'), 'contagem da guia');
  await captura(page, 'guia-contagem-375');
  semErros(page); await ctx.close();
});

teste('máquinas (gases fluorados): master regista máquina; t CO2eq e periodicidade; lista a verificar', async () => {
  const { ctx, page } = await contexto({ viewport: DESKTOP });
  await entrar(page, 'master');
  await page.goto(BASE + '/maquinas.html');
  await page.waitForSelector('#lista a[data-m="maq1"]');
  assert((await page.textContent('#lista')).includes('Verificação em atraso'), 'maq1 em atraso');
  await page.click('#btnNova');
  await page.fill('#mCProc', 'santa clara');
  await page.click('#mCBtn');
  await page.click('[data-c="0"]');
  await page.waitForSelector('.cliente-escolhido');
  igual(await page.inputValue('#mMorada'), 'Rua do Lar 5', 'morada do cliente');
  await page.fill('#mLocal', 'Sala de convívio');
  await page.fill('#mCodigo', '  AC_EXT   3.2 ');
  await page.fill('#mMarca', 'Mitsubishi Electric');
  await page.fill('#mModelo', 'PUZ-ZM100');
  await page.fill('#mSerie', 'me 7788 99');
  await page.selectOption('#mTipo', '2');
  await page.selectOption('#mHerm', '0');
  await page.selectOption('#mFluido', '3');
  await page.fill('#mCarga', '8');
  await page.dispatchEvent('#mCarga', 'input');
  assert((await page.textContent('#mCalc')).includes('5,4 t CO₂eq') && (await page.textContent('#mCalc')).includes('12 em 12 meses'), 'cálculo: ' + await page.textContent('#mCalc'));
  await page.check('#mDetecao');
  assert((await page.textContent('#mCalc')).includes('24 em 24 meses'), 'com deteção: o dobro');
  await page.uncheck('#mDetecao');
  await page.click('#mGuardar');
  await page.waitForSelector('#detSerie');
  const id = new URL(page.url()).searchParams.get('m');
  const m = await fake(page, (id) => window.__fake.doc('maquinas/' + id), id);
  igual(m.serie + ' ' + m.tco2 + ' ' + m.periodicidadeMeses + ' ' + m.ativo, 'ME778899 5.4 12 true', 'máquina');
  igual([m.codigoCliente, await page.textContent('#detCodigo'), m.pesquisa.includes('acext3.2') || m.pesquisa.includes('acext3')].join('|'), 'AC_EXT 3.2|AC_EXT 3.2|true', 'código da máquina no cliente');
  // trocar o cliente de uma máquina (staff)
  await page.click('#btnEditar');
  await page.click('#mTrocar');
  await page.fill('#mCProc', 'santa clara');
  await page.click('#mCBtn');
  await page.click('[data-c="0"]');
  await page.click('#mGuardar');
  await page.waitForSelector('#detSerie');
  igual((await fake(page, (id) => window.__fake.doc('maquinas/' + id), id)).clienteId, 'phc-1234', 'cliente trocado');
  assert(m.proximaVerificacao, 'sem última verificação: a verificar já');
  semErros(page); await ctx.close();
});

teste('máquinas: técnico, a partir da folha, regista intervenção (deteção de fugas + carga); calendário; AIPOR', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara' }));
    await fake(page, () => window.__fake.set('maquinas/maq1', { ...window.__fake.db()['maquinas/maq1'], codigoCliente: 'ACN-0056' }));
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#btnMaquinas');
    await page.click('#btnMaquinas');
    await page.waitForSelector('#lista a[data-m="maq1"]');
    assert((await page.textContent('#subLista')).includes('Santa Clara'), 'contexto do cliente');
    await page.fill('#fCli', 'xyz-nada');
    await page.waitForFunction(() => !document.querySelector('#lista a[data-m]'));
    await page.fill('#fCli', '56');
    await page.waitForSelector('#lista a[data-m="maq1"]');
    assert((await page.textContent('#lista a[data-m="maq1"] .li-titulo')).startsWith('ACN-0056 · Daikin'), 'código na lista');
    await page.fill('#fCli', 'dk9900');
    await page.waitForSelector('#lista a[data-m="maq1"]');
    await semOverflow(page, 'máquinas do cliente ' + vp.width);
    await page.click('#lista a[data-m="maq1"]');
    await page.waitForSelector('#btnIntervencao');
    igual(await contar(page, '#btnAtivo'), 0, 'técnico não desativa');
    await semOverflow(page, 'máquina ' + vp.width);
    await captura(page, 'maquina-' + vp.width);
    await page.click('#btnIntervencao');
    await page.waitForSelector('#iGuardar');
    igual(await page.inputValue('#iComent'), 'ACN-0056', 'observações começam pelo código');
    await page.check('[data-t="search_or_leak_detection"]');
    await page.check('[data-t="fluid_charge"]');
    await page.fill('#iVirgem', '0.5');
    await page.click('#iGuardar');
    assert((await page.textContent('#iErro')).includes('sem fuga ou com fuga'), 'pede o resultado');
    // com fuga: pede onde, sugere reparação; depois muda para sem fuga
    await page.check('[name="iFuga"][value="1"]');
    await page.waitForSelector('#iFugaLocal', { state: 'visible' });
    await page.waitForSelector('#iNotaFuga', { state: 'visible' });
    await page.fill('#iFugaLocal', 'porca da válvula');
    assert((await page.inputValue('#iComent')).includes('Com Fuga: porca da válvula.'), 'texto com fuga');
    await page.check('[name="iFuga"][value="0"]');
    igual(await page.inputValue('#iComent'), 'ACN-0056 Pesquisa e deteção de fugas usando dispositivos de deteção de gases, soluções de espuma com sabão e controlo visual e manual de todo o sistema. Sem Fuga. Carga de 0,5 kg de R-410A.', 'observações automáticas');
    // editar à mão: deixa de ser reescrito; repor volta ao automático
    await page.fill('#iComent', 'Texto meu.');
    await page.waitForSelector('#iRepor', { state: 'visible' });
    await page.fill('#iVirgem', '0.6');
    igual(await page.inputValue('#iComent'), 'Texto meu.', 'não reescreve o texto editado');
    await page.click('#iRepor');
    assert((await page.inputValue('#iComent')).endsWith('Carga de 0,6 kg de R-410A.'), 'repor');
    await page.fill('#iVirgem', '0.5');
    await semOverflow(page, 'intervenção ' + vp.width);
    await captura(page, 'intervencao-nova-' + vp.width);
    await page.click('#iGuardar');
    await page.waitForSelector('#detTipos');
    const iid = new URL(page.url()).searchParams.get('i');
    const iv = await fake(page, (id) => window.__fake.doc('intervencoes/' + id), iid);
    igual([iv.fuga, iv.maquina.codigoCliente, iv.comentarios.slice(-30)].join('|'), 'false|ACN-0056|' + 'Sem Fuga. Carga de 0,5 kg de R-410A.'.slice(-30), 'resultado e código');
    igual(iv.tipos.join(',') + ' ' + iv.carga.virgem + ' ' + iv.folhaNumero.slice(-4) + ' ' + iv.aiporEstado + ' ' + iv.maquina.serie, 'fluid_charge,search_or_leak_detection 0.5 0001 Por lançar DK9900123', 'intervenção');
    const m = await fake(page, () => window.__fake.doc('maquinas/maq1'));
    const prox = new Date(m.proximaVerificacao.seconds ? m.proximaVerificacao.seconds * 1000 : m.proximaVerificacao);
    const dias = Math.round((prox - Date.now()) / 86400000);
    assert(dias > 360 && dias < 368, 'próxima verificação daqui a 12 meses: ' + dias);
    // dados para a AIPOR
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('x')); });
    await page.click('#btnCopiarAipor');
    const d = JSON.parse(await page.inputValue('#txtAipor')).aipor;
    igual([d.fluid_existent_id, d.fluid_existent_weight, d.fluid_charged_type_id, d.fluid_charged_virgin_weight, d.fluid_intervention_type_search_or_leak_detection, d.fluid_intervention_type_leak_repair, d.equipment_brand_id, d.client_post_code].join('|'),
      '43|6|43|0.5|true|false|Daikin|4520-000', 'dados AIPOR');
    igual(d.client_equipment_location + '|' + d.client_address, 'Cobertura|Feira', 'Localização do equipamento = local; Localidade = localidade (sem a rua)');
    assert(d.fluid_intervention_comments.startsWith('ACN-0056 Pesquisa') && d.fluid_intervention_comments.includes('Sem Fuga.') && /FO ?0*1$|0001$/.test(d.fluid_intervention_comments), d.fluid_intervention_comments);
    assert((await page.getAttribute('#marcadorAipor', 'href')).startsWith('javascript:'), 'marcador');
    await page.click('#instMarcador summary');
    await page.click('#btnCopiarMarcador');
    const cod = await page.inputValue('#txtAipor');
    assert(cod.startsWith('javascript:(async()=>{') && !cod.includes('\n'), 'código do marcador numa linha');
    await page.evaluate((c) => { new Function(c.slice('javascript:'.length)); }, cod);   // sintaxe válida
    await semOverflow(page, 'instruções do marcador ' + vp.width);
    await captura(page, 'marcador-aipor-' + vp.width);
    await semOverflow(page, 'intervenção ' + vp.width);
    await captura(page, 'intervencao-aipor-' + vp.width);
    await page.click('#btnLancada');
    await page.waitForSelector('#aiporOk');
    igual((await fake(page, (id) => window.__fake.doc('intervencoes/' + id), iid)).aiporEstado, 'Lançada', 'lançada');
    // regras: técnico não desativa máquinas
    const r = await page.evaluate(async () => { try { await window.__fake.atualizarComoUtilizador('maquinas/maq1', { ativo: false }); return 'ok'; } catch (e) { return e.code; } });
    igual(r, 'permission-denied', 'técnico não desativa');
    semErros(page); await ctx.close();
  }
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await fake(page, () => window.__fake.set('intervencoes/ix', { maquinaId: 'maq1', clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara', maquina: { marca: 'Daikin', modelo: 'RZAG140', serie: 'DK9900123' },
    data: new Date(), tipos: ['leak_repair'], tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', aiporEstado: 'Por lançar', criadoPor: 'u-tec1' }));
  await page.goto(BASE + '/maquinas.html');
  await page.selectOption('#fModo', 'aipor');
  await page.waitForSelector('#lista a[data-i="ix"]');
  semErros(page); await ctx.close();
});

teste('máquinas: importar histórico da AIPOR (clientes, máquinas, intervenções; repetir não duplica)', async () => {
  const { ctx, page } = await contexto({ viewport: { width: 375, height: 800 } });
  await entrar(page, 'master');
  const snap = { proprietario: 'Lar Santa Clara', local: 'Cobertura', morada: '', codigoPostal: '4520-000', localidade: 'Feira', marca: 'Daikin', modelo: 'RXM35', serie: 'J111', ano: '2020', potE: 1, potC: 4, potF: 3.5, tipoInstalacao: '1', hermetico: false, fluido: '43', cargaKg: 3, tco2: 6.264 };
  const dados = { versao: 1, clientes: [
      { k: 'c1', nome: 'Lar de Idosos Santa Clara, Lda', variantes: ['Lar de Idosos Santa Clara, Lda', 'Lar Idosos Sta Clara'], localidades: ['Feira'], cps: ['4520-000'], nIntervencoes: 2, nMaquinas: 1 },
      { k: 'c2', nome: 'Zzyzx Desconhecida, SA', variantes: ['Zzyzx Desconhecida, SA'], localidades: ['Porto'], cps: [], nIntervencoes: 1, nMaquinas: 1 }],
    maquinas: [
      { id: 'aipor-m1', cliente: 'c1', ...snap, ultimaVerificacao: '2026-01-10', acompanhamentoDesde: '', avisos: ['carga diferente entre intervenções: 2,5 kg / 3 kg (fica 3 kg)'], nIntervencoes: 2 },
      { id: 'aipor-m2', cliente: 'c2', ...snap, serie: 'Z9', ultimaVerificacao: '', acompanhamentoDesde: '', avisos: [], nIntervencoes: 1 }],
    intervencoes: [
      { registo: '111', maquina: 'aipor-m1', data: '2025-01-10', tecnico: 'João Silva', tipos: ['instalation', 'fluid_charge'], outroDescricao: '', carga: { fluido: '43', virgem: 0.5, reciclado: 0, valorizado: 0 }, recuperadoKg: 0, destinos: [], destruicaoDescricao: '', comentarios: 'Instalação', maquinaDados: { ...snap, cargaKg: 2.5 } },
      { registo: '222', maquina: 'aipor-m1', data: '2026-01-10', tecnico: 'Ricardo de Jesus Pereira', tipos: ['search_or_leak_detection'], outroDescricao: '', carga: null, recuperadoKg: 0, destinos: [], destruicaoDescricao: '', comentarios: 'Sem fugas', maquinaDados: snap },
      { registo: '333', maquina: 'aipor-m2', data: '2026-02-10', tecnico: 'João Silva', tipos: ['search_or_leak_detection'], outroDescricao: '', carga: null, recuperadoKg: 0, destinos: [], destruicaoDescricao: '', comentarios: '', maquinaDados: snap }] };
  await page.goto(BASE + '/maquinas.html');
  await page.click('#btnImportar');
  await page.setInputFiles('#impFicheiro', { name: 'aipor-importacao.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dados)) });
  await page.waitForSelector('#impProcurar');
  assert(await page.isDisabled('#impImportar'), 'importar bloqueado sem clientes escolhidos');
  await page.click('#impProcurar');
  await page.waitForSelector('[data-k="c1"] .imp-escolhido');
  assert((await page.textContent('[data-k="c1"]')).includes('automático') && (await page.textContent('[data-k="c1"] .imp-escolhido')).includes('Lar de Idosos Santa Clara'), 'c1 automático');
  igual(await contar(page, '[data-k="c2"] .imp-escolhido'), 0, 'c2 sem correspondência');
  await page.click('[data-k="c2"] [data-a="ignorar"]');
  await page.click('[data-k="c1"] [data-a="ok"]');
  await semOverflow(page, 'importar 375');
  await captura(page, 'importar-aipor-375');
  await page.click('#impImportar');
  await page.click('.modal [data-r="1"]');
  await page.waitForSelector('#impOk');
  assert((await page.textContent('#impProg')).includes('1 máquinas e 2 intervenções'), await page.textContent('#impProg'));
  const m = await fake(page, () => window.__fake.doc('maquinas/aipor-m1'));
  igual([m.clienteId, m.aConfirmar, m.periodicidadeMeses, m.avisos.length, m.origem].join('|'), 'phc-1234|true|12|1|aipor', 'máquina importada');
  igual(await fake(page, () => !!window.__fake.doc('maquinas/aipor-m2')), false, 'cliente ignorado não importa');
  const i2 = await fake(page, () => window.__fake.doc('intervencoes/aipor-222'));
  igual([i2.aiporEstado, i2.importado, i2.tecnicoNome].join('|'), 'Lançada|true|Ricardo de Jesus Pereira', 'intervenção');
  igual((await fake(page, () => window.__fake.doc('intervencoes/aipor-111'))).tecnicoUid, 'u-tec1', 'técnico da plataforma pelo nome');
  // repetir: não duplica nem falha
  await page.click('#impImportar');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => /Concluído: 0 máquinas e 0 intervenções/.test(document.querySelector('#impProg')?.textContent || ''));
  // lista «dados a confirmar» e avisos no detalhe
  await page.goto(BASE + '/maquinas.html');
  await page.selectOption('#fModo', 'confirmar');
  await page.waitForSelector('#lista a[data-m="aipor-m1"]');
  assert((await page.textContent('#lista a[data-m="aipor-m1"] .li-avisos')).includes('carga diferente'), 'motivo na lista');
  await page.click('#lista a[data-m="aipor-m1"]');
  await page.waitForSelector('#avisosMaq');
  await page.waitForSelector('#historico a[data-i="aipor-222"]');
  // aceitar os dados como estão: sai da lista
  await page.click('#btnConferido');
  await page.waitForSelector('#avisosMaq', { state: 'detached' });
  igual((await fake(page, () => window.__fake.doc('maquinas/aipor-m1'))).aConfirmar, false, 'conferida');
  // correções: desinstalada segundo a AIPOR
  await page.goto(BASE + '/maquinas.html?importar=1');
  await page.setInputFiles('#impFicheiro', { name: 'aipor-ajustes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ versao: 1, tipo: 'ajustes-aipor',
    maquinas: { 'aipor-m1': { avisos: [], inativa: 'Desinstalada para abate (ficha AIPOR n.º 222 de 10/01/2026)', removidos: [], novos: [], codigoCliente: 'AC_EXT 3.2' }, 'aipor-zz': { avisos: ['x'], inativa: '', removidos: [], novos: ['x'] } } })) });
  await page.click('#impAplicar');
  await page.waitForSelector('#impAjOk');
  assert((await page.textContent('#impAjOk')).includes('1 máquinas corrigidas (1 não estavam importadas)'), await page.textContent('#impAjOk'));
  const mi = await fake(page, () => window.__fake.doc('maquinas/aipor-m1'));
  igual([mi.ativo, mi.proximaVerificacao, mi.inativaMotivo.slice(0, 23), mi.codigoCliente, mi.pesquisa.includes('acext3')].join('|'), 'false||Desinstalada para abate|AC_EXT 3.2|true', 'desinstalada e código');
  await page.goto(BASE + '/maquinas.html?m=aipor-m1');
  await page.waitForSelector('#detInativa');
  semErros(page); await ctx.close();
});

teste('máquinas: várias de uma vez a partir da folha (verificação de fugas); escritório guarda as máquinas na folha', async () => {
  // escritório: escolhe as máquinas e guarda-as na folha
  {
    const { ctx, page } = await contexto({ viewport: DESKTOP });
    await entrar(page, 'backoffice');
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.db()['folhas/fo001'], clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara' }));
    await page.goto(BASE + '/maquinas.html?folha=fo001');
    await page.waitForSelector('#lista a[data-m="maq2"]');
    await page.click('#btnSelVarias');
    await page.waitForSelector('#barraSel:not(.oculto)');
    await page.click('#selTodas');
    igual((await page.textContent('#selN')).trim(), '2 escolhidas', 'todas');
    await page.click('#selGuardarFolha');
    await page.waitForFunction(() => (window.__fake.doc('folhas/fo001').maquinas || []).length === 2);
    semErros(page); await ctx.close();
  }
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.db()['folhas/fo001'], estado: 'Em curso', clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara', maquinas: ['maq1', 'maq2'] }));
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#btnMaquinas');
    assert((await page.textContent('#btnMaquinas')).includes('(2)'), 'botão com as máquinas da folha');
    await page.click('#btnMaquinas');
    await page.waitForSelector('#barraSel:not(.oculto)');
    igual((await page.textContent('#selN')).trim(), '2 escolhidas', 'já escolhidas');
    // tirar e voltar a pôr uma (toque no item não abre a máquina)
    await page.click('#lista a[data-m="maq1"]');
    igual((await page.textContent('#selN')).trim(), '1 escolhida', 'tirou uma');
    igual(new URL(page.url()).searchParams.get('m'), null, 'não abriu');
    await page.click('#lista a[data-m="maq1"]');
    // o técnico também guarda as máquinas na folha
    await page.click('#lista a[data-m="maq2"]');
    await page.click('#selGuardarFolha');
    await page.waitForFunction(() => (window.__fake.doc('folhas/fo001').maquinas || []).join() === 'maq1');
    await page.click('#lista a[data-m="maq2"]');
    await semOverflow(page, 'escolher várias ' + vp.width);
    await captura(page, 'maquinas-varias-lista-' + vp.width);
    await page.click('#selRegistar');
    await page.waitForSelector('#vGuardar');
    igual(await contar(page, '[data-t="fluid_charge"]'), 0, 'sem carga em lote');
    await page.check('[data-t="search_or_leak_detection"]');
    await page.click('#vGuardar');
    assert((await page.textContent('#vErro')).includes('sem fuga ou com fuga'), 'pede o resultado de cada');
    await page.click('#vTodasSem');
    // a do refeitório (maq2, ACN-0057) tem fuga
    const k2 = await page.evaluate(() => [...document.querySelectorAll('.maq-varias')].findIndex((x) => x.textContent.includes('ACN-0057')));
    await page.check(`[name="vf${k2}"][value="1"]`);
    await page.fill(`.maq-varias[data-k="${k2}"] .onde-fuga`, 'válvula de serviço');
    await page.fill('#vExtra', 'Relatório entregue.');
    assert((await page.textContent(`.maq-varias[data-k="${k2}"] .obs-prev`)).startsWith('ACN-0057 Pesquisa e deteção') , 'pré-visualização com o código');
    await semOverflow(page, 'intervenção em várias ' + vp.width);
    await captura(page, 'maquinas-varias-form-' + vp.width);
    await page.click('#vGuardar');
    await page.waitForSelector('#lista a[data-m="maq1"]');
    const ivs = await fake(page, () => Object.entries(window.__fake.db()).filter(([k, v]) => k.startsWith('intervencoes/') && v.emLote).map(([k]) => window.__fake.doc(k)));
    igual(ivs.length, 2, 'uma intervenção por máquina');
    const i2 = ivs.filter((i) => i.maquinaId === 'maq2').pop(), i1 = ivs.filter((i) => i.maquinaId === 'maq1').pop();
    igual([i2.fuga, i2.comentarios.endsWith('Com Fuga: válvula de serviço. Relatório entregue.'), i2.comentarios.startsWith('ACN-0057 Pesquisa'), i1.fuga, i1.comentarios.includes('Sem Fuga.'), i1.folhaNumero.slice(-4)].join('|'),
      'true|true|true|false|true|0001', 'resultado e observações por máquina');
    const m2 = await fake(page, () => window.__fake.doc('maquinas/maq2'));
    assert(m2.ultimaVerificacao, 'última verificação atualizada');
    semErros(page); await ctx.close();
  }
});

teste('mensagens: técnico pede orçamento na folha; escritório vê ao entrar, responde, marca como não lida', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    igual(await page.isVisible('#navMsg'), false, 'sem mensagens por ler');
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#cartaoMsg');
    await page.waitForFunction(() => document.querySelector('#msgLista')?.textContent.includes('Ainda não há'));
    await page.click('#msgEtq [data-etq="Pedido de orçamento"]');
    await page.fill('#msgTexto', 'Compressor avariado: preciso de orçamento para substituição.');
    await semOverflow(page, 'mensagens ' + vp.width);
    await page.click('#btnEnviarMsg');
    await page.waitForSelector('#msgLista .msg.minha');
    igual(await page.inputValue('#msgTexto'), '', 'caixa limpa');
    const conv = await fake(page, () => window.__fake.doc('conversas/fo001'));
    igual([conv.porLer.slice().sort().join(','), conv.participantes.includes('u-tec1'), conv.n, conv.ultimaEtiqueta].join('|'), 'u-bo,u-master,u-tec2|true|1|Pedido de orçamento', 'conversa: toda a equipa');
    // técnico escreveu: email ao Master e aviso no telemóvel para os outros
    const extra = await fake(page, () => {
      const db = window.__fake.db();
      const em = Object.keys(db).filter((k) => k.startsWith('emails/')).map((k) => window.__fake.doc(k)).filter((e) => e.tipo === 'mensagem');
      const av = Object.keys(db).filter((k) => k.startsWith('avisos/')).map((k) => window.__fake.doc(k));
      return { em, av };
    });
    igual(extra.em.length, 1, 'um email ao Master');
    assert(extra.em[0].para === 'rbastos@redemovel.pt' && extra.em[0].html.includes('Compressor avariado') && extra.em[0].folhaId === '' && extra.em[0].assunto.startsWith('Mensagem de João Silva'), 'email com o teor da mensagem');
    igual(extra.av.length, 1, 'um aviso');
    assert(extra.av[0].uids.slice().sort().join() === 'u-bo,u-master,u-tec2' && extra.av[0].link.includes('mensagens') && extra.av[0].texto.includes('Compressor'), 'aviso para a equipa');
    await captura(page, 'mensagens-folha-' + vp.width);
    // o escritório entra: vê na agenda e no menu
    await page.click('#btnSair');
    await entrar(page, 'backoffice');
    await page.waitForSelector('#caixaMsgCartao');
    assert((await page.textContent('#caixaMsgCartao')).includes('Compressor avariado'), 'caixa na agenda');
    await page.waitForSelector('#navMsg:not(.oculto)');
    igual((await page.textContent('#navMsg')).trim(), '1', 'contador no menu');
    await captura(page, 'mensagens-agenda-' + vp.width);
    await page.click('#caixaMsgCartao li a');
    await page.waitForSelector('#msgLista .msg');
    await page.waitForFunction(() => !(window.__fake.doc('conversas/fo001').porLer || []).includes('u-bo'));
    await page.fill('#msgTexto', 'Orçamento pedido ao fornecedor. Amanhã dou notícias.');
    await page.click('#btnEnviarMsg');
    await page.waitForFunction(() => document.querySelectorAll('#msgLista .msg').length === 2);
    // marcar como não lida: não volta a ficar lida enquanto está aberta
    await page.click('#btnNaoLida');
    await page.waitForFunction(() => (window.__fake.doc('conversas/fo001').porLer || []).includes('u-bo'));
    await page.waitForTimeout(400);
    assert((await fake(page, () => window.__fake.doc('conversas/fo001').porLer)).includes('u-bo'), 'continua não lida');
    await page.goto(BASE + '/mensagens.html');
    await page.waitForSelector('[data-conv="fo001"].li-porler');
    await semOverflow(page, 'página mensagens ' + vp.width);
    await captura(page, 'mensagens-pagina-' + vp.width);
    await page.click('[data-marcar="fo001"]');
    await page.waitForFunction(() => !document.querySelector('[data-conv="fo001"]'));
    await page.click('#segMsg [data-v="todas"]');
    await page.waitForSelector('[data-conv="fo001"]');
    // o escritório respondeu: não manda email ao Master
    igual(await fake(page, () => Object.keys(window.__fake.db()).filter((k) => k.startsWith('emails/')).map((k) => window.__fake.doc(k)).filter((e) => e.tipo === 'mensagem').length), 1, 'resposta do escritório sem email');
    // outro técnico (sem a folha) também vê e lê a conversa, e responde
    await page.click('#btnSair');
    await entrar(page, 'tecnico2');
    await page.waitForSelector('#navMsg:not(.oculto)');
    await page.goto(BASE + '/mensagens.html');
    await page.click('[data-conv="fo001"] [data-abrir]');
    await page.waitForFunction(() => document.querySelectorAll('#msgLista .msg').length === 2);
    igual(await contar(page, '#abrirFolha'), 1, 'pode abrir a folha (consulta)');
    await page.fill('#msgTexto', 'Tenho um compressor desses na carrinha.');
    await page.click('#btnEnviarMsg');
    await page.waitForFunction(() => document.querySelectorAll('#msgLista .msg').length === 3);
    await captura(page, 'mensagens-conversa-' + vp.width);
    await semOverflow(page, 'conversa ' + vp.width);
    // o técnico tem a resposta por ler; a lista de folhas assinala-a
    await page.click('#btnSair');
    await entrar(page, 'tecnico1');
    await page.waitForSelector('#navMsg:not(.oculto)');
    await page.goto(BASE + '/folhas.html');
    await page.waitForSelector('#lista [data-id="fo001"].li-porler');
    semErros(page); await ctx.close();
  }
});

teste('documentos da folha: técnico junta PDF e Excel (Storage), escritório vê, autor apaga; html recusado', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#cartaoDocs');
    await page.waitForFunction(() => document.querySelector('#docsLista')?.textContent.includes('Sem documentos'));
    await page.setInputFiles('#inDoc', { name: 'Manual unidade exterior.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 teste') });
    await page.waitForSelector('#docDesc');
    await page.fill('#docDesc', 'Manual de instalação');
    await page.click('#docOk');
    await page.waitForSelector('#docsLista [data-abrir-doc]');
    const docs = await fake(page, () => Object.entries(window.__fake.db()).filter(([k]) => k.startsWith('folhas/fo001/documentos/')).map(([k]) => window.__fake.doc(k)));
    igual(docs.length, 1, 'ficha do documento');
    igual([docs[0].nome, docs[0].tipo, docs[0].descricao, docs[0].caminho.startsWith('folhas/fo001/')].join('|'), 'Manual unidade exterior.pdf|application/pdf|Manual de instalação|true', 'dados');
    assert(await page.evaluate((c) => window.__fakeStorage.existe(c), docs[0].caminho), 'ficheiro no Storage');
    // vários de uma vez (sem descrição); o Excel sem tipo no telemóvel fica com o tipo pela extensão
    await page.setInputFiles('#inDoc', [{ name: 'orcamento.xlsx', mimeType: '', buffer: Buffer.from('xlsx') }, { name: 'peca.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpg') }]);
    await page.waitForFunction(() => document.querySelectorAll('#docsLista [data-abrir-doc]').length === 3);
    const xl = await fake(page, () => Object.entries(window.__fake.db()).filter(([k]) => k.startsWith('folhas/fo001/documentos/')).map(([k]) => window.__fake.doc(k)).find((d) => d.nome === 'orcamento.xlsx'));
    igual(xl.tipo, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'tipo pela extensão');
    // página web: recusada pelo Storage
    await page.setInputFiles('#inDoc', { name: 'pagina.html', mimeType: 'text/html', buffer: Buffer.from('<script>x</script>') });
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('não aceite')));
    await page.waitForTimeout(300);
    igual(await contar(page, '#docsLista [data-abrir-doc]'), 3, 'html não entra');
    await semOverflow(page, 'documentos ' + vp.width);
    await captura(page, 'documentos-' + vp.width);
    // abrir: pede o endereço ao Storage
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#docsLista [data-abrir-doc]')]);
    await popup.waitForURL(/fake-storage/);
    await popup.close();
    // apagar o seu
    const id = await page.getAttribute('#docsLista li[data-doc] [data-apagar-doc]', 'data-apagar-doc');
    await page.click(`[data-apagar-doc="${id}"]`);
    await page.click('.modal [data-r="1"]');
    await page.waitForFunction(() => document.querySelectorAll('#docsLista [data-abrir-doc]').length === 2);
    // o escritório vê os documentos
    await page.click('#btnSair');
    await entrar(page, 'backoffice');
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForFunction(() => document.querySelectorAll('#docsLista [data-abrir-doc]').length === 2);
    semErros(page); await ctx.close();
  }
});

teste('avisos no telemóvel: técnico liga os avisos (regista o telemóvel) e desliga', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  // o Chromium sem ecrã recusa sempre as notificações: simula o pedido de autorização do telemóvel
  await ctx.addInitScript(() => {
    window.__VAPID_TESTE = 'BTeste';
    const P = { v: localStorage.getItem('__perm') || 'default' };
    window.Notification = class { static get permission() { return P.v; } static async requestPermission() { P.v = 'granted'; localStorage.setItem('__perm', 'granted'); return 'granted'; } };
  });
  await entrar(page, 'tecnico1');
  await page.waitForSelector('#avisosAgenda #btnAvisos');
  await captura(page, 'avisos-agenda-375');
  await page.goto(BASE + '/mensagens.html');
  await page.waitForSelector('#avisosMsg #btnAvisos');
  await page.click('#btnAvisos');
  await page.waitForSelector('#btnAvisosOff');
  const disp = await fake(page, () => Object.keys(window.__fake.db()).filter((k) => k.startsWith('dispositivos/')).map((k) => window.__fake.doc(k)));
  igual(disp.length, 1, 'telemóvel registado');
  igual([disp[0].uid, disp[0].token].join('|'), 'u-tec1|fcm-token-teste', 'dados do telemóvel');
  // na agenda já não pede
  await page.goto(BASE + '/agenda.html');
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#avisosAgenda #btnAvisos'), 0, 'agenda não volta a pedir');
  await page.goto(BASE + '/mensagens.html');
  await page.click('#btnAvisosOff');
  await page.waitForSelector('#btnAvisos');
  igual(await fake(page, () => Object.keys(window.__fake.db()).filter((k) => k.startsWith('dispositivos/')).length), 0, 'telemóvel retirado');
  semErros(page); await ctx.close();
});

teste('máquinas: só o Master apaga (com as intervenções, depois de avisar)', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    window.__fake.set('maquinas/maqx', { ...window.__fake.db()['maquinas/maq2'], local: 'Engano' });
    window.__fake.set('intervencoes/ix', { ...Object.values(window.__fake.db()).find((d) => d.maquinaId), maquinaId: 'maq1' });
  });
  await page.goto(BASE + '/maquinas.html?m=maq1');
  await page.click('#btnApagar');
  assert(/e as \d+ intervenções/.test(await page.textContent('.modal')), 'avisa das intervenções');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => !window.__fake.doc('maquinas/maq1') && !window.__fake.doc('intervencoes/ix'));
  await page.goto(BASE + '/maquinas.html?m=maqx');
  await page.click('#btnApagar');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => !window.__fake.doc('maquinas/maqx'));
  semErros(page); await ctx.close();
  const b = await contexto();
  await entrar(b.page, 'backoffice');
  await b.page.goto(BASE + '/maquinas.html?m=maq2');
  await b.page.waitForSelector('#btnAtivo');
  igual(await contar(b.page, '#btnApagar'), 0, 'backoffice não apaga');
  const neg = await b.page.evaluate(async () => { const m = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js'); try { await m.deleteDoc(m.doc({ type: 'firestore' }, 'maquinas', 'maq2')); return 'apagou'; } catch (e) { return e.code; } });
  igual(neg, 'permission-denied', 'regras: backoffice não apaga');
  await b.ctx.close();
});

teste('registo de tempos condensado: por dia e horário, pessoas lado a lado, apagar cada uma', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    const f = window.__fake.db()['folhas/fo006'];
    const p = (id, dia, ini, fim, h, nome, uid) => ({ id, data: { __ts: Date.UTC(2026, 11, dia, 12) }, inicio: ini, fim, horas: h, equipa: [{ nome, funcao: 'Técnico', uid }], uid: 'u-master', nome: 'Ricardo' });
    window.__fake.set('folhas/fo006', { ...f, estado: 'Em curso', tempos: [
      p('t1', 16, '10:30', '12:30', 2, 'Paulo Duarte', 'a'), p('t2', 16, '08:00', '12:30', 4.5, 'Pascoal Rodrigues', 'b'), p('t3', 16, '13:30', '18:00', 4.5, 'Pascoal Rodrigues', 'b'),
      p('t4', 16, '08:00', '12:30', 4.5, 'Ricardo Pereira', 'c'), p('t5', 16, '13:30', '18:00', 4.5, 'Ricardo Pereira', 'c'), p('t6', 17, '08:00', '12:30', 4.5, 'Pascoal Rodrigues', 'b')] });
  });
  await page.goto(BASE + '/folhas.html?id=fo006');
  await page.waitForSelector('.tempos-c');
  igual(await contar(page, '.tc-dia') + ' ' + await contar(page, '.tc-lin') + ' ' + await contar(page, '.tc-p'), '2 4 6', 'dias, horários, pessoas');
  const l = await page.textContent('.tc-dia >> nth=0');
  assert(/08:00–12:30\s*Pascoal Rodrigues.*Ricardo Pereira.*4,5 h\s*× 2/s.test(l) && l.includes('20 h'), l);
  await semOverflow(page, 'tempos condensados');
  await captura(page, 'folha-tempos-condensados-375');
  page.on('dialog', (d) => d.accept());
  await page.click('[data-apagar-tempo="t4"]');
  if (await contar(page, '.modal [data-r="1"]')) await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => window.__fake.doc('folhas/fo006').tempos.length === 5);
  semErros(page); await ctx.close();
});

teste('estabelecimentos do cliente: aparecem na escolha do cliente e trazem a morada deles', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    const c = window.__fake.db()['clientes/phc-1234'];
    window.__fake.set('clientes/phc-1234-2', { ...c, estab: 2, morada: 'Av. do Armazém 99', codigoPostal: '4520-111', localidade: 'Lourosa', exigeNE: false });
  });
  await page.goto(BASE + '/folhas.html?nova=1');
  await page.fill('#cliQ', 'santa clara');
  await page.click('#cliProcurar');
  await page.waitForSelector('#cliRes .estab');
  const bs = await page.$$eval('#cliRes [data-i]', (l) => l.map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
  assert(bs.length === 2 && /Estab\. 2/.test(bs[1]) && bs[1].includes('Av. do Armazém 99'), bs.join(' | '));
  await page.click('#cliRes [data-i="1"]');
  igual(await page.inputValue('#ffMorada'), 'Av. do Armazém 99', 'morada do estabelecimento');
  await semOverflow(page, 'estabelecimentos');
  semErros(page); await ctx.close();
});

teste('orçamento → folha de obra (criar ou associar) e orçamentos na folha', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  // orçamento em rascunho: associar a uma FO existente do mesmo cliente
  const ids = await fake(page, () => {
    const db = window.__fake.db();
    const base = Object.keys(db).find((k) => /^orcamentos\/[^/]+$/.test(k));
    window.__fake.set('orcamentos/oassoc', { ...db[base], clienteId: 'phc-1234', clienteNome: 'Lar de Idosos Santa Clara', estado: 'Rascunho', folhaId: '', folhaNumero: '', codigo: '' });
    const oid = 'orcamentos/oassoc'; const o = window.__fake.db()[oid];
    const fid = Object.keys(db).find((k) => /^folhas\/[^/]+$/.test(k) && db[k].clienteId === o.clienteId && db[k].estado !== 'Anulada' && !db[k].orcamentoId);
    if (!fid) { const f0 = db['folhas/fo006']; window.__fake.set('folhas/fassoc', { ...f0, clienteId: o.clienteId, clienteNome: o.clienteNome, orcamentoId: undefined }); }
    return { o: oid.split('/')[1], f: (fid || 'folhas/fassoc').split('/')[1] };
  });
  await page.goto(BASE + '/orcamentos.html?id=' + ids.o);
  await page.click('#btnAssociarFolha');
  await page.click(`#aLista [data-f="${ids.f}"]`);
  await page.waitForSelector('#detFolha');
  igual((await fake(page, (id) => window.__fake.doc('orcamentos/' + id), ids.o)).folhaId, ids.f, 'orçamento ligado');
  // na folha: lista de orçamentos e «+ Orçamento»
  await page.goto(BASE + '/folhas.html?id=' + ids.f);
  await page.waitForSelector(`#orcsFolha [data-orc="${ids.o}"]`);
  await page.click('#novoOrcFolha');
  await page.waitForSelector('#oAssunto');
  assert((await page.inputValue('#oAssunto')).startsWith('FO '), 'projeto com a FO: ' + await page.inputValue('#oAssunto'));
  semErros(page); await ctx.close();
});

teste('importar da guia: com muitas guias do cliente aparecem todas, a mais recente primeiro', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    const g0 = window.__fake.db()['guias/g1'];
    const f = window.__fake.db()['folhas/fo003'];
    window.__fake.set('folhas/fo003', { ...f, clienteId: 'phc-1234' });
    // a mais recente foi feita para um estabelecimento do mesmo cliente
    for (let i = 1; i <= 12; i++) window.__fake.set('guias/gm' + i, { ...g0, clienteId: i === 12 ? 'phc-1234-2' : 'phc-1234', estado: 'Comunicada', numero: (390 + i) + '/2026', dataSaida: { __ts: Date.UTC(2026, 11, i, 9) },
      linhas: [{ ...g0.linhas[0], id: 'l1', consumido: 0, devolvido: 0, consumos: [], series: [], seriesUsadas: [] }] });
  });
  await page.goto(BASE + '/folhas.html?id=fo003');
  await page.click('#btnImportarGuia');
  await page.waitForSelector('.guia-imp');
  const t = await page.$$eval('.guia-imp h3', (l) => l.map((h) => h.textContent));
  assert(t.length >= 12 && t.findIndex((x) => x.startsWith('402/2026')) < t.findIndex((x) => x.startsWith('391/2026')), t.slice(0, 3).join(' | '));
  semErros(page); await ctx.close();
});

teste('aviso no telemóvel: folha nova atribuída ao técnico; por agendar → agendada avisa o técnico', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.click('#btnNova');
  await page.fill('#cliQ', 'meli');
  await page.click('#cliProcurar');
  await page.click('#cliRes [data-i="0"]');
  await page.selectOption('#ffTec', 'u-tec1');
  await page.fill('#ffData', '2027-01-05');
  await page.fill('#ffDesc', 'Manutenção preventiva.');
  await page.click('#ffGuardar');
  await page.waitForSelector('.toast-ok >> text=Folha criada.');
  await page.waitForFunction(() => /[?&]id=/.test(location.search));
  const id = new URL(page.url()).searchParams.get('id');
  await page.waitForFunction((i) => Object.values(window.__fake.db()).some((d) => d && d.folhaId === i && Array.isArray(d.uids) && d.titulo), id);
  const av = await fake(page, (i) => Object.values(window.__fake.db()).filter((d) => d && d.folhaId === i && Array.isArray(d.uids) && d.titulo), id);
  igual(av[0].uids.join(',') + ' | ' + av[0].titulo.startsWith('Nova folha para si'), 'u-tec1 | true', 'aviso ao técnico');
  assert(av[0].texto.includes('ter.') || av[0].texto.includes('05/01'), av[0].texto);
  semErros(page); await ctx.close();
});

teste('máquinas: fluido R-22 na lista; intervenção fica fora da AIPOR; aviso na carga', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'tecnico1');
  await fake(page, () => window.__fake.set('maquinas/maq2', { ...window.__fake.db()['maquinas/maq2'], fluido: 'R22', cargaKg: 4 }));
  await page.goto(BASE + '/maquinas.html?m=maq2');
  await page.waitForSelector('#apaMaq');
  assert((await page.textContent('#apaMaq')).includes('APA'), 'aviso APA na ficha da máquina');
  await page.goto(BASE + '/maquinas.html?m=maq2&intervencao=1');
  await page.waitForSelector('#iGuardar');
  await page.waitForSelector('#apaInt');
  igual(await page.$eval('#iFluidoC', (s) => s.options[s.selectedIndex].text), 'R-22 (HCFC)', 'R-22 escolhido');
  await page.check('[data-t="fluid_charge"]');
  await page.waitForSelector('#iNotaR22', { state: 'visible' });
  await page.uncheck('[data-t="fluid_charge"]');
  await page.check('[data-t="search_or_leak_detection"]');
  await page.check('[name="iFuga"][value="0"]');
  await page.click('#iGuardar');
  await page.waitForFunction(() => Object.keys(window.__fake.db()).some((k) => k.startsWith('intervencoes/') && window.__fake.db()[k].maquinaId === 'maq2'));
  const id = await fake(page, () => Object.keys(window.__fake.db()).find((k) => k.startsWith('intervencoes/') && window.__fake.db()[k].maquinaId === 'maq2').split('/')[1]);
  await page.goto(BASE + '/maquinas.html?i=' + id);
  await page.waitForSelector('#semAipor');
  assert((await page.textContent('#semAipor')).includes('152/2005'), 'aviso na ficha da intervenção');
  igual(await contar(page, '#btnCopiarAipor'), 0, 'sem botões da AIPOR');
  await captura(page, 'r22-intervencao-375');
  await page.click('#btnSair');
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/maquinas.html');
  await page.selectOption('#fModo', 'aipor');
  await page.waitForFunction(() => !document.querySelector('#lista').textContent.includes('A carregar'));
  igual(await contar(page, `#lista [data-i="${id}"]`), 0, 'não aparece em «Por lançar na AIPOR»');
  semErros(page); await ctx.close();
});

teste('fecho do dia: técnico confirma horas (≠ 8 h justifica) e material da guia não aplicado; email ao Master', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0], fecho: true });
  // dia útil anterior (como a app o calcula) com 6 h na FO 1 e uma guia desse dia com material por aplicar
  await ctx.addInitScript(() => { window.__FECHO_TESTE = true; });
  await entrar(page, 'tecnico1');
  await page.waitForSelector('#fechoOk');
  await page.evaluate(() => document.querySelector('.modal-fundo').remove());
  const iso = await page.evaluate(() => {
    const hoje = new Date(); let x = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 1);
    const fer = (a) => ['01-01', '04-25', '05-01', '06-10', '08-15', '10-05', '11-01', '12-01', '12-08', '12-25'].map((y) => a + '-' + y);
    const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    for (let n = 0; n < 10 && (x.getDay() === 0 || x.getDay() === 6 || fer(x.getFullYear()).includes(iso(x))); n++) x = new Date(x.getFullYear(), x.getMonth(), x.getDate() - 1);
    return iso(x);
  });
  await fake(page, (iso) => {
    const db = window.__fake.db();
    const [a, m, d] = iso.split('-').map(Number);
    const ts = { __ts: new Date(a, m - 1, d, 12).getTime() };
    const f = db['folhas/fo001'];
    const colab = Object.entries(db).find(([k, v]) => k.startsWith('colaboradores/') && v.uid === 'u-tec1');
    window.__fake.set('folhas/fo001', { ...f, atualizadoEm: ts, tempos: [{ id: 't1', data: ts, inicio: '09:00', fim: '15:00', horas: 6, equipa: [{ id: colab[0].split('/')[1], nome: 'João Silva', funcao: 'Técnico' }], uid: 'u-tec1' }] });
    window.__fake.set('guias/gfecho', { clienteId: 'phc-1234', clienteNome: 'Lar', tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', viatura: 'AV-78-ER', estado: 'Comunicada', numero: '388/2026', codigoAT: 'X',
      dataSaida: { __ts: new Date(a, m - 1, d, 8).getTime() }, criadoEm: { __ts: new Date(a, m - 1, d, 8).getTime() }, historico: [],
      linhas: [{ id: 'l1', ref: 'CABO3G', design: 'Cabo 3G1,5', unidade: 'm', qtd: 20, consumido: 12, devolvido: 0, consumos: [] }] });
  }, iso);
  await page.evaluate(() => localStorage.removeItem('fecho_u-tec1'));
  await page.goto(BASE + '/agenda.html');
  await page.waitForSelector('#fechoOk');
  assert((await page.textContent('#fechoTotal')).includes('6 h'), 'total 6 h');
  assert((await page.textContent('.modal')).includes('Cabo 3G1,5'), 'material por aplicar');
  igual(await contar(page, '.modal [data-fechar]'), 0, 'não se fecha sem confirmar');
  await semOverflow(page, 'fecho');
  await captura(page, 'fecho-dia-375');
  await page.click('#fechoOk');
  assert((await page.textContent('#fechoErro')).includes('Justifique'), 'pede justificação');
  await page.fill('#fechoJust', 'Tarde na oficina a preparar material.');
  await page.click('#fechoOk');
  assert((await page.textContent('#fechoErro')).includes('Confirme cada linha'), 'pede o visto no material');
  await page.check('[data-mat="0"]');
  await page.click('#fechoOk');
  await page.waitForSelector('.modal', { state: 'detached' });
  const r = await fake(page, (iso) => ({ f: window.__fake.doc('fechos/u-tec1_' + iso), e: Object.keys(window.__fake.db()).filter((k) => k.startsWith('emails/')).map((k) => window.__fake.doc(k)).filter((e) => e.tipo === 'fecho') }), iso);
  igual([r.f.horas, r.f.justificacao.slice(0, 5), r.f.materiais.length, r.f.materiais[0].porAplicar].join('|'), '6|Tarde|1|8', 'fecho gravado');
  igual(r.e.length, 1, 'email ao Master');
  assert(r.e[0].para === 'rbastos@redemovel.pt' && r.e[0].html.includes('Tarde na oficina') && r.e[0].html.includes('Cabo 3G1,5') && r.e[0].assunto.includes('6 h'), 'email com o resumo');
  // não volta a pedir
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.waitForTimeout(500);
  igual(await contar(page, '#fechoOk'), 0, 'só uma vez por dia');
  semErros(page); await ctx.close();
});

teste('fecho do dia: backoffice que também é técnico recebe; Master e backoffice sem «técnico» não', async () => {
  for (const [quem, espera, ajuste] of [['backoffice', 1, null], ['backoffice', 0, false], ['master', 0, null]]) {
    const { ctx, page } = await contexto({ viewport: MOVEIS[1], fecho: true });
    await ctx.addInitScript(() => { window.__FECHO_TESTE = true; });
    await entrar(page, quem);
    if (ajuste === false) {
      await fake(page, () => window.__fake.set('utilizadores/u-bo', { ...window.__fake.doc('utilizadores/u-bo'), tecnico: false }));
      await page.evaluate(() => localStorage.clear());
      await page.goto(BASE + '/agenda.html');
    }
    if (espera) await page.waitForSelector('#fechoOk');
    else await page.waitForTimeout(1200);
    igual(await contar(page, '#fechoOk'), espera, quem + (ajuste === false ? ' sem técnico' : '') + ': fecho');
    if (espera) await semOverflow(page, 'fecho backoffice');
    semErros(page); await ctx.close();
  }
});

teste('máquinas: escritório marca todas as intervenções por lançar como lançadas na AIPOR', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  await fake(page, () => {
    const m = window.__fake.db()['maquinas/maq1'];
    for (let n = 0; n < 3; n++) window.__fake.set('intervencoes/lote' + n, { maquinaId: 'maq1', clienteId: m.clienteId, clienteNome: m.clienteNome, maquina: { marca: m.marca, modelo: m.modelo, fluido: m.fluido },
      data: { __ts: Date.now() - (n + 1) * 86400000 }, tipos: ['search_or_leak_detection'], tecnicoUid: 'u-tec1', tecnicoNome: 'João Silva', aiporEstado: 'Por lançar', comentarios: 'teste' });
  });
  await page.goto(BASE + '/maquinas.html');
  await page.selectOption('#fModo', 'aipor');
  await page.waitForSelector('#btnLoteLancadas');
  await page.click('#btnLoteLancadas');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => document.querySelector('#lista').textContent.includes('Nenhuma intervenção por lançar'));
  const est = await fake(page, () => [0, 1, 2].map((n) => window.__fake.doc('intervencoes/lote' + n).aiporEstado));
  igual(est.join(','), 'Lançada,Lançada,Lançada', 'todas lançadas');
  semErros(page); await ctx.close();
});

teste('atualização automática: página aberta recarrega quando há nova versão publicada', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/folhas.html');
  await page.waitForSelector('#lista .lista-item');
  await page.route('**/versao.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ build: '2099-01-01 00:00 UTC' }) }));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForURL(/_v=209901010000/, { timeout: 8000 });
  await page.waitForSelector('#lista .lista-item');
  semErros(page); await ctx.close();
});

teste('fotos da obra: técnico junta foto (reduzida), vê, apaga; folha concluída não aceita fotos', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), estado: 'Em curso' }));
    await page.goto(BASE + '/folhas.html?id=fo001');
    await page.waitForSelector('#cartaoFotos #inFoto', { state: 'attached' });
    await page.waitForFunction(() => /Sem fotos/.test(document.querySelector('#fotosGrelha')?.textContent || ''));
    // foto grande (3000×2000) gerada no browser
    const b64 = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; const g = c.getContext('2d');
      for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 37 % 360},70%,${30 + i % 40}%)`; g.fillRect(Math.random() * 3000, Math.random() * 2000, 300, 200); }
      return c.toDataURL('image/jpeg', 0.95).split(',')[1]; });
    await page.setInputFiles('#inFoto', { name: 'obra.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
    await page.waitForSelector('#fotoLegenda');
    await page.fill('#fotoLegenda', 'Unidade exterior');
    await page.click('#fotoComLeg');
    await page.waitForSelector('#fotosGrelha img[data-foto="0"]');
    const f = await fake(page, () => { const db = JSON.parse(localStorage.getItem('__fake_db')); const k = Object.keys(db).find((x) => x.startsWith('folhas/fo001/fotos/')); return { k, ...db[k] }; });
    igual([f.largura, f.altura, f.legenda, f.criadoPor].join('|'), '1600|1067|Unidade exterior|u-tec1', 'foto reduzida');
    assert(f.imagem.startsWith('data:image/jpeg') && f.imagem.length <= 700000, 'tamanho ' + f.imagem.length);
    await semOverflow(page, 'fotos ' + vp.width);
    await captura(page, 'fotos-' + vp.width);
    await page.click('#fotosGrelha img[data-foto="0"]');
    await page.waitForSelector('.modal img');
    await page.click('.modal [data-fechar]');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.click('[data-apagar-foto]');
    await page.click('.modal [data-r="1"]');
    await page.waitForFunction(() => /Sem fotos/.test(document.querySelector('#fotosGrelha')?.textContent || ''));
    // regras: folha concluída não aceita fotos do técnico
    await fake(page, () => window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), estado: 'Concluída' }));
    const r = await page.evaluate(async () => { try { await window.__fake.escreverComoUtilizador('folhas/fo001/fotos/x', { imagem: 'data:image/jpeg;base64,AA', criadoPor: 'u-tec1' }); return 'ok'; } catch (e) { return e.code || e.message; } });
    igual(r, 'permission-denied', 'concluída: técnico já não junta fotos');
    semErros(page); await ctx.close();
  }
});

teste('produção (PHC): estado da gravação para o staff; guia já no PHC não se anula na app', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await fake(page, () => {
    window.__fake.set('guias/gph', { ...window.__fake.doc('guias/g1'), estado: 'Por comunicar', codigoAT: '', numero: '', phcTeste: null, criadoEm: new Date(),
      phc: { bostamp: 'X1', obrano: 12, ano: 2027, base: 'ARPURO', em: new Date(Date.now() - 20 * 60000), erro: '', saidaAjustada: '17:55 -> 18:10' } });
    window.__fake.set('folhas/fo001', { ...window.__fake.doc('folhas/fo001'), phc: { bostamp: '', base: 'ARPURO', em: new Date(), erro: 'A referencia ZZ nao existe no PHC.' } });
  });
  await page.goto(BASE + '/guias.html?id=gph');
  await page.waitForSelector('#detPhc');
  assert((await page.textContent('#detPhc')).includes('PHC: Guia AC n.º 12/2027'), await page.textContent('#detPhc'));
  igual(await contar(page, '#btnAnular'), 0, 'sem anular');
  assert(/mas a AT ainda não devolveu o código/.test(await page.textContent('#aguardaAT')), 'aviso de falta de código AT (não «não gravado»)');
  assert((await page.textContent('#saidaAjustada')).includes('17:55 -> 18:10'), 'hora acertada visível');
  // estado do GuiasAT copiado pela ponte
  await fake(page, () => window.__fake.set('guias/gph', { ...window.__fake.doc('guias/gph'), estadoAT: 'NAO ENVIADA a AT 15/12/2026 17:58: hora de inicio ja passada.' }));
  await page.goto(BASE + '/guias.html?id=gph');
  await page.waitForSelector('#estadoAT');
  assert(/hora de inicio ja passada.*avise o escritório/.test(await page.textContent('#estadoAT')), await page.textContent('#estadoAT'));
  await semOverflow(page, 'estado AT');
  assert(/anule a Guia AC 12\/2027 no PHC/.test(await page.textContent('#semAnular')), 'escritório: anular no PHC');
  igual(await contar(page, '#btnAnularPHC'), 0, 'sem botão de anular');
  // técnico: não anula guia já no PHC
  const g = await page.evaluate(() => ({ ...window.__fake.doc('guias/gph'), criadoEm: null, dataSaida: null, historico: [], phc: { ...window.__fake.doc('guias/gph').phc, em: null } }));
  const t = await contexto();
  await entrar(t.page, 'tecnico1');
  await fake(t.page, (g) => window.__fake.set('guias/gph', { ...g, criadoEm: new Date(), dataSaida: new Date(), phc: { ...g.phc, em: new Date() } }), g);
  await t.page.goto(BASE + '/guias.html?id=gph');
  await t.page.waitForSelector('#semAnular');
  assert(/fale com o escritório/.test(await t.page.textContent('#semAnular')), 'técnico');
  await t.ctx.close();
  await page.goto(BASE + '/folhas.html?id=fo001');
  await page.waitForSelector('#detPhc.erro');
  assert((await page.textContent('#detPhc')).includes('Erro ao gravar no PHC: A referencia ZZ'), 'erro visível');
  await semOverflow(page, 'phc erro');
  semErros(page); await ctx.close();
});

teste('manual (Ajuda): técnico vê os passos do técnico; master vê tudo', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'tecnico1');
    await page.goto(BASE + '/ajuda.html');
    await page.waitForSelector('#aj-guia');
    igual(await contar(page, '#aj-master'), 0, 'técnico não vê o do Master');
    igual(await contar(page, '#aj-novafolha'), 0, 'técnico não vê o do escritório');
    await page.click('#aj-concluir summary');
    assert((await page.textContent('#aj-concluir')).includes('Cliente ausente'), 'conteúdo');
    await semOverflow(page, 'ajuda ' + vp.width);
    await captura(page, 'ajuda-' + vp.width);
    semErros(page); await ctx.close();
  }
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/ajuda.html');
  await page.waitForSelector('#aj-master');
  await page.waitForSelector('#aj-guia');
  semErros(page); await ctx.close();
});

teste('folha: staff troca o cliente antes de começar; depois de começar não', async () => {
  const { ctx, page } = await contexto({ viewport: { width: 375, height: 800 } });
  await entrar(page, 'backoffice');
  const id = await fake(page, () => { const db = JSON.parse(localStorage.getItem('__fake_db')); return Object.keys(db).find((k) => k.startsWith('folhas/') && !k.includes('/', 7) && db[k].estado === 'Por agendar' && !k.startsWith('folhas/phc-') && !(db[k].materiais || []).length && !(db[k].tempos || []).length); });
  assert(id, 'há folha por agendar');
  const antes = await fake(page, (id) => window.__fake.doc(id), id);
  await page.goto(BASE + '/folhas.html?id=' + id.split('/')[1]);
  await page.click('#btnEditar');
  await page.click('#cliTrocar');
  const outro = antes.clienteId === 'phc-28' ? 'lar idosos' : 'moldes azemeis';
  await page.fill('#cliQ', outro);
  await page.click('#cliProcurar');
  await page.click('#cliRes [data-i="0"]');
  await page.click('#ffGuardar');
  await page.click('.modal [data-r="1"]');
  await page.waitForFunction(([id, c]) => window.__fake.doc(id).clienteId !== c, [id, antes.clienteId]);
  const depois = await fake(page, (id) => window.__fake.doc(id), id);
  assert(depois.clienteId !== antes.clienteId && depois.numero === antes.numero, 'cliente trocado, mesmo n.º: ' + depois.clienteId);
  // regras: com material registado já não se troca
  await fake(page, (id) => window.__fake.set(id, { ...window.__fake.doc(id), estado: 'Agendada', materiais: [{ id: 'm1', artigoId: 'TC14', ref: 'TC14', design: 'x', qtd: 1 }] }), id);
  const r = await page.evaluate(async (id) => { try { await window.__fake.atualizarComoUtilizador(id, { clienteId: 'phc-1234', clienteNome: 'X' }); return 'ok'; } catch (e) { return e.code; } }, id);
  igual(r, 'permission-denied', 'com material: não troca');
  semErros(page); await ctx.close();
});

teste('fase 3: regras — técnico não vê guias de outros nem mexe no stock; custo só Master', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico2');
  const r = await page.evaluate(async () => {
    const out = {};
    try { await window.__fake.lerComoUtilizador('guias/g1'); out.g = 'lido'; } catch (e) { out.g = e.code; }
    try { await window.__fake.atualizarComoUtilizador('artigos/TC14', { stock: 999 }); out.s = 'ok'; } catch (e) { out.s = e.code; }
    try { await window.__fake.lerComoUtilizador('artigos/TC14/privado/custo'); out.c = 'lido'; } catch (e) { out.c = e.code; }
    return out;
  });
  igual(JSON.stringify(r), JSON.stringify({ g: 'permission-denied', s: 'permission-denied', c: 'permission-denied' }), 'recusas');
  semErros(page); await ctx.close();
});

// =====================================================================
// CONTRATOS DE MANUTENÇÃO
// =====================================================================
teste('contratos: ao abrir, gera a folha da próxima visita (Por agendar) e avança a data; não duplica', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'backoffice');
    await page.goto(BASE + '/contratos.html');
    await page.waitForSelector('#cartaoGerar:not(.oculto)');
    const txt = await page.textContent('#cartaoGerar');
    assert(txt.includes('1 folha de manutenção gerada'), 'aviso de 1 folha gerada: ' + txt);
    const db = await fake(page, () => window.__fake.db());
    const geradas = Object.keys(db).filter((k) => /^folhas\/[^/]+$/.test(k) && db[k].contratoId === 'ct1');
    igual(geradas.length, 1, 'uma folha do ct1');
    const f = db[geradas[0]];
    igual(f.estado, 'Por agendar', 'estado');
    igual(f.tipo, 'Manutenção', 'tipo');
    igual(f.tecnicoUid, 'u-tec1', 'técnico sugerido');
    igual(f.duracaoPrevista, 2, 'duração');
    igual(new Date(f.dataPrevista.__ts).getHours(), 10, 'hora preferida');
    assert(f.tarefasExtra.includes('Limpeza de filtros'), 'tarefas do contrato');
    assert(f.descricao.includes('Split Daikin') && f.descricao.includes('KX998877'), 'equipamentos na descrição');
    const ct = db['contratos/ct1'];
    const esperado = new Date(); esperado.setDate(esperado.getDate() + 10); esperado.setHours(0, 0, 0, 0);
    const prox = new Date(ct.proximaData.__ts);
    assert(prox.getMonth() === (esperado.getMonth() + 3) % 12, 'próxima visita avança 3 meses');
    igual(ct.folhas.length, 1, 'histórico de folhas no contrato');
    assert(new Date(ct.geracaoEm.__ts) > new Date(), 'próxima geração no futuro');
    // ct3 suspenso e ct2 ainda não devido: nada gerado
    assert(!Object.values(db).some((d) => d && (d.contratoId === 'ct2' || d.contratoId === 'ct3')), 'ct2/ct3 sem folhas');
    // lista ativa: ct1 e ct2; ct2 com aviso de fim
    await page.waitForSelector('#lista a[data-id="ct2"]');
    assert((await page.textContent('#lista a[data-id="ct2"]')).includes('Termina a'), 'aviso de fim do contrato');
    await semOverflow(page, 'contratos lista ' + vp.width);
    await captura(page, 'contratos-lista-' + vp.width);
    // forçar de novo: não gera mais nada (geração já não devida)
    await page.evaluate(() => localStorage.removeItem('manut.ultima.u-bo'));
    await page.reload();
    await page.waitForSelector('#lista a[data-id="ct1"]');
    await page.waitForTimeout(400);
    const db2 = await fake(page, () => window.__fake.db());
    igual(Object.keys(db2).filter((k) => /^folhas\/[^/]+$/.test(k) && db2[k].contratoId === 'ct1').length, 1, 'não duplica');
    // detalhe e ligação à folha
    await page.click('#lista a[data-id="ct1"]');
    await page.waitForSelector('#folhasContrato a');
    await semOverflow(page, 'contratos detalhe ' + vp.width);
    await captura(page, 'contratos-detalhe-' + vp.width);
    assert(!(await page.$('#valorAnual')), 'backoffice não vê o valor');
    await page.click('#folhasContrato a');
    await page.waitForSelector('#detContrato');
    igual((await page.textContent('#detContrato')).trim(), ct.numero, 'folha mostra o contrato');
    assert((await page.textContent('#vDetalhe')).includes('Verificação de pressões'), 'tarefas do contrato no cartão');
    assert((await page.textContent('#detDuracao')).includes('2 h'), 'duração prevista');
    semErros(page); await ctx.close();
  }
});

teste('contratos: master cria contrato com equipamentos e valor; «gerar já»; suspender e terminar', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'master');
  await page.goto(BASE + '/contratos.html');
  await page.waitForSelector('#lista a[data-id="ct1"]');
  await page.click('#btnNovo');
  await page.waitForSelector('#cCliProc');
  await page.fill('#cCliProc', 'lar de idosos');
  await page.click('#cCliBtn');
  await page.click('[data-c="0"]');
  await page.waitForSelector('.cliente-escolhido');
  await page.selectOption('#cPer', 'Semestral');
  const d = new Date(); d.setDate(d.getDate() + 90);
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  await page.fill('#cProx', iso(d));
  await page.selectOption('#cTec', 'u-tec2');
  await page.click('#cMaisEq');
  await page.fill('[data-eq="0"] [data-k="descricao"]', 'Chiller Carrier');
  await page.fill('[data-eq="0"] [data-k="serie"]', 'CH-555');
  // máquinas do cliente (gases fluorados): escolher várias de uma vez
  await page.click('#cMaqCli');
  await page.waitForSelector('#cMqJuntar');
  await page.click('#cMqTodas');
  await page.click('#cMqJuntar');
  await page.waitForSelector('[data-eq="2"]');
  igual(await page.inputValue('[data-eq="0"] [data-k="serie"]'), 'CH-555', 'equipamento escrito mantém-se');
  await page.fill('#cTar', 'Análise de água\nLimpeza de filtros');
  await page.fill('#cValor', '1200');
  await captura(page, 'contratos-form-414');
  await page.check('#cAtivar');
  await page.click('#cGuardar');
  await page.waitForSelector('#detNumero');
  const num = (await page.textContent('#detNumero')).trim();
  igual(num, `CM-${new Date().getFullYear()}-004`, 'numeração sequencial');
  await page.waitForSelector('#valorAnual');
  assert((await page.textContent('#valorAnual')).includes('600'), 'valor por visita (2 visitas/ano)');
  const id = new URLSearchParams(new URL(page.url()).search).get('id');
  let ct = await fake(page, (p) => window.__fake.doc(p), 'contratos/' + id);
  igual(ct.estado, 'Ativo', 'ativo'); igual(ct.equipamentos[0].serie, 'CH-555', 'equipamento'); igual(ct.tarefas.length, 2, 'tarefas');
  igual(ct.equipamentos.map((e) => e.maquinaId || '').sort().join(','), ',maq1,maq2', 'máquinas no contrato');
  assert(ct.equipamentos.some((e) => e.descricao.startsWith('ACN-0057 · Mitsubishi')), 'descrição com o código');
  assert(!ct.folhas.length, 'ainda sem folha (visita a 90 dias)');
  igual((await fake(page, (p) => window.__fake.doc(p), 'contratos/' + id + '/privado/valores')).valorAnual, 1200, 'valor no privado');
  // gerar já
  await page.click('#btnGerarJa');
  await page.click('.modal [data-r="1"]');
  await page.waitForSelector('#folhasContrato a');
  ct = await fake(page, (p) => window.__fake.doc(p), 'contratos/' + id);
  igual(ct.folhas.length, 1, 'folha gerada');
  igual((await fake(page, (p) => window.__fake.doc(p), 'folhas/' + ct.folhas[0].folhaId)).maquinas.sort().join(','), 'maq1,maq2', 'a folha leva as máquinas do contrato');
  // suspender, reativar, terminar
  await page.click('#btnSuspender'); await page.click('.modal [data-r="1"]');
  await page.waitForSelector('#btnReativar');
  igual((await fake(page, (p) => window.__fake.doc(p), 'contratos/' + id)).estado, 'Suspenso', 'suspenso');
  await page.click('#btnTerminar'); await page.click('.modal [data-r="1"]');
  await page.waitForFunction(() => document.querySelector('#detEstado')?.textContent === 'Terminado');
  assert(!(await page.$('#btnGerarJa')), 'terminado não gera');
  semErros(page); await ctx.close();
});

teste('contratos: técnico não vê contratos nem entra na página; backoffice não lê o valor', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  const r = await page.evaluate(async () => {
    const out = {};
    try { await window.__fake.lerComoUtilizador('contratos/ct1'); out.l = 'lido'; } catch (e) { out.l = e.code; }
    return out;
  });
  igual(r.l, 'permission-denied', 'técnico não lê contratos');
  assert(!(await page.$('#nav a[data-menu="contratos"]')), 'sem menu');
  await page.goto(BASE + '/contratos.html');
  await page.waitForSelector('text=Não tem acesso a esta página.');
  semErros(page); await ctx.close();
  const { ctx: ctx2, page: page2 } = await contexto();
  await entrar(page2, 'backoffice');
  const r2 = await page2.evaluate(async () => { try { await window.__fake.lerComoUtilizador('contratos/ct1/privado/valores'); return 'lido'; } catch (e) { return e.code; } });
  igual(r2, 'permission-denied', 'backoffice não lê o valor');
  semErros(page2); await ctx2.close();
});

teste('clientes: pesquisa por siglas («M. D.», «MDA») e início do nome', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/clientes.html');
  await page.waitForSelector('#lista .lista-item');
  for (const q of ['M. D.', 'MDA', 'm.d.a', 'M. D. A. - Mol', 'moldes azemeis']) {
    await page.fill('#q', q);
    await page.click('#fPesq button');
    await page.waitForFunction(() => !document.querySelector('#lista').textContent.includes('A procurar'));
    assert((await page.textContent('#lista')).includes('M. D. A. - Moldes'), 'encontra com «' + q + '»');
  }
  semErros(page); await ctx.close();
});

// =====================================================================
// AGENDA — VISTA EQUIPA E DURAÇÃO REAL
// =====================================================================
teste('agenda equipa: grelha por técnico, ocupação, agendar da lista «Por agendar» e mover (⇄), em 375 e 414', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'backoffice');
    await page.evaluate(() => { try { localStorage.setItem('agenda.vista', 'equipa'); } catch (e) {} });
    await page.goto(BASE + '/agenda.html');
    await page.waitForSelector('.eq-coluna[data-tec="u-tec1"] .eq-bloco');
    igual(await page.$$eval('.eq-coluna[data-tec="u-tec1"] .eq-bloco', (l) => l.length), 3, 'João: 3 trabalhos hoje');
    assert((await page.textContent('.eq-coluna[data-tec="u-tec1"] .eq-cab')).includes('/ 8 h'), 'ocupação');
    await page.waitForSelector('[data-agendar="fo028"]');
    await semOverflow(page, 'equipa ' + vp.width);
    await captura(page, 'agenda-equipa-' + vp.width);
    // agendar a fo028 (Instalação do cli006): duração real do cliente = 3 h
    await page.click('[data-agendar="fo028"]');
    await page.waitForSelector('#mTec');
    igual(await page.inputValue('#mDur'), '3', 'duração real do cliente');
    await page.selectOption('#mTec', 'u-tec2');
    await page.fill('#mHora', '16:00');
    await page.check('#mSem');
    await captura(page, 'agenda-agendar-' + vp.width);
    await page.click('#mOk');
    await page.waitForSelector('.eq-coluna[data-tec="u-tec2"] .eq-bloco[data-id="fo028"]');
    const f = await fake(page, () => window.__fake.doc('folhas/fo028'));
    igual(f.estado, 'Agendada', 'agendada'); igual(f.tecnicoUid, 'u-tec2', 'técnico'); igual(f.duracaoPrevista, 3, 'duração');
    igual(new Date(f.dataPrevista.toMillis ? f.dataPrevista.toMillis() : f.dataPrevista.seconds * 1000).getHours(), 16, 'hora');
    // mover a fo002 (João 11h) para o Pedro, com aviso ao cliente
    await page.click('[data-mover="fo002"]');
    await page.selectOption('#mTec', 'u-tec2');
    await page.fill('#mEmail', 'cliente@exemplo.pt');
    await page.click('#mOk');
    await page.waitForSelector('.eq-coluna[data-tec="u-tec2"] .eq-bloco[data-id="fo002"]');
    const db = await fake(page, () => window.__fake.db());
    assert(Object.values(db).some((x) => x && x.tipo === 'agendamento' && x.folhaId === 'fo002' && x.para === 'cliente@exemplo.pt'), 'aviso de reagendamento');
    igual(db['folhas/fo002'].estado, 'Agendada', 'continua agendada');
    semErros(page); await ctx.close();
  }
});

teste('agenda equipa: arrastar um trabalho para outro técnico e hora (computador)', async () => {
  const { ctx, page } = await contexto({ viewport: { width: 1280, height: 900 } });
  await entrar(page, 'master');
  await page.evaluate(() => { try { localStorage.setItem('agenda.vista', 'equipa'); } catch (e) {} });
  await page.goto(BASE + '/agenda.html');
  await page.waitForSelector('.eq-bloco[data-id="fo004"]');
  const alvo = await page.$('.eq-corpo[data-tec="u-tec1"]');
  const bb = await alvo.boundingBox();
  await page.dragAndDrop('.eq-bloco[data-id="fo004"]', '.eq-corpo[data-tec="u-tec1"]', { targetPosition: { x: 20, y: 44 * (13 - 7) + 2 } });
  await page.waitForSelector('#mTec');
  igual(await page.inputValue('#mTec'), 'u-tec1', 'técnico da coluna');
  igual(await page.inputValue('#mHora'), '13:00', 'hora onde largou');
  await page.check('#mSem');
  await page.click('#mOk');
  await page.waitForSelector('.eq-coluna[data-tec="u-tec1"] .eq-bloco[data-id="fo004"]');
  await captura(page, 'agenda-equipa-1280');
  semErros(page); await ctx.close();
});

teste('agenda: o técnico não tem a vista Equipa; nova folha sugere a duração real', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'tecnico1');
  await page.goto(BASE + '/agenda.html');
  await page.waitForSelector('#lista .lista-item');
  assert(await page.$eval('#vEquipa', (b) => b.classList.contains('oculto')), 'sem botão Equipa');
  semErros(page); await ctx.close();
  const { ctx: c2, page: p2 } = await contexto();
  await entrar(p2, 'backoffice');
  await p2.goto(BASE + '/folhas.html?nova=1&cliente=cli006');
  await p2.waitForSelector('#ffDurDica');
  await p2.waitForFunction(() => document.querySelector('#ffDurDica').textContent.includes('3 h'));
  igual(await p2.inputValue('#ffDur'), '3', 'Instalação no cli006: 3 h');
  await p2.check('input[name=tipo][value="AT"]');
  await p2.waitForFunction(() => document.querySelector('#ffDur').value === '1.5');
  assert((await p2.textContent('#ffDurDica')).includes('40 intervenções'), 'mediana do tipo');
  semErros(p2); await c2.close();
});

// =====================================================================
// ORÇAMENTOS E PROPOSTA PÚBLICA
// =====================================================================
teste('orçamentos: do pedido da folha ao envio (artigo, mão de obra, linha livre; margem só aqui), em 375 e 414', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'master');
    await page.goto(BASE + '/orcamentos.html');
    await page.waitForFunction(() => document.querySelector('#nPedidos').textContent === '1');
    await page.waitForSelector('#lista a[data-id="o1"]');
    await semOverflow(page, 'orçamentos lista ' + vp.width);
    await page.click('#sep [data-s="pedidos"]');
    await page.click('[data-pedido="fo027"]');
    await page.waitForSelector('#oAssunto');
    assert((await page.inputValue('#oNotas')).includes('Trocar placa'), 'nota do técnico');
    await page.click('#oMaisMO');
    await page.fill('#mHoras', '3');
    await page.click('#mOk');
    await page.click('#oMaisLivre');
    await page.fill('[data-l="1"] [data-k=descricao]', 'Placa eletrónica da unidade exterior');
    await page.fill('[data-l="1"] [data-k=preco]', '180');
    await page.fill('[data-l="1"] [data-k=custo]', '100');
    await page.waitForFunction(() => document.querySelector('#oTotal').textContent.includes('346,86'));
    await semOverflow(page, 'orçamento editor ' + vp.width);
    await captura(page, 'orcamento-editor-' + vp.width);
    await page.click('#oGuardar');
    await page.waitForSelector('#detNumero');
    const num = (await page.textContent('#detNumero')).trim();
    assert(/^ARP-PAC-\d{4}-\d{4}$/.test(num), 'numeração como na ferramenta Arpuro Orçamentos: ' + num);
    assert(/^ORC-\d{4}-000[45]$/.test((await page.textContent('#detRef')).trim()), 'n.º interno ao lado');
    assert((await page.textContent('#detMargem')).includes('margem'), 'margem para o Master');
    const id = new URLSearchParams(new URL(page.url()).search).get('id');
    igual((await fake(page, () => window.__fake.doc('folhas/fo027'))).orcamentoNumero, num, 'folha ligada ao orçamento');
    await page.click('#btnEnviar');
    await page.fill('#eEmail', 'cliente@exemplo.pt');
    await page.click('#eOk');
    await page.waitForFunction(() => document.querySelector('#detEstado') && document.querySelector('#detEstado').textContent === 'Enviado');
    const db = await fake(page, () => window.__fake.db());
    const o = db['orcamentos/' + id];
    igual(o.codigo.length, 32, 'código do link');
    const p = db['propostas/' + o.codigo];
    igual(p.estado, 'Enviado', 'proposta pública');
    assert(!JSON.stringify(p).includes('custo') && !('notasInternas' in p), 'proposta sem custos nem notas internas');
    igual(p.formato, 'arp', 'formato novo'); igual(p.tipologia, 'PAC', 'pedido da folha → PAC'); assert(/^ARP-PAC-\d{4}-\d{4}$/.test(p.referencia), 'referência ' + p.referencia);
    assert(p.assunto.startsWith('FO'), 'projeto com a FO: ' + p.assunto);
    assert(Object.values(db).some((x) => x && x.tipo === 'orcamento' && x.orcamentoId === id && x.html.includes('.html?c=' + o.codigo)), 'email com o link');
    await semOverflow(page, 'orçamento detalhe ' + vp.width);
    await captura(page, 'orcamento-detalhe-' + vp.width);
    semErros(page); await ctx.close();
  }
});

teste('proposta pública: o cliente (sem conta) vê, aceita com NE; o Master vê a resposta e cria a folha', async () => {
  const COD = 'Ab3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c';
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await page.goto(BASE + '/proposta.html?c=' + COD);
    await page.waitForSelector('#btnAceitar');
    { const tx = await page.textContent('#prop'); assert(tx.includes('212,78'), 'total com IVA: ' + tx.slice(0, 600)); }
    await semOverflow(page, 'proposta ' + vp.width);
    await captura(page, 'proposta-publica-' + vp.width);
    if (vp === MOVEIS[0]) { semErros(page); await ctx.close(); continue; }
    await page.click('#btnAceitar');
    await page.fill('#rNome', 'Maria Sousa');
    await page.fill('#rNE', 'NE 2026/77');
    await page.click('#rEnviar');
    await page.waitForSelector('#rErro:has-text("Confirme")');
    await page.check('#rOk');
    await page.click('#rEnviar');
    await page.waitForSelector('.prop-estado.ok');
    const p = await fake(page, (c) => window.__fake.doc('propostas/' + c), COD);
    igual(p.estado, 'Aceite', 'aceite'); igual(p.respostaNE, 'NE 2026/77', 'NE'); igual(p.notificar, 'sim', 'a PontePHC avisa');
    assert(p.vistoEm, 'visto');
    // o Master (no mesmo navegador, para ver a mesma base simulada): a resposta passa para o orçamento; cria a folha
    await entrar(page, 'master');
    await page.goto(BASE + '/orcamentos.html?id=o1');
    await page.waitForSelector('#detResposta');
    assert((await page.textContent('#detResposta')).includes('NE 2026/77'), 'resposta do cliente');
    await page.click('#btnCriarFolha');
    await page.click('#cOk');
    await page.waitForSelector('#detFolha');
    const o = await fake(page, () => window.__fake.doc('orcamentos/o1'));
    const f = await fake(page, (k) => window.__fake.doc('folhas/' + k), o.folhaId);
    igual(f.estado, 'Por agendar', 'folha por agendar'); igual(f.orcamentoId, 'o1', 'ligada ao orçamento'); igual(f.duracaoPrevista, 4, 'duração = horas de MO');
    semErros(page); await ctx.close();
  }
  // proposta expirada: sem botões
  const { ctx: c3, page: p3 } = await contexto();
  await p3.goto(BASE + '/proposta.html?c=Zz3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c');
  await p3.waitForSelector('.prop-estado');
  assert(!(await p3.$('#btnAceitar')), 'expirada não se aceita');
  semErros(p3); await c3.close();
});

teste('orçamentos formato novo: tipologia INS, autoliquidação, equipamentos + instalação, texto final da configuração', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'master');
  await page.goto(BASE + '/orcamentos.html');
  await page.waitForSelector('#lista a[data-id="o1"]');
  await page.click('#btnCfg');
  await page.fill('#cfFinal', 'Atentamente,\nAssinatura de teste');
  await page.click('#cfOk');
  await page.waitForFunction(() => !document.querySelector('#cfFinal'));
  await page.click('#btnNovo');
  await page.waitForSelector('#oCliQ');
  igual(await page.inputValue('#oVal'), '8', 'INS: validade 8 dias');
  assert((await page.inputValue('#oGar')).includes('3 anos'), 'garantia INS');
  await page.check('input[name=tip][value=MAN]');
  igual(await page.inputValue('#oVal'), '30', 'MAN: 30 dias');
  assert((await page.inputValue('#oTxtInst')).startsWith('Contrato de Manutenção'), 'texto MAN');
  await page.check('input[name=tip][value=INS]');
  await page.fill('#oCliQ', 'meli');
  await page.click('#oCliBtn');
  await page.click('[data-c="0"]');
  await page.fill('#oAssunto', 'Projeto de teste');
  await page.click('#oMaisLivre');
  await page.fill('[data-l="0"] [data-k=descricao]', 'Unidade de teste');
  await page.fill('[data-l="0"] [data-k=qtd]', '2');
  await page.fill('[data-l="0"] [data-k=preco]', '1000');
  await page.fill('[data-l="0"] [data-k=desconto]', '10');
  await page.click('#oMaisInst');
  await page.fill('[data-l="1"] [data-k=descricao]', 'Instalação de teste');
  await page.fill('[data-l="1"] [data-k=preco]', '250');
  await page.selectOption('#oIva', 'autoliq');
  await page.waitForFunction(() => document.querySelector('#oTotal').textContent.includes('2050,00'));
  await semOverflow(page, 'editor formato novo');
  await page.click('#oGuardar');
  await page.waitForSelector('#detRef');
  const id = new URLSearchParams(new URL(page.url()).search).get('id');
  const o = await fake(page, (k) => window.__fake.doc('orcamentos/' + k), id);
  igual(o.formato, 'arp', 'formato'); igual(o.ivaTaxa, 0, 'autoliquidação: IVA 0'); igual(o.total, 2050, 'total');
  assert(o.textoFinal.includes('Assinatura de teste'), 'texto final da configuração');
  igual(o.linhas.map((l) => l.grupo).join(), 'eq,inst', 'grupos');
  const tx = await page.textContent('#vDetalhe');
  for (const t of ['TOTAL (c/Autoliquidação de IVA)', 'Subtotal equipamentos c/desconto', 'Valor da proposta (instalação) s/IVA', 'Autoliquidação (art.º 2.º', 'Assinatura de teste', '8 Dias.', '4. Garantia']) assert(tx.includes(t), 'falta: ' + t);
  await semOverflow(page, 'detalhe formato novo');
  await captura(page, 'orcamento-arp-detalhe');
  // PDF: descarregar e anexado ao email
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnPdf')]);
  assert(/^Proposta ARP-INS-\d{4}-\d{4}\.pdf$/.test(dl.suggestedFilename()), 'nome do PDF: ' + dl.suggestedFilename());
  const fs = require('fs'); const pdfCaminho = await dl.path(); const pdfBuf = fs.readFileSync(pdfCaminho);
  assert(pdfBuf.slice(0, 5).toString() === '%PDF-' && pdfBuf.length > 3000 && pdfBuf.length < 400000, 'PDF válido: ' + pdfBuf.length + ' bytes');
  fs.copyFileSync(pdfCaminho, __dirname + '/capturas/proposta-arp.pdf');
  await page.click('#btnEnviar');
  await page.fill('#eEmail', 'compras@exemplo.pt');
  await page.click('#eOk');
  await page.waitForFunction(() => document.querySelector('#detEstado') && document.querySelector('#detEstado').textContent === 'Enviado');
  const emOrc = Object.values(await fake(page, () => window.__fake.db())).find((x) => x && x.tipo === 'orcamento' && x.para === 'compras@exemplo.pt');
  assert(emOrc && emOrc.anexos && emOrc.anexos[0].b64.startsWith('JVBERi0') && emOrc.anexos[0].nome.endsWith('.pdf'), 'email com o PDF anexado');
  assert(emOrc.html.includes('img/logo-arpuro.png'), 'logo no email');
  semErros(page); await ctx.close();
});

teste('orçamentos: importar a tabela de equipamentos (JSON e CSV) e acrescentar do catálogo com o desconto do escalão', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await page.goto(BASE + '/orcamentos.html');
  await page.waitForSelector('#lista a[data-id="o1"]');
  await page.click('#btnCfg');
  await page.waitForSelector('#cfFich');
  // dados inventados
  const json = JSON.stringify({ escaloes: [[1000, 5], [2000, 8], [null, 12]], produtos: [{ t: 'AC', s: 'Mural X', r: 'EX.MUR25', d: 'Conjunto mural 2,5 kW (exemplo)', p: 900 },
    { t: 'AC', s: 'Mural X', r: 'EX.MUR50', d: 'Conjunto mural 5,0 kW (exemplo)', p: 2500 }, { t: 'VRV', s: 'Exterior', r: 'EX.VRV8', d: 'Unidade VRV 8 HP (exemplo)', p: 9000 }] });
  await page.setInputFiles('#cfFich', { name: 'tabela.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await page.waitForFunction(() => document.querySelector('#cfCat').textContent.includes('3 produtos importados'));
  igual(await page.inputValue('#cfEsc'), '1000:5; 2000:8; resto:12', 'escalões do ficheiro');
  const cat = await fake(page, () => window.__fake.doc('config/catalogo'));
  igual(cat.n, 3, 'n.º de produtos'); igual(JSON.parse(cat.produtosJson)[1].p, 2500, 'preço');
  // CSV exportado da folha (separador ; e vírgula decimal)
  const csv = 'Tab;Subcategoria;Referência;Descrição;Preço\nAC;Mural X;EX.MUR25;"Conjunto mural; 2,5 kW";900,00\nAC;Mural X;EX.MUR35;Conjunto mural 3,5 kW;1.150,50\nAC;Mural X;EX.MUR50;Conjunto mural 5,0 kW;2500\nVRV;Exterior;EX.VRV8;Unidade VRV 8 HP;9000\n';
  await page.setInputFiles('#cfFich', { name: 'tabela.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.waitForFunction(() => document.querySelector('#cfCat').textContent.includes('4 produtos importados'));
  const cat2 = JSON.parse((await fake(page, () => window.__fake.doc('config/catalogo'))).produtosJson);
  igual(cat2[1].p, 1150.5, 'milhares e vírgula'); igual(cat2[0].d, 'Conjunto mural; 2,5 kW', 'aspas');
  await page.fill('#cfEsc', '1000:5; 2000:8; resto:12');
  await page.click('#cfOk');
  await page.waitForFunction(() => !document.querySelector('#cfFinal'));
  await page.click('#btnNovo');
  await page.waitForSelector('#oMaisCat');
  await page.click('#oMaisCat');
  await page.waitForSelector('#kQ');
  await semOverflow(page, 'catálogo 375');
  await page.fill('#kQ', 'mural 3,5');
  await page.waitForFunction(() => document.querySelectorAll('#kRes [data-k]').length === 1);
  await page.click('#kRes [data-k="0"]');
  await page.click('#kTabs [data-tab="VRV"]');
  await page.fill('#kQ', '');
  await page.waitForFunction(() => document.querySelectorAll('#kRes [data-k]').length === 1);
  await page.click('#kRes [data-k="0"]');
  igual(await page.inputValue('[data-l="0"] [data-k=desconto]'), '8', '1150,50 → 8%');
  igual(await page.inputValue('[data-l="1"] [data-k=desconto]'), '12', '9000 → 12%');
  igual(await page.inputValue('[data-l="0"] [data-k=preco]'), '1150.5', 'PVP');
  await captura(page, 'orcamento-catalogo-375');
  semErros(page); await ctx.close();
});

teste('proposta pública no formato novo (autoliquidação; opção com qtd 0), em 375 e 414; a antiga continua igual', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await page.goto(BASE + '/proposta.html?c=Nv3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c');
    await page.waitForSelector('#btnAceitar');
    const tx = await page.textContent('#prop');
    // 2×500 −10% = 900; opção 0; instalação 300 → 1200, IVA 0
    for (const t of ['ARP-INS-1212-0930', '1. Equipamentos', '2. Instalação', '900,00', '1200,00', 'TOTAL (c/Autoliquidação de IVA)', 'IVA (Autoliquidação)', 'A combinar.', '8 Dias.', 'Equipa de exemplo', 'OPÇÃO'])
      assert(tx.replace(/\s/g, ' ').includes(t.replace(/\s/g, ' ')) || tx.includes(t), 'falta: ' + t);
    assert(!tx.includes('23%'), 'autoliquidação sem 23%');
    await semOverflow(page, 'proposta nova ' + vp.width);
    await captura(page, 'proposta-arp-' + vp.width);
    if (vp === MOVEIS[1]) {
      await page.click('#btnAceitar');
      assert((await page.textContent('.modal')).includes('IVA em autoliquidação'), 'nota de IVA na aceitação');
    }
    semErros(page); await ctx.close();
  }
});

teste('orçamentos: cliente sem ficha (potencial); a ficha só se cria ao avançar para a folha de obra', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await page.goto(BASE + '/orcamentos.html');
  await page.waitForSelector('#btnNovo');
  await page.click('#btnNovo');
  await page.waitForSelector('#oSemFichaBtn');
  await page.fill('#oCliQ', 'Maria Exemplo');
  await page.click('#oSemFichaBtn');
  igual(await page.inputValue('#pNome'), 'Maria Exemplo', 'nome da pesquisa');
  await page.fill('#pNif', '123');
  await page.click('#pOk');
  await page.waitForSelector('#pErro:has-text("9 dígitos")');
  await page.fill('#pNif', '');
  await page.fill('#pEmail', 'maria@exemplo.pt');
  await page.fill('#pLoc', 'Aveiro');
  await semOverflow(page, 'cliente sem ficha 375');
  await page.click('#pOk');
  await page.waitForSelector('#oSemFicha');
  await page.fill('#oAssunto', 'Climatização de moradia (potencial)');
  await page.click('#oMaisLivre');
  await page.fill('[data-l="0"] [data-k=descricao]', 'Equipamento de exemplo');
  await page.fill('[data-l="0"] [data-k=preco]', '1000');
  await page.click('#oGuardar');
  await page.waitForSelector('#detSemFicha');
  const id = new URLSearchParams(new URL(page.url()).search).get('id');
  let o = await fake(page, (k) => window.__fake.doc('orcamentos/' + k), id);
  igual(o.clienteId + '|' + o.clienteNome + '|' + o.clienteEmail + '|' + o.clienteProvisorio, '|Maria Exemplo|maria@exemplo.pt|true', 'sem ficha');
  // negócio avança: aceite → criar folha pede a ficha
  await fake(page, (k) => { const d = window.__fake.db()['orcamentos/' + k]; window.__fake.set('orcamentos/' + k, { ...d, estado: 'Aceite' }); }, id);
  await page.reload();
  await page.waitForSelector('#btnCriarFolha');
  await page.click('#btnCriarFolha');
  await page.waitForSelector('#fCriar');
  await page.fill('#fNif', '500000000');
  await page.click('#fCriar');
  await page.waitForSelector('#cOk');
  await page.click('#cOk');
  await page.waitForSelector('#detFolha');
  o = await fake(page, (k) => window.__fake.doc('orcamentos/' + k), id);
  const cli = await fake(page, (k) => window.__fake.doc('clientes/' + k), o.clienteId);
  igual(cli.nome + '|' + cli.nif + '|' + cli.origem + '|' + cli.email, 'Maria Exemplo|500000000|manual|maria@exemplo.pt', 'ficha criada com os dados do orçamento');
  const f = await fake(page, (k) => window.__fake.doc('folhas/' + k), o.folhaId);
  igual(f.clienteId, o.clienteId, 'folha com a ficha nova');
  semErros(page); await ctx.close();
});

teste('orçamentos: importar da ferramenta antiga (índice CSV + propostas .html do Drive), sem duplicar', async () => {
  const { ctx, page } = await contexto({ viewport: { width: 1280, height: 900 } });
  await entrar(page, 'master');
  await page.goto(BASE + '/orcamentos.html');
  await page.waitForSelector('#btnCfg');
  await page.click('#btnCfg');
  await page.waitForSelector('#impCsv');
  const ano = new Date().getFullYear();
  // dados inventados
  const csv = `Timestamp,Referência,Cliente,Projeto,NIF,Tipologia,Total s/IVA,Total c/IVA,Estado,Pagamento,Validade,Link Drive,Notas
02/02/${ano} 10:00:00,ARP-INS-1111-2222,Cliente Exemplo Lda,"Climatização de escritório, 2 salas",506000001,Instalação,"1 000,00 €","1 230,00 €",Aprovado,A combinar.,8 Dias.,https://drive.google.com/file/d/exemplo1,
03/02/${ano} 11:00:00,ARP-PAC-3333-4444,Outro Cliente SA,FO 1700 - peças,999999990,Pedido de Autorização de Compra,500,500,Enviado,As habituais.,15 Dias.,https://drive.google.com/file/d/exemplo2,nota interna
`;
  const dados = { ref: 'ARP-INS-1111-2222', dataOrcamento: `${ano}-02-02`, tipologia: 'INS', cliente: 'Cliente Exemplo Lda', morada: 'Rua Exemplo 1', nif: '506000001', telefone: '', email: 'compras@exemplo.pt',
    descricao: 'Climatização de escritório, 2 salas', condInstText: 'Instalação de exemplo.', condGarantia: 'Garantia de exemplo.', condExclusoes: 'Exclusões de exemplo.', condIva: 'normal',
    condPagamento: 'A combinar.', condValidade: '8 Dias.', condFinal: 'Atentamente',
    cart: [{ ref: 'EX.1', tab: 'AC', desc: 'Conjunto de exemplo', sub: 'Mural', price: 800, qty: 1, discOverride: null }], customEquips: [], instRows: [{ label: 'Instalação de exemplo', price: 200 }] };
  const html1 = `<html><body>proposta</body></html>\n<!--ORCAMENTO_DATA:${JSON.stringify(dados)}\n:ORCAMENTO_DATA-->`;
  await page.setInputFiles('#impCsv', { name: 'indice.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const fsI = require('fs'), osI = require('os'), pathI = require('path');
  const pasta = fsI.mkdtempSync(pathI.join(osI.tmpdir(), 'arpuro-orc-')); fsI.mkdirSync(pathI.join(pasta, 'Cliente Exemplo Lda'));
  fsI.writeFileSync(pathI.join(pasta, 'Cliente Exemplo Lda', 'ARP-INS-1111-2222.html'), html1); fsI.writeFileSync(pathI.join(pasta, 'antiga.html'), '<html>sem dados</html>');
  await page.setInputFiles('#impPasta', pasta);
  await page.click('#impOk');
  await page.waitForSelector('#impMsg:has-text("2 orçamentos importados (1 com as linhas completas)")');
  const o1 = await fake(page, () => window.__fake.doc('orcamentos/imp-ARP-INS-1111-2222'));
  igual(o1.estado, 'Aceite', 'Aprovado → Aceite'); igual(o1.linhas.length, 2, 'linhas do Drive'); igual(o1.clienteId, 'phc-1234', 'cliente pelo NIF');
  igual(o1.linhas[0].desconto, 0, 'sem escalões configurados: desconto 0');
  const o2 = await fake(page, () => window.__fake.doc('orcamentos/imp-ARP-PAC-3333-4444'));
  igual(o2.linhas.length + ' ' + o2.totalBase + ' ' + o2.estado + ' ' + o2.tipologia, '0 500 Enviado PAC', 'só o resumo');
  await page.click('#impOk');
  await page.waitForSelector('#impMsg:has-text("0 orçamentos importados (0 com as linhas completas), 2 já existiam")');
  await page.click('.modal [data-fechar]');
  await page.goto(BASE + '/orcamentos.html?s=arquivo');
  await page.waitForSelector('#arqTotal');
  await page.waitForSelector('[data-o="imp-ARP-PAC-3333-4444"]');
  assert((await page.textContent('[data-o="imp-ARP-PAC-3333-4444"]')).includes('500,00'), 'total do resumo no arquivo');
  await page.goto(BASE + '/orcamentos.html?id=imp-ARP-PAC-3333-4444');
  await page.waitForSelector('#detImportado');
  assert(!(await page.$('#btnEditar')) && (await page.textContent('#detImportado')).includes('Drive'), 'resumo: sem editar, com link do Drive');
  await page.goto(BASE + '/orcamentos.html?id=imp-ARP-INS-1111-2222');
  await page.waitForSelector('#btnPdf');
  semErros(page); await ctx.close();
});

teste('orçamentos › arquivo: totais, filtros, estado na lista, duplicar como nova versão (_V2)', async () => {
  const { ctx, page } = await contexto({ viewport: { width: 1280, height: 900 } });
  await entrar(page, 'master');
  await fake(page, () => {
    const d = window.__fake.db(), o = d['orcamentos/o1'];
    window.__fake.set('orcamentos/o9', { ...o, estado: 'Rascunho', codigo: '', formato: 'arp', tipologia: 'INS', referencia: 'ARP-INS-0710-2925', assunto: 'Climatização de 1 quarto (exemplo)', textoFinal: 'Atentamente' });
    window.__fake.set('orcamentos/o10', { ...o, estado: 'Rascunho', codigo: '', formato: 'arp', tipologia: 'INS', referencia: 'ARP-INS-0710-2925_V1', assunto: 'Climatização de 1 quarto (exemplo)' });
  });
  await page.goto(BASE + '/orcamentos.html?s=arquivo');
  await page.waitForSelector('#arqTotal');
  assert(Number((await page.textContent('#arqTotal')).replace('+', '')) >= 3, 'total: ' + await page.textContent('#arqTotal'));
  await page.fill('#fProj', '0710-2925');
  await page.waitForFunction(() => document.querySelectorAll('.arq-tab tbody tr').length === 2);
  await captura(page, 'orcamentos-arquivo-desktop');
  // estado na lista: Enviado → Aceite
  await page.fill('#fProj', '');
  await page.selectOption('[data-est="o1"]', 'Aceite');
  await page.fill('#rNome', 'Cliente ao telefone');
  await page.click('#rOk');
  await page.waitForFunction(() => { const x = document.querySelector('[data-est="o1"]'); return x && x.disabled; });
  igual((await fake(page, () => window.__fake.doc('orcamentos/o1'))).estado, 'Aceite', 'aceite pela lista');
  // duplicar para o mesmo cliente: próxima versão
  await page.click('[data-dup="o9"]');
  await page.click('#dMesmo');
  await page.waitForSelector('#oRef');
  igual(await page.textContent('#oRef'), 'ARP-INS-0710-2925_V2', 'próxima versão');
  await page.click('#oGuardar');
  await page.waitForSelector('#detNumero');
  igual((await page.textContent('#detNumero')).trim(), 'ARP-INS-0710-2925_V2', 'gravado com _V2');
  // outro cliente: pede o cliente
  await page.goto(BASE + '/orcamentos.html?s=arquivo');
  await page.waitForSelector('[data-dup="o9"]');
  await page.click('[data-dup="o9"]');
  await page.click('#dOutro');
  await page.waitForSelector('#oCliQ');
  await page.click('.modal [data-fechar]');
  await page.setViewportSize(MOVEIS[0]);
  await page.goto(BASE + '/orcamentos.html?s=arquivo');
  await page.waitForSelector('#arqTotal');
  await semOverflow(page, 'arquivo 375');
  await captura(page, 'orcamentos-arquivo-375');
  semErros(page); await ctx.close();
});

teste('orçamentos: só o Master (backoffice e técnico não leem; a proposta não se lista)', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/orcamentos.html');
  await page.waitForSelector('text=Não tem acesso a esta página.');
  const r = await page.evaluate(async () => {
    const out = {};
    try { await window.__fake.lerComoUtilizador('orcamentos/o1'); out.o = 'lido'; } catch (e) { out.o = e.code; }
    try { await window.__fake.lerComoUtilizador('config/orcamentos'); out.c = 'lido'; } catch (e) { out.c = e.code; }
    try { await window.__fake.lerComoUtilizador('config/catalogo'); out.k = 'lido'; } catch (e) { out.k = e.code; }
    try { await window.__fake.atualizarComoUtilizador('propostas/Ab3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c', { linhas: [] }); out.p = 'ok'; } catch (e) { out.p = e.code; }
    return out;
  });
  igual(r.o, 'permission-denied', 'backoffice não lê orçamentos');
  igual(r.c, 'permission-denied', 'backoffice não lê a configuração das propostas');
  igual(r.k, 'permission-denied', 'backoffice não lê a tabela de preços');
  igual(r.p, 'permission-denied', 'não altera a proposta');
  semErros(page); await ctx.close();
});

// =====================================================================
// FATURAÇÃO
// =====================================================================
teste('faturação: rever → pedir NE → registar NE → faturar (Master), em 375 e 414', async () => {
  for (const vp of MOVEIS) {
    const { ctx, page } = await contexto({ viewport: vp });
    await entrar(page, 'master');
    await page.goto(BASE + '/faturacao.html');
    await page.waitForFunction(() => document.querySelector('#nRever').textContent !== '…');
    igual(await page.textContent('#nPedir'), '1', 'pedir NE: fr1 (cliente exige NE)');
    igual(await page.textContent('#nAguarda'), '2', 'aguarda NE: fa1, fa2');
    igual(await page.textContent('#nFaturar'), '1', 'a faturar: fr2');
    const nRever = Number(await page.textContent('#nRever'));
    assert(nRever > 0, 'há concluídas por rever');
    await semOverflow(page, 'faturação rever ' + vp.width);
    await captura(page, 'faturacao-rever-' + vp.width);
    // rever a 1.ª
    const id = await page.getAttribute('[data-acao="revista"]', 'data-id');
    await page.click(`[data-acao="revista"][data-id="${id}"]`);
    await page.waitForFunction((n) => document.querySelector('#nRever').textContent === String(n - 1), nRever);
    const f = await fake(page, (k) => window.__fake.doc(k), 'folhas/' + id);
    igual(f.estado, 'Revista', 'revista'); igual(f.historico[f.historico.length - 1].uid, 'u-master', 'histórico');
    // pedir NE
    await page.click('#sep [data-s="pedir"]');
    await page.waitForSelector('[data-acao="pedir"]');
    await page.click('[data-acao="pedir"]');
    await page.waitForFunction(() => document.querySelector('#nAguarda').textContent === '3');
    igual((await fake(page, () => window.__fake.doc('folhas/fr1'))).estado, 'Aguarda NE', 'fr1 aguarda NE');
    // registar NE para fr1 e fa1 (fa2 fica à espera)
    await page.click('#sep [data-s="aguarda"]');
    await page.click('[data-acao="ne"]');
    await page.fill('#neNum', 'NE-777');
    await page.uncheck('[data-ne="fa2"]');
    await captura(page, 'faturacao-ne-' + vp.width);
    await page.click('#neOk');
    await page.waitForFunction(() => document.querySelector('#nAguarda').textContent === '1');
    igual((await fake(page, () => window.__fake.doc('folhas/fa1'))).ne.numero, 'NE-777', 'NE registada');
    assert(!(await fake(page, () => window.__fake.doc('folhas/fa2'))).ne, 'fa2 sem NE');
    // a faturar: fr2, fr1, fa1 (+ a revista agora, se o cliente não exigir NE)
    await page.click('#sep [data-s="faturar"]');
    await page.waitForSelector('[data-acao="faturada"][data-id="fr2"]');
    await semOverflow(page, 'faturação a faturar ' + vp.width);
    await captura(page, 'faturacao-faturar-' + vp.width);
    await page.click('[data-acao="faturada"][data-id="fr2"]');
    await page.fill('#fNum', 'FT 2026/55');
    await page.click('#fOk');
    await page.waitForFunction(() => !document.querySelector('[data-acao="faturada"][data-id="fr2"]'));
    const fr2 = await fake(page, () => window.__fake.doc('folhas/fr2'));
    igual(fr2.estado, 'Faturada', 'faturada'); igual(fr2.numeroFatura, 'FT 2026/55', 'n.º fatura');
    semErros(page); await ctx.close();
  }
});

teste('pedido de NE por email: escolher folhas, valores do PHC, link; o cliente envia n.º e PDF; a NE passa para as folhas', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[1] });
  await entrar(page, 'master');
  // fr3: outra FO revista do mesmo cliente, ainda sem valores do PHC → fica de fora; fr4: com visto tirado → não vai
  await fake(page, () => { const d = window.__fake.db(); window.__fake.set('folhas/fr3', { ...d['folhas/fr1'], numero: 'FO-2026-0905' }); window.__fake.set('folhas/fr4', { ...d['folhas/fr1'], numero: 'FO-2026-0906' }); });
  await page.goto(BASE + '/faturacao.html?s=pedir');
  await page.waitForSelector('[data-acao="pediremail"]');
  igual(await page.textContent('#nPedir'), '3', 'fr1, fr3, fr4');
  await page.uncheck('[data-sel="fr4"]');
  await semOverflow(page, 'pedir NE 414');
  await page.click('[data-acao="pediremail"]');
  await page.waitForSelector('#pnOk');
  assert((await page.textContent('#pnErros')).includes('905'), 'fr3 fica de fora (sem valores do PHC)');
  const prev = await page.textContent('#pnPrev');
  for (const t of ['81,25', '70,00', '11,25', 'Filtro de exemplo', 'Total s/IVA']) assert(prev.includes(t), 'pré-visualização: ' + t);
  await page.fill('#pnEmail', 'compras@exemplo.pt');
  await captura(page, 'faturacao-pedido-ne-414');
  // travão: o pedido fica «A validar» até a PontePHC confirmar os valores com o PHC (aqui simulada)
  const codPed = async () => Object.keys(await fake(page, () => window.__fake.db())).filter((k) => /^pedidosNE\/[^/]+$/.test(k)).map((k) => k.split('/')[1]);
  await page.click('#pnOk');
  await page.waitForSelector('#pnEspera');
  let [c1] = await codPed();
  igual((await fake(page, (k) => window.__fake.doc('pedidosNE/' + k), c1)).estado, 'A validar', 'à espera da ponte');
  assert(!Object.values(await fake(page, () => window.__fake.db())).some((x) => x && x.tipo === 'pedidoNE'), 'o email não sai da app');
  // 1.º: a ponte recusa (valores mudaram no PHC)
  await fake(page, (k) => { const d = window.__fake.db()['pedidosNE/' + k]; window.__fake.set('pedidosNE/' + k, { ...d, estado: 'Recusado', validacao: 'FO 901: no PHC o total é 90,00 € (na pré-visualização era 81,25 €)' }); }, c1);
  await page.waitForSelector('#pnRecusado:has-text("90,00")');
  igual((await fake(page, () => window.__fake.doc('folhas/fr1'))).estado, 'Revista', 'recusado: a folha fica');
  igual((await codPed()).length, 0, 'pedido recusado apagado');
  await page.click('.modal [data-fechar]');
  // 2.º: a ponte confirma e envia
  await page.waitForSelector('[data-acao="pediremail"]');
  await page.uncheck('[data-sel="fr4"]');
  await page.click('[data-acao="pediremail"]');
  await page.waitForSelector('#pnOk');
  await page.fill('#pnEmail', 'compras@exemplo.pt;  contabilidade@exemplo.pt');
  await page.click('#pnOk');
  await page.waitForSelector('#pnEspera');
  const [cod] = await codPed();
  igual((await fake(page, (k) => window.__fake.doc('pedidosNE/' + k), cod)).para, 'compras@exemplo.pt;  contabilidade@exemplo.pt', 'dois emails');
  const ped = await fake(page, (k) => window.__fake.doc('pedidosNE/' + k), cod);
  igual(ped.folhaIds.join(), 'fr1', 'só a escolhida com valores'); igual(ped.total, 81.25, 'total do PHC');
  assert(ped.email.html.includes('encomenda.html?c=' + cod) && ped.email.html.includes('81,25'), 'email (para a ponte) com link e valores');
  await fake(page, (k) => { const d = window.__fake.db()['pedidosNE/' + k]; window.__fake.set('pedidosNE/' + k, { ...d, estado: 'Enviado' }); }, cod);
  await page.waitForFunction(() => document.querySelector('#nAguarda').textContent === '3');
  const fr1 = await fake(page, () => window.__fake.doc('folhas/fr1'));
  igual(fr1.estado, 'Aguarda NE', 'fr1 aguarda NE');
  assert(!JSON.stringify(fr1).includes(cod), 'o código do link não fica na folha');
  igual((await fake(page, () => window.__fake.doc('folhas/fr4'))).estado, 'Revista', 'fr4 (sem visto) fica');
  await page.click('#sep [data-s="aguarda"]');
  await page.waitForSelector('text=pedida por email');
  // o cliente (sem sessão) abre o link
  await page.evaluate(() => localStorage.removeItem('__fake_auth_cur'));
  for (const vp of MOVEIS) {
    await page.setViewportSize(vp);
    await page.goto(BASE + '/encomenda.html?c=' + cod);
    await page.waitForSelector('#nEnviar');
    assert((await page.textContent('#ne')).includes('81,25'), 'valores na página');
    await semOverflow(page, 'encomenda ' + vp.width);
    await captura(page, 'encomenda-' + vp.width);
  }
  await page.fill('#nNome', 'Ana Compras');
  await page.click('#nEnviar');
  await page.waitForSelector('#nErro:has-text("n.º da nota de encomenda")');
  await page.fill('#nNum', 'NE 2026/321');
  await page.setInputFiles('#nFich', { name: 'NE 321.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 exemplo') });
  await page.click('#nEnviar');
  await page.waitForSelector('#neFeito');
  const p2 = await fake(page, (k) => window.__fake.doc('pedidosNE/' + k), cod);
  igual(p2.estado, 'Respondido', 'respondido'); igual(p2.neNumero, 'NE 2026/321', 'n.º'); igual(p2.notificar, 'sim', 'a ponte avisa');
  assert(p2.anexo && p2.anexo.caminho.startsWith('ne/' + cod + '/'), 'anexo no Storage');
  assert(await page.evaluate((c) => window.__fakeStorage.existe(c), p2.anexo.caminho), 'ficheiro gravado');
  // segunda resposta: recusada
  const r = await page.evaluate(async (k) => { try { await window.__fake.atualizarComoUtilizador('pedidosNE/' + k, { estado: 'Respondido', neNumero: 'X', respostaNome: 'Outro', respostaNota: '', anexo: null, notificar: 'sim' }); return 'ok'; } catch (e) { return e.code; } }, cod);
  igual(r, 'permission-denied', 'só responde uma vez');
  // o Master abre a Faturação: a NE passa para a folha, que vai para «A faturar»
  await entrar(page, 'master');
  await page.goto(BASE + '/faturacao.html?s=faturar');
  await page.waitForSelector('[data-acao="verne"][data-id="fr1"]');
  const f1 = await fake(page, () => window.__fake.doc('folhas/fr1'));
  igual(f1.ne.numero, 'NE 2026/321', 'NE na folha'); assert(f1.ne.viaLink && f1.ne.temAnexo, 'via link com anexo'); igual(f1.ne.aviso, '', 'valores iguais');
  igual((await fake(page, (k) => window.__fake.doc('pedidosNE/' + k), cod)).estado, 'Aplicado', 'pedido aplicado');
  semErros(page); await ctx.close();
});

teste('pedido de NE: backoffice e técnico não leem os emails com preços nem alteram pedidos', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await fake(page, () => {
    window.__fake.set('pedidosNE/Pq3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c', { estado: 'Enviado', folhaIds: ['fr1'], total: 81.25 });
    window.__fake.set('emails/eNE', { tipo: 'pedidoNE', estado: 'Enviado', para: 'x@exemplo.pt', html: '81,25' });
  });
  for (const quem of ['backoffice', 'tecnico1']) {
    await page.evaluate(() => localStorage.removeItem('__fake_auth_cur'));
    await entrar(page, quem);
    const r = await page.evaluate(async () => {
      const out = {};
      try { await window.__fake.lerComoUtilizador('emails/eNE'); out.e = 'lido'; } catch (e) { out.e = e.code; }
      try { await window.__fake.atualizarComoUtilizador('pedidosNE/Pq3dEf6hJk9mNp2qRs5tUv8wXy4zAb7c', { total: 1 }); out.u = 'ok'; } catch (e) { out.u = e.code; }
      return out;
    });
    igual(r.e, 'permission-denied', quem + ': email do pedido de NE');
    igual(r.u, 'permission-denied', quem + ': não altera o pedido');
  }
  semErros(page); await ctx.close();
});

teste('faturação: anteriores à plataforma escondidas, pesquisa por n.º e cliente, voltar a por pedir', async () => {
  const { ctx, page } = await contexto({ viewport: MOVEIS[0] });
  await entrar(page, 'master');
  await fake(page, () => {
    const d = window.__fake.db();
    // FO antiga do PHC (2025) em Aguarda NE: não aparece sem o filtro
    window.__fake.set('folhas/phc-2025-1400', { ...d['folhas/fa1'], numero: 'FO-2025-1400', origem: 'phc', criadoEm: { __ts: Date.UTC(2025, 5, 1) }, ne: null, historico: [{ estado: 'Aguarda NE', uid: 'phc', nome: 'PHC' }] });
  });
  await page.goto(BASE + '/faturacao.html?s=aguarda');
  await page.waitForSelector('[data-acao="porpedir"]');
  assert(!(await page.$('[data-f="phc-2025-1400"]')), 'antiga escondida');
  await page.check('#fatAntigas');
  await page.waitForSelector('[data-f="phc-2025-1400"]');
  await page.uncheck('#fatAntigas');
  await page.fill('#fatQ', '1400');
  await page.click('#fatQBtn');
  await page.waitForSelector('#fatLimpar');
  assert((await page.textContent('#conteudo')).includes('FO 1400') && (await page.textContent('#conteudo')).includes('Aguarda NE'), 'encontra pelo n.º, mesmo antiga, com o separador');
  await semOverflow(page, 'pesquisa faturação');
  // antiga mas mexida na plataforma (último registo do Master): já conta
  await fake(page, () => { const d = window.__fake.db(); const f = d['folhas/phc-2025-1400']; window.__fake.set('folhas/phc-2025-1400', { ...f, historico: [{ estado: 'Aguarda NE', uid: 'master', em: f.criadoEm }] }); });
  await page.click('#fatLimpar');
  await page.reload();
  await page.waitForSelector('[data-f="phc-2025-1400"]');
  await page.waitForSelector('[data-acao="porpedir"][data-id="fa1"]');
  await page.click('[data-acao="porpedir"][data-id="fa1"]');
  await page.click('.modal .btn-primario');
  await page.waitForFunction(() => !document.querySelector('[data-acao="porpedir"][data-id="fa1"]'));
  igual((await fake(page, () => window.__fake.doc('folhas/fa1'))).estado, 'Revista', 'fa1 volta a Revista');
  // pesquisa pelo cliente: junta todas as folhas dele na faturação (mesmo as que a pesquisa por texto não traz) e «Registar NE» com todas
  const palavra = await fake(page, () => {
    const d = window.__fake.db(); const f = d['folhas/fa1'];
    window.__fake.set('folhas/fa1', { ...f, estado: 'Aguarda NE', pesquisa: [...(f.pesquisa || []), 'clienteunico'] });
    window.__fake.set('folhas/fa-velha', { ...f, numero: 'FO-2024-0900', estado: 'Aguarda NE', pesquisa: [], ne: null, criadoEm: { __ts: Date.UTC(2024, 1, 1) } });
    return 'clienteunico';
  });
  await page.reload();
  await page.fill('#fatQ', palavra);
  await page.click('#fatQBtn');
  await page.waitForSelector('[data-f="fa-velha"]');
  await page.click('#conteudo [data-acao="ne"]');
  await page.waitForSelector('#neFolhas');
  const fs = await page.$$eval('#neFolhas [data-ne]', (l) => l.map((x) => x.dataset.ne).sort().join(','));
  assert(fs.includes('fa-velha') && fs.includes('fa1'), 'as duas na NE: ' + fs);
  await page.uncheck('#neTodas');
  igual(await page.$$eval('#neFolhas [data-ne]:checked', (l) => l.length) + ' ' + await page.textContent('#neConta'), '0 0', 'desmarca todas');
  await page.check('#neFolhas [data-ne="fa1"]');
  igual(await page.$eval('#neTodas', (x) => x.indeterminate), true, 'parcial');
  await page.check('#neTodas');
  igual(await page.$$eval('#neFolhas [data-ne]:not(:checked)', (l) => l.length), 0, 'marca todas');
  await page.fill('#neNum', 'NE 900');
  await page.click('#neOk');
  await page.waitForFunction(() => (window.__fake.doc('folhas/fa-velha').ne || {}).numero === 'NE 900' && (window.__fake.doc('folhas/fa1').ne || {}).numero === 'NE 900');
  semErros(page); await ctx.close();
});

teste('faturação: só o Master; «exige NE» na ficha do cliente só o Master altera', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'backoffice');
  await page.goto(BASE + '/faturacao.html');
  await page.waitForSelector('text=Não tem acesso a esta página.');
  await page.goto(BASE + '/clientes.html?id=cli002');
  await page.waitForSelector('#cliNE');
  assert(!(await page.$('input#cliNE')), 'backoffice só vê a indicação');
  const r = await page.evaluate(async () => { try { await window.__fake.atualizarComoUtilizador('clientes/cli003', { exigeNE: true, exigeNEPor: 'u-bo' }); return 'ok'; } catch (e) { return e.code; } });
  igual(r, 'permission-denied', 'backoffice não altera exigeNE');
  semErros(page); await ctx.close();
  const { ctx: c2, page: p2 } = await contexto();
  await entrar(p2, 'master');
  await p2.goto(BASE + '/clientes.html?id=phc-1234');
  await p2.waitForSelector('input#cliNE');
  await p2.check('#cliNE');
  await p2.waitForFunction(() => window.__fake.doc('clientes/phc-1234').exigeNE === true);
  semErros(p2); await c2.close();
});

// =====================================================================
// UTILIZADORES
// =====================================================================
teste('utilizadores: master cria técnico (convite por email) sem perder a sessão', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.goto(BASE + '/utilizadores.html');
  await page.waitForSelector('#lista .lista-item');
  igual(await contar(page, '#lista .lista-item'), 5, 'utilizadores com perfil');
  await page.click('#btnNovo');
  await page.fill('#uNome', 'Carlos Novo');
  await page.fill('#uEmail', 'Carlos.Novo@redemovel.pt');
  await page.selectOption('#uPerfil', 'tecnico');
  await captura(page, 'utilizador-novo-375');
  await page.click('#uGuardar');
  await page.waitForSelector('.toast-ok');
  igual(await contar(page, '#lista .lista-item'), 6, 'novo na lista');
  const r = await fake(page, () => {
    const db = window.__fake.db();
    const e = Object.entries(db).find(([k, v]) => k.startsWith('utilizadores/') && v.email === 'carlos.novo@redemovel.pt');
    return { perfil: e && e[1].perfil, ativo: e && e[1].ativo, emails: window.__fake.emails(), cur: localStorage.getItem('__fake_auth_cur') };
  });
  igual(r.perfil, 'tecnico', 'perfil gravado');
  igual(r.ativo, true, 'ativo');
  igual(r.emails[0].email, 'carlos.novo@redemovel.pt', 'email de convite enviado');
  igual(r.emails[0].lingua, 'pt', 'email em português');
  igual(r.cur, 'u-master', 'sessão do master mantida');
  // o próprio master não pode mudar o seu perfil
  await page.click('#lista .lista-item:has-text("Ricardo Bastos")');
  assert(await page.locator('#uPerfil').isDisabled(), 'perfil próprio bloqueado');
  await page.click('[data-fechar]');
  // associar UID existente (utilizador já criado no Authentication)
  await page.click('#btnNovo');
  await page.fill('#uNome', 'Novo Backoffice');
  await page.fill('#uEmail', 'novo@redemovel.pt');
  await page.selectOption('#uPerfil', 'backoffice');
  await page.click('summary');
  await page.fill('#uUid', 'u-novo');
  await page.click('#uGuardar');
  await page.waitForSelector('.toast-ok >> text=Perfil associado.');
  igual((await fake(page, () => window.__fake.doc('utilizadores/u-novo'))).perfil, 'backoffice', 'UID associado');
  await semOverflow(page, 'utilizadores');
  semErros(page); await ctx.close();
});

teste('utilizadores: desativar técnico bloqueia o acesso dele', async () => {
  const { ctx, page } = await contexto({ viewport: DESKTOP });
  await entrar(page, 'master');
  await page.goto(BASE + '/utilizadores.html');
  await page.click('#lista .lista-item:has-text("Pedro Costa")');
  await page.uncheck('#uAtivo');
  await page.click('#uGuardar');
  await page.waitForSelector('.toast-ok');
  await page.click('#btnSair');
  await page.waitForURL(/index\.html/);
  await page.fill('#email', seed.USERS.tecnico2.email);
  await page.fill('#pass', seed.PASS);
  await page.click('#btnEntrar');
  await page.waitForSelector('text=Conta desativada');
  semErros(page); await ctx.close();
});

// =====================================================================
// DEV / PRODUÇÃO
// =====================================================================
teste('dev: páginas -dev ligam entre si e mostram a etiqueta DEV', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master', { dev: true });
  await page.waitForSelector('.tag-dev');
  const links = await page.$$eval('#nav a', (a) => a.map((x) => x.getAttribute('href')));
  assert(links.every((l) => l.includes('-dev.html')), 'links do menu para -dev: ' + links.join(','));
  await page.click('#nav a[data-menu=folhas]');
  await page.waitForURL(/folhas-dev\.html/);
  await page.waitForSelector('#lista .lista-item');
  await captura(page, 'dev-folhas-375');
  semErros(page); await ctx.close();
});

teste('produção: páginas sem etiqueta DEV e links sem -dev', async () => {
  const { ctx, page } = await contexto();
  await entrar(page, 'master');
  await page.waitForSelector('#nav a');
  igual(await contar(page, '.tag-dev'), 0, 'sem DEV');
  const links = await page.$$eval('#nav a', (a) => a.map((x) => x.getAttribute('href')));
  assert(links.every((l) => !l.includes('-dev')), 'links de produção');
  semErros(page); await ctx.close();
});

// =====================================================================
// SDK REAL: confirma que as funções importadas existem no Firebase 12.19.0
// =====================================================================
teste('sdk real: o Firebase verdadeiro carrega e exporta tudo o que o código importa', async () => {
  if (!fs.existsSync(path.join(ROOT, 'node_modules', 'firebase', 'firebase-app.js'))) { console.log('   (ignorado: corra «npm install» para ativar este teste)'); return; }
  const { ctx, page } = await contexto({ sdkReal: true });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#fLogin, #uid, .msg-erro', { timeout: 15000 });
  const erros = page._erros.filter((e) => /does not provide an export|SyntaxError|is not a function|is not defined/.test(e));
  assert(!erros.length, 'erros com o SDK real:\n  ' + erros.join('\n  '));
  await ctx.close();
});

// =====================================================================
(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + servidor.address().port;
  browser = await chromium.launch();
  const lista = testes.filter((t) => !SO || t.nome.includes(SO));
  for (const t of lista) {
    const t0 = Date.now();
    try { await t.fn(); resultados.push({ nome: t.nome, ok: true }); console.log(`✔ ${t.nome} (${Date.now() - t0}ms)`); }
    catch (e) { resultados.push({ nome: t.nome, ok: false, e }); if (global.__ultimaPagina) console.log("   erros:", global.__ultimaPagina._erros); console.log(`✘ ${t.nome}\n   ${String(e.message || e).split('\n').join('\n   ')}`); }
  }
  await browser.close();
  servidor.close();
  const falhas = resultados.filter((r) => !r.ok).length;
  console.log(`\n${resultados.length - falhas}/${resultados.length} testes OK${CAPTURAS ? ' · capturas em test/capturas/' : ''}`);
  process.exit(falhas ? 1 : 0);
})();
