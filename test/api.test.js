// Testes de integração. Precisam de um banco recém-migrado com dados de demo:
//   DATABASE_URL=... node scripts/migrate.js --demo && DATABASE_URL=... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { criarApp } from '../src/app.js';
import { pool } from '../src/db.js';

// Verificador falso: os testes não falam com o Google.
const CONTAS = {
  'token-catia': { sub: 'g-catia', email: 'Catia@Exemplo.com', email_verified: true, name: 'Cátia Souza', picture: 'https://exemplo.com/c.png' },
  'token-novo': { sub: 'g-novo', email: 'novo@gmail.com', email_verified: true, name: 'Pessoa Nova' },
  'token-sem-verificar': { sub: 'g-x', email: 'x@gmail.com', email_verified: false, name: 'X' },
};
const verificarTokenGoogle = async t => { if (!CONTAS[t]) throw new Error('token inválido'); return CONTAS[t]; };

let server, base, cookie = '';
before(async () => {
  server = criarApp({ googleClientId: 'teste.apps.googleusercontent.com', sessionSecret: 'x'.repeat(40), verificarTokenGoogle }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  cookie = await login('token-catia');
});
after(async () => { server.close(); await pool.end(); });

async function login(token) {
  const r = await fetch(base + '/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PetCare': '1' }, body: JSON.stringify({ credential: token }) });
  assert.equal(r.status, 200, `login ${token}`);
  return r.headers.get('set-cookie').split(';')[0];
}
const get = async (p, c = cookie) => { const r = await fetch(base + p, { headers: c ? { Cookie: c } : {} }); return { status: r.status, body: await r.json() }; };
const post = async (p, body, c = cookie) => {
  const headers = { 'Content-Type': 'application/json', 'X-PetCare': '1' };
  if (c) headers.Cookie = c;
  const r = await fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  return { status: r.status, body: await r.json() };
};
// Um dia útil (seg–sáb) pelo menos 2 dias à frente
function diaUtil(offset = 2) {
  const d = new Date(Date.now() + offset * 864e5);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function proximoDomingo() {
  const d = new Date(Date.now() + 2 * 864e5);
  while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

test('health e usuário logado', async () => {
  assert.equal((await get('/health')).body.status, 'ok');
  const me = (await get('/me')).body;
  assert.equal(me.id, 1);            // vinculou a conta existente pelo e-mail
  assert.equal(me.nome, 'Cátia');    // e manteve o nome cadastrado
  assert.equal(me.fotoUrl, 'https://exemplo.com/c.png');
});

test('sem login: catálogo é público, dados pessoais não', async () => {
  assert.equal((await get('/catalogo', '')).status, 200);
  assert.equal((await get('/prestadores?servico=Banho', '')).status, 200);
  assert.equal((await get('/prestadores?servico=Banho', '')).body[0].distanciaKm, null);
  assert.equal((await get('/me', '')).status, 401);
  assert.equal((await get('/atividade', '')).status, 401);
  assert.equal((await get('/agendamentos/proximos', '')).status, 401);
  assert.equal((await post('/pedidos', { itens: [{ produtoId: 1, quantidade: 1 }] }, '')).status, 401);
  assert.equal((await get('/me', '__session=forjado.abc.def')).status, 401);
});

test('escrita sem o cabeçalho X-PetCare é recusada (CSRF)', async () => {
  const r = await fetch(base + '/pedidos', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ itens: [{ produtoId: 1, quantidade: 1 }] }) });
  assert.equal(r.status, 403);
});

test('login: token inválido, e-mail não verificado, conta nova e isolamento', async () => {
  assert.equal((await post('/auth/google', { credential: 'falso' }, '')).status, 401);
  assert.equal((await post('/auth/google', { credential: 'token-sem-verificar' }, '')).status, 401);
  assert.equal((await post('/auth/google', {}, '')).status, 400);

  const outro = await login('token-novo');
  const me = (await get('/me', outro)).body;
  assert.equal(me.nome, 'Pessoa Nova');
  assert.notEqual(me.id, 1);
  assert.deepEqual((await get('/atividade', outro)).body, []);
  // não enxerga nem cancela o pedido da Cátia
  assert.equal((await post('/pedidos/1/cancelar', {}, outro)).status, 404);
  // segundo login da mesma conta não duplica o usuário
  const denovo = await login('token-novo');
  assert.equal((await get('/me', denovo)).body.id, me.id);
});

test('logout apaga o cookie', async () => {
  const r = await fetch(base + '/auth/logout', { method: 'POST', headers: { 'X-PetCare': '1', Cookie: cookie } });
  assert.match(r.headers.get('set-cookie'), /__session=;/);
});

test('catálogo vem do banco', async () => {
  const { body } = await get('/catalogo');
  assert.deepEqual(body.tiposServico, ['Banho', 'Tosa', 'Passeio', 'Hotel', 'Consulta', 'Cirurgia']);
  assert.deepEqual(body.categorias, ['Alimentação', 'Higiene', 'Brinquedos', 'Saúde']);
});

test('prestadores filtram por serviço, com preço e distância', async () => {
  const { body } = await get('/prestadores?servico=Cirurgia');
  assert.equal(body.length, 1);
  assert.equal(body[0].nome, 'Clínica VetVida');
  assert.equal(body[0].preco, 950);
  assert.equal(body[0].distanciaKm, 3.4);
  const banho = await get('/prestadores?servico=Banho');
  assert.equal(banho.body.length, 3);
  assert.equal(banho.body[0].nome, 'Pet Feliz'); // mais perto primeiro
});

test('filtro de data: livres, data passada e domingo', async () => {
  const { body } = await get(`/prestadores?servico=Banho&data=${diaUtil(3)}`);
  assert.ok(body.every(p => p.horariosLivres > 0));
  assert.equal((await get('/prestadores?servico=Banho&data=2020-01-01')).status, 400);
  assert.equal((await get(`/prestadores?servico=Banho&data=${proximoDomingo()}`)).body.length, 0);
  assert.deepEqual((await get(`/prestadores/1/horarios?data=${proximoDomingo()}`)).body, []);
});

test('perfil do prestador', async () => {
  const { body } = await get('/prestadores/3');
  assert.equal(body.qtdAvaliacoes, 127);
  assert.deepEqual(body.servicos.map(s => s.tipo), ['Banho', 'Consulta', 'Cirurgia']);
  assert.equal((await get('/prestadores/999')).status, 404);
});

test('agendar, bloquear duplicado, cancelar e liberar horário', async () => {
  const data = diaUtil(4);
  const ok = await post('/agendamentos', { prestadorId: 2, servico: 'Tosa', data, hora: '14:00' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.valor, 90);
  assert.equal(ok.body.titulo, 'Tosa · Mundo Animal');
  assert.equal(ok.body.dataReferencia, `${data}T14:00:00`);

  const dup = await post('/agendamentos', { prestadorId: 2, servico: 'Banho', data, hora: '14:00' });
  assert.equal(dup.status, 409);

  const horarios = await get(`/prestadores/2/horarios?data=${data}`);
  assert.equal(horarios.body.find(h => h.hora === '14:00').disponivel, false);

  assert.equal((await post('/agendamentos', { prestadorId: 1, servico: 'Cirurgia', data, hora: '09:00' })).status, 404);
  assert.equal((await post('/agendamentos', { prestadorId: 1, servico: 'Banho', data, hora: '13:00' })).status, 400);
  assert.equal((await post('/agendamentos', { prestadorId: 1, servico: 'Banho', data: '2020-01-06', hora: '09:00' })).status, 400);

  const cancel = await post(`/agendamentos/${ok.body.id}/cancelar`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'Cancelado');
  assert.equal(cancel.body.taxaCancelamento, 18);
  assert.equal((await post(`/agendamentos/${ok.body.id}/cancelar`)).status, 409);

  const denovo = await post('/agendamentos', { prestadorId: 2, servico: 'Banho', data, hora: '14:00' });
  assert.equal(denovo.status, 201);
});

test('próximos compromissos só traz serviços futuros, em ordem', async () => {
  const { body } = await get('/agendamentos/proximos?limite=5');
  assert.ok(body.length >= 2);
  assert.ok(body.every(a => a.tipo === 'service' && a.status === 'Agendado'));
  const datas = body.map(a => a.dataReferencia);
  assert.deepEqual(datas, [...datas].sort());
});

test('pedido com estoque, falta de estoque e cancelamento', async () => {
  const saude = await get('/produtos?categoria=Saúde');
  assert.deepEqual(saude.body.map(p => p.nome), ['Suplemento vitamínico']);

  const ok = await post('/pedidos', { itens: [{ produtoId: 3, quantidade: 2 }] });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.titulo, '2× Brinquedo mordedor');
  assert.equal(ok.body.valor, 59.8);
  assert.equal(ok.body.taxaCancelamentoPrevista, 5.98);

  const semEstoque = await post('/pedidos', { itens: [{ produtoId: 3, quantidade: 5 }] });
  assert.equal(semEstoque.status, 409);
  const estoque = async () => (await get('/produtos?categoria=Brinquedos')).body[0].estoque;
  assert.equal(await estoque(), 1); // transação desfeita, nada baixou

  const cancel = await post(`/pedidos/${ok.body.id}/cancelar`);
  assert.equal(cancel.body.taxaCancelamento, 5.98);
  assert.equal(await estoque(), 3);

  assert.equal((await post('/pedidos', { itens: [] })).status, 400);
  assert.equal((await post('/pedidos', { itens: [{ produtoId: 999, quantidade: 1 }] })).status, 404);
});

test('atividade filtra por tipo, mais recentes primeiro', async () => {
  const todos = await get('/atividade');
  const servicos = await get('/atividade?tipo=service');
  const produtos = await get('/atividade?tipo=product');
  assert.equal(todos.body.length, servicos.body.length + produtos.body.length);
  assert.ok(servicos.body.every(i => i.tipo === 'service'));
  assert.equal((await get('/atividade?tipo=x')).status, 400);
});

test('erros padronizados', async () => {
  assert.equal((await get('/nao-existe')).status, 404);
  const r = await fetch(base + '/pedidos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{x' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).erro, 'JSON inválido.');
});
