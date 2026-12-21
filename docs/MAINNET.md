# Mainnet

How Bondfire goes to Stellar mainnet: the real assets and pool it uses, how each was verified, what the deployment costs, and the exact steps. **Nothing is deployed on mainnet yet.** No mainnet transaction has been sent and no mainnet account has been created for Bondfire; everything below that touched mainnet was a read or a simulation.

The deployment is one reviewed command, `npx tsx scripts/deploy.ts --network mainnet --confirm`, run by the owner with a deployer account the owner funds. Without `--confirm` the same command only checks, estimates and prints the plan.

**What exists after the deploy, and what does not.** The deploy puts six wasm and five contracts on mainnet: the two verifiers, the swap guard, the spending-limit policy and the factory. They can be checked on chain (`npx tsx scripts/check-deployment.ts mainnet`), and a camp's owner could use them through `npm run exit` and the keeper CLI. Nothing else follows from the deploy alone: there is no mainnet build of the web app, no mainnet keeper service, no team camp and no keeper buy on mainnet. Those are listed under "Not prepared yet" below.

## Honest limits

- **New and not audited.** The contracts have unit and integration tests and a reproducible build, and no external audit. Use small amounts only. On chain, the factory caps every camp's keeper at 100 USDC per week (`max_weekly_limit`); deposit caps per camp (SPEC 4.3) are enforced by the app, not by the contracts.
- **The issuers can freeze and claw back.** Etherfuse's USTRY issuer has `auth_revocable` and `auth_clawback_enabled` set: Etherfuse can freeze USTRY in any account, a camp included, and take it back. Circle's USDC issuer has `auth_revocable` set (it can freeze) and no clawback. Read from Horizon, below.
- **The entry wallet is not post-quantum.** Money on its way into or out of a camp passes through the owner's entry wallet, an ordinary Ed25519 Stellar account.
- **The pool and the feed belong to others.** Aquarius can pause or upgrade its pool (`kill_swap`, `commit_upgrade`); the keeper checks the pool's wasm hash before each buy. RedStone can upgrade its feed; no Bondfire contract reads it (NAV is used off-chain only).
- **Keeping the contracts alive costs XLM, and nobody is assigned to pay it yet.** See [Upkeep](#upkeep).
- **No global off switch on chain.** The vault, factory and verifiers have no admin and no upgrade function. Pausing is per camp (revoke the keeper) or by stopping the keeper service; see "Pause and exit".

## Verified mainnet addresses

Pinned in [`config/mainnet-inputs.json`](../config/mainnet-inputs.json). `npx tsx scripts/mainnet-check.ts` re-checks every value read-only, with no key, and the deploy script runs the same check first and stops on any difference. The authority for each asset is its issuer: the issuer account on Horizon (home domain and all four authorization flags, each pinned), the issuer's own `stellar.toml`, and the asset contract ID derived from `code:issuer`. The StellarExpert Top 50 list is a ranking that changes; the check reads it and prints a `warn` line if an asset drops out of it or the list cannot be read, but does not stop. A listed entry with a different contract would stop it. The pool's token order is pinned too (`usdcIdx` 1, `ustryIdx` 0, as in SPEC 3.9) and checked against `get_tokens`.

| Item                         | Value                                                            | Source                                                                                                                                                                                                                                                                                                                                                                                               | Read-only mainnet check                                                                                                                                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Circle USDC                  | `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`  | The issuer's own [`circle.com/.well-known/stellar.toml`](https://circle.com/.well-known/stellar.toml) lists it; the issuer account's `home_domain` is `circle.com`; the StellarExpert Top 50 asset list (SEP-42) lists it                                                                                                                                                                            | Horizon issuer flags: `auth_required` false, `auth_revocable` true, `auth_immutable` false, `auth_clawback_enabled` false                                                                                                                                                 |
| USDC SAC                     | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`       | Derived from `code:issuer` and the mainnet passphrase; the same contract in the asset list                                                                                                                                                                                                                                                                                                           | `name()` = `USDC:GA5Z…KZVN`, `decimals()` = 7                                                                                                                                                                                                                             |
| Etherfuse USTRY              | `USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC` | The issuer's own [`etherfuse.com/.well-known/stellar.toml`](https://etherfuse.com/.well-known/stellar.toml) lists it (`Etherfuse USTRY`, anchored to US Treasury Notes); `home_domain` `etherfuse.com`; in the asset list                                                                                                                                                                            | Horizon issuer flags: `auth_required` false, `auth_revocable` true, `auth_immutable` false, `auth_clawback_enabled` **true**                                                                                                                                              |
| USTRY SAC                    | `CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR`       | Derived from `code:issuer`; the same contract in the asset list                                                                                                                                                                                                                                                                                                                                      | `name()` = `USTRY:GCRY…MYWC`, `decimals()` = 7                                                                                                                                                                                                                            |
| Aquarius USTRY/USDC pool     | `CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA`       | Listed by the Aquarius router for the pair (`get_pools`)                                                                                                                                                                                                                                                                                                                                             | wasm `ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5`; `pool_type` `constant_product`; fee 30 (0.30%); swaps not killed; `get_tokens` = [USTRY SAC, USDC SAC], so `ustry_idx` 0 and `usdc_idx` 1; both reserves and both SAC `balance(pool)` above zero |
| Aquarius router              | `CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK`       | Aquarius [addresses and networks](https://docs.aqua.network/developers/reference/addresses-and-networks) ("AMM router", mainnet); the testnet router listed on the same page is the one `config/testnet.json` uses                                                                                                                                                                                   | `get_pools([USTRY SAC, USDC SAC])` returns the pool above (one pool for the pair)                                                                                                                                                                                         |
| RedStone USTRY feed (SEP-40) | `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`       | RedStone's repository, [`redstone_sep_40-id.mainnet`](https://github.com/redstone-finance/redstone-oracles-monorepo/blob/main/packages/stellar-connector/deployments/stellarMultiFeed/redstone_sep_40-id.mainnet) and the `USTRY` entry of its Stellar relayer manifest; Stellar's [oracle providers page](https://github.com/stellar/stellar-docs/blob/main/docs/data/oracles/oracle-providers.mdx) | wasm `5700be217a7b5d91324bdc529fd1e8047c275647c9c576aaa5a2ca46f64fd04a`; `lastprice(Stellar(USTRY SAC))` fresh (younger than `NAV_MAX_AGE`, 36 h)                                                                                                                         |

The sources were read on 20 Dec 2026 (the RedStone and Stellar docs files from their `main` branches, the Aquarius page as served that day). The pool and feed wasm hashes are the ones pinned before the build (SPEC 3.9) and re-read on 15 Dec ([DESIGN.md](DESIGN.md), "Mainnet state").

Evidence: the output of `npx tsx scripts/mainnet-check.ts` on 20 Dec 2026 at 15:46 UTC, unedited:

```text
mainnet check, read-only, 2026-12-20T15:46:39.562Z
ok  RPC https://mainnet.sorobanrpc.com: mainnet passphrase, ledger 66098044, protocol 30
ok  asset list https://api.stellar.expert/explorer/public/asset-list/top50 (StellarExpert Top 50, 50 assets) read
ok  USDC issuer GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN (Horizon): home_domain circle.com, auth_required false, auth_revocable true, auth_immutable false, auth_clawback_enabled false
ok  USDC https://circle.com/.well-known/stellar.toml lists USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
ok  USDC asset list entry USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN -> CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75
ok  USDC SAC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: derived from code:issuer, on chain, name() USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN, decimals() 7
ok  USTRY issuer GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC (Horizon): home_domain etherfuse.com, auth_required false, auth_revocable true, auth_immutable false, auth_clawback_enabled true
ok  USTRY https://etherfuse.com/.well-known/stellar.toml lists USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC
ok  USTRY asset list entry USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC -> CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR
ok  USTRY SAC CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR: derived from code:issuer, on chain, name() USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC, decimals() 7
ok  pool CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA: wasm ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5, constant_product, fee 30/10000, swaps open, tokens [CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR, CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75] (usdc_idx 1, ustry_idx 0), reserves 1015683.95 USTRY, 1098987.54 USDC
ok  USDC SAC balance(pool) 1098994.91
ok  USTRY SAC balance(pool) 1015686.33
ok  router CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK get_pools([pair]) lists the pool (1 pools for the pair)
ok  RedStone feed CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF: wasm 5700be217a7b5d91324bdc529fd1e8047c275647c9c576aaa5a2ca46f64fd04a, USTRY NAV 1.084189, 14636 s old
all mainnet inputs match config/mainnet-inputs.json
```

## Cost estimate

From the dry run of 20 Dec 2026 (`npx tsx scripts/deploy.ts --network mainnet`), in XLM. The deployment figures are upper bounds of what each transaction can be charged; the team camp and keeper buy figures are estimates (see the method).

| Step                                                                        |      Figure | Kind        | How it was obtained                                                                                                         |
| --------------------------------------------------------------------------- | ----------: | ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| Upload `bondfire_verifier_ml_dsa_65` (2,462 bytes)                          |      3.0269 | upper bound | mainnet simulation                                                                                                          |
| Upload `bondfire_verifier_lms` (6,701 bytes)                                |      9.9982 | upper bound | mainnet simulation                                                                                                          |
| Upload `bondfire_swap_guard` (21,437 bytes)                                 |     24.9165 | upper bound | mainnet simulation                                                                                                          |
| Upload `multisig_spending_limit_policy_example` (16,363 bytes)              |     15.8291 | upper bound | mainnet simulation                                                                                                          |
| Upload `bondfire_vault` (44,221 bytes)                                      |     53.0718 | upper bound | mainnet simulation                                                                                                          |
| Upload `bondfire_factory` (6,871 bytes)                                     |     10.2596 | upper bound | mainnet simulation                                                                                                          |
| Instantiate the two verifiers, the swap guard and the spending-limit policy | 0.0322 each | upper bound | testnet simulation x 3.120                                                                                                  |
| Instantiate the factory                                                     |      0.2080 | upper bound | testnet simulation x 3.120                                                                                                  |
| **Deployment total (paid by the deployer)**                                 |  **117.44** | upper bound | plus the deployer's 1 XLM minimum balance and about 0.0011 XLM of extra inclusion fees: the script refuses below **118.44** |
| Team camp: deploy the camp                                                  |      0.5328 | estimate    | testnet transaction `042414dc…`, rent x 3.120                                                                               |
| Team camp: first USDC sweep into the camp                                   |      0.2164 | estimate    | testnet transaction `bd158555…`, rent x 3.120                                                                               |
| Team camp: grant the keeper's pass                                          |      2.4854 | estimate    | testnet transaction `c4840645…`, rent x 3.120                                                                               |
| First keeper buy (paid by the keeper's fee payer)                           |      3.6967 | estimate    | testnet transaction `5256b49b…`, rent x 3.120                                                                               |
| **Team camp and first buy**                                                 |    **6.93** | estimate    |                                                                                                                             |

Accounts also hold XLM that is not spent: the deployer keeps 1 XLM; the team camp's entry wallet keeps 2 XLM of reserve (account plus the USDC and USTRY trustlines) and the 3 XLM fee float of the app; the keeper's fee account keeps its own 1 XLM minimum. The USDC the team camp saves is separate and is not XLM. Fund each account for its own part only (step 2 below): the deployer gets the day's `needed` figure plus about 5 XLM; the team camp's entry wallet and the keeper's fee account are funded separately, when they exist.

**Method.** Nothing was signed or submitted.

- Uploads (upper bound) are simulated on mainnet with the release wasm, from a source account that does not exist on mainnet, and assembled the way the deploy script assembles them (the simulated resources plus the instruction margin of `assembleWithMargin`). The figure is the inclusion fee plus the declared resource fee: the most the network can charge. Almost all of it is rent for the code entry, paid up front for mainnet's minimum lifetime of a new entry (2,073,600 ledgers, about 120 days); rent is not refunded, so the charge will be close to this figure.
- Contract instantiations (upper bound) cannot be simulated on mainnet before their wasm is uploaded there, so they are simulated on testnet against the same wasm (uploaded there by the testnet deployment, with the hashes of `wasm/SHA256SUMS`), and the whole fee is multiplied by the rent bound factor. If testnet cannot be read on the day (an outage or a testnet reset), the script uses a fixed bound of 0.5 XLM per instantiation instead (2.5 XLM for the five, about 16 times the measured figure of a shared contract and 2.5 times that of the factory), prints why, and leaves out the team camp lines; a testnet problem never blocks the mainnet deployment.
- The team camp and the keeper buy (estimate, not a bound) use the fees of real testnet transactions ([COSTS.md](COSTS.md), read from the chain), with their rent part multiplied by the rent bound factor. Those transactions ran against the testnet pool code (`bc9664e6…`) and the practice token contract; on mainnet the pool runs `ba2e2579…` and USTRY is the asset contract of a classic asset, so the footprint and the non-rent resources differ. Treat these lines as the expected size, and keep the margin the 250 XLM leaves.
- **Rent bound factor**, measured at run time: `max(1, persistent ratio, temporary ratio) x price ratio`, each ratio mainnet over testnet. The minimum lifetimes of a new entry are read from each network's settings: persistent 2,073,600 ledgers on mainnet and 120,960 on testnet (ratio 17.1), temporary 17,280 and 720 (ratio 24; signature nonces are temporary entries). The rent price ratio is measured on one ledger entry that is identical on both networks: the Aquarius pool code `ba2e2579…`, uploaded with the same hash on mainnet and testnet. On each network an `ExtendFootprintTTL` of that entry is simulated to two lifetimes the same number of ledgers apart; the difference of the two fees is pure rent for the same bytes over the same ledgers. On 20 Dec, for 231,152 extra ledgers: 98,856,374 stroops on mainnet, 760,403,237 on testnet, a price ratio of 0.1300 (it follows each network's state size; temporary entries use the same price with a divisor that is equal on both networks). A new entry pays rent for at most that many times the ledgers it paid on testnet, at that price ratio, so this factor (24 x 0.1300 = 3.120 that day) bounds the mainnet rent from above; for entries a contract keeps alive longer than the network minimum it overstates. All other resource prices are the same on both networks (`stellar network settings` on 20 Dec: only the ledger-cost state-size target, the archival lifetimes and the frozen keys differ). As a cross-check on 20 Dec, the same new wasm (the vault and the LMS verifier, each with a random custom section so the code is new on both networks) simulated as an upload gives a mainnet/testnet fee ratio of 2.228; divided by the persistent lifetime ratio of 17.14 that is 0.1300 again (uploads are almost all rent, and the rest is priced the same on both networks, so this ratio can only be at or below the price ratio).
- The mainnet Soroban inclusion fee was 200 stroops at the 90th percentile; the deploy script offers that (at most 10,000 stroops). The table counts 100.

Rerun the dry run on the day: rent prices follow the state size of each network, and the script prints the estimate again before it sends anything. The five instantiation lines are simulated on testnet; they should read about 0.03 XLM (shared contracts) and 0.21 XLM (factory), as on 20 and 21 Dec. A much higher figure means testnet entries had expired and the simulation priced their restore: run `npm run extend:testnet` and the dry run again (or accept the script's fixed 0.5 XLM fallback). With `--confirm`, each upload is also refused before signing when its fee is more than 25% above its line of the estimate (`feeRefusal` in `scripts/deploy-mainnet.ts`). An instantiation's line is a scaled testnet simulation, so it is refused only when its fee is both more than 25% above its line and above the 0.5 XLM fallback bound; the about 5 XLM over `needed` covers the five at that bound.

## Upkeep

Soroban archives an entry whose time to live runs out. The vault and the factory extend their own code and instance (to 30 days, when below 29) each time they are called. The two verifiers, the swap guard and the spending-limit policy never extend their code or instance, so on mainnet they would end about 120 days after the deploy (the minimum lifetime of a new entry, 2,073,600 ledgers).

| Item                                                                              | Figure                                                                                                                                                                                                             | Who pays                                              |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Keeping the six code entries alive                                                | on the order of 117 XLM per 120 days (the upload lines above, which are almost all rent for that period; an upper bound)                                                                                           | **not decided**; not part of the deployment budget    |
| Extending them: `npx tsx scripts/extend-ttl.ts --network mainnet`                 | prints each entry's end and the fee of each extension; sends only with `--confirm`, paid by the deployer key                                                                                                       | whoever runs it                                       |
| If nobody extends: the first transaction that needs an archived entry restores it | the same rent again, paid by that transaction's fee payer (estimate from the upload lines: about 44 XLM for the first keeper buy, about 13 XLM for the first owner action, up to about 66 XLM for an owner's exit) | the keeper's fee account, or the owner's entry wallet |

The owner's entry wallet keeps a 3 XLM fee float, so an owner action that has to restore code is refused before signing (`Add XLM to your entry wallet. Nothing was signed.`) until the owner adds XLM. Nothing is lost. The per-action figures are arithmetic from the upload lines, not simulated restores. On testnet the same script runs daily in the `testnet` workflow (`npm run extend:testnet`); its first run, on 21 Dec 2026, extended 13 entries for 302.45 testnet XLM, to about 17 Feb 2027. Two paths of the script have not been run yet: restoring an archived entry (none was archived) and the mainnet mode (it needs `config/mainnet.json`, which the deploy writes); only their argument parsing and the choice of step are unit-tested.

## Runbook

Run from a clean checkout of the reviewed commit, on the owner's machine. No secret is ever written into the repository.

### 1. Check the build

```sh
npm ci --ignore-scripts
scripts/build-contracts.sh --check    # expected: wasm/ matches a fresh build
npm run check:testnet                 # expected: deployment on testnet matches the reproducible build
npx tsx scripts/mainnet-check.ts      # expected: all mainnet inputs match config/mainnet-inputs.json
npx vitest run scripts                # expected: unit tests of the deploy scripts pass
```

### 2. Make the mainnet deployer key

It lives only in the owner's home, readable by the owner alone. The command prints the public key and refuses to overwrite an existing file.

```sh
mkdir -p ~/.config/bondfire
(umask 077; npx tsx -e 'import { Keypair } from "@stellar/stellar-sdk"; import { writeFileSync } from "node:fs"; const k = Keypair.random(); writeFileSync(process.argv[1], k.secret() + "\n", { mode: 0o600, flag: "wx" }); console.log(k.publicKey());' ~/.config/bondfire/mainnet-deployer.secret)
```

Alternatively set `BONDFIRE_MAINNET_DEPLOYER_SECRET` in the environment of the one command that deploys. Do not put the key in a file inside the checkout: the script refuses one, and nothing in `.gitignore` would keep it out of a commit. The script never reads `BONDFIRE_DEPLOYER_SECRET` (the testnet key) for mainnet, refuses the testnet deployer's key, refuses a secret file inside the repository or readable by other users, and never creates a mainnet key itself.

Send the `needed` figure of the day's dry run (step 4; 118.44 XLM on 21 Dec) plus about 5 XLM to the printed G address from an exchange or wallet, and keep the rest elsewhere: whatever is left stays on an account whose key sits in a file. The account is created by that first payment.

### 3. Make the mainnet agent key

The agent's secret seed belongs only to the mainnet keeper service (SPEC decision 13, I17). Make it where that service's secrets are kept, never in the repository, and give the deploy script only the public key:

```sh
(umask 077; node -e 'require("fs").writeFileSync(process.argv[1], require("crypto").randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" })' ~/.config/bondfire/mainnet-agent.secret)
npx tsx -e 'import { readFileSync } from "node:fs"; import { mlDsaFromSeed } from "./packages/core/src/keys.ts"; const seed = Buffer.from(readFileSync(process.argv[1], "utf8").trim(), "hex"); process.stdout.write(Buffer.from(mlDsaFromSeed(seed).publicKey).toString("hex") + "\n");' ~/.config/bondfire/mainnet-agent.secret > ~/.config/bondfire/mainnet-agent.pub
```

`mainnet-agent.pub` is public (1,952 bytes as hex); it is kept outside the repository only so the checkout stays clean. The seed becomes the keeper service's `AGENT_SECRET`. Always pass `--agent-public-key` in steps 4 and 5: once `config/mainnet.json` is complete the script refuses any further run, so it cannot add the key later, and no keeper's pass can be granted before it is there.

### 4. Dry run

```sh
npx tsx scripts/deploy.ts --network mainnet --deployer G... --agent-public-key ~/.config/bondfire/mainnet-agent.pub
```

Reads no secret and sends nothing. Expected output, in order:

1. `wasm: every file matches wasm/SHA256SUMS`
2. the `ok` lines of the mainnet check, as above (a `warn` line about the asset list does not stop the deployment; read it);
3. the cost estimate, as above;
4. the plan: network and endpoints, the deployer, its balance (`account not found` until it is funded), `needed` (118.44 XLM on 20 Dec), the inclusion fee, the six uploads with their hashes, the four shared contracts, the factory's configuration (pool `CCX2…MIA`, `usdc_idx 1`, `ustry_idx 0`, USDC and USTRY SACs, `max_weekly_limit 1000000000`), and the agent key's sha256;
5. `dry run: nothing was signed or sent. Add --confirm to deploy.`

Check the plan against this page before step 5.

### 5. Deploy

```sh
npx tsx scripts/deploy.ts --network mainnet --confirm --agent-public-key ~/.config/bondfire/mainnet-agent.pub
```

The deployer is the account of the key; `--deployer` is not needed, and the script refuses it if it names another account. The script repeats steps 1 to 4 of the dry run with the real deployer, refuses if its balance is below `needed`, prints `sending real mainnet transactions in 10 s; press Ctrl-C to stop`, then sends eleven transactions: six uploads (each prints `uploaded <name> <hash> in <tx>`; the hash must equal `wasm/SHA256SUMS` or the script stops), four `deployed <contract> <C…> in <tx>` and the factory. It then reads the factory's vault hash and configuration back from the chain and compares them field by field with the plan (`factory C…: vault wasm and configuration read back and match`); a factory reused from an earlier run that does not match stops the script before the record is marked complete. It ends with `wrote config/mainnet.json (factory C…)` and `spent … XLM; balance now … XLM`.

`config/mainnet.json` is written after every transaction with `"status": "partial"`. If anything fails half way, run the same command again: uploads already on chain are skipped, and every contract is deployed with a fixed salt, so its address is known in advance and an existing one is checked on chain (its wasm hash) and reused instead of paid for twice. A record with `"status": "complete"` makes the script refuse to deploy again.

If `config/mainnet.json` is unreadable (for example cut short), delete it and run the same command with the same key: everything already on chain is found by its address and checked, and nothing is paid twice. Never change `config/mainnet-inputs.json` between runs: the factory's address depends only on the deployer and a fixed salt, so a factory made from other inputs fails the read-back and cannot be replaced with the same key; that needs a new deployer key and a full new deployment (about 117 XLM again). Commit `config/mainnet.json` right after the deploy.

### 6. After the deploy

```sh
npx tsx scripts/check-deployment.ts mainnet   # expected: deployment on mainnet matches the reproducible build
npx tsx scripts/mainnet-check.ts              # the inputs still match
```

`check-deployment.ts mainnet` downloads each deployed contract's wasm and compares it with `wasm/SHA256SUMS`, and reads the factory's vault hash and configuration back. Then open each contract and transaction of `config/mainnet.json` on `https://stellar.expert/explorer/public`, and commit `config/mainnet.json` with the Mainnet section of [DEPLOYMENTS.md](DEPLOYMENTS.md) filled from it (and a link from there to this page).

**Not prepared yet** (separate work, after the deploy):

- the mainnet build of the web app: `apps/web/src/env.ts` has only the testnet record;
- the mainnet keeper cron service in `render.yaml` (its comment says it is added with the mainnet deployment), with the mainnet `AGENT_SECRET`, its fee account and, if used, the Channels key;
- the Stellar Registry entries on mainnet (SPEC decision 23); their cost is not in the estimate;
- the team camp and its first keeper buy, which need the two items above.

## Pause and exit

- **Stop one camp's keeper:** the owner revokes the keeper's pass, `revoke_keeper` on the camp, signed 2-of-2 by the owner's post-quantum keys (the app's `Send keeper home`; there is no mainnet build of the app yet, see above). Both keeper rules are removed; the keeper can no longer buy for that camp.
- **Stop every keeper buy at once:** suspend the mainnet keeper service, or remove its `AGENT_SECRET`. The agent key can then sign nothing. Even while it runs, the keeper can only swap the camp's USDC for USTRY in the pinned pool within the weekly limit and price ceiling; it cannot withdraw.
- **Owner exit, without the app or any Bondfire server:** `npm run exit -- --network mainnet --words-file <recovery file> --to G... --memo ...` moves every balance from the camp to the owner's entry wallet, sells the bonds and sends on to an exchange; see [EXIT.md](EXIT.md). It reads `config/mainnet.json`, which the deploy writes. If the shared code has been archived (see Upkeep), the exit's transactions pay its restore first.
- **The deployer** holds no power over deployed contracts: the factory and the shared contracts have no admin. What XLM is left on the deployer account stays the owner's.
