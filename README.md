# Bondfire

**Save in US Treasuries a little at a time. A bot does the buying, and it can't take your money out.**

You sign a plan: how much, how often, the highest price, and when it ends. The bot buys inside that plan, and Stellar refuses everything else it tries. Taking money out needs your own two signatures, both designed to resist quantum computers ("post-quantum").

New here: a bot key that can only buy, and the first verifier for LMS (hash-based) signatures we could find on Soroban ([how we searched](docs/PRIOR_ART.md#how-we-searched)).

|                |                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App**        | [bondfire-mainnet.onrender.com](https://bondfire-mainnet.onrender.com): Stellar mainnet, real money, at most 25 USD a camp                                                                    |
| **Play money** | [bondfire-practice.onrender.com](https://bondfire-practice.onrender.com): the same app on testnet, no wallet needed                                                                           |
| **Video**      | [Watch the demo](https://bondfire-practice.onrender.com/demo.mp4) (1:52)                                                                                                                      |
| **On chain**   | [The factory on mainnet](https://stellar.expert/explorer/public/contract/CDT7THCHU4PVXTZ4MZMA7TIATV53YJ77IKVOKO3ERG43NBSVJNVNBDVX) and [three real transactions](#on-mainnet-with-real-money) |
| **Check it**   | `npm run proof` compares the claims here with both networks ([how to run](#how-to-run))                                                                                                       |

[![ci](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml) **New and not audited: small amounts only.** Live on mainnet since 22 Dec 2026.

<a href="https://bondfire-practice.onrender.com"><img src="docs/img/rogue.png" alt="The live app after pressing Rogue keeper: the word Rejected over a campfire, and five attempts to misuse the bot's key, each refused"></a>

_The practice site. We pretend the bot is hacked and let it try five ways to misuse its key. All five are refused by the live contracts. They are checked without being submitted._

## Who it is for

Imagine someone outside the United States who wants to put $10 a week into US Treasuries for the next ten years.

|                      | By hand               | An ordinary bot                      | Bondfire                                             |
| -------------------- | --------------------- | ------------------------------------ | ---------------------------------------------------- |
| Who remembers to buy | You, every week       | The bot                              | The bot, on the plan you signed                      |
| What its key can do  | There is no bot       | Often everything, withdrawals too    | Buy one bond, inside your limits                     |
| If the key is stolen | Nothing to steal      | Then the thief can empty the account | The thief can overpay inside your plan, not withdraw |
| Taking money out     | You                   | You, or anyone with the key          | Only you, with two post-quantum signatures           |
| Your work            | A purchase every week | Watching the bot                     | A new signature about once a month                   |

The bond is [USTRY](https://stellar.org/blog/foundation-news/global-bonds-local-impact-stablebonds-on-stellar), issued by Etherfuse for eligible people outside the United States. About 1,200 Stellar accounts were set up to hold it on 20 Dec 2026 ([how we counted](docs/CLAIMS.md#how-many-accounts-can-hold-ustry)).

**What it costs.** On mainnet, making the camp, signing a plan, moving money in, the first buy and taking out cost 1.11 XLM in network fees altogether ([each fee](docs/DEPLOYMENTS.md#mainnet)). You also pay a network fee each time you sign again, and about 5 XLM stay in your entry wallet. With only a few dollars in a camp, fees can be more than the bonds earn.

**Why not a passkey savings app?** Several exist, and signing in with your face is easier. Bondfire asks for more, a key file and a new signature about once a month. In return the bot's key can do one thing only, and your own keys do not depend on the signatures a quantum computer is expected to break. It suits money you mean to leave alone for years.

Nobody outside the project uses Bondfire yet.

## On mainnet, with real money

The whole path, in the project's own camp, on 22 Dec 2026:

| Step                                                       | On chain                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The owner signed a plan with two post-quantum keys         | [transaction](https://stellar.expert/explorer/public/tx/0c6367e645a3f015d737b104307cf9807d985c5430b73a7d9f4ff3c41d09a56d) |
| The bot bought 1.43 USDC of USTRY, tokenized US Treasuries | [transaction](https://stellar.expert/explorer/public/tx/53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3) |
| The owner took the bonds out                               | [transaction](https://stellar.expert/explorer/public/tx/4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e) |

A small test of the whole path, not a saver's account. The refusals are on testnet: here a misused bot key tried to slip a second trade into a buy, and the ledger recorded it as [failed](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11). `npm run proof` reads all of these back from the chain.

## Try it in 3 minutes, with play money

Open **<https://bondfire-practice.onrender.com>**. No wallet, no sign-up, play money.

1. **Practice camp**: save the key file, open it again, choose a PIN.
2. **Get test wood**: free test money arrives and your camp is built.
3. Choose a plan and **Hold to sign**.
4. **Run the keeper now**: the bot buys $10 of practice bonds.
5. **Rogue keeper**: the bot is "hacked" and tries five things. Watch each one fail.
6. **Take out**: type any number as the memo (the reference an exchange asks for) and **Hold to sign**. Everything leaves.

The app is a campsite, so a few words have a second meaning:

| In the app        | What it is                                                                  |
| ----------------- | --------------------------------------------------------------------------- |
| **Camp**          | Your savings account: a smart contract that only your keys open             |
| **Wood**          | The money you put in                                                        |
| **Keeper**        | The bot that buys                                                           |
| **Keeper's pass** | The plan you sign for it                                                    |
| **Entry wallet**  | An ordinary Stellar account your money passes through on its way in and out |

## How it works

```mermaid
flowchart LR
    you["You<br/>two post-quantum keys"] -->|"sign a plan · take money out"| camp["Your camp<br/>a contract on Stellar"]
    keeper["The keeper<br/>one post-quantum key"] -->|"buy, inside the plan"| camp
    camp -->|USDC| pool["Bond pool<br/>Aquarius"]
    pool -->|USTRY| camp
```

| The keeper can                                | The keeper can't                            |
| --------------------------------------------- | ------------------------------------------- |
| Buy the bond, in one pool                     | Send or withdraw anything                   |
| Spend up to your limit per buy and per period | Spend more, or ever over 100 USDC in 7 days |
| Pay up to your highest price                  | Pay more than that, or sell your bonds      |
| Work until the end date, 31 days at most      | Renew its own pass                          |

These limits are checked by the contracts on every request, not by our server. [What a plan promises](docs/PLANS.md) has the details, including the optional extra buy on a dip.

**Why two signatures?** Savings that sit for years need a key that stays safe for years. Your two keys use unrelated mathematics, ML-DSA-65 (lattices) and LMS (hash functions). If one of them is broken one day, the other still holds.

## What is new here

1. **A bot key that can make one kind of purchase and nothing else:** one pool, one direction, a highest price, limits per buy and per period. The key itself is post-quantum too.
2. **A Soroban contract that checks LMS signatures**, a hash-based standard (RFC 8554). Any project can use [the verifier](contracts/core/verifier-lms). It supports one LMS parameter set, and the calling account must keep track of used signature numbers.
3. **Two unrelated post-quantum signatures on every owner action**, on an account built with OpenZeppelin's smart-account library.

We searched about 800 public repositories by keyword on 22 Dec 2026 and found no other with any of these three exactly. The closest:

| Project                                           | How close                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [Astral](https://github.com/Bleyle823/Astral-)    | Two post-quantum signatures for larger spends and admin actions. Its agent key can transfer, up to a cap |
| [Kikko](https://github.com/FatihX1X/Kikko)        | A post-quantum agent key with limits. It can transfer and swap                                           |
| [Constella](https://github.com/Ary0520/Constella) | A USTRY savings vault with a keeper inside a signed policy, on ordinary passkeys                         |

[PRIOR_ART.md](docs/PRIOR_ART.md) has the full comparison and how we searched.

## How to run

You need git and Node.js 22.12 or later. There are **no environment variables and no keys to set**.

```sh
git clone https://github.com/furkan3152/bondfire && cd bondfire
npm ci --ignore-scripts
npm run demo
```

`npm ci` ends with an audit warning: it is about WalletConnect code that this app never loads ([details](AGENTS.md#install)).

`npm run demo` runs the whole story on testnet with throwaway keys, in about a minute: a camp, a plan, a real buy, five refused attempts, and the money out. It prints a link for every transaction. If it exits with code 75, testnet storage is too expensive at that moment for everyone; try again later.

| Command           | What it does                                                                                                          | Time       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ---------- |
| `npm run proof`   | Checks the on-chain claims against testnet and mainnet. Read-only                                                     | under 30 s |
| `npm run test:ts` | The TypeScript tests                                                                                                  | about 30 s |
| `npm test`        | All tests, Rust included. Needs [rustup](https://rustup.rs). The first run compiles Rust and needs about 7 GB of disk | minutes    |

More commands, with their expected results, are in [AGENTS.md](AGENTS.md).

## The code

| Folder                    | What is there                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------- |
| [`contracts/`](contracts) | The Soroban contracts, in Rust: camp, factory, buy-only guard, signature verifiers |
| [`packages/`](packages)   | Keys and transactions, the keeper, and the hosted service, in TypeScript           |
| [`apps/web/`](apps/web)   | The app                                                                            |
| [`scripts/`](scripts)     | Demo, proof, deployment and exit                                                   |
| [`docs/`](docs)           | Everything longer than this page                                                   |

- 200 Rust tests and about 760 TypeScript tests. CI fails if tests cover less than 90% of the contract code.
- CI rebuilds the contracts and compares them with [`wasm/`](wasm); `npm run proof` compares that with both networks.
- Built on OpenZeppelin `stellar-accounts` 0.8 and its spending-limit example, unmodified. The camp has no upgrade function.
- [Threat model](docs/THREAT_MODEL.md): each limit, with the test that covers it.

## What it does not protect you from

- **A stolen bot key can still cost you money.** It can't withdraw, but it can overpay inside your plan, and a thief trading against you can keep the difference: about $4.80 a week at the highest limits, more if the market falls.
- **The bond's issuer** can freeze or take back USTRY. Its price can also fall.
- **The entry wallet is an ordinary account**, not post-quantum. Money passes through it on its way in and out. Anything above the 25 USD limit stays there as XLM, whose price moves, until you send it out.
- **Losing your key file.** It is your only real backup: a browser, Safari above all, can delete the copy on your device after a week without a visit. Without the file, nobody can open the camp, including us.
- **Storage costs after April 2027.** Stellar charges for keeping contracts stored, and nobody is assigned yet to pay it. If nobody does, the first take-out after 21 Apr 2027 could cost about 66 XLM, or more if network prices rise ([details](docs/MAINNET.md#upkeep)).
- **Nobody has audited this.** Our own review found a real gap before mainnet and closed it: [what it was](docs/THREAT_MODEL.md#a-gap-found-before-mainnet).

**Real, stand-in, unfinished.** On testnet the bond is pUSTRY, a stand-in we made; mainnet uses the real USTRY. The hosted keeper follows a fixed rule. A version that asks an AI model is written and tested but not switched on. The gift page is untested with a wallet. The full list is in [STATUS.md](docs/STATUS.md).

## Built during the window

Bondfire was built for Stellar Hacks: Full Orbit (14 to 29 Dec 2026). The first commit is `336f926`, 15 Dec 2026. The plan and some throwaway experiments came before the window opened on 14 Dec; none of that code was copied. [PRE_WINDOW.md](docs/pre-window/PRE_WINDOW.md) lists them.

The code was written with an AI coding agent working from that plan; tests and CI checks gate every change.

The idea of a capped buying agent continues an earlier project by the same author, [Autumn](https://github.com/furkan3152/AUtumn) on Celo; all Bondfire code was written inside the window.

## Licence

[MIT](LICENSE). Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
