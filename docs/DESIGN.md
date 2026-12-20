# Design notes

This file records how the build follows, and where it departs from, the planning specification of 13 Dec 2026 ([`docs/pre-window/SPEC.md`](pre-window/SPEC.md)). Every departure gets a dated entry with its reason. Design records for single choices are in [`decisions/`](decisions/).

## Verified on day 0

Checks made at the start of the window before building on the plan. Each entry gives the command or source, the result, and what it changes. All mainnet calls were read-only simulations; no key was used.

### Mainnet state (15 Dec 2026, about 09:30 UTC)

- `stellar ledger latest` against `https://mainnet.sorobanrpc.com`: ledger 66,007,061, protocol version 30.
- Pinned wasm hashes, from `stellar contract fetch --id <id>` and `sha256sum`. Both equal the values pinned in SPEC 3.9:
  - RedStone USTRY feed `CBMG…WYRF`: `5700be217a7b5d91324bdc529fd1e8047c275647c9c576aaa5a2ca46f64fd04a`
  - Aquarius USTRY/USDC pool `CCX2…MIA`: `ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5`

### RedStone feed interface (DAY1 task 5b)

Source: `stellar contract info interface --id CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF` on mainnet. The output is saved as [`packages/core/test/fixtures/redstone-feed.spec.json`](../packages/core/test/fixtures/redstone-feed.spec.json).

- `lastprice(asset: Asset) -> Option<Sep40PriceData>`, where `Asset` is the union `Stellar(Address) | Other(Symbol)`.
- `decimals() -> u32` returned `8`. The contract's own doc comment says this deviates from SEP-40: the value is the maximum over all registered feeds and can change through owner-gated admin calls (`add_feed`, `remove_feed`, `update_feed`). The client therefore reads `decimals()` in the same simulation as `lastprice` and never caches it.
- `base()` returned `Other("USD")`. `resolution()` returned `43200`.
- `assets()` lists the USTRY SAC `CBLV…NUR` as `Stellar(...)`.
- **Spec defect found:** the `lastprice` output names the type `Sep40PriceData`, but the published spec defines no type with that name; the matching struct is exported as `PriceData { price: i128, timestamp: u64 }`. `stellar contract invoke … -- lastprice` therefore fails to print the result ("Missing Entry Sep40PriceData") although the simulation succeeds. The raw value returned was a map `{price: 108362000, timestamp: 1797300530}`.
  - Consequence: the off-chain NAV reader decodes the returned `ScVal` map directly (fields `price` as i128, `timestamp` as u64) instead of using generated bindings for this contract, and the test `nav_reader_matches_redstone_spec_fixture` pins that shape against the fixture.
- Timestamp unit: seconds. `1797300530` was 26,059 s (about 7.2 h) before the read at Unix time `1797326589`, inside `NAV_MAX_AGE` (129,600 s).
- Value: 1.08362000. The Etherfuse API (`https://api.etherfuse.com/lookup/stablebonds`, USTRY `tokenPriceDecimal`) gave 1.083651 at the same time. The difference is 0.003%, within the 0.1% acceptance bound.

### Aquarius pool interface (DAY1 task 6)

Source: `stellar contract info interface --id CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA` on mainnet, saved as [`packages/core/test/fixtures/aquarius-ustry-usdc-pool.spec.json`](../packages/core/test/fixtures/aquarius-ustry-usdc-pool.spec.json).

- `swap(user: Address, in_idx: u32, out_idx: u32, in_amount: u128, out_min: u128) -> u128`. Identical to SPEC 3.3; the swap guard's argument types stand.
- `estimate_swap(in_idx: u32, out_idx: u32, in_amount: u128) -> u128` and `get_reserves() -> Vec<u128>`.
- `get_tokens()` returned `[CBLV…NUR (USTRY), CCW6…MI75 (USDC)]`, so index 0 = USTRY and index 1 = USDC, as in SPEC 3.9.
- `get_fee_fraction()` returned `30` (0.30%).
- The pool also exports `kill_swap`, `commit_upgrade` / `apply_upgrade` and `set_emergency_mode`. This matches threat row 14 (pool paused or upgraded by Aquarius): the keeper's off-chain wasm-hash check stays.
- Reserves at the read: 1,015,921.5771321 USTRY and 1,098,729.7531219 USDC.
- Quotes (`estimate_swap`): 10 USDC buys 9.2185054 USTRY, an effective price of 1.08478 USDC per USTRY, NAV + 0.11% including the fee. 10 USTRY sells for 10.7825528 USDC, NAV − 0.50%. Both agree with the 13 Dec measurement in SPEC decision 10.

### OpenZeppelin `stellar-accounts` 0.8.0 (DAY1 task 5)

- `stellar-accounts = "=0.8.0"` from crates.io (checksum `36d4054459c5f06ff81e470cfa9f687f455182a4f6990f474731ed642f50865b`) compiles with `soroban-sdk = "=28.0.0"` in a `no_std` crate that calls the functions below.
- Real signatures (module `stellar_accounts::smart_account`):
  - `add_context_rule(e: &Env, context_type: &ContextRuleType, name: &String, valid_until: Option<u32>, signers: &Vec<Signer>, policies: &Map<Address, Val>) -> ContextRule`
  - `update_context_rule_valid_until(e: &Env, id: u32, valid_until: Option<u32>) -> ContextRule`
  - `remove_context_rule(e: &Env, id: u32)`
  - `do_check_auth(e: &Env, signature_payload: &Hash<32>, signatures: &AuthPayload, auth_contexts: &Vec<Context>) -> Result<(), SmartAccountError>`. It panics with `ContextRuleIdsLengthMismatch` when `signatures.context_rule_ids.len() != auth_contexts.len()`.
- `Policy` trait (module `stellar_accounts::policies`), with `type AccountParams: FromVal<Env, Val>`:
  - `enforce(e: &Env, context: Context, authenticated_signers: Vec<Signer>, context_rule: ContextRule, smart_account: Address)`
  - `install(e: &Env, install_params: Self::AccountParams, context_rule: ContextRule, smart_account: Address)`
  - `uninstall(e: &Env, context_rule: ContextRule, smart_account: Address)`
- The OpenZeppelin repository at tag `v0.8.0` (commit `ddc327e`) builds both examples unchanged with `stellar contract build` (CLI 30.0.1); a plain `cargo build --target wasm32v1-none` refuses since soroban-sdk 28, as documented upstream.
  - `examples/multisig-smart-account/spending-limit-policy`: wasm hash `96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5`. It exports `install`, `enforce`, `uninstall`, `set_spending_limit(spending_limit: i128, context_rule: ContextRule, smart_account: Address)` and `get_spending_limit_data(context_rule_id: u32, smart_account: Address) -> SpendingLimitData`. Install parameters: `SpendingLimitAccountParams { period_ledgers: u32, spending_limit: i128 }`.
  - `examples/multisig-smart-account/factory`: wasm hash `fec9e05b7a703371b9d27bf4d596f881f0cee6e5be4e532d16c2e5fa5b1a9155`. It exports `__constructor(account_wasm_hash: BytesN<32>)`, `deploy(signers: Vec<Signer>, policies: Map<Address, Val>, salt: u32) -> Address`, `predict_address(signers, policies, salt) -> Address` and `pinned_account_wasm_hash() -> BytesN<32>`. This is the starting point of the Bondfire factory; its address derivation is checked against these two functions when the factory is written.
  - These hashes come from a local build. They become the comparison values for the deployed spending-limit wasm only once the release build runs in the pinned container (SPEC 6.7).

### Cross-workspace loading (DAY1 task 4)

- A test in the soroban-sdk `=30.0.0` test environment registered the sdk-28 factory wasm above with its constructor argument (`e.register(wasm, (hash,))`) and read the argument back through `pinned_account_wasm_hash`. It passed. The cross-workspace suite of SPEC 6.3 can therefore run in the native sdk-30 test environment; the Quickstart job is not needed for it.
- Stellar Quickstart: the `latest` tag (digest `sha256:fcf2846f875e21226f3913dd0ef8baf8ab9db89047dc2c65b971837f4423e201`, updated 3 Dec 2026) is built from stellar-core `v30.0.0`, stellar-rpc `v30.0.1` and Horizon `v30.0.1` with `protocol_version_default: 30`, per `images.json` in `stellar/quickstart`. That the ML-DSA host function answers inside the container is checked by the CI job `integration-local` when it is added; no Docker daemon was available for a local run.

### Primary-source checks (DAY1 tasks 6b and 7)

Read on 15 Dec 2026 from the sources named in each entry. Each entry was re-checked against the same source by a second reader.

- **Aquarius on testnet (decision 16).** Aquarius documents a testnet AMM router, `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` ([docs.aqua.network](https://docs.aqua.network)). Its wasm was fetched from testnet with `stellar contract fetch`, and its spec exposes `init_standard_pool`. The Aquarius testing guide says pool creation is permissionless on testnet and that the router address survives testnet resets.
  - Decision: route (a) of decision 16 holds. `practice-pool` is not written. The testnet pUSTRY/USDC pool is created through this router on day 3. No test compares the testnet pool wasm with the mainnet pool. The testnet router installs a different pool wasm (see **Testnet pool** below), so nothing may say "same pool wasm as mainnet".
  - Still to check on day 3: the testnet pool-creation fee (`get_standard_pool_payment_amount`, `get_init_pool_payment_token`; 300,000 AQUA on mainnet).
  - Not verified: the licence of the Aquarius AMM source. The repository could not be read. Route (b), deploying the pool wasm ourselves, is not needed and is dropped.
- **CAP-71 (decision 17).** [CAP-71](https://github.com/stellar/stellar-protocol/blob/8b1533dd56e35ba1d2504c4a778bbae62eddf621/core/cap-0071-01.md) is Final in protocol 27. A delegate is any `SCAddress`, so it can be a contract whose own `__check_auth` runs. The plan's reason for not using CAP-71 ("the delegate would be an Ed25519 address") is therefore wrong and is struck.
  - The decision stands, for this reason instead: a delegate signs the same payload and authorization context as the delegating account, so delegation by itself grants the account's whole authority, not a narrow permission. The keeper's permission must be one swap shape with a cap and a price ceiling, which OpenZeppelin context rules with the spending-limit policy and the swap guard express directly on the vault.
- **Stellar CLI and contract accounts.** The CLI guide "Delegate spending" ([stellar-docs `docs/tools/cli/agent-cli/guides/delegate-spending.mdx`](https://github.com/stellar/stellar-docs/blob/d81472bb6a52099266595477aa6e2aeed3aaca96/docs/tools/cli/agent-cli/guides/delegate-spending.mdx), verified upstream against CLI 28.1.0) says the CLI cannot sign the authorization entry of a custom contract account; `contract invoke` stops with "Missing signing key for account C…".
  - Consequence: moving funds out of a camp is done by the SDK path in `npm run exit`, never by a raw `stellar contract invoke`. `docs/EXIT.md` uses the CLI only for read-only calls and for classic sends from the entry wallet.
- **No memo on Soroban transactions (decisions 21, 27, 28).** stellar-core rejects a transaction with an `InvokeHostFunction` operation that carries a memo or a muxed source (`TransactionFrame::validateSorobanMemo`, a consensus rule since protocol 25; the developer docs state the same). SAC `transfer` has no memo argument; since [CAP-67](https://github.com/stellar/stellar-protocol/blob/8b1533dd56e35ba1d2504c4a778bbae62eddf621/core/cap-0067.md) its `to` may be a muxed M address, whose id appears as `to_muxed_id` in the event data.
  - Decision 28 stands: exchange sends leave from the entry wallet as classic payments with a memo. An M destination is accepted there too, since it carries its own id.
- **SEP-29 in JS SDK 17.5.0.** In `src/horizon/server.ts` at tag `v17.5.0`, `submitTransaction` and `submitAsyncTransaction` call `checkMemoRequired` unless `skipMemoRequiredCheck: true` is passed. The check covers `payment`, `pathPaymentStrictSend`, `pathPaymentStrictReceive` and `accountMerge`, returns early when the transaction has any memo, and skips M destinations. `rpc.Server.sendTransaction` does no such check.
  - Consequence: every exchange send is submitted through `Horizon.Server.submitTransaction` with the default options, and the code never passes `skipMemoRequiredCheck`. Soroban calls go through RPC and are never exchange sends.
- **Exchange withdrawals of XLM (decision 27, `N`).** Minimum withdrawals found:
  - Binance: 8 XLM, fee 0.004 XLM, G addresses only, memo supported (Binance public network API).
  - Kraken: 25 XLM including the 0.001 XLM fee (Kraken support article "Cryptocurrency withdrawal fees and minimums"). M addresses are accepted. A memo is optional only with an M address; G-address deposits still need one.
  - BtcTurk: 5 XLM (BtcTurk public API).
  - Coinbase Exchange: 2 XLM (Coinbase Exchange public API).
  - OKX, Bybit and Paribu: no current figure could be read.
  - No exchange documents whether it creates an unfunded destination account (`create_account`). This stays an observation on mainnet before invitations (SPEC 4.4 item 4), and the README names an exchange as working only after a team withdrawal from it is observed.
- **Testnet resets.** The [networks page](https://developers.stellar.org/docs/networks) says "There are no more resets scheduled for 2026" and that resets are announced at least two weeks ahead, 2–4 times a year. Testnet state is still treated as disposable: `npm run demo` redeploys when the factory is missing.
- **The hackathon page and post-quantum wording.** The DoraHacks page could not be fetched by script (bot challenge). CAP-87 is "Implemented" in protocol 30 ([CAP-87](https://github.com/stellar/stellar-protocol/blob/8b1533dd56e35ba1d2504c4a778bbae62eddf621/core/cap-0087.md)), and stellar.org states Protocol 30 has been live on mainnet since 23 Nov 2026.
  - Consequence: Bondfire's text names the feature by its CAP and protocol ("Protocol 30 ML-DSA host functions, CAP-87"). It does not quote the hackathon page until the page has been re-read in a browser.

## Dependencies

Every dependency, with the reason it is needed.

| Crate or package                         | Version                        | Where                                  | Why                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `soroban-sdk`                            | `=30.0.0`                      | `contracts/pq`                         | The ML-DSA-65 host function (`ml_dsa_65_verify`, CAP-87) exists only from soroban-sdk 30                                                                                                                              |
| `soroban-sdk`                            | `=28.0.0`                      | root workspace (`contracts/core`)      | The version OpenZeppelin `stellar-accounts` 0.8.0 is built on; the vault, guard, factory and LMS verifier share it so they test against the real account library                                                      |
| `stellar-accounts`                       | `=0.8.0`                       | root workspace                         | OpenZeppelin's audited smart-account library: the `Policy` and `Verifier` interfaces, context rules and `do_check_auth` (MIT)                                                                                         |
| `stellar-tokens`                         | `=0.8.0`                       | root workspace (`practice-token` only) | OpenZeppelin's audited SEP-41 fungible token base for the testnet stand-in `pUSTRY` (MIT)                                                                                                                             |
| `fips204`                                | `=0.4.6`                       | `contracts/pq`, dev-dependency only    | Generates ML-DSA-65 keys and signatures in tests; never part of a contract (MIT OR Apache-2.0)                                                                                                                        |
| `lms-signature`                          | `=0.1.0-rc.2`                  | root workspace, dev-dependency only    | RustCrypto's LMS implementation: the reference for the differential and mutation tests of the LMS verifier (Apache-2.0 OR MIT). A pre-release; it never ships, and the RFC 8554 vector is checked independently of it |
| `rand_core`, `signature`, `hybrid-array` | `=0.10.1`, `=3.0.0`, `=0.4.16` | root workspace, dev-dependencies only  | The trait and array types the reference signer's API takes and returns                                                                                                                                                |
| `proptest`                               | `=1.12.0`                      | root workspace, dev-dependency only    | Property tests (SPEC 6.2)                                                                                                                                                                                             |
| `@noble/post-quantum`                    | `0.8.0`                        | not a project dependency               | Used once, outside the repository, to generate the cross-implementation test vector `noble-ml-dsa-65.json`; the generator script is committed next to it                                                              |

### Advisories in the dependency graph (15 Dec)

`cargo deny` and `cargo audit` run in CI for both workspaces.

- Four advisories are ignored, with reasons in `deny.toml` and `.cargo/audit.toml`: RUSTSEC-2026-0387 (crypto-bigint), RUSTSEC-2026-0620 (curve25519-dalek 4.1.3), RUSTSEC-2026-0543 (chrono) and RUSTSEC-2024-0436 (paste). Each crate reaches Bondfire only through `soroban-env-host`, the native test environment that soroban-sdk pins, and CI fails if any of them appears in the `wasm32v1-none` dependency graph of a contract.
- heapless 0.8.0 is in the wasm graph of every soroban-sdk 28 contract, through `stellar-strkey` 0.0.16. `cargo audit` reports nine "unsound" warnings for it (RUSTSEC-2026-0574 to -0582). They concern `IndexMap`, `Deque`, `SortedLinkedList`, `FindMutView`, the treiber stack, `Spsc` and generic `Drop` unwinding. `stellar-strkey` uses only `heapless::String` and `heapless::Vec` of bytes, whose drops cannot panic, and contracts are built with `panic = "abort"`. The warnings are informational and do not fail the job. The fixed heapless version can only arrive through a soroban-sdk release.

### TypeScript packages

| Package                                                                                                                      | Version                          | Where            | Why                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------- | ----------------------------------------------------------------------------------------- |
| `@stellar/stellar-sdk`                                                                                                       | `17.5.0`                         | `packages/core`  | Transactions, XDR, RPC and Horizon clients, authorization entries (Apache-2.0)            |
| `@noble/post-quantum`                                                                                                        | `0.8.0`                          | `packages/core`  | ML-DSA-65 key generation and signing in the browser (MIT)                                 |
| `@noble/hashes`                                                                                                              | `2.5.0`                          | `packages/core`  | SHA-256 for the LMS signer and the digests, HKDF for key derivation (MIT)                 |
| `@scure/bip39`                                                                                                               | `2.5.0`                          | `packages/core`  | Encodes the 32-byte camp seed as 24 words and checks them (MIT; same author as noble)     |
| `typescript`, `typescript-eslint`, `eslint`, `@eslint/js`, `prettier`, `vitest`, `@vitest/coverage-v8`, `tsx`, `@types/node` | exact versions in `package.json` | development only | Strict type checking, type-checked lint, formatting, tests with coverage, running scripts |

## Departures from the plan

- **Rust formatting uses stable rustfmt** (15 Dec). SPEC 6.7 says `cargo +nightly fmt`, copied from OpenZeppelin, whose `rustfmt.toml` needs unstable options. Bondfire has no such options, so CI runs `cargo fmt --all -- --check` on the pinned stable toolchain, and no second toolchain is needed.
- **ML-DSA verify cost** (15 Dec). With the contract registered natively in the soroban-sdk 30 test environment, the host-side cost of `verify` is 2,665,911 CPU instructions (`mldsa_verify_host_cost_near_probe`), 4.5% above the probe's 2,549,928, because it also hashes the 1,952-byte public key to compare it with `key_data`. The test asserts the host-side cost stays within 10% of the probe value. It does not include Wasm instantiation or guest metering; the on-chain cost is measured with the release wasm in the cross-workspace suite.
- **The LMS verifier returns `false` for a wrong signature** (15 Dec). SPEC 3.3 lists an `InvalidSignature` error. OpenZeppelin's `do_check_auth` already turns a `false` from a verifier into `ExternalVerificationFailed`, which is what the `Verifier` interface expects, so the error code is dropped. Malformed keys and signatures still panic with the typed errors 5110–5114.
- **LMS verification cost** (15 Dec). Measured:
  - RFC 8554 vector (525 chain hashes): 5,181,995 CPU host-side; 7,963,344 CPU and 1.5 MB memory when the release wasm (6,701 bytes) is invoked with VM metering, in the soroban-sdk 28 test environment.
  - Worst case (every digit 0: 1,005 chain hashes): 14,443,513 CPU host-side (`lms_worst_case_host_cost_under_20m`). Scaled by the wasm/host ratio above, about 22M with metering, slightly over the 20M planning target of SPEC 3.3.
  - The worst case is not reachable in practice. The chain work is the number of steps left in the 67 Winternitz chains, which depends on the message hash. Its mean is about 520 hashes and its standard deviation about 37, so even ten deviations above the mean stays under 900. Only the camp owner produces LMS signatures, so there is no one to grind a costly hash against.
  - The plan's real bounds are the owner-authorization total (under 30M CPU) and the network's 100M CPU per transaction. Both are asserted with the release wasms when the vault is tested.
- **The OpenZeppelin spending-limit example is vendored** (15 Dec). SPEC 7.1 places it in `contracts/core/spending-limit/`. Its two source files are byte-identical copies of `examples/multisig-smart-account/spending-limit-policy/src` at OpenZeppelin stellar-contracts `v0.8.0`, and its release wasm hashes to `96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5`, the same as a build of the upstream example. The CI step `spending_limit_wasm_equals_unmodified_example` (job `contracts-core` in `.github/workflows/ci.yml`; a workflow step, not a Rust test) fetches the upstream files and compares them byte for byte, then rebuilds the vendored crate and checks the hash. The vault tests run against this real policy. Its lines are left out of Bondfire's coverage figure because they are not Bondfire code.
- **Policy order on the agent path** (15 Dec; DAY1 task 25, SPEC risk 9). OpenZeppelin `do_check_auth` (0.8.0) first matches every context to its rule, then authenticates every signer, then runs each rule's policies context by context, in the order the contexts are passed. With the contexts `[pool.swap, usdc.transfer]` and rule ids `[buy, pay]`, the guard records the swap before the spending limit and the guard see the transfer, so pairing works. The vault tests drive this through `__check_auth` with the real guard and spending-limit code (`agent_buy_within_limit_ok`, `agent_buy_over_limit_fails`, `agent_transfer_without_swap_fails`). That the host passes the contexts of one authorization entry in this pre-order is checked with a real transaction on testnet.
- **Spot price** (15 Dec). The mainnet pool reports `pool_type = "constant_product"` and fee 30 (0.30%), so its spot price is the ratio of its reserves, which is what `grant_keeper` and `update_keeper` read for the `spot x 1.05` bound.
- **Measured authorization costs with the release wasm** (15 Dec; SPEC 6.1 and 6.3). The cross-workspace suite (`contracts/pq/integration-tests`) loads every contract from `wasm/` into the soroban-sdk 30 test environment, deploys a camp through the factory with real proofs of possession, and runs the camp's `__check_auth` with VM metering:
  - Owner authorization with a real ML-DSA-65 signature and a real LMS signature: 12,012,500 CPU instructions, under the 30M bound of SPEC 6.1 (`owner_auth_with_real_mldsa_and_lms`).
  - Keeper buy authorization with a real ML-DSA-65 agent signature, the OpenZeppelin spending-limit policy and the swap guard: 6,769,948 CPU instructions, under the 12M bound (`keeper_buy_with_real_mldsa_agent_key`).
  - Both are far below the network's 100M CPU per transaction. The contexts are built by the test as the host builds them; the same flows run as real transactions on testnet.
- **`pUSTRY` has no faucet parameter** (15 Dec). SPEC 3.3 gives `practice-token` an `open_faucet` flag for a `pUSDC` fallback. Real Circle testnet USDC is available (decision 16), so the fallback token is not built and the flag is dropped. The token mints its whole supply once in the constructor and exports no mint function; CI checks its export list.
- **Owner-app run-time dependencies** (15 Dec). SPEC 3.8 lists six; the build uses `@scure/bip39` for the 24-word encoding instead of a hand-copied word list, and the entry key comes from the Stellar SDK's own `Keypair.fromRawEd25519Seed`, so `@noble/curves` is not needed. The count stays six.
- **Authorization entries use the SDK's signer callback** (15 Dec). JS SDK 17.5.0 makes CAP-71 address-bound (`v2`) credentials the default, whose signature payload also binds the account address. `signVaultEntry` lets the SDK's `authorizeEntry` compute that payload for either credential form and returns the camp's `AuthPayload` as a caller-built `signatureScVal`, so the payload rules live in one audited place. Tests cover both forms.
- **One byte-level fixture for both languages** (15 Dec). `packages/core/test/fixtures/auth-vectors.json` holds an OpenZeppelin auth digest, an `AuthPayload` encoding and a camp's proof-of-possession message, produced by the Rust types (`auth_vectors_match_fixture` and `pop_message_matches_fixture` in the vault tests); the TypeScript code must produce the same bytes.
- **Testnet pool** (15 Dec). Etherfuse has no testnet USTRY, so the testnet deployment pairs real Circle testnet USDC with `pUSTRY` in a new Aquarius `constant_product` pool (fee 30), created through the testnet router and seeded at the RedStone NAV read that day (1.08362). The testnet router installs pool wasm `bc9664e6…586b`, which is not the mainnet pool's `ba2e2579…`; the interface the camp uses (`swap`, `estimate_swap`, `get_reserves`, `get_tokens`) is the same. `config/testnet.json` records both the pool and its wasm hash.
- **The agent path on a real network** (15 Dec). `npm run demo` runs the whole flow on testnet with fresh keys: deploy, sweep, keeper's pass (owner rule 0, real ML-DSA-65 and LMS), a keeper buy through the pool (agent rules `[buy, pay]`), five out-of-bounds keeper requests that the contracts reject in simulation with their codes (3221, 5205, 3002, 5202, 3002), and the take-out. This confirms on a live network the context order described above.
- **Keeper event scan** (15 Dec; SPEC 3.7 step 3). On the testnet RPC one `getEvents` request scans at most 10,000 ledgers, and a filter with the trailing `**` topic wildcard over a week of ledgers is refused with `request exceeded processing limit threshold` (measured). The keeper therefore asks for exactly four topics (a SAC `transfer` always has four: `transfer`, from, to, asset), walks the range in explicit 10,000-ledger windows, and looks back only `DEADLINE` plus 10%: fuel older than that is bought by the fixed rule anyway, so a longer look-back could not change a decision. An empty page is not taken as "no events" until its window ends.
- **Published testnet agent key** (15 Dec; decision 13). `config/testnet.json` carries the agent's ML-DSA-65 public key and its sha256; the keeper refuses a secret whose public key differs, and acts only on camps whose on-chain `agent_key_hash` equals the published hash. The secret is outside the repository. `stellar bondfire grant-local --agent published` makes a practice camp granted to this key; a first rule-path run on it bought 20 USDC of pUSTRY (the whole weekly allowance) and the next read reported `below_min_buy`.
- **`recheck_after_hours` in ledgers** (15 Dec). The model's re-check time is stored in the record and compared in ledgers, at 5 seconds per ledger (the lower bound of the close interval), so a re-check can come early but never late. The deadline is unaffected: it uses the chain clock.
- **The model decider has not been called yet** (15 Dec). No Anthropic key exists in the build environment. The decider, its validator and the rule fallback are built; the first real call, its wall time and token counts are pending and will be reported in `docs/COSTS.md`. Until then every keeper record says `decider: "rule"`.
- **Unit coverage leaves out `chain.ts`** (15 Dec). That module only talks to RPC, Horizon and friendbot. It runs for real in `npm run demo` against the testnet deployment; the rest of `packages/core` is held to 80% line coverage.
