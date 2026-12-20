# Security policy

## Reporting a vulnerability

Report privately by direct message to [@AkdoganCoin on X](https://x.com/AkdoganCoin) or [@AkdoganCoin on Telegram](https://t.me/AkdoganCoin). Please do not open a public issue for anything that could put user funds at risk.

Include the affected component, the steps to reproduce, and, where possible, a transaction hash or a failing test. You will get an acknowledgement within 72 hours.

## Scope

In scope:

- The Soroban contracts under `contracts/` (vault, factory, swap guard, the two signature verifiers, the testnet stand-in contracts).
- The off-chain code under `packages/` and `scripts/`: key derivation and storage in the browser, transaction building and signing, the keeper and its validator, the exit script.
- The deployed instances listed in [`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md) (testnet only at present) and the hosted testnet app.

Out of scope:

- Third-party contracts and services Bondfire calls but does not operate: the Aquarius pool, Etherfuse USTRY, Circle USDC, the RedStone feed, OpenZeppelin Channels, Stellar RPC and Horizon providers.
- The OpenZeppelin `stellar-accounts` library and the unmodified OpenZeppelin example contracts; report those upstream.
- Issues that need a compromised device, browser or operating system of the user.

## What is not audited

Nothing in this repository has had an external security audit. This includes the LMS (RFC 8554) verifier, the ML-DSA-65 verifier wrapper, the vault's LMS leaf rules and the swap guard. The OpenZeppelin `stellar-accounts` 0.8.0 library it builds on was audited by its authors; Bondfire's own code was not.

The threat model, with every known residual risk, is in [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md).
