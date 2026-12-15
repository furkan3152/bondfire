# 0001. Entry wallet as the primary funding and exit path

Status: accepted, 14 Dec 2026

## Context

A camp is a Soroban smart-account vault with a contract (C) address. Most people hold their first XLM on an exchange, and an exchange withdrawal is a classic payment:

- A classic payment cannot name a contract address, so no exchange can send to a camp directly.
- No exchange can send USDC to an account that does not exist or has no USDC trustline.
- A Soroban token transfer carries no memo, so a transfer from a camp straight to an exchange deposit address lands with a success receipt and is never credited.

A second wallet app as the main path (connect a wallet, then transfer to the C address) asks a new user to install and fund another app before anything works.

## Decision

Each camp seed also derives one classic Ed25519 key, `HKDF(seed, "bondfire/v1/" || network || "/ed25519-entry")`. It is domain-separated and one-way, and it is not a SEP-5 path, so the 24 words typed into another wallet app give nothing. Its G account is the user's **entry wallet**:

- **Receive.** The user withdraws XLM from the exchange to the entry address. No memo is needed because the account is theirs alone. The app shows one computed minimum, `Send at least N XLM`, where N covers the base reserve, the trustline reserves, a fee float and the measured deploy and grant rent.
- **Convert and sweep.** While the app is open and unlocked, the entry key converts XLM to USDC on the Stellar DEX and moves pinned Circle USDC into the camp derived from the same seed, never past the camp cap and never below the entry account's minimum balance plus the fee float.
- **Pay fees.** The entry wallet pays for the owner's own transactions (deploy, keeper's pass, take-out, sends). No server sponsors them.
- **Take out.** Every take-out goes from the camp to the entry wallet, a fixed destination with no edit field. A send to an exchange then leaves the entry wallet as a classic transaction with a required memo, submitted with the SEP-29 memo-required check on.
- **Exit hold.** Money that came out of the camp is never swept back until the user confirms it.

The key exists only in the user's browser. It is never sent to or held by any server, so the entry wallet is non-custodial.

External wallets (a plain transfer to the camp's C address, Stellar Wallets Kit on the separate gift page, a QR code) stay as the second path.

## Rejected options

- **External wallets as the primary path.** Every user would need a second wallet app before the first deposit, and exchange users still could not reach the camp.
- **A forwarding account held by the operator.** That is custody of user funds.
- **Sponsored reserves (CAP-33).** They lock operator XLM per account and invite sybil drain.
- **A SEP-5 path from the same 24 words.** Users would type the words into other wallets and expose the post-quantum seeds.
- **Direct transfers from the camp to an exchange.** No memo is possible, so the deposit is lost.

## Consequences

- The entry wallet is a normal Stellar account and is not post-quantum. Money waits there on its way in and out, while it is over the camp limit, and when it is kept as USTRY after a take-out. The README and the `Add wood` sheet say so in one line.
- The sweep runs only while the app is open, because the key lives only in the browser.
- Funds in the entry wallet are recoverable with this app, its second host, or the exit script from the 24 words. Other wallet apps cannot open it.
- The exchange's minimum XLM withdrawal must be at least N. This is stated in the README.
