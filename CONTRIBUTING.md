# Contributing

## Root commands

The repository is built from its root. The commands below are added as each part of the project lands; a command is listed here only once it works.

| Command                                              | What it does                                                                                                                                                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cargo test`                                         | Tests the soroban-sdk 28 workspace at the repository root (contracts under `contracts/core/`)                                                                                                                                       |
| `cargo test --manifest-path contracts/pq/Cargo.toml` | Tests the soroban-sdk 30 workspace (`contracts/pq/`)                                                                                                                                                                                |
| `scripts/build-contracts.sh`                         | Builds every contract with Stellar CLI 30.0.1 into `wasm/` and writes `wasm/SHA256SUMS` (a plain `cargo build --target wasm32v1-none` is refused by soroban-sdk). Commit `wasm/` with any contract change; CI rebuilds and compares |

The Rust toolchain is pinned in `rust-toolchain.toml` and the Node version in `.nvmrc`.

## Commit style

- [Conventional Commits](https://www.conventionalcommits.org/): `feat(verifier-lms): parse LMS signatures`, `fix(vault): …`, `test(swap-guard): …`, `docs: …`, `ci: …`, `chore: …`.
- One logical change per commit, with its tests in the same commit.
- CI must be green on `main` after every push.

## No mocks in the product

Nothing that ships may be canned, simulated, hard-coded or a placeholder: no fake balances, no example numbers, no simulated transactions. Test doubles are allowed only inside test files and in `contracts/core/tests/verifier-doubles`, which is never a default workspace member and never built into `wasm/`. A testnet stand-in (a real, deployed testnet contract that takes the place of a mainnet asset or venue missing on testnet) is always labelled as one.

## Contract code

- `#![no_std]`, `panic_with_error!` only, no `unwrap` outside tests.
- `#[contracterror]` enums with `#[repr(u32)]`; error codes are unique across the repository.
- Events are emitted through `emit_*` helpers.
- Persistent reads extend their TTL; arguments are always `(key, THRESHOLD, EXTEND)`.
- Every function that skips an auth check carries a `# Security Warning` doc block.

## Dependencies

Every new dependency gets a line in `docs/DESIGN.md` saying why it is needed.

## Design records

A non-obvious choice gets a design record in `docs/decisions/`, numbered in order: `NNNN-short-name.md`, with four sections: **Context**, **Decision**, **Rejected options**, **Consequences**. A record is not edited after it is accepted; a later record supersedes it and says so.

## Security

Never commit a secret. Report vulnerabilities as described in [`SECURITY.md`](SECURITY.md).
