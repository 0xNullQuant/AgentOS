#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
original_path="$PATH"
source scripts/node-env.sh
case "${1:-}" in
  environment) export AGENTOS_ORIGINAL_PATH="$original_path"; exec node scripts/environment.mjs ;;
  p1) shift; exec node src/p1/cli.ts "$@" ;;
  makefun) shift; exec node src/makefun/cli.ts "$@" ;;
  recover) shift; exec node src/recover.ts "$@" ;;
  *) exec node src/p0.ts "$@" ;;
esac
