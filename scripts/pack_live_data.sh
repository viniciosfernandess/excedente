#!/usr/bin/env bash
# Packs the real data the deployed live runs read (not in git) into live-data.tar.gz, uploaded as the asset of the
# GitHub release the Dockerfile downloads. The live server's spending ledger (data/engine/live/) is left out:
# each deploy starts its own.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-live-data.tar.gz}"
COPYFILE_DISABLE=1 tar -czf "$out" --exclude 'data/engine/live' \
  data/engine data/ibge data/ons/SUBESTACAO.csv data/ons/LINHA_TRANSMISSAO.parquet
ls -lh "$out"
