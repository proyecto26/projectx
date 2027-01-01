#!/usr/bin/env bash
# Exercise the built CLI without modifying the checkout used by the other checks.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
git archive HEAD | tar -x -C "$scratch"
cd "$scratch"
export HUSKY=0
pnpm install --frozen-lockfile
pnpm turbo run build --filter=@projectx/cli
pnpm cli init --name lunar-shop --yes --skip-install
pnpm install --frozen-lockfile
pnpm build
pnpm lint
node -e 'require("node:assert/strict").equal(require("./packages/workflows/package.json").name, "@proyecto26/temporal-workflows")'

pnpm cli generate service --name parcels --port 8249 --yes
pnpm cli generate temporal-service --name dispatch --port 8250 --workflow sendParcel --with-email --yes
pnpm cli generate workflow --service dispatch --name trackParcel --yes
test -f apps/dispatch/src/workflows/trackParcel.workflow.ts
grep -Fq -- '--filter=parcels^...' docker-compose.yml
grep -Fq -- '--filter=dispatch^...' docker-compose.yml
grep -Fq 'shutdownTimeoutMs' apps/parcels/src/main.ts
grep -Fq 'shutdownTimeoutMs' apps/dispatch/src/main.ts
grep -Fq 'worker: WorkerService' apps/dispatch/src/main.ts
# Activity logs must not include the input, which can hold personal data.
if grep -Ern 'logger\..*\$\{' apps/dispatch/src/app/activities; then
  exit 1
fi
pnpm install --no-frozen-lockfile
pnpm turbo run build lint test --filter=parcels --filter=dispatch

pnpm cli init --name lunar-shop --yes --cleanup --skip-install
test ! -e compose.mobile-staging.yml
test ! -e compose.auth-staging.yml
if grep -En 'apps/(auth|order|product)\b|--filter=(auth|order|product)\b' \
    .github/workflows/ci.yml .vscode/launch.json package.json docker-compose.yml pnpm-lock.yaml; then
  exit 1
fi
cp .env.example .env
docker compose config --quiet
pnpm install --frozen-lockfile
