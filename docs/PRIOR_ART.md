# Prior art

What others have built that is close to Bondfire, read in their public code on 22 Dec 2026. "We found none" means exactly that: a search, not a proof.

## What we found, item by item

**A keeper key that can make one kind of purchase.** Bondfire's keeper key can use one pool, in one direction, under a price ceiling and limits per buy and per period, with no other transfer. We found no other agent key with all of these. Post-quantum agent keys with limits on chain do exist: Kikko (transfers and swaps, with an optional list of recipients), Astral (capped transfers and escrow) and BellGuard (payments to listed merchants).

**LMS on Soroban.** Bondfire has a contract that checks LMS signatures (RFC 8554). We found no other LMS verifier on Soroban. Other hash-based verifiers exist: [QuasarPQ](https://github.com/quasarpq-labs/quasarpq-contracts) (Merkle WOTS+), Astral (its own XMSS variant, and a separate SLH-DSA-128s verifier) and [Nebula](https://github.com/skyyycodes/nebulav2) (XMSS inside a zero-knowledge proof; an earlier contract used SPHINCS+). [SCF #40](https://communityfund.stellar.org/submissions/receJ5whfzBRWXFdW) funded a Falcon verifier.

**Two unrelated post-quantum signatures on every owner action.** The closest work we found is Astral. It asks for ML-DSA plus its own XMSS variant for spends above a threshold (1 XLM in its deployment), for key changes and for new agent sessions; smaller spends need one signature.

## Side by side

| Project                                                             | Owner signs with                                         | What the agent key can do on chain                                                          | Network                                |
| ------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Bondfire**                                                        | ML-DSA-65 and LMS, always both                           | Buy one bond in one pool; limits per buy and per period, price ceiling, end date            | Testnet, and mainnet since 22 Dec 2026 |
| [Astral](https://github.com/Bleyle823/Astral-)                      | ML-DSA; plus an XMSS variant for larger spends and admin | Transfer one token to anyone, lock and release escrow; total cap, expiry, freeze            | Testnet                                |
| [Kikko](https://github.com/FatihX1X/Kikko)                          | ML-DSA-65                                                | Transfer, swap, use pools and its own plans; period limits, optional recipient list, expiry | Testnet                                |
| [BellGuard](https://github.com/liaojunkainiuboyi/bellguard-stellar) | An ordinary admin address                                | Pay listed merchants; limits per payment and per day                                        | Testnet                                |
| [QuasarPQ](https://github.com/quasarpq-labs/quasarpq-contracts)     | WOTS+, with an optional Ed25519 key                      | No agent key                                                                                | Not confirmed                          |
| [Bóveda](https://github.com/boveda-labs/boveda)                     | ML-DSA-65; withdrawals wait and can be vetoed            | No agent key                                                                                | Testnet                                |

[STEQ Wallet](https://github.com/muammeryldrm42/STEQ-WALLET) is a post-quantum wallet live on mainnet, with an ML-DSA-87 vault and USTRY among the tokens it can swap. It is a wallet for daily use: we found one owner signature and no agent key.

Three entries are called BellGuard; this row is liaojunkainiuboyi's, and the agent keys of the other two are ordinary Ed25519 keys. Networks are as each project states them. Kikko, Astral and BellGuard are more general payment tools than Bondfire, which does one thing. Kikko and Bóveda also have recovery and waiting periods, which Bondfire does not.

Also related: [brunomlr/mldsa-smart-account-demo](https://github.com/brunomlr/mldsa-smart-account-demo) and [OpenZeppelin issue #1014](https://github.com/OpenZeppelin/stellar-contracts/issues/1014) (ML-DSA smart accounts), and [Agent Card](https://github.com/402md/agentcard) (an Ed25519 agent key under the same OpenZeppelin spending limit).

## Savings and regular buying

- [Constella](https://github.com/Ary0520/Constella) (testnet) is the closest savings product: passkey vaults with USDC and USTRY, kept in balance by a keeper inside a signed policy. It is broader than Bondfire. Bondfire differs in its post-quantum keys and its scheduled buys.
- [Autopilot](https://github.com/bolabeatz/autopilot) (testnet) makes regular and dip buys of XLM through Aquarius, and its keeper needs no key at all. Bondfire differs in buying Treasuries and in its post-quantum keys.

## What Bondfire is built on

The Protocol 30 ML-DSA host function ([CAP-87](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md)); OpenZeppelin `stellar-accounts` 0.8 and its spending-limit example, unmodified; an Aquarius pool; Stellar CLI 30.0.1 (the keeper is also a `stellar bondfire` plugin); the Stellar Registry; Stellar Quickstart in CI.

## How we searched

About 750 public repositories entered in Stellar Hacks: Full Orbit, from a public list of 783 entries, and about 50 more found by GitHub search, on 22 Dec 2026. We searched their code for LMS, HSS, LM-OTS, RFC 8554, SP 800-208, XMSS, WOTS, Winternitz, SPHINCS, SLH-DSA, Lamport, Falcon, FN-DSA, ML-DSA and Dilithium, and for USTRY, Etherfuse, recurring buys and DCA. Twelve listed repositories were private or missing. Most were searched by term rather than read in full, and entries added later are not covered. On 23 Dec we repeated the search on the 822 entries then listed, those on GitLab and Bitbucket included: still no other LMS verifier, no other pair of unrelated post-quantum signatures on every owner action, and no scheduled buying of Treasuries. It covers public code, not closed apps or services.
