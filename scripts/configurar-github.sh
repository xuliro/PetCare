#!/usr/bin/env bash
# =====================================================================
# PetCare — configura o deploy automático pelo GitHub Actions (Passo 6)
# Rode no Google Cloud Shell, DEPOIS de scripts/implantar.sh:
#   bash scripts/configurar-github.sh
# Cria a conta de serviço de deploy e a confiança GitHub → Google
# (Workload Identity Federation, sem chave guardada). Se o GitHub CLI (gh)
# estiver logado, também grava as variáveis e o segredo no repositório.
# Pode ser executado de novo.
# =====================================================================
set -euo pipefail

POOL=github
PROVEDOR=github
SA_DEPLOY_NOME=github-deploy
SA_RUN_NOME=petcare-run

verde() { printf '\n\033[1;32m== %s\033[0m\n' "$*"; }
aviso() { printf '\033[1;33m%s\033[0m\n' "$*"; }
erro()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }
pergunta() { local v; read -r -p "$1: " v; printf '%s' "$v"; }
pergunta_oculta() { local v; read -r -s -p "$1 (não aparece na tela): " v; echo >&2; printf '%s' "$v"; }

command -v gcloud >/dev/null || erro "gcloud não encontrado. Use o Google Cloud Shell."

# ---------------------------------------------------------------------
verde "1/4  Projeto e repositório"
PROJETO=$(gcloud config get-value project 2>/dev/null || true)
PROJ_INFORMADO=$(pergunta "ID do projeto${PROJETO:+ [Enter usa $PROJETO]}")
PROJETO=${PROJ_INFORMADO:-$PROJETO}
[ -n "$PROJETO" ] || erro "Informe o ID do projeto."
gcloud config set project "$PROJETO" >/dev/null
NUM_PROJETO=$(gcloud projects describe "$PROJETO" --format='value(projectNumber)')
SA_RUN="$SA_RUN_NOME@$PROJETO.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA_RUN" >/dev/null 2>&1 \
  || erro "A conta $SA_RUN não existe. Rode antes: bash scripts/implantar.sh"

REPO=$(pergunta "Repositório no GitHub (formato usuario/repositorio)")
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || erro "Use o formato usuario/repositorio."

# ---------------------------------------------------------------------
verde "2/4  Conta de serviço do deploy"
SA_DEPLOY="$SA_DEPLOY_NOME@$PROJETO.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA_DEPLOY" >/dev/null 2>&1 \
  || gcloud iam service-accounts create "$SA_DEPLOY_NOME" --display-name="GitHub deploy"

for PAPEL in roles/run.sourceDeveloper roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$PROJETO" --member="serviceAccount:$SA_DEPLOY" \
    --role="$PAPEL" --condition=None >/dev/null
done
# O deploy precisa "agir como" a identidade da API e a do Cloud Build
for ALVO in "$SA_RUN" "${NUM_PROJETO}-compute@developer.gserviceaccount.com"; do
  gcloud iam service-accounts add-iam-policy-binding "$ALVO" \
    --member="serviceAccount:$SA_DEPLOY" --role=roles/iam.serviceAccountUser >/dev/null
done
echo "Conta $SA_DEPLOY pronta."

# ---------------------------------------------------------------------
verde "3/4  Confiança GitHub → Google"
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com
gcloud iam workload-identity-pools describe "$POOL" --location=global >/dev/null 2>&1 \
  || gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub"

CONDICAO="assertion.repository=='$REPO'"
if gcloud iam workload-identity-pools providers describe "$PROVEDOR" --location=global \
     --workload-identity-pool="$POOL" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers update-oidc "$PROVEDOR" --location=global \
    --workload-identity-pool="$POOL" --attribute-condition="$CONDICAO" >/dev/null
else
  gcloud iam workload-identity-pools providers create-oidc "$PROVEDOR" --location=global \
    --workload-identity-pool="$POOL" --display-name="GitHub Actions" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition="$CONDICAO"
fi

gcloud iam service-accounts add-iam-policy-binding "$SA_DEPLOY" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM_PROJETO/locations/global/workloadIdentityPools/$POOL/attribute.repository/$REPO" >/dev/null
WIF="projects/$NUM_PROJETO/locations/global/workloadIdentityPools/$POOL/providers/$PROVEDOR"
echo "Só o repositório $REPO pode publicar neste projeto."

# ---------------------------------------------------------------------
verde "4/4  Configuração no GitHub"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh variable set GCP_PROJECT_ID   --repo "$REPO" --body "$PROJETO"
  gh variable set GCP_DEPLOY_SA    --repo "$REPO" --body "$SA_DEPLOY"
  gh variable set GCP_WIF_PROVIDER --repo "$REPO" --body "$WIF"
  gh api -X PUT "repos/$REPO/environments/production" >/dev/null
  URL_DIRETA=$(pergunta_oculta "String DIRETA do Neon (sem -pooler), para as migrações")
  [[ "$URL_DIRETA" == postgres*://* && "$URL_DIRETA" != *-pooler.* ]] || erro "A string direta não deve conter '-pooler'."
  printf '%s' "$URL_DIRETA" | gh secret set DATABASE_URL_DIRECT --repo "$REPO"
  unset URL_DIRETA
  echo "Variáveis, segredo e ambiente 'production' gravados em $REPO."
else
  aviso "GitHub CLI não está logado (rode 'gh auth login' para automatizar esta parte)."
  cat <<TXT
Cadastre manualmente em https://github.com/$REPO/settings/variables/actions

  Variables:
    GCP_PROJECT_ID    = $PROJETO
    GCP_DEPLOY_SA     = $SA_DEPLOY
    GCP_WIF_PROVIDER  = $WIF

  Secrets:
    DATABASE_URL_DIRECT = string DIRETA do Neon (sem -pooler)

E crie o ambiente "production" em https://github.com/$REPO/settings/environments
TXT
fi

cat <<TXT

==========================================================
 Pronto. A cada push na branch main, o GitHub Actions vai:
 testar → migrar o banco → publicar no Cloud Run → checar /api/health
 Acompanhe em: https://github.com/$REPO/actions
==========================================================
TXT
