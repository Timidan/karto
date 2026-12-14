#!/usr/bin/env bash
# Deploy just the application. Fiber state and its network namespace stay running.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
npm --prefix frontend run build
tar -czf - --exclude='.env*' --exclude=node_modules --exclude=data --exclude=ideation \
  package.json package-lock.json backend/src shared/contract.ts frontend/dist \
  -C deploy Dockerfile Dockerfile.fnn compose.yaml Caddyfile .dockerignore |
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes luxvps '
    set -eu
    test "$(id -un)" = agentops
    cd "$HOME/karto"
    test -s .env
    test -d data
    test -x fiber/bin/fnn
    tar -xzf -
    docker compose build -q karto-api karto-web
    docker compose up -d --no-deps karto-api karto-web
  '
