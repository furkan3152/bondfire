# Costs

Fees and resource use of real Bondfire transactions on testnet, read from the chain on 20 to 22 Dec 2026. Each row is one transaction: the charged fee and the resources it reserved come from its envelope and result (Stellar RPC `getTransaction`, Horizon `/transactions/<hash>`). Nothing here is an estimate. Testnet and mainnet share the fee schedule mechanics, but resource prices are network settings and inclusion fees rise under load, so mainnet figures can differ. No mainnet transaction exists yet.

1 XLM = 10,000,000 stroops. "Instructions" is the CPU budget the transaction reserved, which the SDK sets from simulation; the network does not report the amount actually used in the result.

## A 2-of-2 post-quantum owner signature

An owner action on a camp carries two signatures, checked on-chain by two verifier contracts:

| Signer                                                          | `key_data`            | `sig_data`                                                 |
| --------------------------------------------------------------- | --------------------- | ---------------------------------------------------------- |
| ML-DSA-65 (verifier `CDE4FEHH…`)                                | 32 bytes (key hash)   | 5,261 bytes (1,952-byte public key + 3,309-byte signature) |
| LMS SHA256_M32_H10 / LMOTS_SHA256_N32_W4 (verifier `CAXCND3M…`) | 56 bytes (public key) | 2,508 bytes                                                |

The smallest owner action measured is a take-out: one token transfer out of the camp, authorized under rule 0 with both signatures.

| Transaction                                                                                                                                          | Fee charged                 | Instructions reserved | Write bytes | Envelope    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------- | ----------- | ----------- |
| [`7c881c0e…`](https://stellar.expert/explorer/testnet/tx/7c881c0e1256f2ecce81043644045a4696999218b35b26e3a5266a37bf7092e2) take-out                  | 481,259 stroops (0.048 XLM) | 13,713,294            | 1,656       | 9,568 bytes |
| [`0fa0df3f…`](https://stellar.expert/explorer/testnet/tx/0fa0df3fa4cb732cdbeac3dcf7835042fedf2b4d7e653735c98b07c01e53c99c) take-out (`npm run demo`) | 482,397 stroops (0.048 XLM) | 14,486,992            | 1,656       | 9,568 bytes |

Of the 481,259 stroops: 100 inclusion fee, 31,271 non-refundable resource fee (instructions, bytes, transaction size) and 449,888 refundable, of which 449,458 is rent for ledger entries written by the transaction.

For comparison, a plain USDC transfer signed by an ordinary account ([`bd158555…`](https://stellar.expert/explorer/testnet/tx/bd1585555862d72febc8441a86f32ef5fcfa8ee75ec63ce2dc38352174910392), the demo's sweep into a new camp) reserved 289,658 instructions, had an 816-byte envelope and was charged 698,628 stroops, 691,193 of them rent for the camp's new USDC balance entry.

## Each step of a camp

| Step                                                                             | Transaction                                                                                                                | Fee charged           | Of which rent | Instructions reserved | Write bytes | Envelope |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------- | --------------------- | ----------- | -------- |
| Deploy a camp (factory checks both proofs of possession)                         | [`042414dc…`](https://stellar.expert/explorer/testnet/tx/042414dc4da3ff9cfc31cba39f4c40a2aaeb0457537f2b6c78cb209ec06dca17) | 1,735,231 (0.17 XLM)  | 1,694,643     | 14,765,202            | 3,112       | 9,208    |
| Same, `npm run demo`                                                             | [`e8516af2…`](https://stellar.expert/explorer/testnet/tx/e8516af249b4d9c412c7a0eacfdf54fb98c02cd3457c00e45fa5f0f525c72ef9) | 1,743,933 (0.17 XLM)  | 1,703,345     | 14,765,202            | 3,112       | 9,208    |
| Grant the keeper's pass (owner, 2-of-2; adds two rules and their policy entries) | [`c4840645…`](https://stellar.expert/explorer/testnet/tx/c4840645f2cada2cd8644359bbde86a6b315d694afa625be253444034c51bf14) | 8,003,399 (0.80 XLM)  | 7,947,717     | 20,884,489            | 6,196       | 11,152   |
| Same, `npm run demo`                                                             | [`6c44aad1…`](https://stellar.expert/explorer/testnet/tx/6c44aad1fc512a0772dd63b7766ca6767a494929d398282c99330bc0358285eb) | 8,044,372 (0.80 XLM)  | 7,988,690     | 20,886,014            | 6,196       | 11,152   |
| Keeper buy (one ML-DSA-65 signature, swap guard and spending limit run)          | [`5256b49b…`](https://stellar.expert/explorer/testnet/tx/5256b49b4c0d9422486e0e9539a53a2818e28843fb67469f7dc4180704733201) | 11,874,411 (1.19 XLM) | 11,835,402    | 12,586,137            | 3,328       | 8,320    |
| Same, `npm run demo`                                                             | [`5d881da3…`](https://stellar.expert/explorer/testnet/tx/5d881da3398c9b6a12637ac0423d6873864eed1720299afd854fc0ecf2c9a543) | 11,935,419 (1.19 XLM) | 11,896,410    | 12,586,151            | 3,328       | 8,320    |
| Take out (owner, 2-of-2)                                                         | [`7c881c0e…`](https://stellar.expert/explorer/testnet/tx/7c881c0e1256f2ecce81043644045a4696999218b35b26e3a5266a37bf7092e2) | 481,259 (0.048 XLM)   | 449,458       | 13,713,294            | 1,656       | 9,568    |

The same steps on 22 Dec, after the swap guard and the factory were replaced (one run of `npm run demo`, the transactions `npm run proof` reads):

| Step                    | Transaction                                                                                                                | Fee charged           | Of which rent | Instructions reserved | Write bytes | Envelope |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------- | --------------------- | ----------- | -------- |
| Deploy a camp           | [`f9ceb67e…`](https://stellar.expert/explorer/testnet/tx/f9ceb67e0bc7f7597b66f4a0554f931dba4c1c57839761a8c673f93a88eabb1a) | 4,687,288 (0.47 XLM)  | 4,645,541     | 18,629,128            | 3,112       | 9,208    |
| Grant the keeper's pass | [`87d47726…`](https://stellar.expert/explorer/testnet/tx/87d47726451011287f8050c66781468114c77a1f7592bdc7f8cd007292fc23cd) | 10,690,354 (1.07 XLM) | 10,636,186    | 22,714,983            | 4,292       | 11,152   |
| Keeper buy              | [`701121ce…`](https://stellar.expert/explorer/testnet/tx/701121ce684afdb84532306aa12a4dc3353c9e785216d82f6e3e4b0acdd6bdce) | 16,337,880 (1.63 XLM) | 16,297,369    | 17,591,626            | 3,328       | 8,320    |
| Take out                | [`6cee1056…`](https://stellar.expert/explorer/testnet/tx/6cee105675427d1b73514885b38dd4d3899da91b695cfc68eac95d42ce499c5b) | 176,784 (0.018 XLM)   | 144,449       | 15,490,375            | 1,656       | 9,568    |

Nearly all of the difference is testnet's rent. The client also reserves more instructions than on 20 Dec, on purpose ([DESIGN.md](DESIGN.md), "Instruction margin").

Fees are in stroops; envelopes in bytes. In every row most of the fee is rent: the first write of a ledger entry pays for its lifetime up front. A camp's first keeper buy pays rent for the entries it creates: 1.19 XLM on 20 Dec, 1.30 to 1.31 XLM on the morning of 21 Dec (for example [`3f16e806…`](https://stellar.expert/explorer/testnet/tx/3f16e806bfa39d3231083ba0f7f2b576672967b533e76a00df17831e1ba50a9a), 1.3034076 XLM), and 1.56 to 1.57 XLM that evening ([`d70eaddd…`](https://stellar.expert/explorer/testnet/tx/d70eaddda5d60ac38160cc99fce5f57f9e7df906cf25872a160b847811f41daf), 1.5656640 XLM; [`793cbbe4…`](https://stellar.expert/explorer/testnet/tx/793cbbe462f33f1e2f4f60578d9a26ef427d4d18049f318c005d096e02175073), 1.5646723 XLM; both `npm run demo`). `5256b49b…`, `3f16e806…` and `d70eaddd…` all wrote 3,328 bytes; the rent charged for them rose from 1.18 to 1.30 to 1.56 XLM, so expect other figures on another day. On 21 Dec three camps had a second buy from the hosted keeper, 2 to 14 minutes after the first, for 0.277 to 0.278 XLM each ([`ab61b3cc…`](https://stellar.expert/explorer/testnet/tx/ab61b3ccb2c0f7a14fe206947e5818116d345e7ca9ab62431bd8885ddf69bdda), the same camp as `3f16e806…`, 0.2772810 XLM; [`f45772e7…`](https://stellar.expert/explorer/testnet/tx/f45772e7d8ac74b61d242378ec80f10cf8a7fea0baa8bcf2e31a0643d23491ef); [`30206f7c…`](https://stellar.expert/explorer/testnet/tx/30206f7c54d4dc552a11b911472ff9a9d5c9052bd8c67fe9f3b949de0b4f7621)). A buy a week after the previous one, the normal case, is not measured yet; it may pay more to extend entries. Who pays: the owner's entry wallet pays for deploy, grant and take-out; the keeper buy is paid by a separate fee account (`GDNFNAVS…` and a friendbot-funded account in the demo), never by the camp.

## The same steps against the mainnet pool's code

The [rehearsal](MAINNET.md#rehearsal) of 21 Dec 2026 ran a camp on testnet against the code of the mainnet pool, with a classic bond asset as on mainnet. Charged, in stroops: deploy 2,181,920, grant 10,103,672, first sweep 877,350, first keeper buy 15,744,891, take-out 34,738 ([`b9e19a8f…`](https://stellar.expert/explorer/testnet/tx/b9e19a8fcc41f1fc89851a7d67bc03c6d7516deed1f532be80276cf62147bae8), [`fa7cfd7e…`](https://stellar.expert/explorer/testnet/tx/fa7cfd7e1761d2bee93937c3f2bb0b4103e6423e455683ab8d3145c323b02513), [`2f3312fe…`](https://stellar.expert/explorer/testnet/tx/2f3312fea69d63b1746e1a34ce48d4d2c75427d97bde493e0ffbf05bd313309d), [`785791c2…`](https://stellar.expert/explorer/testnet/tx/785791c23cfc9b190c4de010e145d0a3daaf47f4ff0f0026a28a3dde1fcd70b9), [`9fb8426c…`](https://stellar.expert/explorer/testnet/tx/9fb8426cd44adc9f3444bbc52c7223373b61c84941e829f8c0c5668e949201c1)). They are higher than the rows above mostly because testnet's rent price rose with its state size in between; the part that is not rent is about the same (41,076, 56,058, 7,890 and 40,213 for the first four). The take-out is cheaper because the entry it pays into is a classic trustline, with no rent. What the same steps should cost on mainnet is in [MAINNET.md](MAINNET.md#cost-estimate).

## Keeping the shared contracts alive

`npm run extend:testnet` (`scripts/extend-ttl.ts`) extends the code and instance of every shared contract; the `testnet` workflow runs it daily. Its first run, 21 Dec 2026, extended 7 code entries and 6 instances by about 1,000,000 ledgers for 302.45 testnet XLM in total, paid by a fresh friendbot account (for example the swap guard's code, [`1c1017dc…`](https://stellar.expert/explorer/testnet/tx/1c1017dcc9c073f59c2338fbbc6c82ddcb9702d414cbf8a68cb3fc4f8f2e0a6a), 83.21 XLM). Testnet rent prices differ from mainnet's; the mainnet figure is in [MAINNET.md](MAINNET.md#upkeep). The script's restore step and its mainnet mode have not been run yet.

## Reproducing

Pass any hash above to Stellar RPC `getTransaction` (kept about 7 days) or to Horizon `/transactions/<hash>` (full history). The charged fee is `fee_charged` on Horizon; the reserved resources are in the envelope's `sorobanData`, and the rent and refundable split is in the result meta's `sorobanMeta.ext.v1`.
