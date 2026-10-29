#!/usr/bin/env bash
# =====================================================================
# PetCare — implantação guiada (Passos 1 a 4 do guia)
# Rode no Google Cloud Shell, dentro da pasta do projeto:
#   bash scripts/implantar.sh
# Pode ser executado de novo: o que já existe é reaproveitado.
# Nenhuma senha é gravada em arquivo; segredos vão direto ao Secret Manager.
# =====================================================================
set -euo pipefail

REGIAO=southamerica-east1
SERVICO=petcare-api
SA_NOME=petcare-run
SEG_BANCO=petcare-database-url
SEG_SESSAO=petcare-session-secret

verde() { printf '\n\033[1;32m== %s\033[0m\n' "$*"; }
aviso() { printf '\033[1;33m%s\033[0m\n' "$*"; }
erro()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }
pergunta() { local v; read -r -p "$1: " v; printf '%s' "$v"; }
pergunta_oculta() { local v; read -r -s -p "$1 (não aparece na tela): " v; echo >&2; printf '%s' "$v"; }

[ -f package.json ] && grep -q '"petcare-api"' package.json || erro "Rode este script dentro da pasta do projeto petcare-api."
command -v gcloud >/dev/null || erro "gcloud não encontrado. Use o Google Cloud Shell."
command -v node   >/dev/null || erro "Node.js não encontrado."

# ---------------------------------------------------------------------
verde "1/7  Conta Google"
CONTA=$(gcloud config get-value account 2>/dev/null || true)
if [ -z "$CONTA" ]; then gcloud auth login; CONTA=$(gcloud config get-value account); fi
echo "Usando a conta: $CONTA"

# ---------------------------------------------------------------------
verde "2/7  Projeto e faturamento"
PROJETO=$(pergunta "ID do projeto (ex.: petcare-prod-123; será criado se não existir)")
[[ "$PROJETO" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || erro "ID inválido: use 6 a 30 letras minúsculas, números e hífens."

if ! gcloud projects describe "$PROJETO" >/dev/null 2>&1; then
  gcloud projects create "$PROJETO" --name="PetCare"
fi
gcloud config set project "$PROJETO" >/dev/null

FATURAMENTO=$(gcloud billing projects describe "$PROJETO" --format='value(billingEnabled)' 2>/dev/null || true)
if [ "$FATURAMENTO" != "True" ]; then
  echo "Contas de faturamento disponíveis:"
  gcloud billing accounts list --filter=open=true --format='table(name.basename():label=ID,displayName:label=NOME)'
  CONTA_FAT=$(pergunta "ID da conta de faturamento (formato XXXXXX-XXXXXX-XXXXXX)")
  gcloud billing projects link "$PROJETO" --billing-account="$CONTA_FAT"
fi
NUM_PROJETO=$(gcloud projects describe "$PROJETO" --format='value(projectNumber)')

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com
gcloud config set run/region "$REGIAO" >/dev/null

# ---------------------------------------------------------------------
verde "3/7  Banco de dados (Neon)"
cat <<'TXT'
Se ainda não criou: console.neon.tech → New project → região "AWS South America (São Paulo)",
banco "petcare". Depois, em Connect, copie as duas strings de conexão.
TXT
URL_POOLED=$(pergunta_oculta "String POOLED (host com -pooler)")
URL_DIRETA=$(pergunta_oculta "String DIRETA (sem -pooler)")
[[ "$URL_POOLED" == postgres*://*-pooler.* ]] || erro "A string pooled deve conter '-pooler' no host."
[[ "$URL_DIRETA" == postgres*://* && "$URL_DIRETA" != *-pooler.* ]] || erro "A string direta não deve conter '-pooler'."

DEMO=$(pergunta "Carregar dados de demonstração (prestadores, produtos, usuária Cátia)? [s/N]")
npm ci --silent
if [[ "$DEMO" =~ ^[sS]$ ]]; then
  DATABASE_URL_DIRECT="$URL_DIRETA" node scripts/migrate.js --demo
else
  DATABASE_URL_DIRECT="$URL_DIRETA" node scripts/migrate.js
fi

# ---------------------------------------------------------------------
verde "4/7  Segredos e identidade da API"
SA="$SA_NOME@$PROJETO.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 \
  || gcloud iam service-accounts create "$SA_NOME" --display-name="PetCare API"

grava_segredo() { # nome valor
  if gcloud secrets describe "$1" >/dev/null 2>&1; then
    printf '%s' "$2" | gcloud secrets versions add "$1" --data-file=- >/dev/null
  else
    printf '%s' "$2" | gcloud secrets create "$1" --data-file=- >/dev/null
  fi
  gcloud secrets add-iam-policy-binding "$1" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor >/dev/null
  echo "Segredo $1 gravado."
}
grava_segredo "$SEG_BANCO" "$URL_POOLED"
if gcloud secrets describe "$SEG_SESSAO" >/dev/null 2>&1; then
  echo "Segredo $SEG_SESSAO já existe (mantido, para não derrubar sessões)."
else
  grava_segredo "$SEG_SESSAO" "$(node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64url'))")"
fi
unset URL_POOLED URL_DIRETA

gcloud projects add-iam-policy-binding "$PROJETO" \
  --member="serviceAccount:${NUM_PROJETO}-compute@developer.gserviceaccount.com" \
  --role=roles/run.builder --condition=None >/dev/null

# ---------------------------------------------------------------------
verde "5/7  Login com Google (client OAuth)"
CLIENT_ATUAL=$( (gcloud run services describe "$SERVICO" --region "$REGIAO" --format=json 2>/dev/null || echo '{}') \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const e=JSON.parse(s).spec.template.spec.containers[0].env||[];process.stdout.write((e.find(x=>x.name==='GOOGLE_CLIENT_ID')||{}).value||'')}catch{}})")
cat <<TXT
Abra https://console.cloud.google.com/auth/overview?project=$PROJETO
  1. Branding: nome "PetCare" e e-mail de suporte.
  2. Audience: External. Em "Test users", adicione os e-mails que vão testar.
  3. Clients → Create client → Web application.
     Authorized JavaScript origins: http://localhost  e  http://localhost:8080
     (a URL do Cloud Run é adicionada no fim deste script)
TXT
CLIENT_ID=$(pergunta "Cole o Client ID${CLIENT_ATUAL:+ [Enter mantém $CLIENT_ATUAL]}")
CLIENT_ID=${CLIENT_ID:-$CLIENT_ATUAL}
[[ "$CLIENT_ID" == *.apps.googleusercontent.com ]] || erro "Client ID deve terminar em .apps.googleusercontent.com"

# ---------------------------------------------------------------------
verde "6/7  Publicando no Cloud Run (leva alguns minutos)"
gcloud run deploy "$SERVICO" \
  --source . \
  --region "$REGIAO" \
  --service-account "$SA" \
  --set-secrets "DATABASE_URL=$SEG_BANCO:latest,SESSION_SECRET=$SEG_SESSAO:latest" \
  --set-env-vars "GOOGLE_CLIENT_ID=$CLIENT_ID,PG_POOL_MAX=5,NODE_ENV=production" \
  --memory 512Mi --cpu 1 \
  --min-instances 0 --max-instances 3 \
  --concurrency 80 \
  --allow-unauthenticated \
  --quiet

URL=$(gcloud run services describe "$SERVICO" --region "$REGIAO" --format='value(status.url)')

# ---------------------------------------------------------------------
verde "7/7  Verificação"
if curl -sf --retry 5 --retry-delay 4 "$URL/api/health" | grep -q '"ok"'; then
  echo "API e banco respondendo: $URL/api/health"
else
  aviso "O health check falhou. Veja os logs:"
  aviso "  gcloud run services logs read $SERVICO --region $REGIAO --limit 50"
fi

ORCAMENTO=$(pergunta "Criar alerta de orçamento de US\$ 10/mês? [S/n]")
if [[ ! "$ORCAMENTO" =~ ^[nN]$ ]]; then
  CONTA_FAT=$(gcloud billing projects describe "$PROJETO" --format='value(billingAccountName.basename())')
  gcloud services enable billingbudgets.googleapis.com
  gcloud billing budgets create --billing-account="$CONTA_FAT" --display-name="PetCare" \
    --budget-amount=10USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 \
    --threshold-rule=percent=1.0 >/dev/null && echo "Alerta de orçamento criado." \
    || aviso "Não foi possível criar o orçamento (exige papel de administrador de faturamento)."
fi

cat <<TXT

==========================================================
 PetCare no ar: $URL
==========================================================
FALTA UM PASSO MANUAL para o login funcionar:
  Google Auth Platform → Clients → seu client → Authorized JavaScript origins
  → adicione:  $URL
  (pode levar alguns minutos para valer)

Próximos passos opcionais no guia: domínio próprio (Passo 5) e deploy automático (Passo 6).
TXT
