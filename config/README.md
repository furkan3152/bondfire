# Config

Addresses and settings read by the app, the keeper and the scripts. No secrets.

| File                  | What it holds                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `testnet.json`        | The testnet contracts, assets, pool and recorded transactions. Written by the deploy script.               |
| `mainnet.json`        | The mainnet contracts. Written by the mainnet deploy.                                                      |
| `mainnet-inputs.json` | Mainnet addresses that belong to others (USDC, USTRY, the pool, the price feed), checked at their sources. |
| `sites.json`          | The addresses of the two hosted sites, mainnet and practice.                                               |
| `wallets.json`        | Wallets offered on the gift page, and whether each is tested.                                              |

`npm run check:testnet` and `npm run check:mainnet` compare the contracts named here with this repository.
