# Scripts

Run from the repository root; the `npm run` names are in `package.json`. Results are in [AGENTS.md](../AGENTS.md).

- **Try and check, no key:** [`proof.ts`](proof.ts) (`npm run proof`, read-only check of the on-chain claims, on testnet and mainnet), [`check-deployment.ts`](check-deployment.ts) (`npm run check:testnet`, `npm run check:mainnet`), [`check-registry.mjs`](check-registry.mjs) (`npm run check:registry`), [`mainnet-check.ts`](mainnet-check.ts) (read-only mainnet inputs).
- **Run with throwaway keys:** [`demo.ts`](demo.ts) (`npm run demo`, testnet), [`quickstart.ts`](quickstart.ts) (`npm run demo:local`, a local network).
- **Rehearse mainnet on testnet, throwaway keys:** [`rehearsal.ts`](rehearsal.ts) (the mainnet pool's code, a classic bond, the deploy steps, a camp, the keeper, an issuer freeze; see [MAINNET.md](../docs/MAINNET.md#rehearsal)).
- **Your own camp:** [`exit.ts`](exit.ts) (`npm run exit`, take everything out from the 24 words; see [EXIT.md](../docs/EXIT.md)).
- **Upkeep:** [`extend-ttl.ts`](extend-ttl.ts) (`npm run extend:testnet`, keeps the shared contracts' code and instances alive; mainnet only with `--confirm`), [`check-upkeep.ts`](check-upkeep.ts) (read-only, no key: fails when a mainnet entry has under 60 days left or rent is about to rise; the `upkeep` workflow runs it daily).
- **Deploy:** [`deploy.ts`](deploy.ts), [`deploy-mainnet.ts`](deploy-mainnet.ts), [`deploy-steps.ts`](deploy-steps.ts), [`mainnet-estimate.ts`](mainnet-estimate.ts), [`build-contracts.sh`](build-contracts.sh), [`testnet-exchange.ts`](testnet-exchange.ts), [`return-xlm.ts`](return-xlm.ts) (returns the deployer account's leftover mainnet XLM; needs its key and sends only with `--confirm`).
- **Helpers, not run directly:** `cli.ts` (links and network errors), `deployment.ts` and `onchain.ts` (reading and comparing contracts), `recorded.ts` (the transaction hashes that proof checks), `exit-input.ts` (the exit command's input), `testnet-rent.ts` (tells a rent spike from a failure).
- **CI checks:** `check-*.mjs`, [`check-contract-wasm.sh`](check-contract-wasm.sh), [`wasm-sums.ts`](wasm-sums.ts).

Tests: `npx vitest run scripts`.
