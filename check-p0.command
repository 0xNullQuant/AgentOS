#!/bin/bash
set -eu
cd "$(dirname "$0")"
source scripts/node-env.sh
node src/p0.ts doctor
node --test tests/*.test.ts
node src/p0.ts demo
node src/p0.ts live
