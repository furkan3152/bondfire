# Why Bondfire: the problem and the market

What the problem is, who has it, what people can use today, and what speaks against us. The outside sources were read on 24 Dec 2026, and each figure was compared with the page it links to. Our own counts can be read again with `npm run market`.

## In short

- **The problem:** you want to put $10 a week into US Treasuries and leave it for years, from outside the United States. You can buy by hand every week, hand the money to a company, or give a bot a key. If the bot's key leaks, the money can go with it.
- **It is happening now:** between September and December 2026, three thefts were reported that ran through the keys of bots, one of them only probably. In the largest, the keys could not withdraw. That did not help.
- **What we built:** a bot's key that contracts limit in what it buys, at what price, how much and until when.
- **Where it stands:** new, not audited, and at most 25 USD an account, which $10 a week fills in the third week. [Below about 10 to 23 USD](../README.md#who-it-is-for), fees are more than the bond earns.
- **What we don't know:** how many people want this. We found no survey that asks.

## The problem

### 1. "The bot can't withdraw" is not enough

| 2026                              | What happened                                                                                                                                                                                                                                                                                         | What the key could do                 | In Bondfire                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------ |
| 6 Dec, Hyperliquid                | Four accounts paid $4.92 million for a worthless token in three and a half minutes, through trade-only API keys. The seller withdrew the money ([Bitquery](https://bitquery.io/investigations/hyperliquid-backkk-api-key-drain))                                                                      | Trade anything at any price           | One bond, in one pool, under a price ceiling, with a limit on the amount |
| 30 Sep, the trading bot TradeWiz  | More than 20,000 wallets were emptied of about $459,000. TradeWiz announced "a limited private key exposure" and promised to pay users back ([Bitquery](https://bitquery.io/investigations/tradewiz-hack))                                                                                            | Everything                            | It can't move money out                                                  |
| 7–8 Sep, probably the bot LootBot | One address emptied 2,442 wallets, 277 of them past customers of this bot. Half of the wallets had not sent anything for close to three years or longer. Bitquery calls the link to the bot a statistical match, not proof ([Bitquery](https://bitquery.io/investigations/lootbot-private-key-drain)) | Everything, for as long as it existed | Every plan ends after 31 days at most, and the key's rights end with it  |

A stolen Bondfire key can still overpay inside your plan, by [about $4.80 a week at the highest limits](../README.md#what-it-does-not-protect-you-from), more if the market falls.

**What these cases don't show.** None of them is a savings bot and none is on Stellar. Most of the TradeWiz wallets lost less than a dollar. Leaked keys are not the most common failure either: [CertiK](https://www.certik.com/certik-report/hack3d/certik-hack3d-2026-report) counted 521 exploits and 142 key and wallet compromises in 2026, up to 14 December. Bondfire is a contract that nobody has audited, so it could be the next exploit. That is why the app stops at 25 USD.

### 2. Small amounts fit only if a company holds the money or you do the work

- The US government's own shop, [TreasuryDirect](https://www.treasurydirect.gov/indiv/help/treasurydirect-help/faq), needs a US Social Security number, a US address and a US bank account. Brokers and funds are open to many people abroad.
- In Türkiye, [Akbank](https://www.akbank.com/mevduat-yatirim/yatirim/tahvil-bono/eurobond) trades dollar bonds of mostly Turkish issuers, not US ones, in steps of $1,000. The app [Midas](https://www.getmidas.com/abd-borsalari/) sells US shares from $1, for a fixed $1.50 a trade: 15% of a $10 purchase.
- Among tokenized Treasuries, [BlackRock's BUIDL](https://securitize.io/tokenized-funds) starts at $5 million. [Ondo](https://docs.ondo.finance/general-access-products/usdy/minting-and-redeeming) issues its USDY on Stellar from $5,000, though small amounts trade on Stellar's own exchange.
- Digital dollars alone don't earn: [Circle's terms](https://www.circle.com/legal/usdc-terms) say USDC pays its holder no interest.

### 3. Money left for years may outlive today's signatures

**Why it matters.** No quantum computer can break a Stellar key today, and the Stellar Development Foundation says [no action is needed now](https://stellar.org/quantum-readiness). But an ordinary Stellar address [contains its public key](https://stellar.org/blog/foundation-news/introducing-the-quantum-preparedness-plan), so a future attacker would not have to wait for you to sign. The US standards body NIST [advises against this kind of signature](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf) after 2030 and disallows it in its standards after 2035, and says [a faster timeline is coming](https://www.nist.gov/pqc/nist-statement-implications-recent-research-cryptographic-security).

**Why two signatures.** In November 2026 a new attack on the mathematics behind ML-DSA was published. [A review group of cryptographers](https://cirg.org/statements/1/) said it "falls far short" of breaking the standard, and encouraged pairs built on different mathematics. The owner of a Bondfire account signs with such a pair, ML-DSA and LMS. The bot signs with ML-DSA alone.

**What speaks against it.** The same group recommends the highest security level; we use the middle one. NIST says signatures like LMS are [not for general use](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-208.pdf) and requires special hardware for them; ours are made in a browser, and [our threat model](THREAT_MODEL.md) says how reuse is refused. The bond's issuer, USDC, the ordinary account your money passes through and Stellar itself [still use ordinary signatures](STATUS.md#what-post-quantum-covers). And Stellar plans [post-quantum keys for ordinary accounts](https://stellar.org/blog/foundation-news/stellars-quantum-preparedness-update) in early 2027, so this advantage will shrink.

## What we counted on Stellar

On 24 Dec 2026, for USTRY, the bond Bondfire buys:

- **Most holders are small.** 283 accounts held some, and 164 held one bond or more. The middle one of those held 6.9 bonds, about $7.50. Two accounts held more than 99% of the total. We can't tell savers from test accounts.
- **Few people buy, and most purchases are a program's.** The pool saw 211 purchases in seven days. One program made 183 of them, for one account: it keeps changing the same amount of another token into USTRY ([an example](https://stellar.expert/explorer/public/tx/2dca7e6b442708282c6ca774bc2672a136cb6eb48f33f142e6a239d90fada64c)). That shows automatic buying of this bond, not saving.
- **How that program is allowed to spend** is the usual way on Stellar, a token allowance. An allowance limits the amount and the end date, not where the tokens go. Bondfire's contracts limit that too.
- Two of the 211 went through Bondfire: our own test, and the first person from outside the project.

## How big the market is

- Tokenized US Treasuries were worth [$15.4 billion](https://app.rwa.xyz/treasuries) on 24 Dec 2026, up from $9.1 billion a year earlier. About $1.9 billion of it is on Stellar, the third largest network. Most of it is in large funds, not with small savers.
- USTRY is small: [$12.1 million](https://api.etherfuse.com/statement/attestation/f31235a0-1d2e-4a2c-8f57-0b3773ee59b6.pdf), against [$11.1 million](https://api.etherfuse.com/statement/attestation/4c77666a-ca17-4527-8db9-0ef7d9253e05.pdf) a year earlier.
- In a [2024 survey](https://castleisland.vc/wp-content/uploads/2024/09/stablecoins_the_emerging_market_story_091224.pdf) of 2,541 crypto users in Nigeria, Indonesia, Türkiye, Brazil and India, 47% named saving in dollars as a goal for using stablecoins and 39% named earning a yield. Trading crypto came first, with 50%. The survey was sponsored by Visa and published by two crypto investors.

We give no figure for "our" market. We found no data to build one on.

## What people can use today

We found no other product in which the money stays in the owner's own contract and the bot's key can buy only a Treasury token. These come close, and may suit you better:

| Instead of Bondfire                                                                                                                                  | Better at                                                                                                                                             | What it asks of you                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Jupiter recurring orders](https://docs.jup.ag/user-docs/trade/spot/recurring-orders) on Solana, where USDY also trades                              | Weekly from $10, no key file, no monthly signature                                                                                                    | In its current version, the money for the whole order waits in "a custodial wallet that Jupiter manages"                                                     |
| [Interactive Brokers](https://www.interactivebrokers.com/support/faq/content/overview-recurring-investment-feature-1112361625) recurring investments | A large broker; weekly from $10; short-term Treasury ETFs are on its [fractional list](https://www.interactivebrokers.com/download/fracshare_stk.csv) | A brokerage account, if the company that serves your country offers this                                                                                     |
| [Spiko](https://www.spiko.io/spiko-treasury-bills-dollar), a French fund platform                                                                    | A regulated Treasury bill fund, from $1. It showed 3.92% a year on 24 Dec 2026, against 3.67% for USTRY                                               | An account with identity checks. We saw this fund listed [for 29 European countries](https://docs.spiko.io/documentation/product_overview/fund_availability) |
| Buying USTRY by hand                                                                                                                                 | No bot, so no bot key                                                                                                                                 | You do it every week                                                                                                                                         |

About 93% of what stands behind USTRY is itself [held at Spiko](https://api.etherfuse.com/statement/attestation/f31235a0-1d2e-4a2c-8f57-0b3773ee59b6.pdf). If you live where Spiko sells its fund, going there directly may be simpler, and it paid more on the day we looked.

Bondfire is for people who want to hold the money themselves and still have the buying done for them. Projects with similar code are in [PRIOR_ART.md](PRIOR_ART.md).

## What speaks against us

- **We found no survey that asks.** Those we found are about stablecoins, and cover people who use crypto or plan to. [A newer one](https://www.prnewswire.com/news-releases/from-paychecks-to-purchases-stablecoins-are-becoming-everyday-money-finds-global-survey-302688684.html) (15 countries, 2025) says holders treat stablecoins "as everyday currency rather than as savings".
- **Automatic saving helps less than one would hope.** In [a trial with bank customers in Chile](https://economia.uc.cl/wp-content/uploads/2026/08/1-s2.0-S0304387824001548-main.pdf), people offered automatic transfers had 9.7% more in savings over the first year, but not significantly more in total, and the gain faded. In [a trial in the Philippines](https://users.nber.org/~rdehejia/!@$devo/Lecture%2007%20Savings/supplemental/Ashraff_Karland_Yinn_SEED.pdf), 2 of 202 people took the automatic transfer.
- **We automate the buying, not the putting aside.** You still have to send the money in, and sign a new plan about once a month. Nobody has measured how many people keep doing that.
- **Dollars don't always win.** In Türkiye, [holding dollars lost 8.4%](https://veriportali.tuik.gov.tr/tr/press/58226) of buying power in the year to November 2026, while a lira deposit gained 2.1% before tax. Over the longer run, the lira lost about 78% against the dollar between the 2021 and 2025 averages ([World Bank](https://data.worldbank.org/indicator/PA.NUS.FCRF?locations=TR)).
- **Two people from outside the project have used it with real money**, both contacts of the author: eight buys and 35.46 USDC, 24 to 28 Dec 2026. Both took everything out by 29 Dec, so nobody has saved with it for long.

The honest test is whether people sign a second plan when the first one ends. Anyone will be able to read that on chain.
