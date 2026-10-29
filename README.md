# PetCare

App to connect services providers with clients to schedule services and sell/buy products.

API REST em Node.js (Express) com PostgreSQL. A mesma aplicação entrega o front em `public/index.html`, que busca todos os dados na API. O login é feito com conta Google.

## Estrutura

```
db/001_schema.sql          tabelas, gatilhos de estoque, view de atividade
db/002_seed_demo.sql       dados de demonstração (só para teste)
db/003_auth_google.sql     campos do login com Google
scripts/migrate.js         aplica db/*.sql em ordem, uma vez cada
scripts/implantar.sh       implantação guiada no Google Cloud Shell
scripts/configurar-github.sh  deploy automático pelo GitHub Actions
src/app.js                 rotas da API
src/auth.js                validação do token Google e cookie de sessão
src/db.js                  pool de conexões
src/server.js              inicialização e desligamento gracioso
public/index.html          front
test/api.test.js           testes de integração
Dockerfile                 imagem usada pelo Cloud Run
firebase.json              domínio próprio via Firebase Hosting (opcional)
.github/workflows/deploy.yml  testes + deploy automático
```

## Colocar no ar

No [Google Cloud Shell](https://shell.cloud.google.com), envie o zip (menu ⋮ → Upload), descompacte e rode:

```bash
unzip petcare-api.zip && cd petcare-api && bash scripts/implantar.sh
```

O script pergunta o que precisa (projeto, faturamento, strings do Neon, client ID do Google), aplica as migrações, grava os segredos e publica no Cloud Run. Pode ser executado de novo sem duplicar nada.

Depois, para o deploy automático: crie um repositório vazio no GitHub, rode `bash scripts/configurar-github.sh` e só então faça o primeiro push na `main`.

## Rodar localmente

Requisitos: Node 20+ e PostgreSQL 14+.

```bash
cp .env.example .env              # ajuste DATABASE_URL, GOOGLE_CLIENT_ID e SESSION_SECRET
createdb petcare
npm install
npm run db:migrate:demo           # schema + dados de demonstração
npm run dev                       # http://localhost:8080
```

## Testes

Precisam de um banco recém-migrado com os dados de demonstração:

```bash
dropdb petcare && createdb petcare
npm run db:migrate:demo && npm test
```

## Endpoints

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/health` | API e banco no ar |
| GET | `/api/auth/config` | Client ID do Google para o front |
| POST | `/api/auth/google` | `{ credential }` do Google → cookie de sessão |
| POST | `/api/auth/logout` | Encerra a sessão |
| GET | `/api/me` | Usuário logado 🔒 |
| GET | `/api/catalogo` | Tipos de serviço e categorias |
| GET | `/api/prestadores?servico=&data=` | Prestadores do serviço, com preço, distância e horários livres na data |
| GET | `/api/prestadores/:id` | Perfil e serviços |
| GET | `/api/prestadores/:id/horarios?data=` | Horários do dia e disponibilidade |
| POST | `/api/agendamentos` | `{ prestadorId, servico, data, hora, petId? }` 🔒 |
| GET | `/api/agendamentos/proximos?limite=` | Próximos agendamentos 🔒 |
| POST | `/api/agendamentos/:id/cancelar` | Cancela com taxa de 20% 🔒 |
| GET | `/api/produtos?categoria=` | Produtos |
| POST | `/api/pedidos` | `{ itens: [{ produtoId, quantidade }] }` 🔒 |
| POST | `/api/pedidos/:id/cancelar` | Cancela com taxa de 10% e devolve estoque 🔒 |
| GET | `/api/atividade?tipo=all\|service\|product` | Serviços e compras do usuário 🔒 |

🔒 = exige sessão (401 sem login). Toda requisição que não seja GET precisa do cabeçalho `X-PetCare: 1` (proteção contra CSRF).

Erros: `{ "erro": "mensagem" }` com 400, 401, 403, 404, 409 ou 500.

## Login com Google

O front usa o Google Identity Services; a API valida o ID token com `google-auth-library` (audiência = `GOOGLE_CLIENT_ID`, e-mail verificado) e grava o cookie `__session` (HttpOnly, SameSite=Lax, 7 dias), assinado com `SESSION_SECRET`. O nome `__session` é exigido pelo Firebase Hosting. Para rodar localmente, cadastre `http://localhost` e `http://localhost:8080` nas origens autorizadas do client OAuth. Os testes usam um verificador falso e não acessam o Google.
