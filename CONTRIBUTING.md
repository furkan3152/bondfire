# Contributing

## Commands

Build, test and run commands, with their measured results, are in [AGENTS.md](AGENTS.md). The Rust toolchain is pinned in `rust-toolchain.toml` and the Node version in `.nvmrc`.

## Commit style

- [Conventional Commits](https://www.conventionalcommits.org/): `feat(verifier-lms): parse LMS signatures`, `fix(vault): …`, `test(swap-guard): …`, `docs: …`, `ci: …`, `chore: …`.
- One logical change per commit, with its tests in the same commit.
- A red run on `main` is fixed or re-run before the next change.

## No mocks in the product

Nothing that ships may be canned, simulated, hard-coded or a placeholder: no fake balances, no example numbers, no simulated transactions. Test doubles are allowed only inside test files and in `contracts/core/tests/verifier-doubles`, which is never a default workspace member and never built into `wasm/`. A testnet stand-in (a real, deployed testnet contract that takes the place of a mainnet asset or venue missing on testnet) is always labelled as one.

## Contract code

- `#![no_std]`, `panic_with_error!` only, no `unwrap` outside tests.
- `#[contracterror]` enums with `#[repr(u32)]`; error codes are unique across the repository.
- Events are emitted through `emit_*` helpers.
- Persistent reads extend their TTL; arguments are always `(key, THRESHOLD, EXTEND)`.
- Every function that skips an auth check carries a `# Security Warning` doc block.

## TypeScript code

- Strict compiler flags from `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) and typescript-eslint `strictTypeChecked`.
- Amounts are `bigint` in base units; no floats on money paths.
- Tests live in each package's `test/`; script tests sit next to the script. Run them all with `npm run test:ts`.

## Dependencies

Every new dependency gets a line in `docs/DESIGN.md` saying why it is needed.

## Design records

A non-obvious choice gets a design record in `docs/decisions/`, numbered in order: `NNNN-short-name.md`, with four sections: **Context**, **Decision**, **Rejected options**, **Consequences**. A record is not edited after it is accepted; a later record supersedes it and says so.

## Security

Never commit a secret. Report vulnerabilities as described in [`SECURITY.md`](SECURITY.md).
