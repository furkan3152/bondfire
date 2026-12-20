# Working in this repository

How to build, test and run Bondfire. Every command below, except where noted, was run on 20 Dec 2026 from the repository root, with the result, and the time where measured. The two cargo rows and `scripts/build-contracts.sh --check` reused an existing `target/`; no cold build was timed. Conventions for changes are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Prerequisites

- Node.js 22.12 or later (`.nvmrc` says 22).
- Rust through rustup; the toolchain pinned in `rust-toolchain.toml` (1.100.1 with the `wasm32v1-none` target) installs on first use. A first build compiles every dependency (not timed cold) and needs about 7 GB of disk for the two `target/` directories (`target/` and `contracts/pq/target/`).
- Stellar CLI 30.0.1, only to rebuild the contract wasm. On Linux x86-64, the install CI runs: download `stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz` from the [v30.0.1 release](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1) and put `stellar` on the `PATH`; elsewhere `cargo install --locked stellar-cli@30.0.1`.
- Network access to `soroban-testnet.stellar.org`, `horizon-testnet.stellar.org` and `friendbot.stellar.org` for the testnet commands.

No key or secret is needed for the build and test commands, or for the testnet commands whose Keys column says "none" or "throwaway".

## Install

```sh
npm ci --ignore-scripts
```

This is the install CI runs; install scripts stay off. About 20 seconds from a clean clone. It prints deprecation notices and two `EBADENGINE` warnings: the OpenZeppelin relayer packages declare `npm: use pnpm`, and the install under npm is the one CI runs. Its audit summary includes high advisories, all from one zod advisory (GHSA-mrhx-c7xc-m3w5) reached through `@reown/appkit-wallet`, the WalletConnect part of Stellar Wallets Kit on the gift page, which is not loaded because no WalletConnect project ID is set. `node scripts/check-npm-audit.mjs` (run in CI) fails on any high or critical advisory outside that reviewed exception and explains it.

## Build and test

| Command                                                       | What it does                                                                                                      | Result on 20 Dec                                                    |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `cargo test --locked`                                         | Tests the soroban-sdk 28 workspace (`contracts/core`: vault, factory, swap guard, LMS verifier, practice token)   | all pass                                                            |
| `cargo test --locked --manifest-path contracts/pq/Cargo.toml` | Tests the soroban-sdk 30 workspace (ML-DSA-65 verifier, integration tests with real ML-DSA-65 and LMS signatures) | all pass                                                            |
| `scripts/build-contracts.sh --check`                          | Rebuilds every contract with the Stellar CLI into a temporary directory and compares with `wasm/SHA256SUMS`       | `wasm/ matches a fresh build`, 5 to 33 s with an existing `target/` |
| `npx vitest run`                                              | TypeScript tests of `packages/*` and `apps/web`                                                                   | all pass, 1 skipped                                                 |
| `npm --workspace @bondfire/web run build:testnet`             | Builds the web app for testnet into `apps/web/dist`                                                               | built                                                               |
| `npm run typecheck`                                           | `tsc -b` over every TypeScript project                                                                            | no errors, about 7 s                                                |
| `npm run lint`                                                | ESLint with type-checked rules                                                                                    | no errors, about 17 s                                               |
| `npm run format:check`                                        | Prettier over the repository                                                                                      | clean, about 3 s                                                    |

`scripts/build-contracts.sh` without `--check` overwrites `wasm/`; commit `wasm/` with any contract change.

## Run against testnet

| Command                                 | What it does                                                                                                                                                                                                                                   | Keys                        | Result on 20 Dec                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run proof`                         | Read-only. Checks each claim in the README against testnet and prints the contract IDs, wasm hashes and transaction links; the keeper's refusals are simulations. Exits 1 on any failed check                                                  | none                        | `all checks passed`, 8 s                                                                                                                                                                                              |
| `npm run check:testnet`                 | Read-only. Compares every deployed contract's wasm with `wasm/SHA256SUMS` and the factory's configuration with `config/testnet.json`                                                                                                           | none                        | `deployment on testnet matches the reproducible build`, 2 s                                                                                                                                                           |
| `npm run check:registry`                | Read-only. Checks the Stellar Registry entries in [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md) against `wasm/SHA256SUMS` and `config/testnet.json`                                                                                               | none                        | `registry matches wasm/SHA256SUMS and config/testnet.json (31 checks)`, 2 s                                                                                                                                           |
| `npm run demo`                          | The whole flow with throwaway keys: entry wallet funded by friendbot, USDC bought on the DEX, camp deployed, keeper's pass, one keeper buy, five rogue-keeper requests refused, take-out and a send with a memo. Prints every transaction link | throwaway, made at run time | completes in about a minute (6 of 6 consecutive runs on 20 Dec) and ends with `done in N s: 8 testnet transactions; 5 rogue-keeper requests refused`. Testnet is shared: if it stops, it names the step; run it again |
| `npm run keeper -- status --camp C...`  | Read-only. A camp's keeper status                                                                                                                                                                                                              | none                        | prints JSON                                                                                                                                                                                                           |
| `npm --workspace @bondfire/web run dev` | The web app on a local Vite server, on testnet by default. Its `/api` routes go to a practice service on port 8787 (`PORT=8787`), which needs the testnet secrets below                                                                        | the browser makes its own   | serves on `http://localhost:5173`                                                                                                                                                                                     |
| `npm run exit -- --words-file <file>`   | Moves everything out of a camp from its 24 words; see [docs/EXIT.md](docs/EXIT.md)                                                                                                                                                             | the camp's words            | not run here (needs a camp's words)                                                                                                                                                                                   |

Commands that need secrets read them from the environment or from `~/.config/bondfire/`, never from the repository: `npm run deploy:testnet` (deployer key), `npm run keeper -- run` (agent key and fee account), and the practice service `npm --workspace @bondfire/practice run start` (`AGENT_SECRET`, `FEE_PAYER_SECRET`, `REBALANCER_SECRET`, optional `ANTHROPIC_API_KEY` and `CHANNELS_API_KEY`; see `render.yaml`).

## Layout

| Path                 | What is there                                                                                                                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/core/`    | soroban-sdk 28 workspace: `vault` (a camp), `factory`, `swap-guard`, `verifier-lms`, `practice-token` (pUSTRY), `spending-limit` (OpenZeppelin example, unmodified), `tests/` (test doubles, never built into `wasm/`) |
| `contracts/pq/`      | soroban-sdk 30 workspace: `verifier-ml-dsa-65` and integration tests                                                                                                                                                   |
| `wasm/`              | Release wasm and `SHA256SUMS`; what testnet runs                                                                                                                                                                       |
| `packages/core/`     | TypeScript shared by everything: keys, LMS signer, auth digest, transaction pipeline, camp calls, entry wallet                                                                                                         |
| `packages/keeper/`   | The keeper: rule and model decider, validator, fee payers (local account and OpenZeppelin Channels), decision records, the `stellar-bondfire` CLI plugin                                                               |
| `packages/practice/` | The testnet service: practice routes, keeper loop, pool rebalancer, rogue-keeper simulation                                                                                                                            |
| `apps/web/`          | The web app (camp) and the gift page                                                                                                                                                                                   |
| `scripts/`           | Deploy, deployment check, demo, exit, proof and repository checks                                                                                                                                                      |
| `config/`            | `testnet.json` (written by the deploy script), `mainnet-inputs.json` (verified mainnet addresses), `wallets.json` (gift-page wallets and whether each is tested)                                                       |
| `docs/`              | Deployments, costs, threat model, exit guide, design notes, decision records; `docs/pre-window/` holds the planning files written before the build                                                                     |

## Rules for changes

- No mocks or placeholder data in anything that ships; test doubles only in tests. A testnet stand-in is always labelled as one.
- Integers in base units on every money path; no floats.
- A claim in the README needs a check in `npm run proof` or a reference a reader can open.
- Keep `node scripts/check-evaluator-wording.mjs` clean: README and AGENTS.md state facts a reader can check and do not address whoever reviews the project.
