# Costs

Fees and resource use of real Bondfire transactions on testnet, read from the chain on 20 Dec 2026. Each row is one transaction: the charged fee and the resources it reserved come from its envelope and result (Stellar RPC `getTransaction`, Horizon `/transactions/<hash>`). Nothing here is an estimate. Testnet and mainnet share the fee schedule mechanics, but resource prices are network settings and inclusion fees rise under load, so mainnet figures can differ. No mainnet transaction exists yet.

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

Fees are in stroops; envelopes in bytes. In every row most of the fee is rent: the first write of a ledger entry pays for its lifetime up front. The keeper buys above are each the first buy of a new camp. Only first buys exist on chain so far; whether later buys cost less is not measured. Who pays: the owner's entry wallet pays for deploy, grant and take-out; the keeper buy is paid by a separate fee account (`GDNFNAVS…` and a friendbot-funded account in the demo), never by the camp.

## Reproducing

Pass any hash above to Stellar RPC `getTransaction` (kept about 7 days) or to Horizon `/transactions/<hash>` (full history). The charged fee is `fee_charged` on Horizon; the reserved resources are in the envelope's `sorobanData`, and the rent and refundable split is in the result meta's `sorobanMeta.ext.v1`.
