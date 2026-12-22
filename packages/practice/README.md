# Hosted services

Two entry points that share the keeper loop, the HTTP shell and the static web app:

| Entry                                      | Network | Blueprint             | What it runs                                                                          |
| ------------------------------------------ | ------- | --------------------- | ------------------------------------------------------------------------------------- |
| `npm run start` (`src/server.ts`)          | testnet | `render.yaml`         | the practice site: practice routes, pool rebalancer, rogue-keeper demo, keeper loop   |
| `npm run start:mainnet` (`src/mainnet.ts`) | mainnet | `render.mainnet.yaml` | the mainnet web app, `/healthz`, `/agent.pub` and the keeper loop. No practice routes |

Each refuses to start for the other network. The rest of this page is about the mainnet service.

## Life of the mainnet service

1. **Before the contracts are deployed** (no `config/mainnet.json`): it starts, makes its keys and publishes the public parts. Every page says "Not open yet". No loop runs.
2. **The agent's public key** goes into the deployment: `curl -sSf https://<service>/agent.pub > ~/.config/bondfire/mainnet-agent.pub`, then pass that file to `scripts/deploy.ts --agent-public-key`. The deploy script prints the key's sha256; it must equal `agent.keyHash` on `/healthz`.
3. **After `config/mainnet.json` is committed** the service rebuilds, serves the app and runs the loop every 15 minutes. It buys nothing until step 5.
4. **Fund the fee account**: send XLM to `feePayer.address` on `/healthz`. It pays the network fee of keeper buys and never holds a camp's money.
5. **Let it buy**: set `KEEPER_BUYS` to `on` in the service's environment. `/healthz` then shows `"buying": true`, or why not in `notBuying`.

To stop every keeper buy, remove `KEEPER_BUYS` or suspend the service.

## When it does not buy

Every buy stays inside the camp's pass, which the contracts enforce. On mainnet the keeper also checks the first four of these itself, before it signs; the last is the swap guard's answer to a buy it has signed. Each time the USDC waits in the camp and the next run looks again. `lastLoop.finished.skipped` on `/healthz` counts the camps by reason:

| Reason            | Why                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `price_above_nav` | the pool asks more than 1% over the fund's NAV (RedStone). Checked when the camp is read, again before signing, and the buy's minimum output holds the pool to it        |
| `nav_stale`       | the NAV is older than 36 hours, ahead of the clock or cannot be read                                                                                                     |
| `price_above_cap` | the pool asks more than the owner's price ceiling                                                                                                                        |
| `camp_mismatch`   | the factory did not make the camp, or the camp, its pass or the swap guard names another pool, guard, USDC, USTRY or other terms than `config/mainnet.json` and the pass |
| `already_bought`  | the swap guard refused a second buy in the same ledger (contract error 5214)                                                                                             |

**Two instances during a redeploy** cannot buy twice with the same money. The keeper buys everything the camp may spend at once, so after the first buy either its USDC or its weekly limit is used up, and the USDC contract or the spending limit refuses the second. In the same ledger the swap guard refuses it as well. When the RPC server gives no contract error for a failed buy, the second instance tries once more, is refused in the same way and counts the camp as `buy_failed`.

## Limits on the fee account

Before a buy is signed, its maximum fee must fit under `FEE_DAILY_CAP_XLM` (10) for the last 24 hours and leave the account at `FEE_FLOOR_XLM` (2) or more. The day's fees are read from Horizon, so a restart does not reset them. A fee just allowed counts at its maximum until Horizon lists it. If the account cannot be read, nothing is signed.

**Anyone can use up the day's fees.** The factory is open: a stranger can make a camp, give this service's keeper a pass and have it pay the network fee of that camp's buys. At the first-buy fee estimated in [docs/MAINNET.md](../../docs/MAINNET.md) (about 0.1 XLM), about a hundred such buys a day reach the cap, and no other camp is bought for until the fees are a day old. No camp loses money: USDC waits in it. It shows as `daily_cap_reached` in `feePayer.state` on `/healthz`; the answers are a higher cap or waiting. There is no list of allowed camps. More than 1,000 transactions touching the fee account in a day, which a stranger can send it for little, stop buying in the same way (`unreadable`).

## The two secrets

`AGENT_ROOT_SECRET` and `FEE_PAYER_ROOT_SECRET` are random values Render generates. The service derives the agent's ML-DSA-65 key and the fee account's Ed25519 key from them (`src/mainnet-keys.ts`), so no person needs to handle a key.

- **Backup** is optional: copy both values from the Render dashboard straight into a password manager, never into a file in the repository, a chat or a ticket.
- **Agent secret lost or changed:** no money is at risk; the agent can only buy bonds inside each camp's pass. The service then has a new agent key: put its public key and hash into `config/mainnet.json`, commit, and each owner signs a new pass. Until then `/healthz` says `other_agent_key`, the app stays open for the owners and nothing is bought.
- **Agent secret leaked:** set `KEEPER_BUYS` off and replace the secret as above. Owners should send the old keeper home (revoke the pass): the leaked key can still make buys inside it.
- **Fee account secret lost or changed:** the XLM on the old account is lost with it, so keep little there. The service has a new address; fund it. No camp is affected.
