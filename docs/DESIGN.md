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
