# Contracts

The Soroban contracts of Bondfire, in two Cargo workspaces because two soroban-sdk versions are needed: OpenZeppelin `stellar-accounts` 0.8 is built on soroban-sdk 28, and the ML-DSA-65 host function (CAP-87) exists only from soroban-sdk 30.

| Crate                                            | Workspace                                 | Job                                                                                                  |
| ------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`core/vault`](core/vault)                       | sdk 28 (root `Cargo.toml`)                | A camp: an OpenZeppelin smart account with a two-family post-quantum owner rule and a bounded keeper |
| [`core/factory`](core/factory)                   | sdk 28                                    | Deploys camps at addresses bound to their owner keys                                                 |
| [`core/swap-guard`](core/swap-guard)             | sdk 28                                    | Policy that limits the keeper to one swap shape on one pool, paired with its payment                 |
| [`core/verifier-lms`](core/verifier-lms)         | sdk 28                                    | Stateless LMS (RFC 8554) verifier with the OpenZeppelin `Verifier` interface                         |
| [`core/spending-limit`](core/spending-limit)     | sdk 28                                    | OpenZeppelin's spending-limit policy example, unmodified (MIT)                                       |
| [`core/practice-token`](core/practice-token)     | sdk 28                                    | pUSTRY, the testnet stand-in for USTRY                                                               |
| [`pq/verifier-ml-dsa-65`](pq/verifier-ml-dsa-65) | sdk 30 ([`pq/Cargo.toml`](pq/Cargo.toml)) | Stateless ML-DSA-65 verifier through the host function                                               |
| [`pq/integration-tests`](pq/integration-tests)   | sdk 30                                    | The release wasm of every contract with real ML-DSA-65 and LMS signatures                            |

`core/tests/` holds test doubles that are never built into `wasm/`.

Test from the repository root: `cargo test --locked` and `cargo test --locked --manifest-path contracts/pq/Cargo.toml`. `scripts/build-contracts.sh --check` rebuilds the release wasm with Stellar CLI 30.0.1 and compares it with `wasm/SHA256SUMS`.
