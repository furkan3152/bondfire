# Bondfire

[![ci](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml)

Treasury savings are held for years, so the camp's owner key is two post-quantum signatures; the keeper that buys the bonds, an AI model or a fixed rule, can only buy inside a limit the chain enforces, and can never withdraw.

<p><img src="docs/img/camp.png" width="76%" alt="A practice camp in the live testnet app after one keeper buy of $10, on a desktop"> <img src="docs/img/camp-phone.png" width="22%" alt="The same camp on a phone"></p>

_Live testnet app, 20 Dec 2026, desktop and phone: a practice camp after one $10 buy ([`CAC5ESZG…`](https://stellar.expert/explorer/testnet/contract/CAC5ESZGAA52LHFGICKWFBXFHMFX3YR5KEGQ24QAZBBUTMEH6M6IF5R3)). Testnet bonds are pUSTRY, a stand-in._

**Status: contracts on testnet and, since 2026-12-22, on mainnet** (factory [`CDT7THCH…`](https://stellar.expert/explorer/public/contract/CDT7THCHU4PVXTZ4MZMA7TIATV53YJ77IKVOKO3ERG43NBSVJNVNBDVX)); no mainnet camp has bought a bond yet. Built for Stellar Hacks: Full Orbit (14–29 Dec 2026). Nothing has been audited, and the hosted keeper runs the fixed rule ([what is real](#real-testnet-stand-in-unfinished)).

## Check it in 15 seconds

Needs git, Node.js 22.12+ and access to Stellar testnet; no key. The check itself takes about 15 seconds after the install.

```sh
git clone https://github.com/furkan3152/bondfire && cd bondfire
npm ci --ignore-scripts   # prints deprecation notices and an audit summary; see AGENTS.md, Install
npm run proof             # read-only: checks each claim below against testnet
```

## Try it in 3 minutes

**Live app** (testnet, play money, no wallet): <https://bondfire-practice.onrender.com>

1. **Practice camp**: save the key file, open that same file (this proves it works), set any 6-digit PIN.
2. **Get test wood** (friendbot plays the exchange). When "Lighting the fire…" finishes, choose a plan for the keeper: how often and how much. It starts at $10 every week; turn on **Buy the dip** to see step 4. **Hold to sign**.
3. **Run the keeper now**: it makes the regular buy. If it says "No buy", the USDC is still arriving: press it again.
4. Optional, with dip buying on: `curl -X POST https://bondfire-practice.onrender.com/api/practice/dip` pushes the practice pool 3% down (once in 5 minutes, for everyone). **Run the keeper now** buys once more, on the dip; after that it buys nothing until the next period.
5. **Rogue keeper**: five out-of-bounds requests, each refused with its error code.
6. Close the pass, **Take out**, any number as the memo, **Hold to sign**. Take out moves everything out of the camp; the receipt lists what left and where it went.

`npm run demo` runs this flow from a clone with throwaway keys in about a minute; testnet is shared, so if a transaction fails, run it again.

## What a plan promises

The owner signs an amount, a period (a day, a week or 30 days), an end date and a price ceiling, and can allow one more buy per period on a dip.

- **The chain enforces** the most per buy, the most per period, the ceiling and the end. Whatever plans follow each other, 7 days never hold more than the factory's 100 USDC. A day is 17,280 ledgers, 24 hours at today's 5 seconds each.
- **The chain cannot check a dip.** It sees amounts, not reasons. That the second buy waits for a dip is the keeper's own rule: it buys once more only when the pool's full price is at least 0.25% under the bond's published value.
- **No better return is promised.** A cheap bond can get cheaper, and there may be no dip at all.
- **A change can mean a wait.** After a buy, another period starts only when the longer of the two has passed; the app shows the date before you sign. A monthly plan needs a new signature about every month.

## Why

The owner key must stay safe for as long as the savings are held. So a camp needs signatures from two unrelated families, ML-DSA-65 (lattices) and LMS (SHA-256 only), and a break of the lattice scheme alone, or of LMS alone, does not open it; both rest on SHA-256, which makes the digest they sign. The key that buys every day or week must stay online, so it is the likeliest to leak and gets the least power: one swap shape, a limit per buy and per period, and a price ceiling, enforced on chain. Whether a model or a rule decides then changes nothing about what can go wrong.

## Who it is for

Savers who want tokenized US Treasuries (USTRY on Stellar) bought a little at a time and held for years, without giving a server the power to take the money. Buying a fixed amount every day, week or month needs a key that is always online; Bondfire gives that key the power to buy and nothing else. Etherfuse's Stablebonds "are only available for certain non-U.S. persons in select jurisdictions" ([SDF](https://stellar.org/blog/foundation-news/global-bonds-local-impact-stablebonds-on-stellar)), so Bondfire is for savers outside the United States. On 20 Dec 2026 Horizon listed 1,197 accounts with a USTRY trustline and 81 contracts, holding about 11.2 million USTRY (`accounts.authorized`, `num_contracts`, and `balances.authorized` + `contracts_amount` + `liquidity_pools_amount` below). Nobody uses Bondfire yet.

```sh
curl -s 'https://horizon.stellar.org/assets?asset_code=USTRY&asset_issuer=GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC'
```

## What it adds, and what it builds on

The closest work we found in public repositories, on 21 Dec 2026, is named with each item:

1. **A standard hash-based signature, LMS (RFC 8554), checked by a Soroban contract** ([`verifier-lms`](contracts/core/verifier-lms)); the camp keeps the one-time-leaf mark on chain ([`vault`](contracts/core/vault)). We found no other LMS verifier on Soroban. Others check other hash-based schemes: [QuasarPQ](https://github.com/quasarpq-labs/quasarpq-contracts) Merkle WOTS+, [Astral](https://github.com/Bleyle823/Astral-) its own XMSS variant, [Nebula](https://github.com/skyyycodes/nebulav2) XMSS inside a zero-knowledge proof.
2. **Two post-quantum families on every owner action of a camp** (claim 2). Astral also asks for two, ML-DSA and its XMSS variant, for spends above 1 XLM. The other ML-DSA accounts we found use one post-quantum scheme, alone or beside a classical key: [brunomlr/mldsa-smart-account-demo](https://github.com/brunomlr/mldsa-smart-account-demo), [OpenZeppelin issue #1014](https://github.com/OpenZeppelin/stellar-contracts/issues/1014). [SCF #40](https://communityfund.stellar.org/submissions/receJ5whfzBRWXFdW) funded a Falcon signature verifier for Soroban.
3. **A keeper with a post-quantum key that can make one kind of bond purchase and nothing else** (claims 3 to 5; [`swap-guard`](contracts/core/swap-guard)): a limit per buy and per period, a price ceiling, no transfer except to the pool. We found no other like it. Astral's ML-DSA agent keys have a cap and can transfer; [Agent Card](https://github.com/402md/agentcard) limits an Ed25519 agent key with the same spending-limit policy.

Built on: the Protocol 30 ML-DSA host function ([CAP-87](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md)), OpenZeppelin `stellar-accounts` 0.8 with its spending-limit example (unmodified), Stellar CLI 30.0.1 (the keeper is a `stellar bondfire` plugin), the Stellar Registry (`npm run check:registry`), Stellar Quickstart in CI. OpenZeppelin Channels and Stellar Wallets Kit are wired in, not yet used.

## Claims and how to check them

| #   | Claim                                                                                                          | How to check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The testnet contracts run the wasm built from this repository                                                  | `npm run proof` §1 or `npm run check:testnet` ([DEPLOYMENTS.md](docs/DEPLOYMENTS.md)); `scripts/build-contracts.sh --check` rebuilds it (needs Rust and Stellar CLI, see [AGENTS.md](AGENTS.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2   | A camp's owner rule needs an ML-DSA-65 signature and an LMS signature, both                                    | `npm run proof` §2; verifiers [`CDE4FEHH…`](https://stellar.expert/explorer/testnet/contract/CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S) (ML-DSA-65), [`CAXCND3M…`](https://stellar.expert/explorer/testnet/contract/CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH) (LMS)                                                                                                                                                                                                                                                                                                                                                                  |
| 3   | The keeper's rules cover only the pool and USDC, under the swap guard and a spending limit                     | `npm run proof` §3; guard [`CBKOOWPZ…`](https://stellar.expert/explorer/testnet/contract/CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC), limit [`CBRXJ5WK…`](https://stellar.expert/explorer/testnet/contract/CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT)                                                                                                                                                                                                                                                                                                                                                                                  |
| 4   | A signed plan is enforced: a daily plan got its regular buy and one more in a dip, and a third buy was refused | `npm run proof` §5; pass [`99649092…`](https://stellar.expert/explorer/testnet/tx/99649092a73861cbae736050b39eb73ab3c895fd025f630151a6edc326f6118f), buys [`225779e0…`](https://stellar.expert/explorer/testnet/tx/225779e00e27a3b9440c4b4e4e4b5e13dbe680d301e90a272c3d723c21f36acb) and [`c8195def…`](https://stellar.expert/explorer/testnet/tx/c8195def1050d49cdb99f243d4732b4616a8d619c06dc73a6fccd77048aca116), refused [`bfc9967c…`](https://stellar.expert/explorer/testnet/tx/bfc9967c2b41207f62b91d44d964212424517f7e1d9dd6002de3dde54f79ce21); Rust tests `plan_with_two_buys_for_every_period`, `leaked_key_never_spends_over_the_maximum_in_seven_days` |
| 5   | The keeper cannot withdraw                                                                                     | `npm run proof` §4; **Rogue keeper** and `npm run demo` (five signed requests, all refused); §5, a buy with a second signed swap refused on the ledger, [`97eadfcf…`](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11); Rust tests `agent_cannot_use_rule_0`, `agent_cannot_transfer_ustry`                                                                                                                                                                                                                                                                                                             |
| 6   | A keeper buy signed by the keeper's ML-DSA-65 key alone, fee paid by another account                           | `npm run proof` §5; [`6d3e2880…`](https://stellar.expert/explorer/testnet/tx/6d3e2880032d00f6e8017fca02ecab4655c7900b905fc32bfe942126a436349f), by the throwaway keeper of one `npm run demo` run                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 7   | The owner takes money out with the two post-quantum signatures                                                 | `npm run proof` §5; [`8cb20f28…`](https://stellar.expert/explorer/testnet/tx/8cb20f280ec59b40a876bf05f8d2a7e06ca902bcf0db833e58f1c93b5ddbedbb), fee 0.018 XLM; a camp's first keeper buy 1.2 to 1.7 XLM, a later one about 0.3 XLM, paid by the keeper's fee account, before testnet's rent price rose on 22 Dec ([all fees](docs/COSTS.md))                                                                                                                                                                                                                                                                                                                        |

§4 simulates seven attempts with a placeholder keeper signature. Six are refused with `#3002` before any signature check; the seventh (USDC under the pay rule) reaches the check and fails on the placeholder (`#5101`). With a real keeper signature it is refused by the spending limit or the swap guard: see **Rogue keeper** and `npm run demo`. Claim 5 does not cover overpaying (below).

## Real, testnet stand-in, unfinished

| Part                | State                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts           | Real, on testnet and mainnet, from the same wasm. **Not audited: small amounts only.**                                                                                                                                                                                                                                                                                                                                              |
| Assets              | Circle testnet USDC is real; **pUSTRY is a stand-in** for USTRY, in a pool this project seeded. USTRY's **issuer can freeze or claw back** (Circle can freeze USDC).                                                                                                                                                                                                                                                                |
| Mainnet             | Contracts deployed 2026-12-22 ([IDs](docs/DEPLOYMENTS.md#mainnet); `npx tsx scripts/check-deployment.ts mainnet` compares them with this repository). **No mainnet camp, buy or take-out yet.** All three were rehearsed on testnet against the mainnet pool's code ([transactions](docs/MAINNET.md#rehearsal)).                                                                                                                    |
| Post-quantum scope  | The camp's authorization only. The **entry wallet**, which money passes through on its way in and out, **is a normal Ed25519 account**; so are fee payers, issuers and consensus. The bonds are not protected either: the USTRY issuer's keys are Ed25519 (3 of 5 sign) and it has clawback, so whoever breaks them could claw bonds out of any camp.                                                                               |
| Keeper              | The model decider is implemented and unit-tested (rogue-model suite). The hosted keeper runs the **fixed rule** (`/healthz`: `"model": false`); no model decision is on chain yet. After a buy, a new pass or another period waits until the longer of the two periods has passed. On mainnet it will buy only at or under the bond's published value (NAV) plus 1%.                                                                |
| A stolen keeper key | Cannot move tokens out, but can use a plan's second buy without a dip, and can make the camp buy at its ceiling and sell back: about 4.8 USDC a week per camp at the factory's maximums (100 USDC, +5%; 2.9 at the app's +3%), more if the market falls after signing. Before 22 Dec a gap in the swap guard allowed more; it was found before mainnet and closed ([what it was](docs/THREAT_MODEL.md#a-gap-found-before-mainnet)). |
| Owner key lifetime  | 1,024 signatures, no rotation; monthly pass renewals use about 12 a year, and each restore on a new device or `npm run exit` run skips 4 to 15. The last 32 are kept for take-out and revoke. The key file open on two devices at once can sign one leaf twice (ML-DSA-65 is still required): use one at a time.                                                                                                                    |
| Upkeep              | The shared contracts' code must be kept alive: on testnet `npm run extend:testnet` runs daily; on mainnet it costs an estimated 100 XLM per 120 days, more if the network's stored state grows past 2.0 GB, and nobody is assigned to do it or pay it yet ([MAINNET.md](docs/MAINNET.md#upkeep)).                                                                                                                                   |
| Not yet done        | Gift page: no wallet connection or gift tested; the mainnet build shows only the camp's address and its QR code. OpenZeppelin Channels: not used on chain. Decision records: signed, not published. `npm run exit` has three recorded testnet runs ([EXIT.md](docs/EXIT.md#tested)).                                                                                                                                                |

The [threat model](docs/THREAT_MODEL.md) gives each limit with its test.

## Where to look

| Question        | Where                                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Working product | The live app, `npm run proof`, `npm run demo`, the scheduled [`testnet` runs](https://github.com/furkan3152/bondfire/actions/workflows/testnet.yml?query=event%3Aschedule), one a day (testnet is shared, so a run can fail and is run again) |
| Innovation      | [What it adds](#what-it-adds-and-what-it-builds-on); [`vault`](contracts/core/vault), [`verifier-lms`](contracts/core/verifier-lms)                                                                                                           |
| Market fit      | [Who it is for](#who-it-is-for); [fees](docs/COSTS.md); getting out with no Bondfire server, [EXIT.md](docs/EXIT.md); [mainnet runbook](docs/MAINNET.md)                                                                                      |
| Code quality    | [AGENTS.md](AGENTS.md) (commands, results, layout); [threat model](docs/THREAT_MODEL.md); [design notes](docs/DESIGN.md); [`contracts/`](contracts), [`scripts/`](scripts)                                                                    |

## After the hackathon

An external audit before more than small amounts (none is booked); the mainnet factory caps every keeper at 100 USDC a week ([runbook](docs/MAINNET.md)). The mainnet keeper service runs with buying switched off; who pays its network fees in the long run is open (on testnet the project pays). A pass ends by itself within 31 days, and taking money out needs no Bondfire service.

## Built during the window

This GitHub repository was created empty on 13 Dec 2026 (`created_at` 2026-12-13T10:07:56Z). The first commit is `336f926`, 15 Dec 2026 09:17 UTC.

The planning specification and the first-days task list were written on 13 Dec 2026, before the window opened at 14 Dec 2026 16:00 UTC. They are kept in [`docs/pre-window/`](docs/pre-window/), edited once on 19 Dec as described in [`PRE_WINDOW.md`](docs/pre-window/PRE_WINDOW.md).

The code was written with an AI coding agent working from that plan; tests and CI checks gate every change.

The idea of a capped buying agent continues an earlier project by the same author, [Autumn](https://github.com/furkan3152/AUtumn) on Celo; all Bondfire code was written inside the window.

## Licence

[MIT](LICENSE). Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
