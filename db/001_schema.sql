-- =====================================================================
-- PetCare — 001: schema (PostgreSQL 14+)
-- Executado por scripts/migrate.js dentro de uma transação.
-- =====================================================================

-- Horário de referência do negócio. O servidor na nuvem roda em UTC;
-- datas de agendamento são gravadas no horário de São Paulo.
CREATE FUNCTION agora_local() RETURNS TIMESTAMP AS $$
    SELECT (now() AT TIME ZONE 'America/Sao_Paulo')
$$ LANGUAGE sql STABLE;

-- 1. USUÁRIOS
CREATE TABLE usuarios (
    id         SERIAL PRIMARY KEY,
    nome       VARCHAR(100) NOT NULL,
    email      VARCHAR(100) UNIQUE NOT NULL,
    telefone   VARCHAR(20),
    latitude   DECIMAL(9,6),
    longitude  DECIMAL(9,6),
    criado_em  TIMESTAMP NOT NULL DEFAULT agora_local()
);

-- 2. PETS
CREATE TABLE pets (
    id               SERIAL PRIMARY KEY,
    usuario_id       INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    nome             VARCHAR(60) NOT NULL,
    especie          VARCHAR(10) NOT NULL CHECK (especie IN ('Cão', 'Gato')),
    porte            VARCHAR(10) CHECK (porte IN ('Pequeno', 'Médio', 'Grande')),
    data_nascimento  DATE,
    observacoes      TEXT,
    criado_em        TIMESTAMP NOT NULL DEFAULT agora_local(),
    UNIQUE (id, usuario_id)
);

-- 3. PRESTADORES
CREATE TABLE prestadores (
    id              SERIAL PRIMARY KEY,
    nome            VARCHAR(100) NOT NULL,
    icone           VARCHAR(10) NOT NULL DEFAULT '🐾',
    bairro          VARCHAR(60),
    endereco        VARCHAR(255) NOT NULL,
    telefone        VARCHAR(20) NOT NULL,
    latitude        DECIMAL(9,6),
    longitude       DECIMAL(9,6),
    nota_avaliacao  DECIMAL(2,1) CHECK (nota_avaliacao BETWEEN 0 AND 5), -- NULL = sem avaliações
    qtd_avaliacoes  INT NOT NULL DEFAULT 0 CHECK (qtd_avaliacoes >= 0)
);

-- 4. SERVIÇOS POR PRESTADOR
CREATE TABLE prestador_servicos (
    id            SERIAL PRIMARY KEY,
    prestador_id  INT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
    tipo_servico  VARCHAR(50) NOT NULL
                  CHECK (tipo_servico IN ('Banho','Tosa','Hotel','Passeio','Consulta','Cirurgia')),
    preco         DECIMAL(10,2) NOT NULL CHECK (preco > 0),
    duracao_min   INT NOT NULL DEFAULT 60 CHECK (duracao_min > 0),
    ativo         BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (prestador_id, tipo_servico),
    UNIQUE (id, prestador_id)
);

-- 5. GRADE SEMANAL DE HORÁRIOS
CREATE TABLE horarios_disponiveis (
    id            SERIAL PRIMARY KEY,
    prestador_id  INT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
    dia_semana    SMALLINT NOT NULL CHECK (dia_semana BETWEEN 0 AND 6), -- 0 = domingo
    horario       TIME NOT NULL,
    UNIQUE (prestador_id, dia_semana, horario)
);

-- 6. PRODUTOS
CREATE TABLE produtos (
    id         SERIAL PRIMARY KEY,
    nome       VARCHAR(100) NOT NULL,
    categoria  VARCHAR(50) NOT NULL
               CHECK (categoria IN ('Alimentação','Higiene','Brinquedos','Saúde')),
    icone      VARCHAR(10) NOT NULL DEFAULT '📦',
    preco      DECIMAL(10,2) NOT NULL CHECK (preco >= 0),
    estoque    INT NOT NULL DEFAULT 0 CHECK (estoque >= 0)
);

-- 7. AGENDAMENTOS
CREATE TABLE agendamentos (
    id                    SERIAL PRIMARY KEY,
    usuario_id            INT NOT NULL REFERENCES usuarios(id),
    pet_id                INT,
    prestador_id          INT NOT NULL,
    prestador_servico_id  INT NOT NULL,
    servico_nome          VARCHAR(50) NOT NULL,          -- foto do momento da reserva
    data_horario          TIMESTAMP NOT NULL,            -- horário de São Paulo
    preco                 DECIMAL(10,2) NOT NULL CHECK (preco >= 0),
    status                VARCHAR(30) NOT NULL DEFAULT 'Agendado'
                          CHECK (status IN ('Agendado','Concluído','Cancelado')),
    taxa_cancelamento     DECIMAL(10,2) CHECK (taxa_cancelamento >= 0),
    cancelado_em          TIMESTAMP,
    criado_em             TIMESTAMP NOT NULL DEFAULT agora_local(),
    FOREIGN KEY (prestador_servico_id, prestador_id)
        REFERENCES prestador_servicos (id, prestador_id),
    FOREIGN KEY (pet_id, usuario_id) REFERENCES pets (id, usuario_id),
    CHECK ((status = 'Cancelado') = (cancelado_em IS NOT NULL))
);

CREATE UNIQUE INDEX uq_agendamento_horario
    ON agendamentos (prestador_id, data_horario)
    WHERE status <> 'Cancelado';

-- 8. PEDIDOS (cabeçalho)
CREATE TABLE pedidos (
    id                 SERIAL PRIMARY KEY,
    usuario_id         INT NOT NULL REFERENCES usuarios(id),
    status             VARCHAR(30) NOT NULL DEFAULT 'Em processamento'
                       CHECK (status IN ('Em processamento','Enviado','Entregue','Cancelado')),
    entrega_prevista   DATE,
    taxa_cancelamento  DECIMAL(10,2) CHECK (taxa_cancelamento >= 0),
    cancelado_em       TIMESTAMP,
    data_pedido        TIMESTAMP NOT NULL DEFAULT agora_local(),
    CHECK ((status = 'Cancelado') = (cancelado_em IS NOT NULL))
);

-- 9. ITENS DO PEDIDO
CREATE TABLE pedido_itens (
    id              SERIAL PRIMARY KEY,
    pedido_id       INT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    produto_id      INT NOT NULL REFERENCES produtos(id),
    quantidade      INT NOT NULL CHECK (quantidade > 0),
    preco_unitario  DECIMAL(10,2) NOT NULL CHECK (preco_unitario >= 0),
    UNIQUE (pedido_id, produto_id)
);

-- 10. PAGAMENTOS
CREATE TABLE pagamentos (
    id              SERIAL PRIMARY KEY,
    agendamento_id  INT REFERENCES agendamentos(id),
    pedido_id       INT REFERENCES pedidos(id),
    valor           DECIMAL(10,2) NOT NULL CHECK (valor >= 0),
    metodo          VARCHAR(20) NOT NULL
                    CHECK (metodo IN ('Pix','Cartão de crédito','Cartão de débito')),
    status          VARCHAR(20) NOT NULL DEFAULT 'Pendente'
                    CHECK (status IN ('Pendente','Aprovado','Recusado','Estornado')),
    criado_em       TIMESTAMP NOT NULL DEFAULT agora_local(),
    CHECK ((agendamento_id IS NULL) <> (pedido_id IS NULL))
);

-- Índices
CREATE INDEX ix_pets_usuario            ON pets (usuario_id);
CREATE INDEX ix_agendamentos_usuario    ON agendamentos (usuario_id, data_horario);
CREATE INDEX ix_pedidos_usuario         ON pedidos (usuario_id, data_pedido);
CREATE INDEX ix_pedido_itens_produto    ON pedido_itens (produto_id);
CREATE INDEX ix_pagamentos_agendamento  ON pagamentos (agendamento_id);
CREATE INDEX ix_pagamentos_pedido       ON pagamentos (pedido_id);

-- Estoque: baixa ao inserir item, devolve ao cancelar o pedido
CREATE FUNCTION baixar_estoque() RETURNS trigger AS $$
BEGIN
    UPDATE produtos
       SET estoque = estoque - NEW.quantidade
     WHERE id = NEW.produto_id
       AND estoque >= NEW.quantidade;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Estoque insuficiente para o produto %', NEW.produto_id
              USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pedido_itens_estoque
    BEFORE INSERT ON pedido_itens
    FOR EACH ROW EXECUTE FUNCTION baixar_estoque();

CREATE FUNCTION devolver_estoque() RETURNS trigger AS $$
BEGIN
    IF NEW.status = 'Cancelado' AND OLD.status <> 'Cancelado' THEN
        UPDATE produtos p
           SET estoque = p.estoque + i.quantidade
          FROM pedido_itens i
         WHERE i.pedido_id = NEW.id
           AND p.id = i.produto_id;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pedidos_devolver_estoque
    AFTER UPDATE OF status ON pedidos
    FOR EACH ROW EXECUTE FUNCTION devolver_estoque();

-- Distância em km (Haversine)
CREATE FUNCTION distancia_km(lat1 DECIMAL, lon1 DECIMAL, lat2 DECIMAL, lon2 DECIMAL)
RETURNS DECIMAL AS $$
    SELECT ROUND((6371 * 2 * ASIN(SQRT(
             POWER(SIN(RADIANS(lat2 - lat1) / 2), 2) +
             COS(RADIANS(lat1)) * COS(RADIANS(lat2)) *
             POWER(SIN(RADIANS(lon2 - lon1) / 2), 2)
           )))::NUMERIC, 1)
$$ LANGUAGE sql IMMUTABLE;

-- Tela "Minha atividade"
CREATE VIEW vw_atividade_usuario AS
SELECT 'service'::TEXT                         AS tipo,
       a.id,
       a.usuario_id,
       a.servico_nome || ' · ' || pr.nome      AS titulo,
       a.data_horario                          AS data_referencia,
       NULL::DATE                              AS entrega_prevista,
       a.preco                                 AS valor,
       CASE WHEN a.status = 'Agendado' AND a.data_horario < agora_local()
            THEN 'Concluído' ELSE a.status END AS status,
       a.taxa_cancelamento,
       a.criado_em
  FROM agendamentos a
  JOIN prestadores pr ON pr.id = a.prestador_id
UNION ALL
SELECT 'product'::TEXT,
       p.id,
       p.usuario_id,
       STRING_AGG(CASE WHEN i.quantidade > 1 THEN i.quantidade || '× ' ELSE '' END || pd.nome,
                  ', ' ORDER BY i.id),
       p.data_pedido,
       p.entrega_prevista,
       SUM(i.quantidade * i.preco_unitario),
       p.status,
       p.taxa_cancelamento,
       p.data_pedido
  FROM pedidos p
  JOIN pedido_itens i ON i.pedido_id = p.id
  JOIN produtos pd    ON pd.id = i.produto_id
 GROUP BY p.id;
