-- =====================================================================
-- PetCare — 003: login com conta Google
-- =====================================================================

-- "sub" é o identificador permanente da conta Google (o e-mail pode mudar)
ALTER TABLE usuarios ADD COLUMN google_sub   VARCHAR(255) UNIQUE;
ALTER TABLE usuarios ADD COLUMN foto_url     VARCHAR(500);
ALTER TABLE usuarios ADD COLUMN ultimo_login TIMESTAMP;

-- E-mail sem diferença entre maiúsculas e minúsculas
CREATE UNIQUE INDEX uq_usuarios_email_lower ON usuarios (LOWER(email));
