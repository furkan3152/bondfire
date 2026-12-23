# Deployments

Where Bondfire's contracts run, with the IDs and wasm hashes to check them. The source of truth is [`config/testnet.json`](../config/testnet.json), written by `npm run deploy:testnet`; this page copies it. `npm run check:testnet` and `npm run proof` compare the chain with these values and with the wasm in [`wasm/`](../wasm/); `npm run check:registry` does the same for the Stellar Registry entries below.

## Mainnet

Deployed 2026-12-22T12:19:37.194Z by account [`GBERR6GNWLUSWGNVVEX4TEKEQDO3UV3TN7BMLP2TZCEHI7JQBZK26SQH`](https://stellar.expert/explorer/public/account/GBERR6GNWLUSWGNVVEX4TEKEQDO3UV3TN7BMLP2TZCEHI7JQBZK26SQH) for 104.97 XLM, from the same wasm as testnet (the hashes in the table below and in `wasm/SHA256SUMS`). The source of truth is [`config/mainnet.json`](../config/mainnet.json); `npm run check:mainnet` compares the chain with it, read-only. Assets, pool and runbook: [`MAINNET.md`](MAINNET.md).

| Contract                                                 | ID                                                                                                                                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Factory                                                  | [`CDT7THCHU4PVXTZ4MZMA7TIATV53YJ77IKVOKO3ERG43NBSVJNVNBDVX`](https://stellar.expert/explorer/public/contract/CDT7THCHU4PVXTZ4MZMA7TIATV53YJ77IKVOKO3ERG43NBSVJNVNBDVX) |
| ML-DSA-65 verifier                                       | [`CDKISOTQL4C5LZGWONPQTAZ7AD5WOA6IWUHVVFJJ6P7FSHZSX4ALMRX4`](https://stellar.expert/explorer/public/contract/CDKISOTQL4C5LZGWONPQTAZ7AD5WOA6IWUHVVFJJ6P7FSHZSX4ALMRX4) |
| LMS verifier                                             | [`CCK74SU6DUNEILUSK3TEW3SS656ML7G7UUYH7EPBM2P6JEBUPLNRXVLT`](https://stellar.expert/explorer/public/contract/CCK74SU6DUNEILUSK3TEW3SS656ML7G7UUYH7EPBM2P6JEBUPLNRXVLT) |
| Swap guard                                               | [`CCHRXUJKYK52IDXIA6IKRVANPMEA2UQVVEB4TTFAVYQCDBQAZVXQHINF`](https://stellar.expert/explorer/public/contract/CCHRXUJKYK52IDXIA6IKRVANPMEA2UQVVEB4TTFAVYQCDBQAZVXQHINF) |
| Spending-limit policy (OpenZeppelin example, unmodified) | [`CDNVENOGDKPKJC6IZFHLZBMKHE2HV736GMEPFH772EDPO3ONIFMSKTO4`](https://stellar.expert/explorer/public/contract/CDNVENOGDKPKJC6IZFHLZBMKHE2HV736GMEPFH772EDPO3ONIFMSKTO4) |

Mainnet transactions on record, all by the project's own camp [`CDFSYSSRFZHJH5H3YVRXVV4KZQWLSUT2WOZD6YG5AMD5NA2VFUIGGDDD`](https://stellar.expert/explorer/public/contract/CDFSYSSRFZHJH5H3YVRXVV4KZQWLSUT2WOZD6YG5AMD5NA2VFUIGGDDD):

| What                                                                                   | Transaction                                                                                                               | Fee charged |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Camp made                                                                              | [`a4c3a2f3…`](https://stellar.expert/explorer/public/tx/a4c3a2f39642bd00b47766d0a60c3f51cba28dd684e3010260a59894ef8f3bc7) | 0.3978 XLM  |
| Keeper's pass, signed by the owner's ML-DSA-65 and LMS keys                            | [`0c6367e6…`](https://stellar.expert/explorer/public/tx/0c6367e645a3f015d737b104307cf9807d985c5430b73a7d9f4ff3c41d09a56d) | 0.5753 XLM  |
| XLM converted to 1.431471 USDC and carried into the camp                               | [`91795b5d…`](https://stellar.expert/explorer/public/tx/91795b5dd51588dedd55d1a88523f73a83a3e71d76f89d6c5a6816de76e15901) | 0.0383 XLM  |
| Keeper buy of 1.431471 USDC of USTRY, signed by the keeper's ML-DSA-65 key alone       | [`53457c25…`](https://stellar.expert/explorer/public/tx/53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3) | 0.0925 XLM  |
| Take-out, signed by the owner's two keys                                               | [`4047395d…`](https://stellar.expert/explorer/public/tx/4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e) | 0.0035 XLM  |
| Bonds sold on the Stellar DEX, 1.3177943 USTRY for 1.4286616 USDC                      | [`d860e9c0…`](https://stellar.expert/explorer/public/tx/d860e9c0208f5fad480600180bd5e844ffecc66effcfb2aac47054ad58c96be5) | 0.00001 XLM |
| Converted and sent on in one transaction, 12.7116585 XLM, to the project's own account | [`f3c6bb37…`](https://stellar.expert/explorer/public/tx/f3c6bb3771887a16da497f3d4c669e3aee650e206060265db7f0808be141e980) | 0.00002 XLM |

This was a test of the whole path in the live app, with about 1.43 USD on 22 Dec 2026. The keeper paid 1.0863 USDC a bond and the money left the camp minutes later, so it shows that the path works, not that anyone saves with it. Buying and selling lost 0.0028 USDC (0.2%), besides the network fees above.

The Stellar Registry entries below are testnet only. The testnet contracts of the [rehearsal](MAINNET.md#rehearsal) are throwaway ones and are listed there, not here.

## Testnet

Deployed 2026-12-15T10:34:14Z by account [`GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM`](https://stellar.expert/explorer/testnet/account/GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM) from the committed release wasm, except two. The swap guard was replaced 2026-12-22T07:35:58Z by the throwaway account [`GA4O74M73SGLOR3ISYOHC7LSNMYHD6FLQR3MWSZK5LC6UYXWJICB2TKZ`](https://stellar.expert/explorer/testnet/account/GA4O74M73SGLOR3ISYOHC7LSNMYHD6FLQR3MWSZK5LC6UYXWJICB2TKZ) (`scripts/deploy.ts testnet --replace-guard`), and the factory and the vault wasm 2026-12-22T09:25:48Z by the throwaway account [`GAMOEZEX3LDAQN6QPEGWKXRMXQAMJXE4QLTIH2GBPLIONUAJURZ3R3UN`](https://stellar.expert/explorer/testnet/account/GAMOEZEX3LDAQN6QPEGWKXRMXQAMJXE4QLTIH2GBPLIONUAJURZ3R3UN) (`--replace-vault`). A deployer has no power over the contracts. Testnet is reset from time to time; after a reset these IDs no longer exist and the deployment has to be run again.

### Bondfire contracts

| Contract                                                                 | ID                                                                                                                                                                      | Wasm SHA-256 (`wasm/SHA256SUMS`)                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Factory (deploys every camp)                                             | [`CCL7BVUGSJZSFKCF3G45J7A3AOLTGQ6BN247T42BJWCRUN7NCINHJ7GL`](https://stellar.expert/explorer/testnet/contract/CCL7BVUGSJZSFKCF3G45J7A3AOLTGQ6BN247T42BJWCRUN7NCINHJ7GL) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b` |
| ML-DSA-65 verifier                                                       | [`CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S`](https://stellar.expert/explorer/testnet/contract/CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S) | `b5338c91290f2a9ee3827f7f7bf4dfa83700fd9bc50c3310d826dc861ecfa64f` |
| LMS verifier                                                             | [`CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH`](https://stellar.expert/explorer/testnet/contract/CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH) | `00631a95207a3debf7d72d5e91a606b854468c3ed67ba594a3c02a5e7f9b43a2` |
| Swap guard (policy)                                                      | [`CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC`](https://stellar.expert/explorer/testnet/contract/CBKOOWPZ6PSPP7JEWEUL6Z3DL4BA7TKSCE2LKXQCMIWHDSVN4SYZKKWC) | `28b228dcabbfea3e09c015f82c11b4a82a7adb74ec3bee6ee462fa6ce778073d` |
| Spending-limit policy (OpenZeppelin example, unmodified)                 | [`CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT`](https://stellar.expert/explorer/testnet/contract/CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT) | `96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5` |
| pUSTRY, the testnet stand-in for USTRY                                   | [`CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W`](https://stellar.expert/explorer/testnet/contract/CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W) | `0b25fa3489f64652a4fc1f653537acc08e7aab6487758c954752a9c3d56e94a2` |
| Vault (a camp; not deployed directly, the factory deploys one per owner) | one per camp                                                                                                                                                            | `1cbab432fcf9ed011fc2d708a92a00fe7261b7489f2d52304f85e686ff40b3fd` |

The factory pins the vault wasm hash (`vault_wasm_hash()`) and the configuration every camp gets (`config()`): the two verifiers, the swap guard, the spending-limit policy, the pool, USDC and pUSTRY.

### Replaced on 22 Dec 2026

Twice that day, each time for one reason.

| Contract                     | ID                                                                                                                                                                      | Wasm SHA-256                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Factory of 15 Dec            | [`CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH`](https://stellar.expert/explorer/testnet/contract/CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b`                                                                                     |
| Swap guard of 15 Dec         | [`CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5`](https://stellar.expert/explorer/testnet/contract/CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5) | `41273c9d9b1c32ac862fdd278eca63394b3528e58c0b429b71491b2fd82737b7`                                                                                     |
| Factory of 22 Dec, 07:35 UTC | [`CAW4Q74OCFSTG3GFOXKBE2B2CA2NYZBBCMFB4TFAAYSGNUWCG6QIX2AC`](https://stellar.expert/explorer/testnet/contract/CAW4Q74OCFSTG3GFOXKBE2B2CA2NYZBBCMFB4TFAAYSGNUWCG6QIX2AC) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b`, deploying vault `d797338f1466207e974fdcf5b759c1eaa1462eece78a115124d0673e77f7746c` |

**The guard, 07:35 UTC.** The old swap guard trusted every swap in what the keeper signed, whether or not it ran. A stolen keeper key could sign a second swap next to a real one, never call it, and use it to cover a bare payment of the camp's USDC to the pool in the same ledger: the camp could lose up to its weekly limit that way and get no bonds for it. The new guard accepts one swap per camp per ledger and refuses the second with error 5214. A factory cannot change its guard, so the factory was deployed again too; its wasm is the same.

**The vault, 09:25 UTC.** A keeper's pass became a plan: an amount per buy, every day, week or 30 days, and one more buy in the period if the owner turns on dip buying ([what it promises](PLANS.md)). The older vault knows only a weekly limit. A factory pins the vault it deploys, so a new factory was needed; the guard, the verifiers, the limit policy, pUSTRY and the pool stayed.

- A camp keeps the code and the guard it was made with. Camps of the two old factories still work on chain and their owners still control them, but the app, the keeper and the scripts of this version look only at camps of the new factory. For an older camp, use the app or `npm run exit` from a commit before the change.
- Refused on testnet: a camp's keeper signed a real 1 USDC buy with a second swap beside it that is never called. The simulation is refused with 5214, and the submitted transaction failed on the ledger with the same code and moved nothing: [`97eadfcf…a5aa11`](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11) on a camp of the present factory, and [`2f85332a…6ebeda`](https://stellar.expert/explorer/testnet/tx/2f85332ac7c04da43676c5846254a98e490c3c82a9b6cd479e723356bf6ebeda) on one of the factory before it. The same request to a camp with the old guard passes in simulation.

### Third-party contracts used on testnet

| What                                                                     | ID                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| USDC (Circle testnet USDC, Stellar Asset Contract)                       | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA), issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`                                                                         |
| pUSTRY/USDC pool, created through the Aquarius testnet router, fee 0.30% | [`CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4`](https://stellar.expert/explorer/testnet/contract/CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4), wasm `46be48a3a3767b2f3e5fd8e5aba2f89a7f3d83ce6304ab5cf237ffebd5350657` since 21 Dec, when Aquarius upgraded it (before: `bc9664e6…586b`) |
| Aquarius testnet router                                                  | [`CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`](https://stellar.expert/explorer/testnet/contract/CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD)                                                                                                                                            |

### Stellar Registry

The six Bondfire wasm are published to the [Stellar Registry](https://stellar.rgstry.xyz) on testnet, and the six shared contracts of 15 Dec are registered there by name. Both were done on 2026-12-20 with the official registry CLI (`stellar-registry-cli` 0.3.3, the `stellar registry` plugin) by the deployer account, in the open `unverified` channel: names without that prefix belong to the managed registry, which needs approval. The root registry [`CAAXJETKPYAATU4HVVQUTE2FFBULNFGZNEOC3MS635U5K3GZLAY2HI4M`](https://stellar.expert/explorer/testnet/contract/CAAXJETKPYAATU4HVVQUTE2FFBULNFGZNEOC3MS635U5K3GZLAY2HI4M) resolves `unverified` to the channel contract [`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`](https://stellar.expert/explorer/testnet/contract/CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S), which holds the entries. The record is in `config/testnet.json` under `registry`.

Four entries are out of date since 22 Dec: the names `unverified/bondfire-factory` and `unverified/bondfire-swap-guard` still resolve to the [contracts of 15 Dec](#replaced-on-22-dec-2026), and the published `unverified/bondfire-swap-guard` 0.1.0 and `unverified/bondfire-vault` 0.1.0 are still the old wasm. Do not use them. Only the account that owns the names (`GB7T…AREM`) can correct them: publish the new `wasm/bondfire_swap_guard.wasm` and `wasm/bondfire_vault.wasm` as new versions, call the channel contract's `update_contract_address` for the two names with the new IDs, then move their entries in `config/testnet.json` from `registry.replaced` back to `registry.wasms` and `registry.contracts`. Until then `npm run check:registry` leaves out these four and checks the rest.

`npm run check:registry` (read-only, no key) asks the registry for each name and fails unless the wasm hash it returns for each version equals `wasm/SHA256SUMS`, the current version is the recorded one, each registered contract ID is one the deployment record in `config/testnet.json` names (`contracts` or `assets.ustry`) and its name resolves to it, and that contract runs the recorded wasm. Each problem is reported on its own `FAIL` line. The testnet workflow runs it. Anyone can read the same entries with Stellar CLI 30.0.1 alone, without the registry plugin or a key (the source account is only used for simulation; nothing is sent):

```sh
stellar contract invoke --id CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S \
  --source-account GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --network testnet --send=no \
  -- fetch_hash --wasm_name bondfire-factory --version '"0.1.0"'
# "59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b"
```

Published wasm (`stellar registry publish`), as of 20 Dec:

| Name                                     | Version | File in `wasm/`                    | Transaction                                                                                                                      |
| ---------------------------------------- | ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `unverified/bondfire-factory`            | 0.1.0   | `bondfire_factory.wasm`            | [`113186ca…b1d130`](https://stellar.expert/explorer/testnet/tx/113186ca2b1d065b4463adf3f0ffc43434bd01a670a6822bcbf04a2c82b1d130) |
| `unverified/bondfire-vault` (old)        | 0.1.0   | `bondfire_vault.wasm`              | [`acb7f0ba…d17602`](https://stellar.expert/explorer/testnet/tx/acb7f0ba77b8e0b5bfe76c6b1c3d96b43609c4675b72b6f819add9b0b7d17602) |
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

Read back by `npm run proof` (section 5) from Horizon. The first four are one run of `npm run demo` on 22 Dec. The rest are three camps made for these checks the same day. Every keeper here is a throwaway key, the one the pass names. The hosted keeper buys for camps made in the live app; those are not listed here.

| What                                                                                 | Transaction                                                                                                                      |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| A camp deployed through the factory                                                  | [`0583de3a…27eb4c`](https://stellar.expert/explorer/testnet/tx/0583de3afa762875003c2a11c8afe05811628cf0506f74f1131d6bd75727eb4c) |
| Keeper's pass granted, signed by the owner's ML-DSA-65 and LMS keys                  | [`b616870f…1a5ac0`](https://stellar.expert/explorer/testnet/tx/b616870fb7012516dc3cf2c0ce10a62f8f8f36e944a8abc3bcc9b9b6451a5ac0) |
| Keeper buy, signed by the keeper's ML-DSA-65 key alone                               | [`6d3e2880…36349f`](https://stellar.expert/explorer/testnet/tx/6d3e2880032d00f6e8017fca02ecab4655c7900b905fc32bfe942126a436349f) |
| pUSTRY taken out of a camp, signed by the owner's two keys                           | [`8cb20f28…dbedbb`](https://stellar.expert/explorer/testnet/tx/8cb20f280ec59b40a876bf05f8d2a7e06ca902bcf0db833e58f1c93b5ddbedbb) |
| A second signed swap refused by the swap guard, 5214 (failed transaction)            | [`97eadfcf…a5aa11`](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11) |
| Daily plan signed: up to 2 USDC a day, and one more 2 USDC on a dip                  | [`99649092…f6118f`](https://stellar.expert/explorer/testnet/tx/99649092a73861cbae736050b39eb73ab3c895fd025f630151a6edc326f6118f) |
| … its regular buy, 2 USDC                                                            | [`225779e0…f36acb`](https://stellar.expert/explorer/testnet/tx/225779e00e27a3b9440c4b4e4e4b5e13dbe680d301e90a272c3d723c21f36acb) |
| … its second buy, 1.9999999 USDC, in a dip                                           | [`c8195def…aca116`](https://stellar.expert/explorer/testnet/tx/c8195def1050d49cdb99f243d4732b4616a8d619c06dc73a6fccd77048aca116) |
| … a third buy the same day, refused by the spending limit, 3221 (failed transaction) | [`bfc9967c…79ce21`](https://stellar.expert/explorer/testnet/tx/bfc9967c2b41207f62b91d44d964212424517f7e1d9dd6002de3dde54f79ce21) |
| Weekly plan changed to a daily one by one owner signature; the next buy waits        | [`b885c642…43c8d8`](https://stellar.expert/explorer/testnet/tx/b885c642fb1ff4599b4f1d09e43d36dbe33ff9f40578eba527096a294243c8d8) |

The plan's camp is [`CA3WMAIE…`](https://stellar.expert/explorer/testnet/contract/CA3WMAIEMXKTASLBSR3WX4TNN7BCKV4RG3ZQJ6724UEYZRODT75WLNTQ). Its buys were decided by the keeper's own code (`packages/keeper`), run once per step: `regular`, then `no_dip`, then `dip`, then `bought_this_period`. The dip was made for the test, by selling 29.4 practice bonds into the practice pool ([`95c391b2…32c2ab`](https://stellar.expert/explorer/testnet/tx/95c391b23ea6585d062b707e9d30f4266979982c524157a770f7098cd032c2ab)); the pool was put back at its target afterwards. The changed camp is [`CBT6TDVN…`](https://stellar.expert/explorer/testnet/contract/CBT6TDVNXKFVEVNEGOD2O24I52VPRHQB27XIXA6F6XH3BJKEMA5QSM3O): its last weekly buy was in ledger 6,381,735, and the swap guard opens the first daily one at 6,502,695, 120,960 ledgers later.

Not read by `npm run proof`: a third camp that made the same change, tried a buy during the wait (refused, 5206), was then closed by the owner (pass revoked [`ef8d7df0…b2944f`](https://stellar.expert/explorer/testnet/tx/ef8d7df04733bec423ae8b3c24f2a3c71ced3b2d7440e28e2cf96449b0b2944f), bonds [`62443dfd…eb7847`](https://stellar.expert/explorer/testnet/tx/62443dfd8e4a52a14f16033bf97d4fc3d17fc00dda158c8689744b0c88eb7847) and USDC [`b71ca536…ebdf3b`](https://stellar.expert/explorer/testnet/tx/b71ca536e39a57eaa7bb3fdd13d78281695475b430cc33155e67d2f393ebdf3b) taken out) and holds nothing now.

`npm run demo` makes a fresh camp with throwaway keys and prints a new set of these each time it runs.

## Hosting

The live testnet app and practice service, <https://practice.usebondfire.app>, is one Render web service, `bondfire-practice`, created 2026-12-20 11:56 UTC (as Render reports it), in Frankfurt, deployed from `main` on every commit as described in [`render.yaml`](../render.yaml). `GET /healthz` reports what it runs, including whether the keeper uses a model (`"model": false` on 21 Dec: the fixed rule).

The mainnet service, described in [`render.mainnet.yaml`](../render.mainnet.yaml), is a separate one: <https://usebondfire.app>.

Both addresses are from 23 Dec 2026. The services still answer at their first ones, `bondfire-mainnet.onrender.com` and `bondfire-practice.onrender.com`. A browser keeps a camp's keys for one address only: a camp made at an old address is opened at the new one with its key file.

## Build verification (SEP-55)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) uses the official [`stellar-expert/soroban-build-workflow`](https://github.com/stellar-expert/soroban-build-workflow), pinned by commit: a pushed tag `v*` builds each of the six Bondfire contracts in GitHub Actions, publishes the wasm as a GitHub release with a build-provenance attestation, and reports the hash to StellarExpert's contract validation. That report goes to the mainnet explorer only (`api.stellar.expert/explorer/public/...`); testnet contracts are not validated by it. A last job lists the released hashes next to `wasm/SHA256SUMS` in the job summary. It reports only: it fails when a release is missing, never on a hash difference, because the hashes are expected to differ (below).

Status: not yet run. No tag has been pushed, so there is no release, no attestation and no validated contract yet. Nothing in the README relies on it.

The released wasm will not have the same hashes as `wasm/`, and so not the same as the testnet deployment. The official workflow builds with Stellar CLI 28.1.0, `--optimize` and a `source_repo` meta entry (which SEP-55 needs); `wasm/` is built by `scripts/build-contracts.sh` with Stellar CLI 30.0.1, without optimisation or extra meta. A contract can be verified only if it is deployed from the released wasm, so the deployment to verify has to be made from a release's assets. Whether Stellar CLI 28.1.0 builds the soroban-sdk 30 ML-DSA-65 verifier has not been tried; if that job fails, the report job does not run and the tag has five releases and no ML-DSA-65 verifier. A pre-release tag (for example `v0.1.0-rc.1`) is the only real test of the workflow.

## Local network (Stellar Quickstart)

The `contracts on a local network` job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs `npm run demo:local` ([`scripts/quickstart.ts`](../scripts/quickstart.ts)) against the official `stellar/quickstart` image (pinned by digest; stellar-core 30.0.0, protocol 30) in local mode, with no testnet. The ML-DSA host function is in protocol 30; the script stops with a message if the network runs an older protocol.

What it covers, with throwaway keys, as real transactions except the three refusals, which are enforce-mode simulations that must fail with the expected error (`Error(Context, InvalidAction)` for the forged proof, `Error(Contract, #3002)` for the two transfers): uploading the seven committed wasm (each hash the network returns must equal `wasm/SHA256SUMS`); deploying the verifiers, the swap guard, the spending-limit policy, pUSTRY, a local USDC (a classic asset of a throwaway issuer with its Stellar Asset Contract) and the factory; a camp deployment with one byte of the ML-DSA proof of possession flipped, which must be refused; a camp deployed with real ML-DSA-65 and LMS proofs; transfers out of the camp signed by the owner's ML-DSA key alone, or by another ML-DSA key with the owner's LMS key, which must be refused; and a take-out signed by the owner's two keys.

What it does not cover: the keeper's pass, the keeper buy and the rogue keeper. They need the pUSTRY/USDC pool (granting a pass reads its reserves), and a local network has no Aquarius router or pool, so the local factory's `pool` field names the deployer account and no swap can run. `npm run demo` covers those steps on testnet. The run in this repository on 2026-12-20 against the same image completed every covered step.
