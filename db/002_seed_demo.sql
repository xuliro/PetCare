-- =====================================================================
-- PetCare — 002: dados de demonstração
-- Rode só em ambientes de teste/demonstração. Em produção real,
-- prestadores e produtos entram por um painel ou importação.
-- =====================================================================

INSERT INTO usuarios (nome, email, telefone, latitude, longitude) VALUES
  ('Cátia', 'catia@exemplo.com', '(11) 91234-5678', -23.580000, -46.640000);

INSERT INTO pets (usuario_id, nome, especie, porte) VALUES
  (1, 'Thor', 'Cão', 'Médio');

INSERT INTO prestadores (nome, icone, bairro, endereco, telefone, latitude, longitude, nota_avaliacao, qtd_avaliacoes) VALUES
  ('Pet Feliz',       '🐾', 'Vila Mariana', 'Rua Harmonia, 245 — Vila Mariana, São Paulo/SP',   '(11) 99876-4521', -23.589000, -46.634000, 4.9,  98),
  ('Mundo Animal',    '🐾', 'Saúde',        'Av. Jabaquara, 1580 — Saúde, São Paulo/SP',         '(11) 98765-1032', -23.605000, -46.636000, 4.8,  98),
  ('Clínica VetVida', '🩺', 'Aclimação',    'Rua Pires da Mota, 620 — Aclimação, São Paulo/SP', '(11) 96543-7788', -23.566000, -46.610000, 4.9, 127);

INSERT INTO prestador_servicos (prestador_id, tipo_servico, preco, duracao_min) VALUES
  (1, 'Banho',  65.00, 60), (1, 'Tosa',  85.00, 90), (1, 'Passeio', 70.00, 60),
  (2, 'Banho',  72.00, 60), (2, 'Tosa',  90.00, 90), (2, 'Hotel', 150.00, 60), (2, 'Passeio', 75.00, 60),
  (3, 'Banho', 120.00, 60), (3, 'Consulta', 180.00, 60), (3, 'Cirurgia', 950.00, 180);

-- Segunda a sábado
INSERT INTO horarios_disponiveis (prestador_id, dia_semana, horario)
SELECT pr.id, d, h::TIME
  FROM prestadores pr
 CROSS JOIN generate_series(1, 6) AS d
 CROSS JOIN unnest(ARRAY['09:00','10:00','11:30','14:00','15:30','17:00']) AS h;

INSERT INTO produtos (nome, categoria, icone, preco, estoque) VALUES
  ('Ração Premium para Cães',    'Alimentação', '🦴', 89.90, 25),
  ('Areia higiênica para gatos', 'Higiene',     '🧺', 42.50, 40),
  ('Brinquedo mordedor',         'Brinquedos',  '🎾', 29.90, 3),
  ('Suplemento vitamínico',      'Saúde',       '💊', 54.90, 12);

-- Um agendamento no próximo dia útil daqui a ~7 dias, às 10h
INSERT INTO agendamentos (usuario_id, pet_id, prestador_id, prestador_servico_id, servico_nome, data_horario, preco)
SELECT 1, 1, ps.prestador_id, ps.id, ps.tipo_servico,
       (agora_local()::DATE + 7
          + CASE EXTRACT(DOW FROM agora_local()::DATE + 7) WHEN 0 THEN 1 ELSE 0 END) + TIME '10:00',
       ps.preco
  FROM prestador_servicos ps
 WHERE ps.prestador_id = 1 AND ps.tipo_servico = 'Banho';

INSERT INTO pedidos (usuario_id, entrega_prevista) VALUES (1, agora_local()::DATE + 3);
INSERT INTO pedido_itens (pedido_id, produto_id, quantidade, preco_unitario) VALUES (1, 1, 1, 89.90);
