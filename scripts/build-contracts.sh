#!/usr/bin/env bash
# Builds every Bondfire contract with the Stellar CLI (the release build) into
# wasm/ and writes wasm/SHA256SUMS. Run from the repository root:
#
#   scripts/build-contracts.sh          # build and overwrite wasm/
#   scripts/build-contracts.sh --check  # build to a temporary directory and
#                                       # fail if wasm/ differs
#
# Test doubles are never built here.
set -euo pipefail

ROOT_PACKAGES=(bondfire-verifier-lms bondfire-swap-guard bondfire-vault bondfire-factory bondfire-practice-token multisig-spending-limit-policy-example)
PQ_PACKAGES=(bondfire-verifier-ml-dsa-65)

out=wasm
if [ "${1:-}" = "--check" ]; then
  out=$(mktemp -d)
fi
mkdir -p "$out"

for p in "${ROOT_PACKAGES[@]}"; do
  stellar contract build --manifest-path Cargo.toml --package "$p" --out-dir "$out" >/dev/null
done
for p in "${PQ_PACKAGES[@]}"; do
  stellar contract build --manifest-path contracts/pq/Cargo.toml --package "$p" --out-dir "$out" >/dev/null
done
(cd "$out" && sha256sum ./*.wasm | sed 's# \./# #' | sort -k2 > SHA256SUMS)

if [ "${1:-}" = "--check" ]; then
  if ! diff -u wasm/SHA256SUMS "$out/SHA256SUMS"; then
    echo "wasm/ does not match a fresh build; run scripts/build-contracts.sh and commit wasm/" >&2
    exit 1
  fi
  if ls wasm | grep -q -i 'double'; then
    echo "a test double is in wasm/" >&2
    exit 1
  fi
  echo "wasm/ matches a fresh build"
else
  cat "$out/SHA256SUMS"
fi
