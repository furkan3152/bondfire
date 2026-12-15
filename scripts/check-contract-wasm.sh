#!/usr/bin/env bash
# Builds one contract with the Stellar CLI and checks its exported functions
# and its `name` / `binver` contract meta.
#
# Usage: scripts/check-contract-wasm.sh <manifest> <package> <name> "<exports>"
#   <exports> is the sorted, space-separated list of exported functions.
set -euo pipefail

manifest=$1 package=$2 name=$3 expected=$4
out=${RUNNER_TEMP:-$(mktemp -d)}/wasm
stellar contract build --manifest-path "$manifest" --package "$package" --out-dir "$out"
wasm="$out/${package//-/_}.wasm"
sha256sum "$wasm"

exports=$(stellar contract info interface --wasm "$wasm" --output json \
  | jq -r '.[] | select(.function_v0) | .function_v0.name' | sort | tr '\n' ' ' | sed 's/ $//')
echo "exports: $exports"
if [ "$exports" != "$expected" ]; then
  echo "expected exports: $expected" >&2
  exit 1
fi

meta=$(stellar contract info meta --wasm "$wasm")
echo "$meta"
grep -q "name: $name\$" <<<"$meta"
grep -q 'binver: ' <<<"$meta"
