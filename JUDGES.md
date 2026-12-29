# Where to check what

A short map for anyone reviewing Bondfire for Stellar Hacks: Full Orbit. It follows the four questions on the hackathon page and says where the answer can be checked, including where the answer is weak. It makes no claim about the product that the [README](README.md) does not make.

## In about five minutes

1. **Watch** the [demo](https://youtu.be/VpNBFPKQHwQ) (0:53): one run on the practice site, cut to its main moments and shown at its real speed. Where five seconds or more are left out, mostly waits for the network, the film says how many. It ends with our own small purchase on mainnet, on a block explorer.
2. **Use it** at <https://practice.usebondfire.app>: play money, no wallet. The [six steps](README.md#try-it-in-3-minutes-with-play-money) end with pretending the bot is hacked, and with taking everything out. The [mainnet app](https://usebondfire.app) is the same app with real money.
3. **Run it.** Node.js 22.12 or later, no environment variables, no keys:

   ```sh
   git clone https://github.com/furkan3152/bondfire && cd bondfire
   npm ci --ignore-scripts
   npm run demo    # the whole story on testnet, about a minute
   npm run proof   # compares our claims with testnet and mainnet, read-only
   ```

## Does it build, run and do what the README says?

| Claim                                        | Where to check                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It runs on mainnet                           | In our own camp on 22 Dec 2026: [plan signed](https://stellar.expert/explorer/public/tx/0c6367e645a3f015d737b104307cf9807d985c5430b73a7d9f4ff3c41d09a56d), [1.43 USDC of USTRY bought](https://stellar.expert/explorer/public/tx/53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3), [bonds taken out](https://stellar.expert/explorer/public/tx/4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e) |
| The bot's key can only buy                   | **Pretend the bot is hacked** on the practice site, or `npm run demo`: five misuses refused by the live contracts, checked and not submitted. One that was submitted [failed on the ledger](https://stellar.expert/explorer/testnet/tx/97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11)                                                                                                                          |
| The deployed contracts come from this source | `npm run proof` compares both networks with [`wasm/`](wasm); CI rebuilds it from [`contracts/`](contracts)                                                                                                                                                                                                                                                                                                                        |

Every claim with its own command: [docs/CLAIMS.md](docs/CLAIMS.md).

**Weak here:** the refusals are on testnet, not mainnet. The mainnet run was one small test by us. The hosted bot follows a fixed rule; the version that asks an AI model is written and tested but not switched on.

## Is it new for Stellar?

Three things we found nowhere else on Stellar in this form: a bot key that can only buy one bond, a contract that verifies LMS signatures, and two unrelated post-quantum signatures on every owner action. [docs/PRIOR_ART.md](docs/PRIOR_ART.md) names the closest projects, says what each does that Bondfire does not, and shows how we searched.

**Weak here:** the search was by keyword over the public code of 822 entries and about 50 other projects, so it can have missed one. Savings vaults, capped keepers and post-quantum accounts each existed before; the combination and the LMS verifier are what is new.

## Who is it for, and would they use it?

People outside the United States who want to buy US Treasuries a little at a time and leave them for years: [who it is for, and what it costs](README.md#who-it-is-for).

[docs/WHY.md](docs/WHY.md) is our study of the problem and the market, with every source linked: three thefts through the keys of bots between September and December 2026, one of them only probably, what we counted on Stellar (`npm run market` counts it again), four alternatives and what each does better, and the evidence against us.

[docs/FEEDBACK.md](docs/FEEDBACK.md) has what the first people who used it said, in their words, and what we changed: seven problems, each fixed the day we heard of it. They are friends and contacts of the author, not independent testers.

**Use with real money:** by 28 Dec 2026 the bot had made eight buys for two people from outside the project, 35.46 USDC in all, one a day for each with no day missed. [The account that pays the bot's fees](https://stellar.expert/explorer/public/account/GDF3PP4WSVK4547V4HWMFDGXLR5FHW2TDB5KVZVKZJWZ6AVWCMWELXNB) shows them; the buy of 22 Dec there is our own test. Both then took everything out and sold the bonds, on [28 Dec](https://stellar.expert/explorer/public/tx/b64ecd5420d56a2f6d3a28251b4f933b17baa9d43c4a31941e9d738c4c42ac4f) and [29 Dec](https://stellar.expert/explorer/public/tx/7761ffc1421d485e7e90807f6e7e9fa3e5b85a9a99318f88ef6c7cacbc3468ec). [How they sell](README.md#who-it-is-for) is in the README.

**Weak here:** two people from outside the project have used it with real money, for a few days each, both contacts of the author. Both have taken their money out, so nobody has saved with it for long. No survey we found asks whether people want this. The mainnet app stops at 25 USD, so it cannot carry $10 a week for long yet. By our estimate fees are more than the bonds earn below about 10 to 23 USD. It asks for a key file and a new signature about once a month, which is more work than a passkey app.

## Would another developer trust it and build on it?

| What                                   | Where                                                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Tests                                  | `npm run test:ts` (about 800, 30 s) and `npm test` (adds about 200 in Rust)                                                       |
| CI on every push                       | [Actions](https://github.com/furkan3152/bondfire/actions): tests, contract rebuild, coverage of at least 90% of the contract code |
| Each limit and the test that covers it | [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), with a [gap we found and closed](docs/THREAT_MODEL.md#a-gap-found-before-mainnet)   |
| A part to reuse                        | The LMS verifier, on mainnet, for any smart account: [how to use it](contracts/README.md#use-the-lms-verifier)                    |

**Weak here:** nobody outside the project has audited it. The upkeep of the mainnet contracts is paid until about 21 Apr 2027 and nobody is assigned to pay it after that ([details](docs/MAINNET.md#upkeep)).

## What was made when

The first commit is `336f926`, 15 Dec 2026. The plan and nine short experiments, one of them a trial LMS verifier, came before the window opened; none of that code was copied ([the list](docs/pre-window/PRE_WINDOW.md)). The idea continues an earlier project by the same author, Autumn on Celo. How it was built, and with what help: [Built during the window](README.md#built-during-the-window). The full list of what is real, a stand-in or unfinished is in [docs/STATUS.md](docs/STATUS.md).
