# Deployments

Where Bondfire's contracts run, with the IDs and wasm hashes to check them. The source of truth is [`config/testnet.json`](../config/testnet.json), written by `npm run deploy:testnet`; this page copies it. `npm run check:testnet` and `npm run proof` compare the chain with these values and with the wasm in [`wasm/`](../wasm/); `npm run check:registry` does the same for the Stellar Registry entries below.

## Mainnet

None yet. No Bondfire contract is deployed on mainnet, and there is no `config/mainnet.json`. The verified mainnet inputs, the dry-run cost estimate and the runbook are in [`MAINNET.md`](MAINNET.md); `npx tsx scripts/deploy.ts --network mainnet` is a dry run that signs and sends nothing. The testnet contracts of the [rehearsal](MAINNET.md#rehearsal) are throwaway ones and are listed there, not here.

## Testnet

Deployed 2026-12-15T10:34:14Z by account [`GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM`](https://stellar.expert/explorer/testnet/account/GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM) from the committed release wasm, except the factory and the swap guard: those two were replaced 2026-12-22T07:35:58Z by the throwaway account [`GA4O74M73SGLOR3ISYOHC7LSNMYHD6FLQR3MWSZK5LC6UYXWJICB2TKZ`](https://stellar.expert/explorer/testnet/account/GA4O74M73SGLOR3ISYOHC7LSNMYHD6FLQR3MWSZK5LC6UYXWJICB2TKZ) (`scripts/deploy.ts testnet --replace-guard`). A deployer has no power over the contracts. Testnet is reset from time to time; after a reset these IDs no longer exist and the deployment has to be run again.

### Bondfire contracts

| Contract                                                                 | ID                                                                                                                                                                      | Wasm SHA-256 (`wasm/SHA256SUMS`)                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Factory (deploys every camp)                                             | [`CAW4Q74OCFSTG3GFOXKBE2B2CA2NYZBBCMFB4TFAAYSGNUWCG6QIX2AC`](https://stellar.expert/explorer/testnet/contract/CAW4Q74OCFSTG3GFOXKBE2B2CA2NYZBBCMFB4TFAAYSGNUWCG6QIX2AC) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b` |
| ML-DSA-65 verifier                                                       | [`CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S`](https://stellar.expert/explorer/testnet/contract/CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S) | `b5338c91290f2a9ee3827f7f7bf4dfa83700fd9bc50c3310d826dc861ecfa64f` |
| LMS verifier                                                             | [`CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH`](https://stellar.expert/explorer/testnet/contract/CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH) | `00631a95207a3debf7d72d5e91a606b854468c3ed67ba594a3c02a5e7f9b43a2` |
| Swap guard (policy)                                                      | [`CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC`](https://stellar.expert/explorer/testnet/contract/CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC) | `28b228dcabbfea3e09c015f82c11b4a82a7adb74ec3bee6ee462fa6ce778073d` |
| Spending-limit policy (OpenZeppelin example, unmodified)                 | [`CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT`](https://stellar.expert/explorer/testnet/contract/CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT) | `96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5` |
| pUSTRY, the testnet stand-in for USTRY                                   | [`CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W`](https://stellar.expert/explorer/testnet/contract/CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W) | `0b25fa3489f64652a4fc1f653537acc08e7aab6487758c954752a9c3d56e94a2` |
| Vault (a camp; not deployed directly, the factory deploys one per owner) | one per camp                                                                                                                                                            | `d797338f1466207e974fdcf5b759c1eaa1462eece78a115124d0673e77f7746c` |

The factory pins the vault wasm hash (`vault_wasm_hash()`) and the configuration every camp gets (`config()`): the two verifiers, the swap guard, the spending-limit policy, the pool, USDC and pUSTRY.

### Replaced on 22 Dec 2026

| Contract         | ID                                                                                                                                                                      | Wasm SHA-256                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Factory (old)    | [`CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH`](https://stellar.expert/explorer/testnet/contract/CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b` |
| Swap guard (old) | [`CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5`](https://stellar.expert/explorer/testnet/contract/CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5) | `41273c9d9b1c32ac862fdd278eca63394b3528e58c0b429b71491b2fd82737b7` |

Why: the old swap guard trusted every swap in what the keeper signed, whether or not it ran. A stolen keeper key could sign a second swap next to a real one, never call it, and use it to cover a bare payment of the camp's USDC to the pool in the same ledger: the camp could lose up to its weekly limit that way and get no bonds for it. The new guard accepts one swap per camp per ledger and refuses the second with error 5214. A factory cannot change its guard, so the factory was deployed again too; its wasm is the same.

- A camp keeps the guard it was made with. Camps of the old factory still work on chain and their owners still control them, but they have the old guard, and the app, the keeper and the scripts of this version look only at camps of the new factory. For a camp made before 22 Dec, use the app or `npm run exit` from a commit before this change.
- Refused on testnet: a camp's keeper signed a real 1 USDC buy with a second swap of 10 USDC beside it. The simulation is refused with 5214, and the submitted transaction [`2f85332a…6ebeda`](https://stellar.expert/explorer/testnet/tx/2f85332ac7c04da43676c5846254a98e490c3c82a9b6cd479e723356bf6ebeda) failed on the ledger with the same code and moved nothing. The same request to a camp with the old guard passes in simulation.

### Third-party contracts used on testnet

| What                                                                     | ID                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| USDC (Circle testnet USDC, Stellar Asset Contract)                       | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA), issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`                                                                         |
| pUSTRY/USDC pool, created through the Aquarius testnet router, fee 0.30% | [`CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4`](https://stellar.expert/explorer/testnet/contract/CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4), wasm `46be48a3a3767b2f3e5fd8e5aba2f89a7f3d83ce6304ab5cf237ffebd5350657` since 21 Dec, when Aquarius upgraded it (before: `bc9664e6…586b`) |
| Aquarius testnet router                                                  | [`CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`](https://stellar.expert/explorer/testnet/contract/CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD)                                                                                                                                            |

### Stellar Registry

The six Bondfire wasm are published to the [Stellar Registry](https://stellar.rgstry.xyz) on testnet, and the six shared contracts of 15 Dec are registered there by name. Both were done on 2026-12-20 with the official registry CLI (`stellar-registry-cli` 0.3.3, the `stellar registry` plugin) by the deployer account, in the open `unverified` channel: names without that prefix belong to the managed registry, which needs approval. The root registry [`CAAXJETKPYAATU4HVVQUTE2FFBULNFGZNEOC3MS635U5K3GZLAY2HI4M`](https://stellar.expert/explorer/testnet/contract/CAAXJETKPYAATU4HVVQUTE2FFBULNFGZNEOC3MS635U5K3GZLAY2HI4M) resolves `unverified` to the channel contract [`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`](https://stellar.expert/explorer/testnet/contract/CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S), which holds the entries. The record is in `config/testnet.json` under `registry`.

Three entries are out of date since 22 Dec: the names `unverified/bondfire-factory` and `unverified/bondfire-swap-guard` still resolve to the [replaced contracts](#replaced-on-22-dec-2026), and the published `unverified/bondfire-swap-guard` 0.1.0 is still the old wasm. Do not use them. Only the account that owns the names (`GB7T…AREM`) can correct them: publish the new `wasm/bondfire_swap_guard.wasm` as a new version, call the channel contract's `update_contract_address` for the two names with the new IDs, then move their entries in `config/testnet.json` from `registry.replaced` back to `registry.wasms` and `registry.contracts`. Until then `npm run check:registry` leaves out these three and checks the rest.

`npm run check:registry` (read-only, no key) asks the registry for each name and fails unless the wasm hash it returns for each version equals `wasm/SHA256SUMS`, the current version is the recorded one, each registered contract ID is one the deployment record in `config/testnet.json` names (`contracts` or `assets.ustry`) and its name resolves to it, and that contract runs the recorded wasm. Each problem is reported on its own `FAIL` line. The testnet workflow runs it. Anyone can read the same entries with Stellar CLI 30.0.1 alone, without the registry plugin or a key (the source account is only used for simulation; nothing is sent):

```sh
stellar contract invoke --id CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S \
  --source-account GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --network testnet --send=no \
  -- fetch_hash --wasm_name bondfire-vault --version '"0.1.0"'
# "d797338f1466207e974fdcf5b759c1eaa1462eece78a115124d0673e77f7746c"
```

Published wasm (`stellar registry publish`), as of 20 Dec:

| Name                                     | Version | File in `wasm/`                    | Transaction                                                                                                                      |
| ---------------------------------------- | ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `unverified/bondfire-factory`            | 0.1.0   | `bondfire_factory.wasm`            | [`113186ca…b1d130`](https://stellar.expert/explorer/testnet/tx/113186ca2b1d065b4463adf3f0ffc43434bd01a670a6822bcbf04a2c82b1d130) |
| `unverified/bondfire-vault`              | 0.1.0   | `bondfire_vault.wasm`              | [`acb7f0ba…d17602`](https://stellar.expert/explorer/testnet/tx/acb7f0ba77b8e0b5bfe76c6b1c3d96b43609c4675b72b6f819add9b0b7d17602) |
| `unverified/bondfire-verifier-ml-dsa-65` | 0.1.0   | `bondfire_verifier_ml_dsa_65.wasm` | [`f949a139…045880`](https://stellar.expert/explorer/testnet/tx/f949a1391f4781706012c0aebc8aaab80029f674f3d318b744fb564a3c045880) |
| `unverified/bondfire-verifier-lms`       | 0.1.0   | `bondfire_verifier_lms.wasm`       | [`d26fb2ce…a915f9`](https://stellar.expert/explorer/testnet/tx/d26fb2ce77093910d671df7d1e00fd55dfb0a58219ee11f0b4eec12b66a915f9) |
| `unverified/bondfire-swap-guard` (old)   | 0.1.0   | `bondfire_swap_guard.wasm`         | [`e9a35013…37dc4d`](https://stellar.expert/explorer/testnet/tx/e9a35013c40f94be45b3b243678567985bad22b51a926e7999e8af3ccd37dc4d) |
| `unverified/bondfire-practice-token`     | 0.1.0   | `bondfire_practice_token.wasm`     | [`2a15e683…45c25e`](https://stellar.expert/explorer/testnet/tx/2a15e68301894fe9d7099d7b524496c0debdd72e4016762eec5d17b6fb45c25e) |

Registered contracts (`stellar registry register-contract`), as of 20 Dec:

| Name                                     | Contract                                     | ID                                                         | Transaction                                                                                                                      |
| ---------------------------------------- | -------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `unverified/bondfire-factory`            | Factory (old)                                | `CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH` | [`ecef4d58…bfaec7`](https://stellar.expert/explorer/testnet/tx/ecef4d58ba2e75f12fc554cfab225b872458adc07844164ff6731ee5efbfaec7) |
| `unverified/bondfire-verifier-ml-dsa-65` | ML-DSA-65 verifier                           | `CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S` | [`c80adc6c…fc3b86`](https://stellar.expert/explorer/testnet/tx/c80adc6c50f86b06c84d45d497fea8d5d67546603ae22c210669ea99c8fc3b86) |
| `unverified/bondfire-verifier-lms`       | LMS verifier                                 | `CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH` | [`b965139a…d01b37`](https://stellar.expert/explorer/testnet/tx/b965139a86375530cd130b16c42c3ff3c9962c06525cc43e43faa7c627d01b37) |
| `unverified/bondfire-swap-guard`         | Swap guard (old)                             | `CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5` | [`728916a5…fa6dea`](https://stellar.expert/explorer/testnet/tx/728916a56e6466659d307080a88bee6325600436e9bcb9413d5f265a44fa6dea) |
| `unverified/bondfire-spending-limit`     | Spending-limit policy (OpenZeppelin example) | `CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT` | [`fa3dc693…026775`](https://stellar.expert/explorer/testnet/tx/fa3dc69361c901547ec02f7ace935698e202117e867d27d2695401da13026775) |
| `unverified/bondfire-practice-token`     | pUSTRY                                       | `CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W` | [`a07442e9…3a6284`](https://stellar.expert/explorer/testnet/tx/a07442e9eb24fbd06d6748a6d90c9bbf245c3ffd046c041396288e6b213a6284) |

The spending-limit policy is OpenZeppelin's example contract, unmodified; its wasm is not published under a Bondfire name, only the deployed instance is named. A camp is not registered: the factory deploys one per owner.

### Keys and accounts named in the config

- Keeper agent key (ML-DSA-65): public key in `config/testnet.json` under `agent.publicKey`, key hash `520615b0eaa8f36048ae06eae9ffbf9359758bc2075b54bfe598e5c72c812d4e`. A camp's keeper's pass names this hash; `npm run proof` shows it on a live camp.
- Practice exchange (an account that requires a memo, SEP-29): `GCRKEIXYH7L73ORJUO6C4SPJKCAFQOG7YMOZZGT4CQDIVHUYSG7ZGSNF`.

### Transactions on record

Read back by `npm run proof` (section 5) from Horizon. The first four are one run of `npm run demo` on 22 Dec, so the keeper there is a throwaway key, the one the pass names; on that day the hosted keeper had not bought for a camp of the new factory yet.

| What                                                                | Transaction                                                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| A camp deployed through the factory                                 | [`f9ceb67e…eabb1a`](https://stellar.expert/explorer/testnet/tx/f9ceb67e0bc7f7597b66f4a0554f931dba4c1c57839761a8c673f93a88eabb1a) |
| Keeper's pass granted, signed by the owner's ML-DSA-65 and LMS keys | [`87d47726…fc23cd`](https://stellar.expert/explorer/testnet/tx/87d47726451011287f8050c66781468114c77a1f7592bdc7f8cd007292fc23cd) |
| Keeper buy, signed by the keeper's ML-DSA-65 key alone              | [`701121ce…d6bdce`](https://stellar.expert/explorer/testnet/tx/701121ce684afdb84532306aa12a4dc3353c9e785216d82f6e3e4b0acdd6bdce) |
| pUSTRY taken out of a camp, signed by the owner's two keys          | [`6cee1056…499c5b`](https://stellar.expert/explorer/testnet/tx/6cee105675427d1b73514885b38dd4d3899da91b695cfc68eac95d42ce499c5b) |
| A second signed swap refused by the swap guard (failed transaction) | [`2f85332a…6ebeda`](https://stellar.expert/explorer/testnet/tx/2f85332ac7c04da43676c5846254a98e490c3c82a9b6cd479e723356bf6ebeda) |

`npm run demo` makes a fresh camp with throwaway keys and prints a new set of these each time it runs.

## Hosting

The live testnet app and practice service, <https://bondfire-practice.onrender.com>, is one Render web service, `bondfire-practice`, created 2026-12-20 11:56 UTC (as Render reports it), in Frankfurt, deployed from `main` on every commit as described in [`render.yaml`](../render.yaml). `GET /healthz` reports what it runs, including whether the keeper uses a model (`"model": false` on 21 Dec: the fixed rule).

The mainnet service, described in [`render.mainnet.yaml`](../render.mainnet.yaml), is a separate one and does not exist yet.

## Build verification (SEP-55)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) uses the official [`stellar-expert/soroban-build-workflow`](https://github.com/stellar-expert/soroban-build-workflow), pinned by commit: a pushed tag `v*` builds each of the six Bondfire contracts in GitHub Actions, publishes the wasm as a GitHub release with a build-provenance attestation, and reports the hash to StellarExpert's contract validation. That report goes to the mainnet explorer only (`api.stellar.expert/explorer/public/...`); testnet contracts are not validated by it. A last job lists the released hashes next to `wasm/SHA256SUMS` in the job summary. It reports only: it fails when a release is missing, never on a hash difference, because the hashes are expected to differ (below).

Status: not yet run. No tag has been pushed, so there is no release, no attestation and no validated contract yet. Nothing in the README relies on it.

The released wasm will not have the same hashes as `wasm/`, and so not the same as the testnet deployment. The official workflow builds with Stellar CLI 28.1.0, `--optimize` and a `source_repo` meta entry (which SEP-55 needs); `wasm/` is built by `scripts/build-contracts.sh` with Stellar CLI 30.0.1, without optimisation or extra meta. A contract can be verified only if it is deployed from the released wasm, so the deployment to verify has to be made from a release's assets. Whether Stellar CLI 28.1.0 builds the soroban-sdk 30 ML-DSA-65 verifier has not been tried; if that job fails, the report job does not run and the tag has five releases and no ML-DSA-65 verifier. A pre-release tag (for example `v0.1.0-rc.1`) is the only real test of the workflow.

## Local network (Stellar Quickstart)

The `contracts on a local network` job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs `npm run demo:local` ([`scripts/quickstart.ts`](../scripts/quickstart.ts)) against the official `stellar/quickstart` image (pinned by digest; stellar-core 30.0.0, protocol 30) in local mode, with no testnet. The ML-DSA host function is in protocol 30; the script stops with a message if the network runs an older protocol.

What it covers, with throwaway keys, as real transactions except the three refusals, which are enforce-mode simulations that must fail with the expected error (`Error(Context, InvalidAction)` for the forged proof, `Error(Contract, #3002)` for the two transfers): uploading the seven committed wasm (each hash the network returns must equal `wasm/SHA256SUMS`); deploying the verifiers, the swap guard, the spending-limit policy, pUSTRY, a local USDC (a classic asset of a throwaway issuer with its Stellar Asset Contract) and the factory; a camp deployment with one byte of the ML-DSA proof of possession flipped, which must be refused; a camp deployed with real ML-DSA-65 and LMS proofs; transfers out of the camp signed by the owner's ML-DSA key alone, or by another ML-DSA key with the owner's LMS key, which must be refused; and a take-out signed by the owner's two keys.

What it does not cover: the keeper's pass, the keeper buy and the rogue keeper. They need the pUSTRY/USDC pool (granting a pass reads its reserves), and a local network has no Aquarius router or pool, so the local factory's `pool` field names the deployer account and no swap can run. `npm run demo` covers those steps on testnet. The run in this repository on 2026-12-20 against the same image completed every covered step.
