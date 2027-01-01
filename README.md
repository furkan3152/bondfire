# Bondfire

**Save in US Treasuries (US government bonds) every week with a bot that can only buy, while only you can withdraw.**

<a href="https://usebondfire.app"><img src="docs/img/home.png" alt="The Bondfire app: a snowy camp at night with a cabin, a fire and the words A little into US Treasuries, every week"></a>

You want to put away $10 a week, for years. By hand, you have to remember every week. A bot never forgets, but an ordinary bot's key could empty your account.

**Bondfire gives the bot a key that can only buy.** You sign a plan: how much, how often, the highest price, and when it ends. Contracts on the Stellar network refuse everything else. Taking money out needs your own two signatures, both designed to resist quantum computers.

|                 |                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App**         | [usebondfire.app](https://usebondfire.app): Stellar mainnet, real money. The app puts at most 25 USD into an account                                                                                                                                                                                                                                                                                                       |
| **Play money**  | [practice.usebondfire.app](https://practice.usebondfire.app): the same app on testnet, no wallet needed                                                                                                                                                                                                                                                                                                                    |
| **Video**       | [Watch the demo](https://youtu.be/VpNBFPKQHwQ) (0:53), or [as a file](https://practice.usebondfire.app/demo.mp4). The bot is "hacked" at [0:25](https://youtu.be/VpNBFPKQHwQ?t=25)                                                                                                                                                                                                                                         |
| **Used so far** | Eight buys with real money, 24 to 28 Dec 2026 (seven by 27 Dec, the number in our submission), for two people from outside the project, both contacts of the author. Both have since taken everything out ([details](#on-mainnet-with-real-money)). About 700 on testnet in the week to 28 Dec, our own tests included (`npm run proof` counts the last seven days). [Seven problems reported and fixed](docs/FEEDBACK.md) |
| **On chain**    | [The factory on mainnet](https://stellar.expert/explorer/public/contract/CDT7THCHU4PVXTZ4MZMA7TIATV53YJ77IKVOKO3ERG43NBSVJNVNBDVX) and [three real transactions](#on-mainnet-with-real-money)                                                                                                                                                                                                                              |
| **Check it**    | `npm run proof` compares the claims here with both networks ([how to run](#how-to-run))                                                                                                                                                                                                                                                                                                                                    |

[![ci](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/furkan3152/bondfire/actions/workflows/ci.yml) **New and not audited: small amounts only.** Live on mainnet since 22 Dec 2026.

## Who it is for

People outside the United States who want to save in US Treasuries a little at a time and leave the money alone for years.

|                      | An ordinary bot                      | Bondfire                                             |
| -------------------- | ------------------------------------ | ---------------------------------------------------- |
| Its key can          | Often do everything, withdrawals too | Buy one bond, inside your limits                     |
| If the key is stolen | The thief can empty the account      | The thief can overpay inside your plan, not withdraw |
| Taking money out     | You, or anyone with the key          | Only you, with two signatures                        |
| Your work            | Watching the bot                     | A new signature about once a month                   |

<a href="https://practice.usebondfire.app"><img src="docs/img/rogue.png" alt="The app after pressing Pretend the bot is hacked: the word Rejected over the fire, and five attempts to misuse the bot's key, each refused"></a>

_The app with play money. We pretend the bot is hacked: it tries to overspend, overpay, sell the bonds and take the money. The live contracts refuse all five attempts (checked, not submitted)._

**Why we built it.** "The bot can't withdraw" is not enough. On 6 Dec 2026 trade-only keys made four accounts on another network pay $4.92 million for a worthless token, in three and a half minutes ([Bitquery's report](https://bitquery.io/investigations/hyperliquid-backkk-api-key-drain)). A bot's key must also be limited in what it buys, at what price, how much and until when. [Why Bondfire](docs/WHY.md) has the problem, the market, the alternatives and what speaks against us, with sources.

**The bond** is [USTRY](https://app.etherfuse.com/bonds/USTRY), issued by Etherfuse. Its bonds are [only for certain people outside the United States, in some countries](https://stellar.org/blog/foundation-news/global-bonds-local-impact-stablebonds-on-stellar), and Bondfire does not check who you are, so read the issuer's terms first. It is a young market: on 23 Dec 2026, 1,206 Stellar accounts were set up to hold it and 283 held some ([how we counted](docs/CLAIMS.md#how-many-accounts-can-hold-ustry)).

**What it costs.** On mainnet, opening the account, signing a plan, moving money in and taking it out cost the owner 1.01 XLM in network fees, about $0.11 ([each fee](docs/DEPLOYMENTS.md#mainnet)). The project pays the bot's own fees for now. Signing again every month is estimated at $0.35 to $0.82 a year. At the 3.65% a year the bond pays today, an account earns that back from about 10 to 23 USD; below that, fees are more than the bonds earn ([the sums](docs/MAINNET.md#what-an-owner-pays)). About 5 XLM ($0.55) stay behind in the ordinary account your money passes through.

**How you sell.** Press **Take out**, any day, without asking us. The bonds leave your account and are sold for USDC on Stellar's own exchange, and the money can go straight on to the exchange you use, as XLM or USDC. The app sells at no less than 99.5% of the bond's published value; if nobody pays that, you keep the bonds and decide. You can also take the bonds out unsold. In our own test, buying and selling 1.43 USDC lost 0.2%, besides the network fees ([the sale](https://stellar.expert/explorer/public/tx/d860e9c0208f5fad480600180bd5e844ffecc66effcfb2aac47054ad58c96be5)). The app takes everything out at once, not a part, and without the app there is [`npm run exit`](docs/EXIT.md), which has moved money on testnet only.

**What it carries today.** Because nobody has audited it, the app stops at 25 USD an account: at $10 a week, that is full in the third week. The limit is in the app, not in the contracts.

**Why not a passkey savings app?** Several exist, and signing in with your face is easier. Bondfire asks for a key file and a monthly signature. In return, your own keys are a kind designed to resist quantum computers. It suits money you mean to leave alone for years.

## On mainnet, with real money

The whole path, in the project's own account, on 22 Dec 2026:

| Step                                                       | On chain                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The owner signed a plan with two post-quantum keys         | [transaction](https://stellar.expert/explorer/public/tx/0c6367e645a3f015d737b104307cf9807d985c5430b73a7d9f4ff3c41d09a56d) |
| The bot bought 1.43 USDC of USTRY, tokenized US Treasuries | [transaction](https://stellar.expert/explorer/public/tx/53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3) |
| The owner took the bonds out                               | [transaction](https://stellar.expert/explorer/public/tx/4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e) |

On 24 Dec 2026 the first person from outside the project opened an account with their own money and signed a plan, and the bot made [its first buy for them](https://stellar.expert/explorer/public/tx/208888f6061e6b0d39d23d25fe292d6802b54cd003d0c2dd205a342dc36c00bc): 5 USDC of USTRY. A second person followed on 25 Dec. Both chose daily plans. By 28 Dec the bot had made eight buys for them, 35.46 USDC in all, with no day missed ([the account that pays the bot's fees](https://stellar.expert/explorer/public/account/GDF3PP4WSVK4547V4HWMFDGXLR5FHW2TDB5KVZVKZJWZ6AVWCMWELXNB) shows each one). Then both took everything out: bonds bought for 20.00 USDC [sold for 19.97](https://stellar.expert/explorer/public/tx/b64ecd5420d56a2f6d3a28251b4f933b17baa9d43c4a31941e9d738c4c42ac4f) on 28 Dec, and bonds bought for 15.46 USDC [sold for 15.43](https://stellar.expert/explorer/public/tx/7761ffc1421d485e7e90807f6e7e9fa3e5b85a9a99318f88ef6c7cacbc3468ec) on 29 Dec, 0.2% less each time. So this shows the whole path working for other people, not yet years of saving.

The run in the table was our own small test, not a saver's account. The refusals were tested on testnet, not here. One misuse was sent there for real, and the ledger recorded it as [failed](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11). `npm run proof` reads the three transactions in the table and that failed one back from the chain.

## Try it in 3 minutes, with play money

Open **<https://practice.usebondfire.app>**. No wallet, no sign-up, play money.

1. **Get started**: save the key file, open it again, choose a PIN.
2. **Get free test money**: it comes from Stellar's own test faucet, and your account is made.
3. Keep the plan at $10 a week and press **Hold to sign** for about a second.
4. Wait about 20 seconds for the money to arrive, then **Run the bot now**: the bot buys $10 of practice bonds.
5. **Pretend the bot is hacked**: it tries five things. Watch each one fail.
6. **Take out**: type any number as the memo (the reference an exchange asks for) and **Hold to sign**. The account ends up empty; a few XLM stay in the ordinary account the money passed through.

Then tell us what was unclear: [the feedback form](https://practice.usebondfire.app/feedback) takes a minute, in any language. [What people told us so far, and what changed](docs/FEEDBACK.md). **Real money ›** and **Play money ›**, on the first screen and in the menu, lead from one site to the other.

The code and the documents use three short names: a **camp** is your account, a smart contract that only your keys open; the **keeper** is the bot; a **pass** is the plan you sign for it. The **entry wallet** is the ordinary Stellar account your money passes through on its way in and out.

## How it works

```mermaid
flowchart LR
    you["You<br/>two post-quantum keys"] -->|"sign a plan · take money out"| camp["Your account<br/>a contract on Stellar"]
    keeper["The bot<br/>one post-quantum key"] -->|"buy, inside the plan"| camp
    camp -->|USDC| pool["Bond pool<br/>Aquarius"]
    pool -->|USTRY| camp
```

| The bot can                                   | The bot can't                               |
| --------------------------------------------- | ------------------------------------------- |
| Buy the bond, in one pool                     | Send or withdraw anything                   |
| Spend up to your limit per buy and per period | Spend more, or ever over 100 USDC in 7 days |
| Pay up to your highest price                  | Pay more than that, or sell your bonds      |
| Work until the end date, 31 days at most      | Renew its own pass                          |

These limits are checked by the contracts on every request, not by our server. [What a plan promises](docs/PLANS.md) has the details, including the optional extra buy on a dip.

**Why two signatures?** Savings that sit for years need a key that stays safe for years. Your two keys use unrelated mathematics, ML-DSA-65 (lattices) and LMS (hash functions). If one of them is broken one day, the other still holds.

## What is new here

Many projects cap how much an agent can pay. Bondfire's bot cannot pay anyone: its key can make one kind of purchase, and the bonds stay in your account.

1. **A bot key that can make one kind of purchase and nothing else:** one pool, one direction, a highest price, limits per buy and per period. The key itself is post-quantum too.
2. **A Soroban contract that checks LMS signatures**, a hash-based standard (RFC 8554). Any project can use it: [how](contracts/README.md#use-the-lms-verifier). It supports one LMS parameter set, and the calling account must keep track of used signature numbers.
3. **Two unrelated post-quantum signatures on every owner action**, on an account built with OpenZeppelin's smart-account library.

We searched the public code of the 822 projects entered in this hackathon by 23 Dec 2026, and about 50 more, and found no other with any of these three exactly. The closest:

| Project                                             | How close                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Astral](https://github.com/Bleyle823/Astral-)      | Two post-quantum signatures for larger spends and admin actions. Its agent key can transfer, up to a cap    |
| [Kikko](https://github.com/FatihX1X/Kikko)          | A post-quantum agent key with limits. It can transfer and swap                                              |
| [Constella](https://github.com/Ary0520/Constella)   | A USTRY savings vault with a keeper inside a signed policy, on ordinary passkeys                            |
| [Autopilot](https://github.com/bolabeatz/autopilot) | Regular and dip buys through Aquarius under on-chain rules. It buys XLM, and its keeper needs no key at all |
| [Bóveda](https://github.com/boveda-labs/boveda)     | A savings vault with a post-quantum owner key and a waiting period. No regular buying and no agent key      |

[PRIOR_ART.md](docs/PRIOR_ART.md) has the full comparison and how we searched.

## How to run

You need git and Node.js 22.12 or later. There are **no environment variables and no keys to set**.

```sh
git clone https://github.com/furkan3152/bondfire && cd bondfire
npm ci --ignore-scripts
npm run demo
```

`npm ci` prints two "Unsupported engine" warnings and an audit warning. Both are expected. The audit warning is about one wallet library, which only the testnet gift page uses and the mainnet app does not contain ([details](AGENTS.md#install)).

`npm run demo` runs the whole story on testnet with throwaway keys, in about a minute: an account, a plan, a real buy, five refused attempts, and the money out. It prints a link for every transaction. Testnet is shared, so a step can fail: the demo then says which one, and running it again starts fresh with new keys. If it exits with code 75, testnet storage is too expensive at that moment for everyone; try again later.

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

- 200 Rust tests and about 800 TypeScript tests. CI fails if tests cover less than 90% of the contract code.
- CI rebuilds the contracts and compares them with [`wasm/`](wasm); `npm run proof` compares that with both networks.
- Built on OpenZeppelin `stellar-accounts` 0.8 and its spending-limit example, unmodified. The account contract has no upgrade function.
- [Threat model](docs/THREAT_MODEL.md): each limit, with the test that covers it.

## What it does not protect you from

- **A stolen bot key can still cost you money.** It can't withdraw, but it can overpay inside your plan, and a thief trading against you can keep the difference: about $4.80 a week at the highest limits, more if the market falls.
- **The bond's issuer** can freeze or take back USTRY. Its price can also fall. In February 2026 someone [pushed up its market price](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain) to borrow against it elsewhere on Stellar. Bondfire lends nothing, and the contracts refuse a buy above your highest price.
- **The entry wallet is an ordinary account**, not post-quantum. Money passes through it on its way in and out. Anything above the 25 USD limit stays there as XLM, whose price moves, until you send it out.
- **Losing your key file.** It is your only real backup: a browser, Safari above all, can delete the copy on your device after a week without a visit. Without the file, nobody can open the account, including us.
- **Storage costs after April 2027.** Stellar charges for keeping contracts stored, and nobody is assigned yet to pay it. If nobody does, the first take-out after 21 Apr 2027 could cost about 66 XLM, or more if network prices rise ([details](docs/MAINNET.md#upkeep)).
- **Nobody has audited this.** Our own review found a real gap before mainnet and closed it: [what it was](docs/THREAT_MODEL.md#a-gap-found-before-mainnet).

## What is not finished

- Two people from outside the project have used Bondfire with real money, [24 to 29 Dec 2026](#on-mainnet-with-real-money). Both are contacts of the author, and both have taken their money out.
- On testnet the bond is pUSTRY, a stand-in we made. Mainnet uses the real USTRY.
- The hosted bot follows a fixed rule. A version that asks an AI model is written and tested but not switched on.
- The gift page is untested with a wallet.

The full list is in [STATUS.md](docs/STATUS.md).

## Built during the window

Bondfire was built for Stellar Hacks: Full Orbit (14 to 29 Dec 2026). The first commit is `336f926`, 15 Dec 2026. The plan and some throwaway experiments, one of them a trial LMS verifier, came before the window opened on 14 Dec; none of that code was copied. [PRE_WINDOW.md](docs/pre-window/PRE_WINDOW.md) lists them.

The code was written with an AI coding agent working from that plan; tests and CI checks gate every change.

The idea of a capped buying agent continues an earlier project by the same author, [Autumn](https://github.com/furkan3152/AUtumn) on Celo; all Bondfire code was written inside the window.

## Licence

[MIT](LICENSE). Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
