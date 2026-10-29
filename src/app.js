import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, withTransaction } from './db.js';
import { criarVerificadorGoogle, emitirSessao, lerSessao, encerrarSessao } from './auth.js';

const TAXA_CANCELAMENTO = { service: 0.2, product: 0.1 };
const PRAZO_ENTREGA_DIAS = 3;

// ---------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const rota = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ehData = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const ehHora = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
function inteiroPositivo(v, campo) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${campo} inválido.`);
  return n;
}
const arred = v => Math.round(v * 100) / 100;

async function dataNaoPassou(data) {
  const { rows } = await query('SELECT $1::date >= agora_local()::date AS ok', [data]);
  return rows[0].ok;
}

// Rotas que exigem login
function exigirLogin(req, _res, next) {
  if (!req.usuarioId) return next(new HttpError(401, 'Faça login para continuar.'));
  next();
}
const corta = (s, n) => (s == null ? null : String(s).slice(0, n));

// ---------------------------------------------------------------------
// App
// ---------------------------------------------------------------------
// opcoes (usadas nos testes): { googleClientId, sessionSecret, verificarTokenGoogle }
export function criarApp(opcoes = {}) {
  const googleClientId = opcoes.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '';
  const sessionSecret = opcoes.sessionSecret ?? process.env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET ausente ou curto (mínimo de 32 caracteres).');
  }
  const verificarTokenGoogle = opcoes.verificarTokenGoogle
    ?? (googleClientId ? criarVerificadorGoogle(googleClientId) : null);
  const cookieSeguro = req => req.secure || process.env.NODE_ENV === 'production';

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '10kb' }));

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // CORS só é necessário se o front for hospedado em outro domínio.
  const origens = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (origens.length) {
    app.use('/api', (req, res, next) => {
      const origem = req.get('Origin');
      if (origem && origens.includes(origem)) {
        res.set('Access-Control-Allow-Origin', origem);
        res.set('Vary', 'Origin');
        res.set('Access-Control-Allow-Credentials', 'true');
        res.set('Access-Control-Allow-Headers', 'Content-Type, X-PetCare');
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  const api = express.Router();

  // Proteção contra CSRF: toda escrita precisa de um cabeçalho que um
  // formulário de outro site não consegue enviar. Somado ao cookie SameSite=Lax.
  api.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-PetCare') !== '1') {
      return next(new HttpError(403, 'Requisição recusada.'));
    }
    next();
  });

  // Sessão: cookie assinado emitido no login com Google
  api.use((req, _res, next) => {
    req.usuarioId = lerSessao(req, sessionSecret);
    next();
  });

  // --- Autenticação ----------------------------------------------------
  api.get('/auth/config', (_req, res) => res.json({ googleClientId: googleClientId || null }));

  api.post('/auth/google', rota(async (req, res) => {
    if (!verificarTokenGoogle) throw new HttpError(503, 'Login com Google não está configurado no servidor.');
    const credential = req.body?.credential;
    if (typeof credential !== 'string' || !credential) throw new HttpError(400, 'Credencial ausente.');

    let g;
    try { g = await verificarTokenGoogle(credential); }
    catch { throw new HttpError(401, 'Não foi possível validar o login com o Google. Tente de novo.'); }
    if (!g?.sub || !g.email || g.email_verified !== true) {
      throw new HttpError(401, 'A conta Google precisa ter um e-mail verificado.');
    }

    const nome = corta(g.name || g.email.split('@')[0], 100);
    const email = corta(g.email, 100);
    const foto = corta(g.picture, 500);
    const COLS = 'id, nome, email, foto_url AS "fotoUrl"';

    // 1) conta já vinculada ao Google
    let r = await query(`UPDATE usuarios SET email = $2, foto_url = $3, ultimo_login = agora_local()
                          WHERE google_sub = $1 RETURNING ${COLS}`, [g.sub, email, foto]);
    // 2) conta existente com o mesmo e-mail (verificado pelo Google): vincula
    if (!r.rows.length) {
      r = await query(`UPDATE usuarios SET google_sub = $1, foto_url = $3, ultimo_login = agora_local()
                        WHERE google_sub IS NULL AND LOWER(email) = LOWER($2) RETURNING ${COLS}`, [g.sub, email, foto]);
    }
    // 3) primeiro acesso: cria a conta
    if (!r.rows.length) {
      r = await query(`INSERT INTO usuarios (nome, email, google_sub, foto_url, ultimo_login)
                       VALUES ($1, $2, $3, $4, agora_local()) RETURNING ${COLS}`, [nome, email, g.sub, foto]);
    }
    emitirSessao(res, r.rows[0].id, sessionSecret, cookieSeguro(req));
    res.json(r.rows[0]);
  }));

  api.post('/auth/logout', (req, res) => {
    encerrarSessao(res, cookieSeguro(req));
    res.json({ ok: true });
  });

  // --- Saúde -----------------------------------------------------------
  api.get('/health', rota(async (_req, res) => {
    try {
      await query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'erro', erro: 'Banco de dados indisponível.' });
    }
  }));

  // --- Usuário ---------------------------------------------------------
  api.get('/me', exigirLogin, rota(async (req, res) => {
    const { rows } = await query('SELECT id, nome, email, foto_url AS "fotoUrl" FROM usuarios WHERE id = $1', [req.usuarioId]);
    if (!rows.length) throw new HttpError(401, 'Sessão inválida. Faça login de novo.');
    res.json(rows[0]);
  }));

  // --- Catálogo (opções dos filtros) -----------------------------------
  api.get('/catalogo', rota(async (_req, res) => {
    const [servicos, categorias] = await Promise.all([
      query(`SELECT tipo_servico FROM prestador_servicos WHERE ativo
              GROUP BY tipo_servico ORDER BY MIN(id)`),
      query('SELECT categoria FROM produtos GROUP BY categoria ORDER BY MIN(id)'),
    ]);
    res.json({
      tiposServico: servicos.rows.map(r => r.tipo_servico),
      categorias: categorias.rows.map(r => r.categoria),
    });
  }));

  // --- Prestadores -----------------------------------------------------
  const SQL_LIVRES = `
    SELECT COUNT(*)::int FROM horarios_disponiveis h
     WHERE h.prestador_id = pr.id
       AND h.dia_semana = EXTRACT(DOW FROM $3::date)
       AND $3::date + h.horario > agora_local()
       AND NOT EXISTS (SELECT 1 FROM agendamentos a
                        WHERE a.prestador_id = pr.id
                          AND a.data_horario = $3::date + h.horario
                          AND a.status <> 'Cancelado')`;

  api.get('/prestadores', rota(async (req, res) => {
    const { servico, data } = req.query;
    if (typeof servico !== 'string' || !servico) throw new HttpError(400, 'Informe o serviço.');
    if (data !== undefined && data !== '') {
      if (!ehData(data)) throw new HttpError(400, 'Data inválida.');
      if (!(await dataNaoPassou(data))) throw new HttpError(400, 'Escolha uma data a partir de hoje.');
    }
    const dataOuNulo = data || null;
    const { rows } = await query(`
      SELECT pr.id, pr.nome, pr.icone, pr.bairro,
             pr.nota_avaliacao AS nota, pr.qtd_avaliacoes AS "qtdAvaliacoes",
             ps.preco,
             distancia_km(u.latitude, u.longitude, pr.latitude, pr.longitude) AS "distanciaKm",
             CASE WHEN $3::date IS NULL THEN NULL ELSE (${SQL_LIVRES}) END AS "horariosLivres"
        FROM prestadores pr
        JOIN prestador_servicos ps
          ON ps.prestador_id = pr.id AND ps.ativo AND ps.tipo_servico = $2
        LEFT JOIN usuarios u ON u.id = $1::int
       ORDER BY "distanciaKm" NULLS LAST, pr.nome`,
      [req.usuarioId, servico, dataOuNulo]);
    res.json(dataOuNulo ? rows.filter(r => r.horariosLivres > 0) : rows);
  }));

  api.get('/prestadores/:id', rota(async (req, res) => {
    const id = inteiroPositivo(req.params.id, 'Prestador');
    const { rows } = await query(`
      SELECT pr.id, pr.nome, pr.icone, pr.bairro, pr.endereco, pr.telefone,
             pr.nota_avaliacao AS nota, pr.qtd_avaliacoes AS "qtdAvaliacoes",
             distancia_km(u.latitude, u.longitude, pr.latitude, pr.longitude) AS "distanciaKm"
        FROM prestadores pr
        LEFT JOIN usuarios u ON u.id = $2::int
       WHERE pr.id = $1`, [id, req.usuarioId]);
    if (!rows.length) throw new HttpError(404, 'Prestador não encontrado.');
    const servicos = await query(`
      SELECT tipo_servico AS tipo, preco FROM prestador_servicos
       WHERE prestador_id = $1 AND ativo ORDER BY id`, [id]);
    res.json({ ...rows[0], servicos: servicos.rows });
  }));

  api.get('/prestadores/:id/horarios', rota(async (req, res) => {
    const id = inteiroPositivo(req.params.id, 'Prestador');
    const { data } = req.query;
    if (!ehData(data)) throw new HttpError(400, 'Data inválida.');
    const { rows } = await query(`
      SELECT to_char(h.horario, 'HH24:MI') AS hora,
             ($2::date + h.horario > agora_local()
              AND NOT EXISTS (SELECT 1 FROM agendamentos a
                               WHERE a.prestador_id = h.prestador_id
                                 AND a.data_horario = $2::date + h.horario
                                 AND a.status <> 'Cancelado')) AS disponivel
        FROM horarios_disponiveis h
       WHERE h.prestador_id = $1 AND h.dia_semana = EXTRACT(DOW FROM $2::date)
       ORDER BY h.horario`, [id, data]);
    res.json(rows);
  }));

  // --- Agendamentos ----------------------------------------------------
  api.post('/agendamentos', exigirLogin, rota(async (req, res) => {
    const { servico, data, hora } = req.body || {};
    const prestadorId = inteiroPositivo(req.body?.prestadorId, 'Prestador');
    const petId = req.body?.petId == null ? null : inteiroPositivo(req.body.petId, 'Pet');
    if (typeof servico !== 'string' || !servico) throw new HttpError(400, 'Informe o serviço.');
    if (!ehData(data)) throw new HttpError(400, 'Data inválida.');
    if (!ehHora(hora)) throw new HttpError(400, 'Horário inválido.');

    const ps = await query(`
      SELECT id, preco FROM prestador_servicos
       WHERE prestador_id = $1 AND tipo_servico = $2 AND ativo`, [prestadorId, servico]);
    if (!ps.rows.length) throw new HttpError(404, 'Este prestador não oferece esse serviço.');

    const grade = await query(`
      SELECT ($2::date + $3::time > agora_local()) AS futuro
        FROM horarios_disponiveis
       WHERE prestador_id = $1 AND dia_semana = EXTRACT(DOW FROM $2::date) AND horario = $3::time`,
      [prestadorId, data, hora]);
    if (!grade.rows.length) throw new HttpError(400, 'O prestador não atende nesse horário.');
    if (!grade.rows[0].futuro) throw new HttpError(400, 'Esse horário já passou.');

    const { rows } = await query(`
      INSERT INTO agendamentos (usuario_id, pet_id, prestador_id, prestador_servico_id,
                                servico_nome, data_horario, preco)
      VALUES ($1, $2, $3, $4, $5, $6::date + $7::time, $8)
      RETURNING id`,
      [req.usuarioId, petId, prestadorId, ps.rows[0].id, servico, data, hora, ps.rows[0].preco]);
    res.status(201).json(await atividadePorId('service', rows[0].id, req.usuarioId));
  }));

  api.get('/agendamentos/proximos', exigirLogin, rota(async (req, res) => {
    const limite = Math.min(Number(req.query.limite) || 2, 20);
    const { rows } = await query(`
      SELECT * FROM vw_atividade_usuario
       WHERE usuario_id = $1 AND tipo = 'service' AND status = 'Agendado'
         AND data_referencia >= agora_local()
       ORDER BY data_referencia
       LIMIT $2`, [req.usuarioId, limite]);
    res.json(rows.map(formatarAtividade));
  }));

  api.post('/agendamentos/:id/cancelar', exigirLogin, rota(async (req, res) => {
    const id = inteiroPositivo(req.params.id, 'Agendamento');
    const { rows } = await query(`
      UPDATE agendamentos
         SET status = 'Cancelado', cancelado_em = agora_local(),
             taxa_cancelamento = ROUND(preco * $3, 2)
       WHERE id = $1 AND usuario_id = $2
         AND status = 'Agendado' AND data_horario > agora_local()
      RETURNING id`, [id, req.usuarioId, TAXA_CANCELAMENTO.service]);
    if (!rows.length) await erroCancelamento('agendamentos', id, req.usuarioId);
    res.json(await atividadePorId('service', id, req.usuarioId));
  }));

  // --- Produtos e pedidos ----------------------------------------------
  api.get('/produtos', rota(async (req, res) => {
    const categoria = typeof req.query.categoria === 'string' && req.query.categoria ? req.query.categoria : null;
    const { rows } = await query(`
      SELECT id, nome, categoria, icone, preco, estoque FROM produtos
       WHERE $1::text IS NULL OR categoria = $1
       ORDER BY id`, [categoria]);
    res.json(rows);
  }));

  api.post('/pedidos', exigirLogin, rota(async (req, res) => {
    const itens = req.body?.itens;
    if (!Array.isArray(itens) || itens.length < 1 || itens.length > 20) {
      throw new HttpError(400, 'Envie de 1 a 20 itens.');
    }
    const normalizados = itens.map(i => ({
      produtoId: inteiroPositivo(i?.produtoId, 'Produto'),
      quantidade: inteiroPositivo(i?.quantidade, 'Quantidade'),
    }));
    if (new Set(normalizados.map(i => i.produtoId)).size !== normalizados.length) {
      throw new HttpError(400, 'Produto repetido no pedido.');
    }

    const pedidoId = await withTransaction(async client => {
      const ped = await client.query(`
        INSERT INTO pedidos (usuario_id, entrega_prevista)
        VALUES ($1, agora_local()::date + $2::int) RETURNING id`, [req.usuarioId, PRAZO_ENTREGA_DIAS]);
      for (const item of normalizados) {
        const prod = await client.query('SELECT preco FROM produtos WHERE id = $1', [item.produtoId]);
        if (!prod.rows.length) throw new HttpError(404, `Produto ${item.produtoId} não encontrado.`);
        // O gatilho baixar_estoque() recusa a inserção se faltar estoque.
        await client.query(`
          INSERT INTO pedido_itens (pedido_id, produto_id, quantidade, preco_unitario)
          VALUES ($1, $2, $3, $4)`, [ped.rows[0].id, item.produtoId, item.quantidade, prod.rows[0].preco]);
      }
      return ped.rows[0].id;
    });
    res.status(201).json(await atividadePorId('product', pedidoId, req.usuarioId));
  }));

  api.post('/pedidos/:id/cancelar', exigirLogin, rota(async (req, res) => {
    const id = inteiroPositivo(req.params.id, 'Pedido');
    const { rows } = await query(`
      UPDATE pedidos p
         SET status = 'Cancelado', cancelado_em = agora_local(),
             taxa_cancelamento = ROUND((SELECT SUM(quantidade * preco_unitario)
                                          FROM pedido_itens WHERE pedido_id = p.id) * $3, 2)
       WHERE id = $1 AND usuario_id = $2 AND status = 'Em processamento'
      RETURNING id`, [id, req.usuarioId, TAXA_CANCELAMENTO.product]);
    if (!rows.length) await erroCancelamento('pedidos', id, req.usuarioId);
    res.json(await atividadePorId('product', id, req.usuarioId));
  }));

  // --- Atividade -------------------------------------------------------
  api.get('/atividade', exigirLogin, rota(async (req, res) => {
    const tipo = req.query.tipo || 'all';
    if (!['all', 'service', 'product'].includes(tipo)) throw new HttpError(400, 'Tipo inválido.');
    const { rows } = await query(`
      SELECT * FROM vw_atividade_usuario
       WHERE usuario_id = $1 AND ($2 = 'all' OR tipo = $2)
       ORDER BY criado_em DESC, id DESC
       LIMIT 100`, [req.usuarioId, tipo]);
    res.json(rows.map(formatarAtividade));
  }));

  api.use((_req, _res, next) => next(new HttpError(404, 'Rota não encontrada.')));
  app.use('/api', api);

  // Front estático (mesmo endereço da API → sem CORS)
  const publico = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  app.use(express.static(publico, { maxAge: '5m' }));

  // Erros
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ erro: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
    if (err.code === '23505') return res.status(409).json({ erro: 'Esse horário acabou de ser reservado. Escolha outro.' });
    if (err.code === 'P0001') return res.status(409).json({ erro: 'Estoque insuficiente para essa quantidade.' });
    if (err.code === '23503') return res.status(400).json({ erro: 'Referência inválida (pet, prestador ou produto).' });
    console.error(err);
    res.status(500).json({ erro: 'Erro interno. Tente de novo em instantes.' });
  });

  return app;
}

// ---------------------------------------------------------------------
// Apoio da atividade
// ---------------------------------------------------------------------
function formatarAtividade(r) {
  const podeCancelar = (r.tipo === 'service' && r.status === 'Agendado')
                    || (r.tipo === 'product' && r.status === 'Em processamento');
  return {
    tipo: r.tipo,
    id: r.id,
    titulo: r.titulo,
    dataReferencia: r.data_referencia,
    entregaPrevista: r.entrega_prevista,
    valor: r.valor,
    status: r.status,
    taxaCancelamento: r.taxa_cancelamento,
    podeCancelar,
    taxaCancelamentoPrevista: podeCancelar ? arred(r.valor * TAXA_CANCELAMENTO[r.tipo]) : null,
  };
}

async function atividadePorId(tipo, id, usuarioId) {
  const { rows } = await query(
    'SELECT * FROM vw_atividade_usuario WHERE tipo = $1 AND id = $2 AND usuario_id = $3',
    [tipo, id, usuarioId]);
  if (!rows.length) throw new HttpError(404, 'Item não encontrado.');
  return formatarAtividade(rows[0]);
}

async function erroCancelamento(tabela, id, usuarioId) {
  const { rows } = await query(`SELECT 1 FROM ${tabela} WHERE id = $1 AND usuario_id = $2`, [id, usuarioId]);
  if (!rows.length) throw new HttpError(404, 'Item não encontrado.');
  throw new HttpError(409, 'Este item não pode mais ser cancelado.');
}
