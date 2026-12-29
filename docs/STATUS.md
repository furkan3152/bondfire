# What is real, what is a stand-in, what is not done

As of 29 Dec 2026. Each limit has its test or reason in the [threat model](THREAT_MODEL.md).

## Real

- **Contracts:** the same wasm on testnet and mainnet. **Not audited: small amounts only.**
- **Three mainnet camps.** The project's own ([`CDFSYSSR…`](https://stellar.expert/explorer/public/contract/CDFSYSSRFZHJH5H3YVRXVV4KZQWLSUT2WOZD6YG5AMD5NA2VFUIGGDDD)): one signed plan, one keeper buy of real USTRY, one take-out ([transactions](DEPLOYMENTS.md#mainnet)). It was a test of the whole path with about 1.43 USD. The other two belong to people from outside the project, contacts of the author. They put in real money and signed daily plans on 24 and 25 Dec. By 28 Dec the keeper had made eight buys for them, 35.46 USDC in all. Both then took everything out in the app: 19.97 USDC for bonds bought with 20.00 [on 28 Dec](https://stellar.expert/explorer/public/tx/b64ecd5420d56a2f6d3a28251b4f933b17baa9d43c4a31941e9d738c4c42ac4f), and 15.43 for 15.46 [on 29 Dec](https://stellar.expert/explorer/public/tx/7761ffc1421d485e7e90807f6e7e9fa3e5b85a9a99318f88ef6c7cacbc3468ec).
- **The mainnet app**, <https://usebondfire.app>, uses real money and carries at most 25 USD into a camp.
- **Testnet USDC** is Circle's.

## A stand-in, on testnet only

- **pUSTRY** stands in for USTRY, and its pool was filled by this project. USTRY itself exists only on mainnet.
- **The testnet "exchange"** that receives a take-out is an account of this project.

## The keeper

The hosted keeper follows a **fixed rule** (`/healthz` says `"model": false`). A decider that asks an AI model is written and unit-tested, including against a model that misbehaves, but it is not switched on and no model decision is on chain. Either way the limits are the same, because the chain enforces them.

After a buy, a new pass or another period waits until the longer of the two periods has passed.

## A stolen keeper key

It cannot move tokens out of a camp. It can make the camp buy at its highest allowed price while a thief trades against it in the same pool: about 4.8 USDC a week per camp at the factory's maximums (100 USDC, +5%), or 2.9 at the app's +3%, and more if the market falls after signing. It can also use a plan's second buy without a dip.

Before 22 Dec a gap in the swap guard allowed more. It was found in our own review before mainnet and closed: [what it was](THREAT_MODEL.md#a-gap-found-before-mainnet).

## What post-quantum covers

Only the camp's own authorization: your keys and the keeper's key. Your two signatures use unrelated mathematics, but both sign a digest made with SHA-256, so they share that one assumption.

These still use ordinary Ed25519 keys:

- **your entry wallet**, which money passes through on its way in and out;
- the accounts that pay fees, and Stellar's own consensus;
- **the bond's issuer**. Etherfuse can freeze or take back USTRY, and so could anyone who broke its keys. Circle can freeze USDC.

## Your key

- It makes 1,024 signatures and cannot be changed. Renewing the pass uses about 13 a year (28 days each, the app's default); a restore on a new device or an `npm run exit` run skips 4 to 15. The last 32 are kept for taking out and for stopping the keeper.
- Use the key file on one device at a time. Open on two at once, it can sign one LMS leaf twice, which weakens that half; the ML-DSA-65 signature is still required.

## What an owner pays

About 5 XLM stay in the entry wallet: 2 that Stellar requires and 3 kept for fees. Every renewal of the pass, about once a month, has a network fee. The first pass on mainnet cost 0.5753 XLM; **a renewal has not been measured there**. On a camp of a few dollars the fees can be more than the bonds earn ([figures](MAINNET.md#what-an-owner-pays)).

## Upkeep

Stellar archives contract code that nobody pays to keep. On testnet `npm run extend:testnet` runs daily. On mainnet it costs an estimated 100 XLM per 120 days, first due around 21 Apr 2027, and more if the network's stored state grows past 2.0 GB. Nobody is assigned to do it or pay it yet. If nobody does, the first owner to take everything out after that date can pay about 66 XLM, or more if storage prices rise; that is arithmetic, not a measured restore. A daily read-only check fails when an entry has under 60 days left or the state passes 1.9 GB ([MAINNET.md](MAINNET.md#upkeep)). The project pays the mainnet keeper's network fees for now, with a cap of 10 XLM a day.

## Not done

- No external audit, and none is booked.
- Gift page: no wallet connection or gift has been tested. The mainnet site shows only the camp's address and its QR code.
- OpenZeppelin Channels is wired in as a way to pay fees, and not used on chain.
- The keeper's decision records are signed, but not published.
- A deposit from a real exchange with a memo, and a restore of an archived entry, have not been tried.

`npm run exit`, which empties a camp with no Bondfire service, has three recorded testnet runs. On mainnet it has only been run dry, for words that have no camp ([EXIT.md](EXIT.md#tested)).
