# Packages

The TypeScript workspaces shared by the web app, the keeper and the scripts.

- [`core`](core): keys from the 24 words, the LMS and ML-DSA-65 signers, the auth digest, the transaction pipeline, camp calls and the entry wallet.
- [`keeper`](keeper): the keeper (fixed rule and model decider, validator, fee payers, decision records) and the `stellar-bondfire` CLI plugin (`npm run keeper -- status --camp C...`).
- [`practice`](practice): the hosted services: the testnet one behind the live app (practice routes, keeper loop, pool rebalancer, rogue keeper) and the mainnet one (web app and keeper loop).

Test from the repository root: `npx vitest run packages`. The keeper's model decider is unit-tested (`keeper/test/rogue-model.test.ts`); the hosted testnet service runs the fixed rule.
