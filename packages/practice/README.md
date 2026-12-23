# Hosted services

Two entry points that share the keeper loop, the HTTP shell and the static web app:

| Entry                                      | Network | Blueprint             | What it runs                                                                          |
| ------------------------------------------ | ------- | --------------------- | ------------------------------------------------------------------------------------- |
| `npm run start` (`src/server.ts`)          | testnet | `render.yaml`         | the practice site: practice routes, pool rebalancer, rogue-keeper demo, keeper loop   |
| `npm run start:mainnet` (`src/mainnet.ts`) | mainnet | `render.mainnet.yaml` | the mainnet web app, `/healthz`, `/agent.pub` and the keeper loop. No practice routes |

Each refuses to start for the other network. The rest of this page is about the mainnet service, except [what counts as a buy](#what-the-keeper-buys) and [seeing a dip buy on testnet](#see-a-dip-buy-on-testnet).

## Life of the mainnet service

1. **Before the contracts are deployed** (no `config/mainnet.json`): it starts, makes its keys and publishes the public parts. Every page says "Not open yet". No loop runs.
2. **The agent's public key** goes into the deployment: `curl -sSf https://<service>/agent.pub > ~/.config/bondfire/mainnet-agent.pub`, then pass that file to `scripts/deploy.ts --agent-public-key`. The deploy script prints the key's sha256; it must equal `agent.keyHash` on `/healthz`.
3. **After `config/mainnet.json` is committed** the service rebuilds, serves the app and runs the loop every 15 minutes. It buys nothing until step 5.
4. **Fund the fee account**: send XLM to `feePayer.address` on `/healthz`. It pays the network fee of keeper buys and never holds a camp's money.
5. **Let it buy**: set `KEEPER_BUYS` to `on` in the service's environment. `/healthz` then shows `"buying": true`, or why not in `notBuying`.

To stop every keeper buy, remove `KEEPER_BUYS` or suspend the service.

## What the keeper buys

A pass is a plan: an amount per buy, a period (a day, a week or 30 days, counted in ledgers) and, if the owner wants it, dip buying. The fixed rule:

- **`regular`**: up to the amount in a period, in one buy when the USDC is there. With less USDC than that in the camp it buys what is there, down to 1 USDC, and the rest of the amount stays due: a later run buys it once there is at least 1 USDC for it. So a small first deposit, or a gift of 1 USDC, never uses up the period. Each part comes due again one period after it was bought.
- **`dip`**: with dip buying on, one more buy of up to the amount in the same period when the pool sells the bond for at least 0.25% less than it is worth. That is the full price of this buy, pool fee included, against the fund's NAV (mainnet, not older than 36 hours) or the practice pool's target price (testnet). The minimum output it signs holds the pool to that price. A buy under the bond's value does not promise a better return.

Every decision record names the kind, and `lastLoop` on `/healthz` counts both in `boughtBy`.

**The chain cannot tell the two apart.** It enforces the most one buy may spend, the most all buys of a period may spend and the price ceiling. With dip buying on, whoever holds the keeper's key could make the second buy without a dip.

**How the keeper knows which buy is due after a restart.** It reads the spending limit's own history on chain, never its memory. A dip buy spends an odd number of USDC base units, 0.0000001 USDC under a whole amount, and a regular buy an even number, so each entry says which it was. A dip buy of exactly 1 USDC, the smallest the contracts accept, cannot carry the mark. It would be read as a regular buy and take its place in the period, so the keeper never makes it: a plan of 1 USDC a buy gets its regular buys and no dip buy, and `keeper grant-local --dip` refuses that amount. When the history and the swap guard's record disagree, it does not buy.

## When it does not buy

Every buy stays inside the camp's pass, which the contracts enforce. The keeper checks these itself before it signs; `already_bought` can also be the swap guard's answer to a buy it has signed. Each time the USDC waits in the camp and the next run looks again. `lastLoop.finished.skipped` on `/healthz` counts the camps by reason:

| Reason               | Why                                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `price_above_nav`    | the pool asks more than 1% over the fund's NAV (RedStone). Checked when the camp is read, again before signing, and the buy's minimum output holds the pool to it                    |
| `nav_stale`          | the NAV is older than 36 hours, ahead of the clock or cannot be read                                                                                                                 |
| `price_above_cap`    | the pool asks more than the owner's price ceiling                                                                                                                                    |
| `camp_mismatch`      | the factory did not make the camp, or the camp, its pass or the swap guard names another pool, guard, USDC, USTRY or other terms than `config/mainnet.json` and the pass             |
| `bought_this_period` | the plan's buys of this period are made                                                                                                                                              |
| `below_min_buy`      | the camp's USDC is under 1 USDC, or exactly 1 USDC when the dip buy is due                                                                                                           |
| `no_dip`             | the regular buy is made and the pool does not sell the bond for 0.25% less than its value                                                                                            |
| `history_unclear`    | the swap guard knows of a buy that the spending history does not show yet; the next run reads both again                                                                             |
| `already_bought`     | another instance made this buy: the camp's buys, read again before the transaction is sent, show it, or the swap guard refused a second buy in the same ledger (contract error 5214) |

**Two instances during a redeploy.** The swap guard refuses a second buy of a camp in one ledger. Without dip buying a second regular buy cannot land in another ledger either: the spending limit refuses it, or the camp has no USDC left for it. With dip buying on, the plan has room for a second buy, so the shared fee account keeps it out. Each instance prepares its transaction, which fixes the account's sequence number, and only then reads the camp's buys once more. A buy the other instance landed before the number was fixed shows in that read, and nothing is sent. One it lands afterwards uses up the number, and the network refuses this transaction. That last read takes no answer from an older ledger than the newest one the RPC server has already answered from: the mainnet server sometimes steps back one (20 of 246 reads in a row on 22 Dec), and the keeper then asks again every second, for about 15 seconds, and sends nothing if the server stays behind. This holds when both instances pay from the same fee account, as they do here. With OpenZeppelin Channels as the fee payer there is no shared number and a gap of a few seconds is left: two regular buys can land in one period, inside what the owner signed for it, and no dip buy follows in that period.

## Limits on the fee account

Before a buy is signed, its maximum fee must fit under `FEE_DAILY_CAP_XLM` (10) for the last 24 hours and leave the account at `FEE_FLOOR_XLM` (2) or more. The day's fees are read from Horizon, so a restart does not reset them. A fee just allowed counts at its maximum until Horizon lists it. If the account cannot be read, nothing is signed.

**What a day of buying costs.** Almost all of a camp's first buy (about 0.1 XLM) is rent for its new ledger entries. A later buy pays about 0.004 XLM that is not rent (measured on the rehearsal's two keeper buys) and a little rent to keep the entries alive: our estimate is under 0.01 XLM, not yet measured on mainnet. So a daily plan costs the fee account up to about 0.01 XLM a day, 0.02 with a dip buy every day, 0.3 to 0.6 a month. The cap of 10 XLM is then about a hundred first buys or about a thousand later ones a day, and the loop's own limit, 10 buys in a run and 96 runs a day, is 960. Regular buys go before dip buys in every run. A camp that is filled in small steps gets several small regular buys in a period, each with its own fee; a plan's amount bounds them, at 1 USDC or more each.

**Anyone can use up the day's fees.** The factory is open: a stranger can make a camp, give this service's keeper a pass and have it pay the network fee of that camp's buys. At the first-buy fee estimated in [docs/MAINNET.md](../../docs/MAINNET.md) (about 0.1 XLM), about a hundred such first buys a day reach the cap, and no other camp is bought for until the fees are a day old. No camp loses money: USDC waits in it. It shows as `daily_cap_reached` in `feePayer.state` on `/healthz`; the answers are a higher cap or waiting. There is no list of allowed camps. Transactions a stranger sends to the fee account cost it nothing and do not stop buying: each is read from Horizon once and only the account's own fees are counted. After a restart the last day is read again, 4,000 transactions at a time; until that is done, a minute for each 4,000, the state is `unreadable` and nothing is signed.

## The feedback form

`/feedback` on the practice service posts to `POST /api/feedback` (`src/feedback.ts`), which adds a row to the `feedback` table named by `FEEDBACK_DATABASE_URL`. Without that variable, or when the database does not answer, the form says that nothing was saved and keeps the text on the screen. The table and its writer:

```sql
create table public.feedback (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  site text not null check (site in ('practice', 'mainnet')),
  understood text check (understood in ('yes', 'partly', 'no')),
  stuck text check (char_length(stuck) <= 2000),
  would_use text check (would_use in ('yes', 'maybe', 'no')),
  why text check (char_length(why) <= 2000),
  name text check (char_length(name) <= 80),
  may_quote boolean not null default false,
  app_commit text check (char_length(app_commit) <= 40)
);
create role feedback_writer login password '...' connection limit 5;
grant insert (site, understood, stuck, would_use, why, name, may_quote, app_commit)
  on public.feedback to feedback_writer;
```

## See a dip buy on testnet

The practice pool follows the fund's NAV: a rebalancer moves it back. Before a camp's turn it corrects only a pool that is too expensive, so the keeper sees a cheap one; after every loop run it corrects both ways, so a dip lasts until the end of the next run (every 15 minutes) and not longer. Selling bonds in the app also pushes the price down, and is enough when the sale is large for the pool.

1. In the practice app, sign a pass with "Buy the dip" on, for at least 2 USDC a buy, and put USDC in the camp. For amounts up to about 25 USDC a buy the steps below work with the pool as it is (about 2,000 USDC a side on 22 Dec); a much larger buy moves the price up by itself and is not a dip any more.
2. Press "Run the keeper now". It makes the period's `regular` buy.
3. Make a dip. This sells the service's own practice bonds into the practice pool until the price is 3% under the target. No key is needed; the reply names the prices. The service makes one dip in 5 minutes for all visitors; sooner than that it answers `dip_wait` with the time of the next one:

   ```sh
   curl -X POST https://practice.usebondfire.app/api/practice/dip
   ```

4. Press "Run the keeper now" again, before the next loop run ends. It buys once more, and the reply's decision record says `"kind": "dip"`. Without step 3 the camp is skipped as `no_dip`.

Signing a pass, or `POST /api/practice/rebalance`, moves the pool back to its target and so ends a dip: sign first.

## The two secrets

`AGENT_ROOT_SECRET` and `FEE_PAYER_ROOT_SECRET` are random values Render generates. The service derives the agent's ML-DSA-65 key and the fee account's Ed25519 key from them (`src/mainnet-keys.ts`), so no person needs to handle a key.

- **Backup** is optional: copy both values from the Render dashboard straight into a password manager, never into a file in the repository, a chat or a ticket.
- **Agent secret lost or changed:** no money is at risk; the agent can only buy bonds inside each camp's pass. The service then has a new agent key: put its public key and hash into `config/mainnet.json`, commit, and each owner signs a new pass. Until then `/healthz` says `other_agent_key`, the app stays open for the owners and nothing is bought.
- **Agent secret leaked:** set `KEEPER_BUYS` off and replace the secret as above. Owners should send the old keeper home (revoke the pass): the leaked key can still make buys inside it.
- **Fee account secret lost or changed:** the XLM on the old account is lost with it, so keep little there. The service has a new address; fund it. No camp is affected.
