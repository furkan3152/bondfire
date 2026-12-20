# Web app

The camp app (`index.html`) and the gift page (`gift.html`), built with Vite.

- Run locally on testnet: `npm --workspace @bondfire/web run dev` (from the repository root). Keeper buys need the practice service on port 8787 and its testnet secrets; without them use <https://bondfire-practice.onrender.com>.
- Build for testnet: `npm --workspace @bondfire/web run build:testnet`.
- Unit tests: `npx vitest run apps/web`. Browser path on testnet: `npm --workspace @bondfire/web run e2e` (Playwright; the `testnet` workflow runs it).

The gift page uses Stellar Wallets Kit; no wallet connection is tested yet (`config/wallets.json`).
