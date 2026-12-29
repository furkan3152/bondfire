# Exit

How to get your money out of a Bondfire camp without the app and without any
Bondfire server. All you need is the recovery file the app saved (it holds
your 24 camp words), Node.js 22.12 or later and this repository. The same
steps work for a mainnet camp (real money) and a testnet camp (play money).

**`npm run exit` has moved money on testnet only**, in the three runs under
[Tested](#tested). On mainnet it has only been run with `--dry-run`, for words
that have no camp. The three mainnet take-outs so far, ours and two by people from outside the
project on 28 and 29 Dec 2026, were made in the app
([transactions](DEPLOYMENTS.md#mainnet)).

On testnet the bonds are pUSTRY, a stand-in for USTRY, and the script names
them so.

## From a fresh clone

```sh
git clone https://github.com/furkan3152/bondfire
cd bondfire
npm ci --ignore-scripts
npm run exit -- --words-file ~/bondfire-camp-mainnet-GABCDE.json --dry-run
```

The app names the recovery file after the network and your entry wallet:
`bondfire-camp-mainnet-GABCDE.json`, or `bondfire-camp-testnet-…` from the
practice site. Put your own file's path in the commands on this page. The dry
run prints what is in the camp and sends nothing.

The script needs no Bondfire server. On mainnet it uses two public ones,
`https://mainnet.sorobanrpc.com` (RPC) and `https://horizon.stellar.org`
(Horizon). If the first does not answer, name another:

```sh
npm run exit -- --words-file ~/bondfire-camp-mainnet-GABCDE.json --dry-run \
  --rpc https://soroban-rpc.mainnet.stellar.gateway.fm
```

Every read then goes to that server, the bond's NAV included. `--horizon <url>`
does the same for Horizon.

There are two ways out, in order of ease:

1. In the app, <https://usebondfire.app> for a mainnet camp:
   `Take out`. Your entry wallet pays the fee. If the site is gone, build the
   app yourself with `npm --workspace @bondfire/web run build:mainnet` (or
   `build:testnet`), serve it with `npm --workspace @bondfire/web run preview`
   on <http://localhost:4173>, and open your recovery file there. A take-out
   from such a copy has not been tested.
2. `npm run exit`, described here; it takes `--rpc <url>` for any RPC server.

## What `npm run exit` does

The usual command takes everything out and on to your exchange in one run:

```sh
npm run exit -- --words-file ~/bondfire-camp-mainnet-GABCDE.json --to GEXCHANGE... --memo 123456
```

Without `--to` it stops after step 4, with the money in your entry wallet.
`npm run exit -- --help` prints every option.

The recovery file names its network, so the same command works for a testnet
and a mainnet camp. With the 24 words alone the script cannot know: add
`--network mainnet` for a mainnet camp, or it looks on testnet. A
`--network` that differs from the file is refused.

`No camp is deployed for these words` means that the factory answered and
knows no such camp. When the server does not answer, the script says that
instead, which means nothing about your savings: try again, or name another
server with `--rpc <url>`. The exit code is 0 only when something was moved or
sent, or a dry run found something to move.

1. Reads your 24 words from `--words-file` or from standard input.
   `--words-file` takes the recovery file itself or a text file with the 24
   words. Never put the words on the command line; the script refuses them
   there, because shell history keeps every argument. `.gitignore` keeps
   `bondfire-camp-*.json` and `*words*.txt` out of git, but keep these files
   outside the repository anyway.
2. Derives your keys from the words: the camp's two post-quantum keys
   (ML-DSA-65 and LMS) and your entry wallet (a normal Stellar G account, not
   post-quantum). It computes the camp's address from them too, and stops if
   the server names another one.
3. Reads the camp's balances (bonds, USDC, native XLM) and its LMS mark
   (`lms_next_leaf`), and prints a plain summary.
4. Moves every balance from the camp to your own entry wallet, one rule-0
   signature (one LMS leaf) per asset. Before each signature it simulates the
   call and runs the pre-flight: the fee payer has the XLM for the fee and the
   entry wallet has the trustline it needs. If a check fails, nothing is
   signed and no leaf is used. It signs only an authorization it built itself
   for exactly this transfer; if the server asks for anything else, it stops.
   The whole fee is known only with the signatures (verifying them, and
   restoring archived code, is part of it): if the fee payer cannot pay it,
   nothing is sent, and the message says how much XLM to add. The script keeps no leaf counter of its own, so
   every run starts 4 to 15 leaves above the on-chain mark (the restore gap)
   and spends those leaves. That makes reusing a leaf that an earlier,
   unlanded run signed unlikely (1 in 12 per earlier run at the same mark),
   not impossible; each owner action still needs the ML-DSA-65 signature too.
   Every transaction is printed with an explorer link.

### If it needs more XLM

On mainnet a take-out of one asset was charged 0.0035 XLM on 22 Dec 2026.
**From about 21 Apr 2027 it can cost far more.** The contracts' shared code is
paid for until then, and nobody is assigned to pay for it after that
([Upkeep](MAINNET.md#upkeep)). If nobody has paid, the first transaction that
needs the code pays to restore it: about 66 XLM for a whole exit at the price
of 22 Dec 2026, more if the network's storage price has risen. That figure is
arithmetic; no restore has been run. Later exits do not pay it again while the
code stays alive.

The fee comes from the entry wallet, which keeps about 3 XLM for fees. With too
little, nothing is sent and the message says how much XLM to add. Send that to
the entry wallet's address (the script prints it), or let another account pay
with `--fee-source`. On mainnet the script stops before it signs a transaction
whose fee is over 2 XLM and prints the fee. To pay it, run the command again
with `--max-fee <XLM>`, the most you accept for one transaction. Allow a little
more than the printed fee, because it is worked out again.

### If an asset is frozen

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
- `As XLM` is the default. One transaction does two things: it turns your USDC
  into XLM in your own entry wallet (the minimum is the fresh quote less 2%),
  and it sends the exchange one plain XLM payment: that minimum plus the XLM
  above your entry wallet's minimum balance and a 3 XLM fee float. An
  exchange may not credit a deposit that arrives through a conversion, so it
  never sees one. What the conversion brings above its minimum, up to about
  2%, stays in your entry wallet with the reserve and the float; the last
  line says how much. The app does not move it back into a camp; your next
  send takes it along. `--as-usdc` sends USDC instead; use it only if your
  exchange credits USDC on Stellar.
- The price of that conversion comes from Horizon. On mainnet it must be
  within 3% of RedStone's on-chain XLM price, read through the RPC server and
  at most an hour old. If it is not, or that price cannot be read, nothing is
  converted or sent and your money waits in the entry wallet: try again
  later, name other servers with `--rpc` and `--horizon`, or use `--as-usdc`.
- If Stellar's answer to the send is lost, the script does not send again. It
  looks the transaction up and says whether it went through; if it cannot
  tell, it prints the link to look at before you run anything again.
- Every bond in the entry wallet is first sold there: the ones just taken out
  and any an earlier run or the app left there. The script prints what the
  entry wallet holds (`entry holds`) and what the pool pays for it
  (`pool pays now`), and sells only at or above max(NAV, quote) less 0.5% (on
  testnet: the quote less 0.5%). Below that, or without a NAV on mainnet, the
  bonds stay in the entry wallet and the last line says how many; run the same
  command again later, or choose your own minimum, below.

`--entry-only` skips the camp and only sells and sends what already waits in
the entry wallet:

```sh
npm run exit -- --words-file ~/bondfire-camp-mainnet-GABCDE.json --to GEXCHANGE... --memo 123456 --entry-only
```

### Selling below the usual minimum

The usual minimum leaves little room: on 22 Dec 2026 the pool's price for 23
USTRY was 0.07% above it. If the script keeps the bonds because the price is
lower or the NAV cannot be read, you can name the least you accept:

```sh
npm run exit -- --words-file ~/bondfire-camp-mainnet-GABCDE.json --to GEXCHANGE... --memo 123456 \
  --entry-only --sell-at-least 24.5
```

`--sell-at-least <USDC>` is for all the bonds in the entry wallet together, not
for each. It replaces the NAV check, so look at the price first: add
`--dry-run` and read `pool pays now`. The bonds are never sold for less than
your figure, nor for less than the pool pays at that moment less 0.5%. Without
the option nothing is ever sold below the usual minimum. The option is
unit-tested; no sale has been made with it yet.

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

Other options: `--network testnet|mainnet` (the recovery file's own when absent;
testnet for words alone), `--rpc <url>` and `--horizon <url>` for any RPC and
Horizon server.

## The same steps with the raw `stellar` CLI

These calls use Stellar CLI 30 (`stellar --version`). Set the network once:

```sh
# mainnet: the CLI has no RPC server of its own for it
export STELLAR_RPC_URL=https://mainnet.sorobanrpc.com
export STELLAR_NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"
HORIZON=https://horizon.stellar.org
USDC_ISSUER=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
USTRY_ISSUER=GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC

CAMP=C...                               # printed by npm run exit -- --dry-run
ENTRY=G...                              # your entry wallet, printed the same way
USDC=$(stellar contract id asset --asset "USDC:$USDC_ISSUER")
USTRY=$(stellar contract id asset --asset "USTRY:$USTRY_ISSUER")
XLM=$(stellar contract id asset --asset native)
```

On testnet, instead of the first five values: `export STELLAR_NETWORK=testnet`,
`HORIZON=https://horizon-testnet.stellar.org`,
`USDC_ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, and
`USTRY` is the contract at `assets.ustry` in `config/testnet.json`.

Read the camp (no signature, nothing sent):

```sh
stellar contract invoke --id "$CAMP" --source-account "$ENTRY" --send=no -- lms_next_leaf
stellar contract invoke --id "$USDC" --source-account "$ENTRY" --send=no -- balance --id "$CAMP"
stellar contract invoke --id "$USTRY" --source-account "$ENTRY" --send=no -- balance --id "$CAMP"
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
npm run exit -- --write-entry-key ./entry.key --words-file ~/bondfire-camp-mainnet-GABCDE.json
```

Check that the exchange requires a memo (SEP-29; `MQ==` means yes). The
`stellar` CLI does not run this check, so do it yourself:

```sh
curl -s "$HORIZON/accounts/GEXCHANGE..." | jq -r '.data["config.memo_required"]'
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

The exit as it is now, on testnet, 22 Dec 2026: the usual command with a
recovery file, on a camp over the mainnet pool's code whose bond is a classic
asset like USTRY (`RHRSL`, a worthless token made for the
[rehearsal](MAINNET.md#rehearsal)), to an account that requires a memo. Camp
[`CDSJDVOL…`](https://stellar.expert/explorer/testnet/contract/CDSJDVOLGUKDLG5UVZAHQEUGFQAWVJEGPPEGLBZVZGFDBJE7CEJ4EYF4),
LMS mark 15:

| Step                                                                                          | Transaction                                                                                                                |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 18.3545688 bonds camp -> entry wallet, LMS leaf 21                                            | [`ee9fb687…`](https://stellar.expert/explorer/testnet/tx/ee9fb687fc1bc79c33919408832f052a9581e4e1c6136b5ae8f211f450fbddd5) |
| 5.0000001 USDC camp -> entry wallet, LMS leaf 22                                              | [`d098e967…`](https://stellar.expert/explorer/testnet/tx/d098e9672d4de2da28ddc51b04ddf71ab561cfa9ccb85fbaee5338863eb14aac) |
| The bonds sold for 19.8988322 USDC (minimum 19.7808297)                                       | [`3e26345d…`](https://stellar.expert/explorer/testnet/tx/3e26345d018d0afd071c4a2dbe987cf624eddc0391cb6ddb43d3674d40497b97) |
| 24.8988323 USDC converted in the entry wallet; one payment of 227.6184982 XLM, memo ID 424242 | [`5753a6e7…`](https://stellar.expert/explorer/testnet/tx/5753a6e758c3a243219482f93e5aacde625a966e770224d86929c97415508462) |

9.4824456 XLM stayed in the entry wallet: 2 XLM of reserve, the 3 XLM float
and about 4.48 XLM the conversion brought above its minimum. The same command
without `--to`, run again, found an empty camp, said `Nothing was moved.` and
ended with exit code 1.

In the runs below, made on 21 Dec, the exchange still received the USDC part
through the conversion itself, as a second operation.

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
- On mainnet, 23 Dec 2026, read-only: `npm run exit` with `--dry-run` and a
  recovery file of throwaway words said `No camp is deployed for these words on
mainnet.` through the default server and through the second one with `--rpc`,
  and with a server that does not answer it said so instead. The NAV was read
  through the second server too. The raw CLI reads above answered for the
  project's own camp, which is empty.
