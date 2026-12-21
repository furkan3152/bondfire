# Exit

How to get your money out of a Bondfire camp without the app and without any
Bondfire server. All you need is the recovery file the app saved (it holds
your 24 camp words), Node.js 22 and this repository. It targets testnet and,
once `config/mainnet.json` exists, mainnet (`--network mainnet`). Two recorded
testnet runs, from camp to exchange with a bond sale on the way, are under
[Tested](#tested).

On testnet the bonds are pUSTRY, a stand-in for USTRY, and the script names
them so.

There are two ways out, in order of ease:

1. In the app: `Take out`. Your entry wallet pays the fee. The static app can
   be built with `npm --workspace @bondfire/web run build:testnet`; serving it
   without the practice service has not been tested.
2. `npm run exit`, described here; it takes `--rpc <url>` for any RPC server.

## What `npm run exit` does

The usual command takes everything out and on to your exchange in one run:

```sh
npm ci --ignore-scripts
npm run exit -- --words-file ./bondfire-camp-testnet.json --to GEXCHANGE... --memo 123456
```

Without `--to` it stops after step 4, with the money in your entry wallet.
`npm run exit -- --help` prints every option.

1. Reads your 24 words from `--words-file` or from standard input.
   `--words-file` takes the recovery file itself or a text file with the 24
   words. Never put the words on the command line; the script refuses them
   there, because shell history keeps every argument. `.gitignore` keeps
   `bondfire-camp-*.json` and `*words*.txt` out of git, but keep these files
   outside the repository anyway.
2. Derives your keys from the words: the camp's two post-quantum keys
   (ML-DSA-65 and LMS) and your entry wallet (a normal Stellar G account, not
   post-quantum).
3. Reads the camp's balances (bonds, USDC, native XLM) and its LMS mark
   (`lms_next_leaf`), and prints a plain summary.
4. Moves every balance from the camp to your own entry wallet, one rule-0
   signature (one LMS leaf) per asset. Before each signature it simulates the
   call and runs the pre-flight: the fee payer has the XLM for the fee and the
   entry wallet has the trustline it needs. If a check fails, nothing is
   signed and no leaf is used. The script keeps no leaf counter of its own, so
   every run starts 4 to 15 leaves above the on-chain mark (the restore gap)
   and spends those leaves. That makes reusing a leaf that an earlier,
   unlanded run signed unlikely (1 in 12 per earlier run at the same mark),
   not impossible; each owner action still needs the ML-DSA-65 signature too.
   Every transaction is printed with an explorer link.

If an issuer has frozen one of the assets, that asset stays in the camp (the
script prints `stays in camp`) and the others still leave. Run the command
again when the freeze is lifted.

The money is then in your entry wallet. The app never sweeps it back into the
camp: it reads the camp-to-entry transfer from the chain and holds the wallet
until you send the money out or choose `Move $X into camp`.

Add `--dry-run` to print the summary and stop before any signature; it ends
with `Dry run: nothing was signed or sent.` With `--to`, its `send` line adds
what the run would first bring into the entry wallet (the camp's USDC and XLM,
and the sale minimum for the bonds at the current quote) to what the wallet
holds now, and the line under it says which part comes from where. The real
run prices the sale again, so its amounts differ a little.

## Sending on to an exchange

A Soroban transfer cannot carry a memo, and exchanges credit deposits by memo.
So an exit to an exchange always goes camp -> entry wallet -> exchange, and the
last step is a classic payment that carries the memo. The usual command above
does this with `--to` and `--memo`:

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
- Every bond in the entry wallet is first sold there: the ones just taken out
  and any an earlier run or the app left there. The script prints what the
  entry wallet holds (`entry holds`) and sells only at or above max(NAV,
  quote) less 0.5% (on testnet: the quote less 0.5%). Below that, or without
  a NAV on mainnet, the bonds stay in the entry wallet and the last line says
  how many; run the same command again later.

`--entry-only` skips the camp and only sells and sends what already waits in
the entry wallet:

```sh
npm run exit -- --words-file ./bondfire-camp-testnet.json --to GEXCHANGE... --memo 123456 --entry-only
```

## When the entry key is not usable

- `--fee-source <G>` pays the camp transfers from another account. Its secret
  key is read at run time: from `--fee-source-key-file <path>`, or from
  standard input after the 24 words.
- `--direct-soroban-transfer <G>` moves the camp balances in kind straight to
  another G address (for example a fresh one if the entry key was stolen). The
  address must already exist and hold the USDC trustline (on mainnet also the
  USTRY trustline) for each asset it receives; the script checks this before
  any signature. A Soroban transfer carries no memo, so the script refuses M
  addresses and refuses any account that sets SEP-29 `config.memo_required`.
  Do not send to an exchange this way: the deposit would not be credited.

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
npm run exit -- --write-entry-key ./entry.key --words-file ./bondfire-camp-testnet.json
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

The first recorded run on testnet, 21 Dec 2026, of the usual command on a camp
made by `npm run demo -- --words-file <file>`, with pUSTRY both in the camp
and already in the entry wallet (the case where an earlier run left bonds
behind; the entry wallet bought them on the pool,
[`55bd338a…`](https://stellar.expert/explorer/testnet/tx/55bd338a35e560a1a64c598caf62c46951b7fb581828b46ffaf3fb49ac985d35),
and sent half to the camp,
[`0955af1b…`](https://stellar.expert/explorer/testnet/tx/0955af1b7f1d6364b45beb8be508a1e758695e24739804345ca2fbfec71fb3d5)).
Camp
[`CBHIXX3N…`](https://stellar.expert/explorer/testnet/contract/CBHIXX3NWROQ3OP724ZXD73GPREQWWQQRO5MTTCO3VRL7T46PEE55ZEJ),
LMS mark 3:

| Step                                                                                          | Transaction                                                                                                                |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 4.5468057 pUSTRY camp -> entry wallet, LMS leaf 9                                             | [`88cfa374…`](https://stellar.expert/explorer/testnet/tx/88cfa3742d532ec4c10aebffe323791d198ce1a678ba1dd1895ffd4a3887844d) |
| 55.6630228 USDC camp -> entry wallet, LMS leaf 10                                             | [`ad1e736a…`](https://stellar.expert/explorer/testnet/tx/ad1e736adc833332ee06e08e0d4140114f97255ac99b9b540aa3eb0fd9a85e0a) |
| 9.0936114 pUSTRY sold for 9.7806091 USDC (minimum 9.7317060)                                  | [`cda35202…`](https://stellar.expert/explorer/testnet/tx/cda35202af7377153b6a5d4ee484d3c84abd60a49aee511e60eeb22b3d94b236) |
| 65.4436319 USDC as XLM, plus the XLM above the float, memo ID 515151 to the practice exchange | [`69edbd76…`](https://stellar.expert/explorer/testnet/tx/69edbd7626bcfe53422d35832414c7182cd4f1d06863799d1300f060e55ea8d0) |

The second, the same day, ran against the code of the mainnet pool with a
classic bond asset (`--record` names that deployment): the bonds left the camp
([`9fb8426c…`](https://stellar.expert/explorer/testnet/tx/9fb8426cd44adc9f3444bbc52c7223373b61c84941e829f8c0c5668e949201c1)),
were sold
([`e502ab28…`](https://stellar.expert/explorer/testnet/tx/e502ab281b3d50bbd01bd128a3d570a2a5ef3e3553beaeee6c50c413d630cd0b))
and the money was sent with a memo
([`2dd8bf2e…`](https://stellar.expert/explorer/testnet/tx/2dd8bf2e8a3fcd470b0cb90d8712081513ef1b8db7c0ddbd5f4f6c5bc58987bb)).
With its bonds frozen by the issuer, a camp's USDC still left
([`b4157ce6…`](https://stellar.expert/explorer/testnet/tx/b4157ce6a95b0d6f1f6fb8d20ddb11596ee44fd2e3dc917b02268de6fb96d114)).
Both are in [MAINNET.md](MAINNET.md#rehearsal).

Other checks:

- `exit_script_exchange_send_requires_memo` in
  `packages/core/test/entry/exit.test.ts`: a send to the labelled practice
  exchange in `config/testnet.json` without `--memo` is refused before anything
  is read; `--no-memo` is refused by the SEP-29 check; with `--memo` the
  classic transaction carries an ID memo. Its live part, run in the testnet
  workflow (`BONDFIRE_LIVE_TESTNET=1`), reads the practice exchange from
  testnet Horizon and runs the SDK's SEP-29 check on both transactions without
  submitting either.
- `--direct-soroban-transfer` to a fresh friendbot account was refused before
  any signature with `… has no USDC trustline. Add it first. Nothing was
signed.` (testnet, 21 Dec 2026). Unit tests: `scripts/exit-input.test.ts`.
- The camp transfers, the SEP-29 refusal and the send with a memo, and the raw
  CLI payment above, were run on testnet with throwaway keys.
