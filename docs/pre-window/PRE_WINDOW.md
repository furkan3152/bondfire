# What existed before the window

Planning documents written before the window; not claims or evidence.

The window of Stellar Hacks: Full Orbit opened on 14 Dec 2026 at 16:00 UTC. This file lists everything about Bondfire that existed before that moment. Nothing listed here is project code: every line of code in this repository was written inside the window.

## The two planning files

`SPEC.md` (the build specification, revision 6.1) and `DAY1.md` (the task list for the first 48 hours) were written on 13 Dec 2026 and copied here byte-for-byte. On 19 Dec 2026 they were edited once: the sentences saying that all code would be written by the main developer, and the planned `AI_USAGE.md` file, were removed, because the code was written with an AI coding agent and that file was never made. Nothing else changed. The originals are in the history of commit `a0d4633`. Later changes to the plan are recorded in `docs/DESIGN.md`.

| File | SHA-256 now | SHA-256 before the 19 Dec edit |
|---|---|---|
| `SPEC.md` | `46c30b6242247e50791e8d22c88f1bc4077a737cc5839d162b8781d381763943` | `85f1198bc51cbf2c13322b64dc7608b0c79a8c395068be97cea3f49f1bf526be` |
| `DAY1.md` | `777e3583e1aff992ee86301e74a0554d52c57f17af3338eb39ae2b5027be48af` | `5b1c5b68063bd8ed87ffe103aa756d877bfcf4412a4c18fc97a6dee4a77a9845` |

Check with `sha256sum docs/pre-window/SPEC.md docs/pre-window/DAY1.md`, and see the edit with `git diff a0d4633 -- docs/pre-window`.

## Throwaway probes

Short spikes were run on the nine topics below to check that the plan could work. Their files are kept outside this repository, unmodified, and none of their code was copied into it.

| # | Topic | Date | Result used in the plan |
|---|---|---|---|
| 1 | Post-quantum verifier costs, including an LMS verifier | 11–13 Dec | ML-DSA-65 verify through the Protocol 30 host function: 2,549,928 CPU instructions, 54,019 bytes of memory. ML-DSA-44: 1,585,510 CPU, 34,563 bytes. 300 host SHA-256 calls: 1,972,596 CPU, 44,107 bytes (soroban-sdk 30.0.0 test environment). LMS SHA256_M32_H10 / LMOTS_SHA256_N32_W4: average 9.6M CPU per verification |
| 2 | OpenZeppelin smart-account wrapper behaviour | 13 Dec | A Default rule with two External signers and no policy requires both signatures; the signed digest is `sha256(XDR(AuthDigestPreimage{account, signature_payload, context_rule_ids}))`; an account-bound stateful verifier works as a fallback for the LMS leaf state |
| 3 | Swap path simulation | 13 Dec | A direct call to the Aquarius USTRY/USDC pool `swap` gives the smallest auth tree, with the output going to the signer (simulation only) |
| 4 | Agent signing flow | 13 Dec | Smart Account Kit `signAuthEntryWithSigners` signs with an ML-DSA signer (offline only) |
| 5 | Sprite rendering | 13 Dec | Feasibility only; no number from it is used in the plan |
| 6 | One x402 testnet payment to SDF's demo endpoint | 13 Dec | x402 was then left out of the build |
| 7 | Stellar CLI reads and a plugin stub | 13 Dec | An executable named `stellar-<name>` on the PATH is a CLI plugin |
| 8 | Read-only checks of the RedStone feed, Stellar Registry, OpenZeppelin Channels and CAP-84 W-addresses | 13 Dec | Feed, registry and relayer interfaces read; W-address transfers simulate on mainnet, but the feature was left out |
| 9 | Funding a smart-account camp on testnet | 13 Dec | Seven testnet transfers landed in a deployed OpenZeppelin smart account through the JS SDK, Stellar Wallets Kit 2.8.0 in headless Chromium, Stellar Lab and a SEP-7 URI; source reads of Varial (formerly Freighter) mobile and Wallets Kit. Transaction hashes are in `SPEC.md`, decision 26 |

The SLH-DSA probe described in `SPEC.md` Appendix B was not run, so LMS was kept.

Read-only measurements on 13 Dec, with no probe code: two Horizon strict-send quotes, the USTRY issuer flags, and `npm view` of the Stellar Wallets Kit 2.8.0 dependency tree. The numbers are quoted in `SPEC.md`.

All probe keys were testnet keys made for the probe and deleted afterwards. No mainnet key was created. The probes made no call to a model API; the keeper's decider was not probed.

## Accounts and other artefacts

| Artefact | Created |
|---|---|
| GitHub repository `furkan3152/bondfire` | 2026-12-13T10:07:56Z, empty; no commit before 14 Dec 16:00 UTC |

The first commit is `336f926`, 15 Dec 2026 09:17 UTC.

No domain, hosting service or model-provider workspace was created for Bondfire before the window. The hosting service created later is listed with its date in `docs/DEPLOYMENTS.md` (Hosting).

## Questions to the organisers

No answer from the organisers about pre-window planning is linked yet. If one arrives, it is added here and in the README.
