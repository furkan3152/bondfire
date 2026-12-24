# Claims and how to check them

`npm run proof` checks these from a clone, read-only, with no key. The section numbers below (§) are the ones it prints. "Rust test" names can be run with `cargo test <name>`.

Contract IDs are in [DEPLOYMENTS.md](DEPLOYMENTS.md). On testnet the bond is pUSTRY, a stand-in; on mainnet it is the real USTRY.

## 1. The contracts on chain are built from this repository

- `npm run proof` §1 (testnet) and §6 (mainnet), or `npm run check:testnet` and `npm run check:mainnet`: each compares the wasm on chain with [`wasm/SHA256SUMS`](../wasm/SHA256SUMS).
- `scripts/build-contracts.sh --check` rebuilds the wasm and compares it. It needs Rust and the Stellar CLI ([AGENTS.md](../AGENTS.md)); CI runs it on every push.

## 2. Taking money out needs two post-quantum signatures

- `npm run proof` §2 reads a live camp's owner rule: ML-DSA-65 and LMS, both required.
- The two verifiers on testnet: [`CDE4FEHH…`](https://stellar.expert/explorer/testnet/contract/CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S) (ML-DSA-65) and [`CAXCND3M…`](https://stellar.expert/explorer/testnet/contract/CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH) (LMS).

## 3. The keeper has one job

- `npm run proof` §3: the keeper's rules cover only the pool and the camp's USDC, under the swap guard [`CBKOOWPZ…`](https://stellar.expert/explorer/testnet/contract/CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC) and the spending limit [`CBRXJ5WK…`](https://stellar.expert/explorer/testnet/contract/CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT).

## 4. A signed plan is enforced

A daily plan got its regular buy and one more on a dip. The third buy of the day was refused.

- `npm run proof` §5, on testnet: the plan [`99649092…`](https://stellar.expert/explorer/testnet/tx/99649092a73861cbae736050b39eb73ab3c895fd025f630151a6edc326f6118f), the two buys [`225779e0…`](https://stellar.expert/explorer/testnet/tx/225779e00e27a3b9440c4b4e4e4b5e13dbe680d301e90a272c3d723c21f36acb) and [`c8195def…`](https://stellar.expert/explorer/testnet/tx/c8195def1050d49cdb99f243d4732b4616a8d619c06dc73a6fccd77048aca116), and the refused one [`bfc9967c…`](https://stellar.expert/explorer/testnet/tx/bfc9967c2b41207f62b91d44d964212424517f7e1d9dd6002de3dde54f79ce21).
- Rust tests: `plan_with_two_buys_for_every_period`, `leaked_key_never_spends_over_the_maximum_in_seven_days`.

## 5. The keeper cannot withdraw

- **In the app:** the **Pretend the bot is hacked** button. `npm run demo` does the same: five requests signed with the keeper's real key, checked against the live contracts, all refused.
- **On the ledger:** a buy that carried a second signed swap, refused by the swap guard: [`97eadfcf…`](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11).
- **`npm run proof` §4** simulates seven attempts without the keeper's key, so it uses a placeholder signature. Six are refused with `#3002` before any signature is looked at: no rule allows them. The seventh, USDC under the rule that lets the keeper pay the pool, gets as far as the signature check and fails there (`#5101`). Signed with the real key, that one is refused by the spending limit or the swap guard, as the app shows.
- Rust tests: `agent_cannot_use_rule_0`, `agent_cannot_transfer_ustry`.

This claim is about taking money out. A stolen keeper key can still waste some of it on bad trades: [STATUS.md](STATUS.md#a-stolen-keeper-key).

## 6. A keeper buy, signed by the keeper's post-quantum key alone

- **Mainnet:** 1.431471 USDC for 1.3177943 USTRY, [`53457c25…`](https://stellar.expert/explorer/public/tx/53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3) (`npm run proof` §6).
- **Testnet:** [`6d3e2880…`](https://stellar.expert/explorer/testnet/tx/6d3e2880032d00f6e8017fca02ecab4655c7900b905fc32bfe942126a436349f), by the throwaway keeper of one `npm run demo` run (§5).

Another account pays the network fee, so the camp's money is spent only on bonds.

## 7. The owner takes money out

- **Mainnet:** [`4047395d…`](https://stellar.expert/explorer/public/tx/4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e), fee 0.0035 XLM (`npm run proof` §6).
- **Testnet:** [`8cb20f28…`](https://stellar.expert/explorer/testnet/tx/8cb20f280ec59b40a876bf05f8d2a7e06ca902bcf0db833e58f1c93b5ddbedbb), fee 0.018 XLM (§5).

Mainnet fees are in [DEPLOYMENTS.md](DEPLOYMENTS.md#mainnet), testnet fees in [COSTS.md](COSTS.md).

## How many accounts can hold USTRY

`npm run market` counts this again, and the purchases of the last week.

On 23 Dec 2026, 1,206 accounts had a USTRY trustline and 283 of them held more than zero; one account held about 9.5 million, most of the supply (page through `https://horizon.stellar.org/accounts?asset=USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC&limit=200` and count). On 20 Dec 2026 Horizon listed 1,197 accounts with a USTRY trustline and 81 contracts, holding about 11.2 million USTRY (`accounts.authorized`, `num_contracts`, and `balances.authorized` + `contracts_amount` + `liquidity_pools_amount` in the reply):

```sh
curl -s 'https://horizon.stellar.org/assets?asset_code=USTRY&asset_issuer=GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC'
```
