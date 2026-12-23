# What a plan promises

The code calls a signed plan the keeper's pass. You choose how often (every day, week or 30 days), how much each time, a highest price and an end date. You can also allow one more buy per period on a dip. You sign it with both of your post-quantum keys.

## What the chain enforces

- The most the keeper can spend in one buy and in one period.
- The highest price it can pay for a bond.
- The end date, at most 31 days away. A monthly plan needs a new signature about every month.
- Whatever plans follow each other, 7 days never hold more than the factory's 100 USDC.

A day is 17,280 ledgers, 24 hours at today's 5 seconds each.

## What the chain cannot check

The chain sees amounts, not reasons, so it cannot tell whether there was a dip. That the second buy waits for one is the keeper's own rule: it buys once more only when the pool's full price, fee included, is at least 0.25% under the bond's published value. A stolen keeper key could use the second buy without a dip.

On mainnet the hosted keeper also buys only at or under the bond's published value plus 1%. That too is the keeper's rule; the price limit you signed is the chain's.

## What nobody promises

A better return. A cheap bond can get cheaper, and there may be no dip at all.

## Changing a plan

After a buy, another period starts only when the longer of the two periods has passed. The app shows the date before you sign.

## See a dip buy on testnet

Turn on **Buy the dip** (under **More options**) when you sign the plan. After the keeper's regular buy, push the practice pool 3% down (once in 5 minutes, for everyone), then press **Run the bot now** again:

```sh
curl -X POST https://practice.usebondfire.app/api/practice/dip
```

It buys once more, and after that nothing until the next period. A recorded run is in [CLAIMS.md](CLAIMS.md#4-a-signed-plan-is-enforced).
