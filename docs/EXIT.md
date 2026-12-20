# Exit

How to get your money out of a Bondfire camp without the app and without any
Bondfire server. All you need is your 24 camp words (the recovery file holds
them), Node.js 22 and this repository. It targets testnet and, once
`config/mainnet.json` exists, mainnet (`--network mainnet`). Its steps are
unit-tested and were run on testnet one by one (see Tested below); no complete
end-to-end run of `npm run exit` is recorded.

There are two ways out, in order of ease:

1. In the app: `Take out`. Your entry wallet pays the fee. The static app can
   be built with `npm --workspace @bondfire/web run build:testnet`; serving it
   without the practice service has not been tested.
2. `npm run exit`, described here; it takes `--rpc <url>` for any RPC server.

## What `npm run exit` does

```sh
npm ci --ignore-scripts
npm run exit -- --words-file ./camp-words.txt
```

1. Reads your 24 words from `--words-file` or from standard input. Never put
   the words on the command line; the script refuses them there, because shell
   history keeps every argument.
2. Derives your keys from the words: the camp's two post-quantum keys
   (ML-DSA-65 and LMS) and your entry wallet (a normal Stellar G account, not
   post-quantum).
3. Reads the camp's balances (USTRY, USDC fuel, native XLM) and its LMS mark
   (`lms_next_leaf`), and prints a plain summary.
4. Moves every balance from the camp to your own entry wallet, one rule-0
   signature (one LMS leaf) per asset. Before each signature it simulates the
   call and runs the pre-flight: the fee payer has the XLM for the fee and the
   entry wallet has the trustline it needs. If a check fails, nothing is
   signed and no leaf is used. The script keeps no leaf counter of its own, so
   it starts a few leaves above the on-chain mark (the restore gap) and never
   reuses a leaf an earlier, unlanded run may have signed.

The money is then in your entry wallet. The app never sweeps it back into the
camp: it reads the camp-to-entry transfer from the chain and holds the wallet
until you send the money out or choose `Move $X into camp`.

Add `--dry-run` to print the summary and stop before any signature.

## Sending on to an exchange

A Soroban transfer cannot carry a memo, and exchanges credit deposits by memo.
So an exit to an exchange always goes camp -> entry wallet -> exchange, and the
last step is a classic payment that carries the memo.

```sh
npm run exit -- --to GEXCHANGE... --memo 123456 < camp-words.txt
```

- `--memo <memo>`: digits that fit 64 bits become an ID memo; anything else is
  a text memo of at most 28 bytes (UTF-8). A memo that does not fit is refused,
  never cut short.
- `--no-memo`: only if your exchange really gives no memo. A send without a
  memo to an account that sets SEP-29 `config.memo_required` is still refused,
  and the script checks this before it reads your words.
- An M address (muxed) carries its own ID; give no `--memo` with it.
- `As XLM` is the default: your USDC is turned into XLM in the same
  transaction (the minimum is the fresh quote less 2%), and the XLM above
  your entry wallet's minimum balance plus a 3 XLM fee float is sent as a
  plain payment. `--as-usdc` sends USDC instead; use it only if your exchange
  credits USDC on Stellar.
- USTRY taken out of the camp is first sold in the entry wallet, only at or
  above max(NAV, quote) less 0.5% (on testnet: the quote less 0.5%). Below that,
  or without a NAV on mainnet, it is kept as USTRY and the script says so.

`--entry-only` skips the camp and only sends what already waits in the entry
wallet:

```sh
npm run exit -- --to GEXCHANGE... --memo 123456 --entry-only < camp-words.txt
```

## When the entry key is not usable

- `--fee-source <G>` pays the camp transfers from another account. Its secret
  key is read at run time: from `--fee-source-key-file <path>`, or from
  standard input after the 24 words.
- `--direct-soroban-transfer <G>` moves the camp balances in kind straight to
  another G address (for example a fresh one if the entry key was stolen). A
  Soroban transfer carries no memo, so the script refuses M addresses and
  refuses any account that sets SEP-29 `config.memo_required`. Do not send to
  an exchange this way: the deposit would not be credited.

Other options: `--network testnet|mainnet` (default testnet), `--rpc <url>` and
`--horizon <url>` for any RPC and Horizon server.

## The same steps with the raw `stellar` CLI

These calls use Stellar CLI 30 (`stellar --version`). Set the network once:

```sh
export STELLAR_NETWORK=testnet          # or mainnet
CAMP=C...                               # printed by npm run exit -- --dry-run
ENTRY=G...                              # your entry wallet, printed the same way
USDC=$(stellar contract id asset --asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5)
XLM=$(stellar contract id asset --asset native)
```

(The USDC issuer above is testnet's; on mainnet use the issuer in
`config/mainnet.json`.)

Read the camp (no signature, nothing sent):

```sh
stellar contract invoke --id "$CAMP" --source-account "$ENTRY" --send=no -- lms_next_leaf
stellar contract invoke --id "$USDC" --source-account "$ENTRY" --send=no -- balance --id "$CAMP"
stellar contract invoke --id "$XLM"  --source-account "$ENTRY" --send=no -- balance --id "$CAMP"
```

Move money out of the camp: the equivalent call is

```sh
stellar contract invoke --id "$USDC" --source-account "$ENTRY" -- \
  transfer --from "$CAMP" --to "$ENTRY" --amount <stroops>
```

but the camp only accepts it with its ML-DSA-65 and LMS signatures, which the
`stellar` CLI cannot make. For this step use `npm run exit`; it is the part of
the exit that needs this repository.

Send from the entry wallet to an exchange with a memo. First write the entry
wallet's secret key to a new file that only you can read (nothing moves, and
the key is not printed):

```sh
npm run exit -- --write-entry-key ./entry.key < camp-words.txt
```

Check that the exchange requires a memo (SEP-29; `MQ==` means yes). The
`stellar` CLI does not run this check, so do it yourself:

```sh
curl -s https://horizon-testnet.stellar.org/accounts/GEXCHANGE... | jq -r '.data["config.memo_required"]'
```

Then build the payment, add the memo, sign and send it (amounts in stroops; 1
XLM = 10,000,000). Keep at least the minimum balance in the entry wallet:
(2 + its trustlines) x 0.5 XLM.

```sh
stellar tx new payment --source-account "$ENTRY" --destination GEXCHANGE... \
    --amount 1000000 --build-only \
  | stellar tx decode | jq -c '.tx.tx.memo = {"id":"123456"}' | stellar tx encode \
  | STELLAR_SIGN_WITH_KEY="$(cat ./entry.key)" stellar tx sign \
  | stellar tx send
```

For a text memo use `{"text":"your memo"}`. Delete `entry.key` when you are
done.

## Tested

- `exit_script_exchange_send_requires_memo` in
  `packages/core/test/entry/exit.test.ts`: a send to the labelled practice
  exchange in `config/testnet.json` without `--memo` is refused before anything
  is read; `--no-memo` is refused by the SEP-29 check; with `--memo` the
  classic transaction carries an ID memo. Its live part, run in the testnet
  workflow (`BONDFIRE_LIVE_TESTNET=1`), reads the practice exchange from
  testnet Horizon and runs the SDK's SEP-29 check on both transactions without
  submitting either.
- The camp transfers, the SEP-29 refusal and the send with a memo, and the raw
  CLI payment above, were run on testnet with throwaway keys.
