# Mainnet

How Bondfire went to Stellar mainnet: the real assets and pool it uses, how each was verified, what the deployment costs, and the exact steps. **The contracts were deployed on 2026-12-22** ([IDs](DEPLOYMENTS.md#mainnet)), for 104.97 XLM. The figures and check output below are from 20 to 22 Dec, before the deploy, when everything that touched mainnet was a read or a simulation.

The deployment is one reviewed command, `npx tsx scripts/deploy.ts --network mainnet --confirm`, run by the owner with a deployer account the owner funds. Without `--confirm` the same command only checks, estimates and prints the plan.

**What exists after the deploy, and what does not.** The deploy puts six wasm and five contracts on mainnet: the two verifiers, the swap guard, the spending-limit policy and the factory. The mainnet web app and the keeper service ([`render.mainnet.yaml`](../render.mainnet.yaml)) opened the same day, and the project's own camp made the first buy ([transactions](DEPLOYMENTS.md#mainnet)). The whole path had been [rehearsed on testnet](#rehearsal) against the mainnet pool's code. The runbook below is kept as it was followed.

## Honest limits

- **New and not audited.** The contracts have unit and integration tests and a reproducible build, and no external audit. Use small amounts only. On chain, the factory caps every camp's keeper at 100 USDC per 120,960 ledgers (`max_weekly_limit`; 7 days at 5 seconds per ledger), whatever plan the owner signs; deposit caps per camp are enforced by the app, not by the contracts.
- **The issuers can freeze and claw back.** Etherfuse's USTRY issuer has `auth_revocable` and `auth_clawback_enabled` set: Etherfuse can freeze USTRY in any account, a camp included, and take it back. While the bonds are frozen the camp stays readable and its USDC can still be taken out ([rehearsed](#rehearsal)). Circle's USDC issuer has `auth_revocable` set (it can freeze) and no clawback. Read from Horizon, below.
- **The entry wallet is not post-quantum.** Money on its way into or out of a camp passes through the owner's entry wallet, an ordinary Ed25519 Stellar account.
- **The pool and the feed belong to others.** Aquarius can pause or upgrade its pool (`kill_swap`, `commit_upgrade`); the keeper checks the pool's wasm hash before each buy. RedStone can upgrade its feed; no Bondfire contract reads it (NAV is used off-chain only), but the keeper buys nothing without a fresh one.
- **A small camp can cost more than it earns.** The owner pays a network fee each month to renew the pass, and about 5 XLM stay in the entry wallet. See [What an owner pays](#what-an-owner-pays).
- **Keeping the contracts alive costs XLM, and nobody is assigned to pay it yet.** From about 21 Apr 2027 a take-out can cost about 66 XLM or more. See [Upkeep](#upkeep).
- **No global off switch on chain.** The vault, factory and verifiers have no admin and no upgrade function. Pausing is per camp (revoke the keeper) or by stopping the keeper service; see "Pause and exit".

## Verified mainnet addresses

Pinned in [`config/mainnet-inputs.json`](../config/mainnet-inputs.json). `npx tsx scripts/mainnet-check.ts` re-checks every value read-only, with no key, and the deploy script runs the same check first and stops on any difference. The authority for each asset is its issuer: the issuer account on Horizon (home domain and all four authorization flags, each pinned), the issuer's own `stellar.toml`, and the asset contract ID derived from `code:issuer`. The StellarExpert Top 50 list is a ranking that changes; the check reads it and prints a `warn` line if an asset drops out of it or the list cannot be read, but does not stop. A listed entry with a different contract would stop it. The pool's token order is pinned too (`usdcIdx` 1, `ustryIdx` 0, as in SPEC 3.9) and checked against `get_tokens`.

| Item                         | Value                                                            | Source                                                                                                                                                                                                                                                                                                                                                                                               | Read-only mainnet check                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Circle USDC                  | `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`  | The issuer's own [`circle.com/.well-known/stellar.toml`](https://circle.com/.well-known/stellar.toml) lists it; the issuer account's `home_domain` is `circle.com`; the StellarExpert Top 50 asset list (SEP-42) lists it                                                                                                                                                                            | Horizon issuer flags: `auth_required` false, `auth_revocable` true, `auth_immutable` false, `auth_clawback_enabled` false                                                                                                                                                                                                                      |
| USDC SAC                     | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`       | Derived from `code:issuer` and the mainnet passphrase; the same contract in the asset list                                                                                                                                                                                                                                                                                                           | `name()` = `USDC:GA5Z…KZVN`, `decimals()` = 7                                                                                                                                                                                                                                                                                                  |
| Etherfuse USTRY              | `USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC` | The issuer's own [`etherfuse.com/.well-known/stellar.toml`](https://etherfuse.com/.well-known/stellar.toml) lists it (`Etherfuse USTRY`, anchored to US Treasury Notes); `home_domain` `etherfuse.com`; in the asset list                                                                                                                                                                            | Horizon issuer flags: `auth_required` false, `auth_revocable` true, `auth_immutable` false, `auth_clawback_enabled` **true**                                                                                                                                                                                                                   |
| USTRY SAC                    | `CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR`       | Derived from `code:issuer`; the same contract in the asset list                                                                                                                                                                                                                                                                                                                                      | `name()` = `USTRY:GCRY…MYWC`, `decimals()` = 7                                                                                                                                                                                                                                                                                                 |
| Aquarius USTRY/USDC pool     | `CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA`       | Listed by the Aquarius router for the pair (`get_pools`)                                                                                                                                                                                                                                                                                                                                             | wasm `ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5`; `pool_type` `constant_product`; fee 30 (0.30%); swaps not killed; `get_tokens` = [USTRY SAC, USDC SAC], so `ustry_idx` 0 and `usdc_idx` 1; both reserves and both SAC `balance(pool)` above zero                                                                      |
| Aquarius router              | `CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK`       | Aquarius [addresses and networks](https://docs.aqua.network/developers/reference/addresses-and-networks) ("AMM router", mainnet); the testnet router listed on the same page is the one `config/testnet.json` uses                                                                                                                                                                                   | `get_pools([USTRY SAC, USDC SAC])` returns the pool above (one pool for the pair)                                                                                                                                                                                                                                                              |
| RedStone USTRY feed (SEP-40) | `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`       | RedStone's repository, [`redstone_sep_40-id.mainnet`](https://github.com/redstone-finance/redstone-oracles-monorepo/blob/main/packages/stellar-connector/deployments/stellarMultiFeed/redstone_sep_40-id.mainnet) and the `USTRY` entry of its Stellar relayer manifest; Stellar's [oracle providers page](https://github.com/stellar/stellar-docs/blob/main/docs/data/oracles/oracle-providers.mdx) | wasm `5700be217a7b5d91324bdc529fd1e8047c275647c9c576aaa5a2ca46f64fd04a`; `lastprice(Stellar(USTRY SAC))` positive; older than `NAV_MAX_AGE` (36 h) is a warning. The same contract gives XLM's price (`lastprice(Stellar(XLM SAC))`), pinned as `xlmPrice`: a reading over an hour old, or one more than 3% from Horizon's quote, is a warning |

The sources were read on 20 Dec 2026 (the RedStone and Stellar docs files from their `main` branches, the Aquarius page as served that day). The pool and feed wasm hashes are the ones pinned before the build (SPEC 3.9) and re-read on 15 Dec ([DESIGN.md](DESIGN.md), "Mainnet state").

Evidence: the output of `npx tsx scripts/mainnet-check.ts` on 22 Dec 2026 at 07:45 UTC, unedited:

```text
mainnet check, read-only, 2026-12-22T07:45:18.099Z
ok  RPC https://mainnet.sorobanrpc.com: mainnet passphrase, ledger 66126824, protocol 30
ok  asset list https://api.stellar.expert/explorer/public/asset-list/top50 (StellarExpert Top 50, 50 assets) read
ok  USDC issuer GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN (Horizon): home_domain circle.com, auth_required false, auth_revocable true, auth_immutable false, auth_clawback_enabled false
ok  USDC https://circle.com/.well-known/stellar.toml lists USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
ok  USDC asset list entry USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN -> CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75
ok  USDC SAC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: derived from code:issuer, on chain, name() USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN, decimals() 7
ok  USTRY issuer GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC (Horizon): home_domain etherfuse.com, auth_required false, auth_revocable true, auth_immutable false, auth_clawback_enabled true
ok  USTRY https://etherfuse.com/.well-known/stellar.toml lists USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC
ok  USTRY asset list entry USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC -> CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR
ok  USTRY SAC CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR: derived from code:issuer, on chain, name() USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC, decimals() 7
ok  pool CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA: wasm ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5, constant_product, fee 30/10000, swaps open, tokens [CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR, CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75] (usdc_idx 1, ustry_idx 0), reserves 1015233.1516985 USTRY, 1099476.2731627 USDC
ok  USDC SAC balance(pool) 1099484.3784185
ok  USTRY SAC balance(pool) 1015235.5354103
ok  router CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK get_pools([pair]) lists the pool (1 pools for the pair)
ok  RedStone feed CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF: wasm 5700be217a7b5d91324bdc529fd1e8047c275647c9c576aaa5a2ca46f64fd04a, USTRY NAV 1.0843520, 28925 s old
ok  RedStone feed XLM (CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA): 0.1101259 USD, 326 s old; Horizon quotes 100 XLM at 11.0154300 USDC
all mainnet inputs match config/mainnet-inputs.json
```

## Prices and services the app and the keeper read

Read on 21 and 22 Dec 2026, read-only.

- **NAV feed.** RedStone updates the USTRY price every 12 hours, weekends included: `resolution()` is 43,200 s and `prices()` shows one update every 12 h from Fri 18 to Mon 21 Dec, so an age of 29,000 s is normal. The code refuses a price older than 36 h (`NAV_MAX_AGE`): three missed updates, not a weekend or a holiday. A refused or unreadable price does not block a take-out (the bonds and the USDC still leave the camp; only the automatic sale waits, and the owner can still hold `Hold to sell at $X`), stops the keeper: it buys nothing until it reads a fresh NAV (`nav_stale`), and it pays at most the NAV plus 1% (`price_above_nav`). In the deploy script it is a warning, not a stop.
- **XLM price.** The entry wallet converts at Horizon's quote only when that is within 3% of the XLM price on the RedStone feed, at most an hour old. On 22 Dec the two were 0.03% apart. Otherwise nothing is converted and the XLM waits.
- **Selling the bonds back.** 23 USTRY was quoted 24.8318 USDC by the Aquarius pool and 24.9333 by the classic DEX; the automatic sale's minimum, NAV less 0.5%, was 24.8142. The pool passes that minimum by only 0.07% (its 0.30% fee and a price 0.13% under the NAV use the rest), so if the pool's price falls a little more the sale depends on the DEX route. When both are below the minimum nothing is sold and the owner is offered the current price (on 28 Dec the classic DEX quoted 24.9495 for the same 23); `npm run exit` keeps the bonds unless the owner names a lower minimum with `--sell-at-least` ([EXIT.md](EXIT.md#selling-below-the-usual-minimum)).
- **Buying.** The pool quotes 1 USDC and 25 USDC at the same price to four decimals (1.0862, 0.17% above the NAV). The keeper's smallest buy is 1 USDC.
- **Fees.** Soroban inclusion fee: 200 stroops at the 90th percentile and at the 99th. Classic: 100 and 200; the app offers 1,000.
- **RPC.** `https://mainnet.sorobanrpc.com` allows browser requests from any origin and answered 150 requests at ten at once and 72 pool quotes at six at once without a refusal. The second choice is `https://soroban-rpc.mainnet.stellar.gateway.fm`, run by someone else, also listed in the Stellar docs, which passed the same two tests; it states a limit per IP address. The deploy script takes it with `--rpc`, and so does `npm run exit`. The web app uses only the first.

## Cost estimate

From the dry run of 22 Dec 2026 (`npx tsx scripts/deploy.ts --network mainnet`), in XLM.

| Step                                                                        | Most it can be charged | How it was obtained                                                                                                                                                                                  |
| --------------------------------------------------------------------------- | ---------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload `bondfire_verifier_ml_dsa_65` (2,462 bytes)                          |                 3.0269 | mainnet simulation                                                                                                                                                                                   |
| Upload `bondfire_verifier_lms` (6,701 bytes)                                |                 9.9982 | mainnet simulation                                                                                                                                                                                   |
| Upload `bondfire_swap_guard` (21,698 bytes)                                 |                25.2867 | mainnet simulation                                                                                                                                                                                   |
| Upload `multisig_spending_limit_policy_example` (16,363 bytes)              |                15.8291 | mainnet simulation                                                                                                                                                                                   |
| Upload `bondfire_vault` (47,274 bytes)                                      |                56.0914 | mainnet simulation                                                                                                                                                                                   |
| Upload `bondfire_factory` (6,871 bytes)                                     |                10.2596 | mainnet simulation                                                                                                                                                                                   |
| Instantiate the two verifiers, the swap guard and the spending-limit policy |            0.0312 each | testnet simulation x 2.402                                                                                                                                                                           |
| Instantiate the factory                                                     |                 0.2068 | testnet simulation x 2.402                                                                                                                                                                           |
| **Deployment total (paid by the deployer)**                                 |             **120.82** | plus the deployer's 1 XLM minimum balance and about 0.0011 XLM of extra inclusion fees: the script refuses below **121.83**; later the same day, with testnet's rent price higher, 123.99, see below |

**What will really be charged: about 105 XLM.** The simulation adds a margin to the rent, and the network gives back what is not used when the transaction lands. In the rehearsal every upload and instantiation was charged 81 to 87% of its maximum (uploads 87%). The account still has to hold the maximum while it signs.

| Step of the team camp                                         | Expected charge | New ledger bytes |
| ------------------------------------------------------------- | --------------: | ---------------: |
| Deploy the camp (entry wallet pays)                           |          0.3968 |      2,356 bytes |
| Grant the keeper's pass (entry wallet pays)                   |          0.5737 |      3,480 bytes |
| First USDC sweep into the camp (entry wallet pays)            |          0.0381 |        224 bytes |
| First keeper buy (the keeper's fee account pays)              |          0.0921 |        600 bytes |
| Take out one asset, revoke the pass (entry wallet pays), each |  0.003 to 0.005 |         72 bytes |
| Trustlines, conversion, sale on the DEX, send to an exchange  |  0.0001 or less |                - |

These are the estimates of 22 Dec, not bounds; what the first camp was charged is in [DEPLOYMENTS.md](DEPLOYMENTS.md#mainnet). They come from the rehearsal with the final contracts. The bytes are those of new entries and of the entries that grow: a pass adds 480 bytes to the camp's own entry, a first buy 80 to the spending limit's. (An earlier version of this table left the growth out and read 0.4937 for the pass and 0.0787 for the buy.) A pass can be charged up to about 0.67 XLM, which the 7 XLM the app asks for covers. They replace the figures of 20 Dec (0.53, 2.49, 0.22 and 3.70 XLM), which scaled the whole testnet rent by a bound and were up to 47 times too high.

**Method.** Nothing was signed or submitted on mainnet.

- **Uploads** are simulated on mainnet with the release wasm, from a source account that does not exist, and assembled the way the deploy script assembles them. Almost all of the figure is rent for the code entry, paid up front for mainnet's minimum lifetime of a new entry (2,073,600 ledgers, about 120 days).
- **Contract instantiations** cannot be simulated on mainnet before their wasm is there, so they are simulated on testnet against the same wasm, and the whole fee is multiplied by the rent bound factor. If testnet cannot be read on the day, the script uses 0.5 XLM per instantiation instead, prints why, and goes on.
- **Rent bound factor**, measured at run time: `max(1, persistent ratio, temporary ratio) x price ratio`, each mainnet over testnet. The minimum lifetimes are 2,073,600 and 120,960 ledgers for persistent entries (ratio 17.1) and 17,280 and 720 for temporary ones (ratio 24). The price ratio is measured on one ledger entry that is identical on both networks, the Aquarius pool code `ba2e2579…`: 0.1300 on 20 Dec, 0.1074 on 21 Dec, 0.1001 on the morning of 22 Dec, 0.0105 twenty minutes later (testnet's rent price rises with its state size, steeply above its target, then 7 GB).
- **The team camp and the keeper buy** come from real transactions of the [rehearsal](#rehearsal): what each was charged that is not rent, plus rent at mainnet's price for the bytes of the entries it created and of those that grew. The rent price is read from mainnet's settings: 1,000 stroops per KB, its floor, at mainnet's state size (1.62 GB on 22 Dec); over the network's rent rate denominator of 1,215, so one stroop keeps 1,244 bytes for one ledger. Two checks: the same formula gives the rent the testnet transactions were charged within 3%, and a mainnet simulation of 1 USDC sent to a new contract address asks for at most 0.0550 XLM, close to the formula's rent for that entry plus the extension of the sender's, with the simulation's 15% margin.
- The rent of a new mainnet camp is cheaper than testnet's by more than the price: testnet's new entries live 7 days and the contracts extend them to 30 or 90 at once, while mainnet's start with 120 and need no extension.

The dry run stops with an error now that `config/mainnet.json` is complete. In a dry run on the day of a deploy the uploads should read as above to the second decimal; the instantiation lines about 0.03 and 0.21, or up to 0.5 each while testnet's rent price is high. They are simulated on testnet, and from 09:45 UTC on 22 Dec they rose with it: `needed` read 122.89 XLM at 10:06, 123.57 at 10:18 and 123.99 at 11:12, with all five lines at the 0.5 cap. That is the most it can read while mainnet's own prices stay as they are. What is really spent does not change: about 105 XLM. With `--confirm`, each upload is refused before signing when its fee is more than 25% above its line, and an instantiation when it is also above 0.5 XLM (`feeRefusal` in `scripts/deploy-steps.ts`).

## Rehearsal

On 21 Dec 2026 the mainnet paths were run on testnet against the mainnet pool's code, with `scripts/rehearsal.ts` (throwaway accounts, no secret needed; `npx tsx scripts/rehearsal.ts setup --dir <new directory outside the repository>`, then the other stages in the order of its header).

What was the same as mainnet: the pool's wasm (`ba2e2579…`, uploaded on testnet by others with the same hash), the deploy steps (`scripts/deploy-steps.ts`, the code the mainnet deploy runs), Circle's testnet USDC, a classic bond asset with the USTRY issuer's flags (revocable, clawback enabled) behind its asset contract, the entry wallet and the keeper with their mainnet configuration, and the real mainnet NAV feed. What was not: the bond is `RHRSL`, a worthless token made for this; the pool was set up directly, because Aquarius' testnet router creates pools from other code; rent prices and lifetimes are testnet's.

**Run again on 22 Dec with the code that will be deployed.** The tables below are the run of 21 Dec, whose guard had the [gap closed on 22 Dec](THREAT_MODEL.md#a-gap-found-before-mainnet) and whose vault knew only a weekly limit. On 22 Dec, after the last change to the contracts, every stage was repeated over a new pool, bond and factory, and ended the same way: the deploy, with every wasm uploaded anew (the vault [`43174d3c…`](https://stellar.expert/explorer/testnet/tx/43174d3cb62be6709ea545ed6507627a59f31fbbd35c558692e0e9de22ae5f4a), the factory [`bfeea80c…`](https://stellar.expert/explorer/testnet/tx/bfeea80c50aa4eac0e46f0cebfa6b3655171941b31a9d78619e732202c863eac); 11 transactions, 61.31 testnet XLM; not stopped half way this time), a camp's pass for 20 USDC a week ([`c380a7a2…`](https://stellar.expert/explorer/testnet/tx/c380a7a2da12fa7b71c10dc90fb43561dcf01b601cf9337a7c40069ad1f59a72)), a keeper buy under the NAV limit ([`8ce06129…`](https://stellar.expert/explorer/testnet/tx/8ce061294d2a2b218404b405c3055128f2d1492ca40fd1e4ec95c3f65548bf8c)), the revoke ([`06f1cf8d…`](https://stellar.expert/explorer/testnet/tx/06f1cf8d26ad760b38e69f6b863367d0cd78ab8931440bc91f7134d21d6e6e9d)), the sale and the send with a memo ([`536999ae…`](https://stellar.expert/explorer/testnet/tx/536999ae10f4fa7e743beef1d1ab76ea42b0907f8ae6e9594b73d9de6c6662b9)), the freeze and the clawback ([`147cf215…`](https://stellar.expert/explorer/testnet/tx/147cf21530b1d060a3035565220243dbfbd8b2ff1e31ec1659559ee8611223b8)), and `npm run exit` ([`87c526bf…`](https://stellar.expert/explorer/testnet/tx/87c526bf4b32e2da9ef38f1a23c6c35008c89d2b109d6ce019a360bb41a54b4b)). One difference: testnet's rent price rose about tenfold during that hour, so a pass cost 5.7 to 11.0 testnet XLM and a first buy 8.4 to 16.1. A camp funded with the 7 XLM the app asks for on mainnet stopped before its pass (`Add at least 2.94 XLM to your entry wallet. Nothing was signed.`), and the run was finished with entry wallets given 400 XLM more. Mainnet's price did not move; what happens if it does is under [Upkeep](#upkeep).

**While testnet's rent price stays this high, `rehearsal.ts deploy --fresh-code` cannot run.** One transaction can offer at most 429.4967295 XLM (a 32-bit number of stroops), and at about 10:20 UTC on 22 Dec a new upload of the vault's code would have cost 1,108 testnet XLM and the swap guard's 500. The script stops in its estimates, before anything is signed. So a changed contract could not be tried on testnet until the price falls; code that is already there still works. Mainnet's largest upload is 56.09 XLM.

| Contract               | Address on testnet                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool, mainnet code     | [`CCGC6477K2FE4MR4R37TSLSYBPDWDI2CUUMULPHX4D4N6I7CIR43OFVU`](https://stellar.expert/explorer/testnet/contract/CCGC6477K2FE4MR4R37TSLSYBPDWDI2CUUMULPHX4D4N6I7CIR43OFVU) |
| `RHRSL` asset contract | [`CCBJNM6CD5ZOGERAPJ27DFHPNZND2E6UWB3URWM5236SKRUVLLY62ANQ`](https://stellar.expert/explorer/testnet/contract/CCBJNM6CD5ZOGERAPJ27DFHPNZND2E6UWB3URWM5236SKRUVLLY62ANQ) |
| Factory over that pool | [`CBCHVNBWWMNWLWXKL3B26X35TH36OQGKZ6AKO633DJ3AZSP4SDYZG7HQ`](https://stellar.expert/explorer/testnet/contract/CBCHVNBWWMNWLWXKL3B26X35TH36OQGKZ6AKO633DJ3AZSP4SDYZG7HQ) |

**The deploy, killed twice.** Each wasm got a random custom section, so the uploads were new and really paid for. The process was killed 4.5 s after the second upload and 3.5 s after the third contract; both times the next transaction had already landed without being recorded. Each rerun found it on chain, paid nothing twice and went on; the third run finished and read the factory back. Before that, estimates at half the real fee were refused before signing. In all, 11 transactions, 55.25 testnet XLM.

| Step (testnet transaction)                                                                                                                                                | Charged, XLM |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: |
| Upload the vault [`363983ad…`](https://stellar.expert/explorer/testnet/tx/363983ad74509469ab7fe81ef9fef85f0f120737b0c1786cf66da5f8077c55fe)                               |      24.9719 |
| Deploy a factory [`18803aff…`](https://stellar.expert/explorer/testnet/tx/18803affa718d3c6e8199406b4602afc064aef51e5a6ea2ea73a5d5e244e5359)                               |       0.0689 |
| Send the deployer's leftover back, with a memo [`531b5dcb…`](https://stellar.expert/explorer/testnet/tx/531b5dcb65ff1e53ad8b298c3c1831eb6738aa2136ed1c80cbb965222ba32699) |       0.0000 |

**A camp from start to end.** One camp, with the mainnet configuration; its entry wallet `GAEG…F4J5` was funded with 8 XLM, what the app asked for before these fees were known (now 7).

| Step (testnet transaction)                                                                                                                                                       | Charged, XLM |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: |
| Trustlines for USDC and the bond [`0ba2fe2e…`](https://stellar.expert/explorer/testnet/tx/0ba2fe2e063c14e5a6cb815ac067d419f8cefae4771dcf64a217bc6a5761bc7c)                      |       0.0000 |
| Deploy the camp [`abbb6a39…`](https://stellar.expert/explorer/testnet/tx/abbb6a39f0ed5687e504cc49ccebbfb04cf5326d031ff7dfbd146e6ebd5a165a)                                       |       0.2177 |
| Grant the keeper's pass [`461f9e7f…`](https://stellar.expert/explorer/testnet/tx/461f9e7fc18cba5fb37c9758b5b992244de6bc7f8df286348c49ebba0dda4a2c)                               |       1.0081 |
| Sweep USDC into the camp [`48f5ef5c…`](https://stellar.expert/explorer/testnet/tx/48f5ef5c9da361b12e412157b5c0feaf5a50acc72baa83b19f854b3c40b3d8c6)                              |       0.0875 |
| Keeper buys 20 USDC of bonds in the mainnet pool code [`babcd2a1…`](https://stellar.expert/explorer/testnet/tx/babcd2a12e4ddfc9f15013dcb26f56a25566d5f58eb7fdfe92f04c49ce92e27c) |       1.5710 |
| Revoke the pass [`3fcb44aa…`](https://stellar.expert/explorer/testnet/tx/3fcb44aad4a8602659662942fb4ee18a4b599bd87420f12aa29e112524312cc4)                                       |       0.0051 |
| Take out as bonds [`2cc2e23a…`](https://stellar.expert/explorer/testnet/tx/2cc2e23a89e5bf3d5f7dd0e2b848a0e533eb426e3ef2771fdd3658cfe0b5e162)                                     |       0.0035 |
| Take out as USDC [`0df2dbe9…`](https://stellar.expert/explorer/testnet/tx/0df2dbe9a9dcf8af6bdcfa86efdc700074a8026a8b06a03020cad88bb92fe34b)                                      |       0.0035 |
| … sold on the classic DEX [`48ceb7c5…`](https://stellar.expert/explorer/testnet/tx/48ceb7c5c66297802aa04687c5d3841f519c16b3448e365e58cb168cc45b02d9)                             |       0.0000 |
| … sent to an account that needs a memo [`0665b137…`](https://stellar.expert/explorer/testnet/tx/0665b1377a8d8c19a375a1f9768c72cab53a0e68298a12f21e9d1d6395844a51)                |       0.0000 |

**`npm run exit` on a second camp.** This camp's keys and network name were the testnet ones, because the script reads the rehearsal's record as a testnet deployment; the pool, the bond and the contracts were the same. Its entry wallet is `GBUN…P7C4`.

| Step (testnet transaction)                                                                                                                                | Charged, XLM |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: |
| Deploy the camp [`b9e19a8f…`](https://stellar.expert/explorer/testnet/tx/b9e19a8fcc41f1fc89851a7d67bc03c6d7516deed1f532be80276cf62147bae8)                |       0.2182 |
| Grant the keeper's pass [`fa7cfd7e…`](https://stellar.expert/explorer/testnet/tx/fa7cfd7e1761d2bee93937c3f2bb0b4103e6423e455683ab8d3145c323b02513)        |       1.0104 |
| Sweep USDC into the camp [`2f3312fe…`](https://stellar.expert/explorer/testnet/tx/2f3312fea69d63b1746e1a34ce48d4d2c75427d97bde493e0ffbf05bd313309d)       |       0.0877 |
| Keeper buys 20 USDC of bonds [`785791c2…`](https://stellar.expert/explorer/testnet/tx/785791c23cfc9b190c4de010e145d0a3daaf47f4ff0f0026a28a3dde1fcd70b9)   |       1.5745 |
| Exit: the bonds leave the camp [`9fb8426c…`](https://stellar.expert/explorer/testnet/tx/9fb8426cd44adc9f3444bbc52c7223373b61c84941e829f8c0c5668e949201c1) |       0.0035 |
| … sold [`e502ab28…`](https://stellar.expert/explorer/testnet/tx/e502ab281b3d50bbd01bd128a3d570a2a5ef3e3553beaeee6c50c413d630cd0b)                         |       0.0000 |
| … sent with a memo [`2dd8bf2e…`](https://stellar.expert/explorer/testnet/tx/2dd8bf2e8a3fcd470b0cb90d8712081513ef1b8db7c0ddbd5f4f6c5bc58987bb)             |       0.0000 |

Refused, as they must be: with the pool's price more than 5% higher the keeper skipped the camp (`price_above_cap`), and the same buy sent without the keeper's own check was refused by the swap guard (contract error 5205); a send without a memo to an account that requires one; a buy after the pass was revoked.

**The issuer freezes or claws back.** With the camp's bonds frozen ([`e7492d06…`](https://stellar.expert/explorer/testnet/tx/e7492d06ff27417056019dc3a04c0f837cd4409c995188eefafaf49c83bef086)):

- the camp stays readable and shows its bonds;
- the bonds cannot leave (asset contract error 11) and the keeper cannot buy more; its attempt fails in simulation and costs nothing;
- the owner can still revoke the keeper and take the USDC out ([`5011bd30…`](https://stellar.expert/explorer/testnet/tx/5011bd30a8e05075eb2fee5c9f301397ad65085c3f3263054f978ced4236197f); with `npm run exit`, [`b4157ce6…`](https://stellar.expert/explorer/testnet/tx/b4157ce6a95b0d6f1f6fb8d20ddb11596ee44fd2e3dc917b02268de6fb96d114)). The rehearsal found that the app and the exit script stopped at the frozen bonds and left the USDC behind; both now take out what is not frozen and say what stays. A camp that holds only frozen bonds gets the sentence `The issuer has frozen this money. It cannot be moved now.` in the app, and the sheet offers the take-out again by itself once the freeze is lifted (seen in a browser, on testnet);
- after the issuer lifts the freeze everything works again.

A clawback of 5 bonds from the camp ([`cc72a499…`](https://stellar.expert/explorer/testnet/tx/cc72a499f4fb9bb5cb86c1690a5806eff38951dff1d34724318aee373dfd327d)) needed no signature of the owner and lowered the camp's balance by exactly 5; the rest could be taken out ([`816a9e4d…`](https://stellar.expert/explorer/testnet/tx/816a9e4d457ba45b7a9dada7ad66dddec4114820d620a66a55531eee536fd6b1)).

## What an owner pays

Network fees of the first mainnet camp, 22 Dec 2026 ([transactions](DEPLOYMENTS.md#mainnet)). Bondfire takes no fee.

| What                                  | XLM                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| Make the camp, once                   | 0.3978                                                                                   |
| Sign the first pass                   | 0.5753                                                                                   |
| Move money into the camp, each time   | 0.0383                                                                                   |
| Take out, each asset                  | 0.0035 while the shared code is alive; see [Upkeep](#upkeep) for after about 21 Apr 2027 |
| Renew the pass, about 13 times a year | **not measured on mainnet yet**                                                          |
| Stays in the entry wallet, not spent  | about 5: 2 of reserve that Stellar requires and 3 kept for fees                          |

**Renewals.** A pass runs 28 days unless the owner picks another end. The closest measurement is a plan change on testnet, charged 0.4918 XLM where the first pass had cost 1.1584, so 42% ([COSTS.md](COSTS.md#each-step-of-a-camp)). If a mainnet renewal costs between 42% and 100% of the first pass, a year of renewals is 3.2 to 7.5 XLM, or 0.35 to 0.82 USD at 0.1101 USD per XLM (22 Dec, above). That is 7 to 16% of a 5 USD camp each year and 1.4 to 3.3% of a 25 USD one. **On a camp of a few dollars the fees can be more than the bonds earn.** At the 3.65% a year that Etherfuse's price service gave for USTRY on 23 Dec 2026 (`https://api.etherfuse.com/lookup/bonds/cost`, `current_basis_points` 365), a camp earns the renewals back from 0.35 / 0.0365 = 9.6 USD to 0.82 / 0.0365 = 22.5 USD.

**The 5 XLM.** Neither the app nor `npm run exit` sends them out or closes the entry wallet. They stay the owner's: `npm run exit -- --write-entry-key` gives the key for any other Stellar wallet ([EXIT.md](EXIT.md)).

## Upkeep

Soroban archives an entry whose time to live runs out. The vault and the factory extend their own code and instance (to 30 days, when below 29) each time they are called. The two verifiers, the swap guard and the spending-limit policy never extend their code or instance, so on mainnet they would end about 120 days after the deploy (the minimum lifetime of a new entry, 2,073,600 ledgers): for a deploy on 22 Dec 2026, about 21 Apr 2027.

| Item                                                                                  | Figure                                                                                                                                                                                                                                                   | Who pays                                                                                                                                  |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Keeping the six code entries alive                                                    | on the order of 100 XLM per 120 days at today's rent price (what the uploads should be charged, almost all of it rent for that period)                                                                                                                   | **nobody is assigned**; not part of the deployment budget                                                                                 |
| Extending them: `npx tsx scripts/extend-ttl.ts --network mainnet`                     | prints each entry's end and the fee of each extension; sends only with `--confirm`, paid by the deployer key. Dry run of 23 Dec 2026 with `--ledgers 3000000`: at most 54.79 XLM to move all 11 entries from 21 Apr to about 14 Jun 2027                 | whoever runs it                                                                                                                           |
| If nobody extends: the first transaction that needs an archived entry must restore it | the rent again, at the price of that day, paid by that transaction's fee payer (estimate at today's price from the upload lines: about 44 XLM for the first keeper buy, about 13 XLM for the first owner action, up to about 66 XLM for an owner's exit) | the owner's entry wallet. The hosted keeper refuses a fee over its daily cap (10 XLM), so it stops buying until someone restores the code |

**The price can rise.** Mainnet's rent price is at its floor, 1,000 stroops per KB, while the network's stored contract state is under 2.0 GB; it was 1.62 GB on the morning of 22 Dec, 1.68 GB that evening and 1.72 GB on the morning of 23 Dec. Above that it climbs: at 2.5 GB it would be 5.5 times higher (and far steeper past the network's target of 3.0 GB), so an owner's exit that must restore everything would cost about 360 XLM instead of 66. So one person should be named to run the extension before 1 Apr 2027, and earlier if the state nears 2.0 GB. **Nobody is named yet.**

**The daily check.** The `upkeep` workflow runs `npx tsx scripts/check-upkeep.ts`, which only reads. It fails when an entry has under 60 days left (so from about 20 Feb 2027) or the stored state passes 1.9 GB. It warns; it does not pay. Whoever pays runs `npx tsx scripts/extend-ttl.ts --network mainnet --ledgers 2073600` to see the price and adds `--confirm` to send; the script's default of 1,000,000 ledgers is only about 58 days. GitHub switches off scheduled workflows in a public repository after 60 days without activity, so in a quiet repository look at the date of its last run.

The owner's entry wallet keeps a 3 XLM fee float, so in a camp that is already running an owner action that has to restore code needs more XLM first. The restore shows up only in the fee of the signed request: one leaf is used, nothing is sent, and the app says `Add at least … XLM to your entry wallet for the fee, then try again. Nothing was sent.` That XLM is not converted or carried into the camp. Nothing is lost. A new camp is different: until its first pass is signed the whole deposit waits in the entry wallet as XLM, so there is enough to pay the restore from it. The app asks before it signs any fee over 2 XLM; on mainnet `npm run exit` stops at such a fee and prints it, and `--max-fee <XLM>` pays it ([EXIT.md](EXIT.md#if-it-needs-more-xlm)). The per-action figures are arithmetic from the upload lines, not simulated restores. On testnet the same script runs daily in the `testnet` workflow (`npm run extend:testnet`); its first run, on 21 Dec 2026, extended 13 entries for 302.45 testnet XLM, to about 17 Feb 2027. Two paths of the script have not been run yet: restoring an archived entry (none was archived) and sending on mainnet, where only the dry run has been made (23 Dec 2026).

## Runbook

Run from a clean checkout of the reviewed commit. No secret is ever written into the repository.

| Account                                | Send                  | What it pays                                                                                                                                                                                                                                        |
| -------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployer (step 3)                      | `needed` + 5 XLM: 129 | the deploy; about 105 are spent and about 23 go back to the owner in step 9                                                                                                                                                                         |
| Keeper's fee account (step 7)          | 5 XLM                 | about 0.1 XLM per camp's first buy; it stops at a floor of 2 XLM                                                                                                                                                                                    |
| Entry wallet of the team camp (step 8) | 7 XLM + savings       | 7 XLM is what the app asks for: 2 XLM of reserve, a 3 XLM fee float that stays, the camp and the pass. What is sent on top is converted: on 21 Dec 10 XLM gave 1.11 USDC, so 5 USDC of savings is about 45 XLM. The camp limit is 25 USD on mainnet |

**Stop points.** Nothing costs anything before step 5 sends XLM to the deployer, and nothing is on chain for good before `--confirm` in step 6. Stop and look, do not work around it, when: a check line is not `ok` (a `warn` line is for reading); `needed` is above 130 XLM; the plan names another pool, asset or limit than this page; an upload is refused for its fee.

### 1. Check the build

```sh
npm ci --ignore-scripts
scripts/build-contracts.sh --check    # expected: wasm/ matches a fresh build
npx tsx scripts/mainnet-check.ts      # expected: all mainnet inputs match config/mainnet-inputs.json
npx vitest run scripts                # expected: every test passes
```

If the check says `pool wasm hash is …`, Aquarius has upgraded its pool (it upgraded the testnet pool Bondfire uses between 15 and 21 Dec 2026). Do not deploy: read the new code first.

### 2. Start the mainnet service and take its agent key

The service of [`render.mainnet.yaml`](../render.mainnet.yaml) makes its own keys and publishes the public halves before any contract exists ([how](../packages/practice/README.md)). Create it from that blueprint, leave `KEEPER_BUYS` empty, then:

```sh
mkdir -p ~/.config/bondfire
curl -sSf https://<service>/agent.pub > ~/.config/bondfire/mainnet-agent.pub
curl -sSf https://<service>/healthz    # expected: "deployment":"none", agent.keyHash, feePayer.address
```

The deploy needs this file: `--confirm` refuses to start without it, because a finished `config/mainnet.json` cannot be deployed again to add the key.

### 3. Make the deployer key

It lives only in the home directory of the machine that deploys, readable by its user alone. The command prints the public key and refuses to overwrite an existing file.

```sh
(umask 077; npx tsx -e 'import { Keypair } from "@stellar/stellar-sdk"; import { writeFileSync } from "node:fs"; const k = Keypair.random(); writeFileSync(process.argv[1], k.secret() + "\n", { mode: 0o600, flag: "wx" }); console.log(k.publicKey());' ~/.config/bondfire/mainnet-deployer.secret)
```

The script refuses a secret file inside the checkout or readable by other users, refuses the testnet deployer's key, and never makes a mainnet key itself. `BONDFIRE_MAINNET_DEPLOYER_SECRET` in the environment of the one command is the alternative.

**If this machine is lost** (a cloud container that is reclaimed, for example), the key is lost with it. That costs what XLM is on the account and nothing else: the deployer has no power over the contracts, uploaded code is found by its hash whoever paid for it, and a new key only pays the five instantiations again (about 0.3 XLM). So nothing more elaborate than this is needed: before step 5 the owner makes an own offline copy of the secret file (not in a chat, not in the repository), or does steps 5, 6 and 9 in one sitting; fund the account right before step 6, keep `config/mainnet.json` as soon as it is written, and send the leftover back right after.

### 4. Dry run

```sh
npx tsx scripts/deploy.ts --network mainnet --deployer G... --agent-public-key ~/.config/bondfire/mainnet-agent.pub
```

Reads no secret and sends nothing. Expected output, in order:

1. `wasm: every file matches wasm/SHA256SUMS`
2. the `ok` lines of the mainnet check, as above;
3. the cost estimate, as above;
4. the plan: the deployer, its balance (`account not found` until it is funded), `needed` (between 121.8 and 124.0 XLM), the six uploads with their hashes, the four shared contracts, the factory's configuration (pool `CCX2…MIA`, `usdc_idx 1`, `ustry_idx 0`, `max_weekly_limit 1000000000`), and the agent key's sha256, which must equal `agent.keyHash` of step 2;
5. `dry run: nothing was signed or sent. Add --confirm to deploy.`

If the default RPC server does not answer, add `--rpc https://soroban-rpc.mainnet.stellar.gateway.fm` here and in step 6.

### 5. Fund the deployer

Send `needed` plus 5 XLM, in one payment, to the address of step 3. The payment creates the account; no memo. Run step 4 again: `balance` must now show it.

### 6. Deploy

```sh
npx tsx scripts/deploy.ts --network mainnet --confirm --agent-public-key ~/.config/bondfire/mainnet-agent.pub
```

It repeats the checks, prints `sending real mainnet transactions in 10 s; press Ctrl-C to stop`, then sends eleven transactions: six `uploaded <name> <hash> in <tx>`, four `deployed <contract> <C…> in <tx>`, and the factory. It reads the factory back (`vault wasm and configuration read back and match`) and ends with `wrote config/mainnet.json (factory C…)` and `spent … XLM; balance now … XLM` (expected: about 105 spent, about 24 left). The eleven transactions of the rehearsal took 50 seconds, two restarts included.

**If it stops half way**, for any reason, run the same command again. The deploy of 22 Dec needed two reruns: the public RPC server had not yet seen the previous transaction and refused the next one with `txBadSeq`, which costs nothing. Uploads already on chain are skipped, every contract has an address known in advance and an existing one is checked and reused, and `needed` falls with what is done. This was rehearsed by killing the process. A transaction whose result the first run never saw is found, but its hash is then missing from `transactions` in the record; take it from the deployer's account page on the explorer.

- `config/mainnet.json` unreadable: delete it and run again with the same key.
- Key lost: delete the partial record, make a new key (step 3), fund it with the `needed` of a new dry run, run again.
- Never change `config/mainnet-inputs.json` between runs: the factory's address depends only on the deployer and a fixed salt, so one made from other inputs fails the read-back and needs a new deployer key.

**Rolling back.** Contracts cannot be removed from mainnet. Until `config/mainnet.json` is committed no app, keeper or script uses them, so not committing it is the rollback; the uploads stay paid for and are found again by a later deploy.

### 7. Check, commit, open

```sh
npm run check:mainnet              # expected: deployment on mainnet matches the reproducible build
npx tsx scripts/extend-ttl.ts --network mainnet          # read-only: when each shared contract ends
```

Commit `config/mainnet.json` at once, with the Mainnet section of [DEPLOYMENTS.md](DEPLOYMENTS.md) filled from it. Everything the deployed contracts need (the app and the keeper of the same checkout) must be pushed with it or before it. The service rebuilds: `/healthz` must name that `commit` and the same `agent.keyHash` as in step 2, and say `"deployment":"ready"`, `"open":true` and `"notBuying":"switched_off"`. Send 5 XLM to `feePayer.address`.

### 8. The team camp and the first buy

1. Open the site, create a camp, save its 24 words, send the XLM of the table above to its entry wallet.
2. Hire the keeper with a small plan, dip buying off. A pass can be signed at any time. After a buy, a new pass, or a change to another period, starts buying at that buy plus the longer of the new period and the period of the plan that made it (up to 30 days); the app shows the date. Changes within the same period apply at once.
3. Check that the camp shows the USDC, then set `KEEPER_BUYS` to `on` in the service's environment. The next loop (every 15 minutes) buys, unless `lastLoop.finished.skipped` on `/healthz` names a reason; see [When it does not buy](../packages/practice/README.md#when-it-does-not-buy).
4. Take a small amount out and send it to an exchange, with the memo, before telling anyone else to use it.

### 9. Send the leftover back

```sh
npx tsx scripts/return-xlm.ts --to <your address> --memo <memo>             # prints the amount, sends nothing
npx tsx scripts/return-xlm.ts --to <your address> --memo <memo> --confirm
```

`--no-memo` instead of `--memo` for a wallet of your own. One XLM stays on the account (its minimum balance). Keep the key only if this account is to pay the [upkeep](#upkeep), and name the person who runs it before 1 Apr 2027.

**Not prepared:** the Stellar Registry entries on mainnet (SPEC decision 23); their cost is not in the estimate.

## Pause and exit

- **Stop one camp's keeper:** the owner revokes the keeper's pass, `revoke_keeper` on the camp, signed 2-of-2 by the owner's post-quantum keys (the app's `Hold to stop the bot`). Both keeper rules are removed; the keeper can no longer buy for that camp.
- **Stop every keeper buy at once:** remove `KEEPER_BUYS` from the mainnet service, or suspend it. Even while it runs, the keeper can only swap the camp's USDC for USTRY in the pinned pool within each plan's limits and price ceiling; it cannot withdraw.
- **It stops by itself** when Aquarius changes the pool's code (`pool_wasm_changed`): nothing is bought until someone has read the new code and changed `pool.wasmHash` in `config/mainnet.json`. Take-outs do not depend on it. It also waits, without a person, while the pool asks more than the NAV plus 1% or there is no fresh NAV.
- **Owner exit, without the app or any Bondfire server:** `npm run exit -- --network mainnet --words-file <recovery file> --to G... --memo ...` moves every balance from the camp to the owner's entry wallet, sells the bonds and sends on to an exchange; see [EXIT.md](EXIT.md). It reads `config/mainnet.json`, which the deploy writes. If the shared code has been archived (see Upkeep), the exit's transactions pay its restore first.
- **The deployer** holds no power over deployed contracts: the factory and the shared contracts have no admin.
