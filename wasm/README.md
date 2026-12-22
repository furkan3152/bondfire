# Release wasm

The compiled contracts that run on testnet and mainnet, with their hashes in `SHA256SUMS`. The practice token (pUSTRY) is on testnet only.

They are committed so that anyone can compare them with the chain (`npm run check:testnet`, `npm run check:mainnet`) without a Rust toolchain. `scripts/build-contracts.sh --check` rebuilds them from `contracts/` and fails on any difference; CI runs it on every push.
