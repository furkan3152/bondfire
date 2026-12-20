# Deployments

Where Bondfire's contracts run, with the IDs and wasm hashes to check them. The source of truth is [`config/testnet.json`](../config/testnet.json), written by `npm run deploy:testnet`; this page copies it. `npm run check:testnet` and `npm run proof` compare the chain with these values and with the wasm in [`wasm/`](../wasm/).

## Mainnet

None yet. No Bondfire contract is deployed on mainnet, and there is no `config/mainnet.json`.

## Testnet

Deployed 2026-12-15T10:34:14Z by account [`GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM`](https://stellar.expert/explorer/testnet/account/GB7TWGPEIL7H4RVF3NFEDM5I7Z2MITLT4YC4ULTGUQEGZGUPDYNEAREM) from the committed release wasm. Testnet is reset from time to time; after a reset these IDs no longer exist and the deployment has to be run again.

### Bondfire contracts

| Contract                                                                 | ID                                                                                                                                                                      | Wasm SHA-256 (`wasm/SHA256SUMS`)                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Factory (deploys every camp)                                             | [`CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH`](https://stellar.expert/explorer/testnet/contract/CASRSJQTKJP2UPA6QZT4RJSLL6PDUDV4WTM6E7NLBBZXEPLMJZKYCMPH) | `59ab99ebf42918ef1325cb04bc1542a3a817136fbad6dc9769fee8063f42312b` |
| ML-DSA-65 verifier                                                       | [`CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S`](https://stellar.expert/explorer/testnet/contract/CDE4FEHHN5QWYPKRZUFMUBTR4EAHRWY3HEQJ3T36GJV3CERVXHIIJL6S) | `b5338c91290f2a9ee3827f7f7bf4dfa83700fd9bc50c3310d826dc861ecfa64f` |
| LMS verifier                                                             | [`CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH`](https://stellar.expert/explorer/testnet/contract/CAXCND3MAEZPBDKFSECIRBRBUYWMEZ2QNCNMB2M227N7PQWYA4SYSRXH) | `00631a95207a3debf7d72d5e91a606b854468c3ed67ba594a3c02a5e7f9b43a2` |
| Swap guard (policy)                                                      | [`CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5`](https://stellar.expert/explorer/testnet/contract/CCQP6PAZDC5B6S5ZKDMC6PHLQLN37QT76JE4TQ64CJXIOO7U7XWVR7Z5) | `41273c9d9b1c32ac862fdd278eca63394b3528e58c0b429b71491b2fd82737b7` |
| Spending-limit policy (OpenZeppelin example, unmodified)                 | [`CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT`](https://stellar.expert/explorer/testnet/contract/CBRXJ5WKFFVGQRRXYVGEZ7YLBI2ZO5UKUWKG3GMBYKCBBIZSBC2TTYYT) | `96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5` |
| pUSTRY, the testnet stand-in for USTRY                                   | [`CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W`](https://stellar.expert/explorer/testnet/contract/CBI3YZFTCYFABZ7AF3YV2FZUK3C24F5K5NWGV4O4NSF6HCKRT6VAV44W) | `0b25fa3489f64652a4fc1f653537acc08e7aab6487758c954752a9c3d56e94a2` |
| Vault (a camp; not deployed directly, the factory deploys one per owner) | one per camp                                                                                                                                                            | `d797338f1466207e974fdcf5b759c1eaa1462eece78a115124d0673e77f7746c` |

The factory pins the vault wasm hash (`vault_wasm_hash()`) and the configuration every camp gets (`config()`): the two verifiers, the swap guard, the spending-limit policy, the pool, USDC and pUSTRY.

### Third-party contracts used on testnet

| What                                                                     | ID                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| USDC (Circle testnet USDC, Stellar Asset Contract)                       | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA), issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`       |
| pUSTRY/USDC pool, created through the Aquarius testnet router, fee 0.30% | [`CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4`](https://stellar.expert/explorer/testnet/contract/CCRHPVVODTGHPYNOIJRE34GM2I33TTSLC27CLFWUZVVWF47DZDKEPZA4), wasm `bc9664e66f4d73eddb2657965e64fa4e99d3cc1455c14f89beee7ba0a086586b` |
| Aquarius testnet router                                                  | [`CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`](https://stellar.expert/explorer/testnet/contract/CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD)                                                                          |

### Keys and accounts named in the config

- Keeper agent key (ML-DSA-65): public key in `config/testnet.json` under `agent.publicKey`, key hash `520615b0eaa8f36048ae06eae9ffbf9359758bc2075b54bfe598e5c72c812d4e`. A camp's keeper's pass names this hash; `npm run proof` shows it on a live camp.
- Practice exchange (an account that requires a memo, SEP-29): `GCRKEIXYH7L73ORJUO6C4SPJKCAFQOG7YMOZZGT4CQDIVHUYSG7ZGSNF`.

### Transactions on record

Read back by `npm run proof` (section 5) from Horizon:

| What                                                                | Transaction                                                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| A camp deployed through the factory                                 | [`042414dc…dca17`](https://stellar.expert/explorer/testnet/tx/042414dc4da3ff9cfc31cba39f4c40a2aaeb0457537f2b6c78cb209ec06dca17)  |
| Keeper's pass granted, signed by the owner's ML-DSA-65 and LMS keys | [`c4840645…51bf14`](https://stellar.expert/explorer/testnet/tx/c4840645f2cada2cd8644359bbde86a6b315d694afa625be253444034c51bf14) |
| Keeper buy, signed by the keeper's ML-DSA-65 key alone              | [`5256b49b…733201`](https://stellar.expert/explorer/testnet/tx/5256b49b4c0d9422486e0e9539a53a2818e28843fb67469f7dc4180704733201) |
| pUSTRY taken out of a camp, signed by the owner's two keys          | [`7c881c0e…7092e2`](https://stellar.expert/explorer/testnet/tx/7c881c0e1256f2ecce81043644045a4696999218b35b26e3a5266a37bf7092e2) |

`npm run demo` makes a fresh camp with throwaway keys and prints a new set of these each time it runs.
