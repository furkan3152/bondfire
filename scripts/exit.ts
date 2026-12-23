/**
 * Emergency exit from the 24 camp words (SPEC 4.5), with no app, no
 * Bondfire server and no other wallet:
 *
 *   npm run exit -- --words-file ./words.txt
 *   npm run exit -- --to <exchange G or M> --memo 123456 < words.txt
 *   npm run exit -- --to <exchange G> --entry-only --memo 123456 < words.txt
 *
 * The words are read from `--words-file` or standard input, never from the
 * command line. Every camp balance (USTRY, USDC, native XLM) moves to the
 * user's own entry account under rule 0 (ML-DSA-65 + LMS), paid by the
 * entry account, after the pre-flight of SPEC 3.5. With `--to` the entry
 * wallet then sells the USTRY at or above max(NAV, quote) less 0.5% (or the
 * owner's own `--sell-at-least`) and sends
 * on to the exchange as one classic transaction with the required memo; the
 * JS SDK's SEP-29 check stays on. With `--to` every bond in the entry wallet
 * is offered for sale, also bonds an earlier run left there. See
 * docs/EXIT.md for every option and for the equivalent raw `stellar` CLI
 * calls. The exit code is 1 when nothing was moved or sent.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Asset, Keypair, StrKey, type Horizon } from "@stellar/stellar-sdk";

import {
  CampAddressError,
  Chain,
  EntryWallet,
  ExitUsageError,
  MaybeLandedError,
  MemoryEntryStore,
  NETWORKS,
  NothingToSendError,
  PreflightError,
  campSalt,
  checkDirectTransfer,
  checkMemoRequired,
  isMuxedAddress,
  calls,
  entryKeypair,
  exitNetwork,
  keypairSigner,
  memoRequiredFromData,
  mlDsaSigData,
  ownerLms,
  ownerMlDsa,
  predictCamp,
  splitSecretInput,
  toDecimal,
  wordsToSeed,
  addr,
  u128,
  u32,
  type CampConfig,
  type EntryNetwork,
  type ExitOptions,
  type TrustAsset,
} from "../packages/core/src/index.ts";
import { txLink } from "./cli.ts";
import {
  EXIT_USAGE,
  bondName,
  directTransferProblem,
  dryRunSend,
  exitNav,
  exitPaysFee,
  exitSaleMinimum,
  readExitArgs,
  recoveryFileOrigin,
  wordsFromFile,
  type ClassicAsset,
} from "./exit-input.ts";

interface DeploymentRecord {
  contracts: { factory: string; mldsaVerifier: string; lmsVerifier: string };
  assets: {
    usdc: string;
    usdcIssuer: string;
    ustry: string;
    /** Set when the bond is a classic asset (mainnet, or a rehearsal on testnet). */
    ustryIssuer?: string;
    ustryCode?: string;
    ustryLabel?: string;
  };
  pool: { address: string; usdcIdx: number; ustryIdx: number };
}

const out = (line: string) => process.stdout.write(`${line}\n`);
const amount = (units: bigint) => toDecimal(units);
const OWN_MINIMUM = "To sell at a minimum you choose, add --sell-at-least <USDC>.";

function loadDeployment(network: string, record: string | null): DeploymentRecord {
  const file = record ?? new URL(`../config/${network}.json`, import.meta.url);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeploymentRecord;
  } catch {
    throw new ExitUsageError(`No deployment record ${record ?? `config/${network}.json`}.`);
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    process.stderr.write("Type the secret input, then press Ctrl-D:\n");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function fromFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ExitUsageError(`Cannot read ${path}. Nothing was read.`);
  }
}

/** The camp words and the fee source's secret, from files or standard input. */
async function readSecrets(o: ExitOptions): Promise<{ words: string[]; feeKey: string | null }> {
  const needFeeKey = o.feeSource !== null;
  const wordsInStdin = o.wordsFile === null;
  const feeInStdin = needFeeKey && o.feeSourceKeyFile === null;
  const stdin =
    wordsInStdin || feeInStdin
      ? splitSecretInput(await readStdin(), wordsInStdin, feeInStdin)
      : null;
  const words =
    stdin?.words ?? (o.wordsFile === null ? [] : wordsFromFile(fromFile(o.wordsFile), o.wordsFile));
  const feeKey = !needFeeKey
    ? null
    : (stdin?.feeKey ?? splitSecretInput(fromFile(o.feeSourceKeyFile ?? ""), false, true).feeKey);
  return { words, feeKey };
}

async function main(): Promise<void> {
  // Every refusal of the command line comes before the words are read.
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    out(EXIT_USAGE);
    return;
  }
  const o = readExitArgs(argv);
  if (
    o.to !== null &&
    !StrKey.isValidEd25519PublicKey(o.to) &&
    !StrKey.isValidMed25519PublicKey(o.to)
  ) {
    throw new ExitUsageError("--to is not a valid Stellar address. Nothing was sent.");
  }
  // The keys, the camp and the deployment all depend on the network the recovery file names.
  const origin = recoveryFileOrigin(o.wordsFile === null ? "" : fromFile(o.wordsFile));
  const network = exitNetwork(o, origin.network);
  const deployment = loadDeployment(network, o.record);
  if (origin.factory !== null && origin.factory !== deployment.contracts.factory) {
    throw new ExitUsageError(
      `The recovery file is for another Bondfire deployment (factory ${origin.factory}). Nothing was read.`,
    );
  }
  const chain = new Chain({
    ...NETWORKS[network],
    ...(o.rpcUrl === null ? {} : { rpcUrl: o.rpcUrl }),
    ...(o.horizonUrl === null ? {} : { horizonUrl: o.horizonUrl }),
  });
  // The exchange address before anything is read or signed, not after the camp
  // transfers: it exists, it can receive what --as-usdc sends, and with
  // --no-memo it does not ask for a memo (SEP-29).
  if (o.to !== null && !isMuxedAddress(o.to)) {
    const account = await chain.horizon.loadAccount(o.to).catch((error: unknown) => {
      if ((error as { response?: { status?: number } }).response?.status === 404) return null;
      throw error;
    });
    if (o.memo?.type === "none") {
      checkMemoRequired(o.memo, false, memoRequiredFromData(account?.data_attr));
    }
    const asset = o.asUsdc ? { code: "USDC", issuer: deployment.assets.usdcIssuer } : null;
    const problem = directTransferProblem(o.to, trustedAssets(account), [
      { name: o.asUsdc ? "USDC" : "XLM", asset, amount: 1n },
    ]);
    if (problem !== null) throw new ExitUsageError(problem);
  }

  const { words, feeKey } = await readSecrets(o);
  const seed = wordsToSeed(words);
  const entry = entryKeypair(seed, network);
  if (o.writeEntryKey !== null) {
    // A new file only (never overwritten), readable by its owner alone; the key is never printed.
    writeFileSync(o.writeEntryKey, `${entry.secret()}\n`, { mode: 0o600, flag: "wx" });
    out(`entry wallet   ${entry.publicKey()} (not post-quantum)`);
    out(`Wrote its secret key to ${o.writeEntryKey}. Delete the file when you are done.`);
    return;
  }
  let feePayer = keypairSigner(entry);
  if (o.feeSource !== null) {
    const kp = Keypair.fromSecret(feeKey ?? "");
    if (kp.publicKey() !== o.feeSource) {
      throw new ExitUsageError("The secret key does not belong to --fee-source.");
    }
    feePayer = keypairSigner(kp);
  }

  const campConfig: CampConfig = {
    factory: deployment.contracts.factory,
    mldsaVerifier: deployment.contracts.mldsaVerifier,
    lmsVerifier: deployment.contracts.lmsVerifier,
    pool: deployment.pool.address,
    usdc: deployment.assets.usdc,
    ustry: deployment.assets.ustry,
    usdcIdx: deployment.pool.usdcIdx,
    ustryIdx: deployment.pool.ustryIdx,
  };
  const usdc: TrustAsset = { code: "USDC", issuer: deployment.assets.usdcIssuer };
  const ustryIssuer = deployment.assets.ustryIssuer;
  if (network === "mainnet" && ustryIssuer === undefined) {
    throw new Error("the mainnet deployment record has no USTRY issuer");
  }
  const ustry: TrustAsset | null =
    ustryIssuer === undefined
      ? null
      : { code: deployment.assets.ustryCode ?? "USTRY", issuer: ustryIssuer };

  const keys = { mldsa: ownerMlDsa(seed, network), lms: ownerLms(seed, network) };
  const salt = campSalt(seed, network);
  const { camp, exists } = o.entryOnly
    ? // Nothing of the camp is read or moved.
      { camp: null, exists: false }
    : await findCamp(chain, campConfig.factory, () =>
        predictCamp(chain, campConfig.factory, keys, salt),
      );
  const wallet = new EntryWallet(
    chain,
    {
      network,
      camp: campConfig,
      usdc,
      ustry,
      ...(o.feeSource === null ? {} : { feePayer }),
      confirmFee: (fee) => {
        const pays = exitPaysFee(network, fee, o.maxFee);
        out(`network fee    up to ${amount(fee)} XLM for the next transaction`);
        if (!pays)
          out(`That is high, so nothing was sent. To pay it, add --max-fee ${amount(fee)}.`);
        return Promise.resolve(pays);
      },
    },
    keypairSigner(entry),
    {
      entry: entry.publicKey(),
      mldsaPublicKey: keys.mldsa.publicKey,
      lmsPublicKey: keys.lms.publicKey(),
      salt,
    },
    (digest, leaf) =>
      Promise.resolve({
        mldsa: mlDsaSigData(keys.mldsa, digest),
        lms: keys.lms.sign(leaf, digest),
      }),
    new MemoryEntryStore(),
  );

  out(`network        ${network}`);
  out(`entry wallet   ${entry.publicKey()} (not post-quantum)`);
  if (camp !== null) out(`camp           ${camp}`);

  const bond = bondName(deployment.assets.ustryLabel);
  const link = (hash: string) => txLink(network, hash);
  // What goes from the camp to the entry wallet in this run (planned, in a dry run).
  let fromCamp: CampMove = { bonds: 0n, usdc: 0n, xlm: 0n, moved: false };
  if (camp !== null) {
    if (!exists) {
      out(`No camp is deployed for these words on ${network}.${otherNetwork(o, origin, network)}`);
    } else {
      fromCamp = await campOut(o, chain, wallet, camp, campConfig, usdc, ustry, bond, link);
    }
  }

  if (o.to === null || o.memo === null) {
    if (o.dryRun) out("Dry run: nothing was signed or sent.");
    else if (!fromCamp.moved) out("Nothing was moved.");
    if (!fromCamp.moved) process.exitCode = 1;
    else if (o.dryRun) return;
    else if (o.direct !== null) out(`Done. The money is at ${o.direct}.`);
    else out("Done. The money is in your entry wallet.");
    return;
  }

  // Every bond in the entry wallet is offered for sale: the ones just taken
  // out and any an earlier run or the app left there.
  const held = await wallet.entryBondBalance();
  const campBonds = fromCamp.bonds;
  const bonds = held + (o.dryRun ? campBonds : 0n);
  out(
    `entry holds    ${amount(held)} ${bond}${o.dryRun && campBonds > 0n ? ` (+${amount(campBonds)} from the camp)` : ""}`,
  );
  let keptBonds = bonds;
  // The sale a dry run plans, so its send line counts the USDC it would bring.
  let plannedSale: bigint | null = null;
  if (bonds > 0n) {
    const nav = network === "mainnet" ? await exitNav(chain) : null;
    const quote = await poolQuote(chain, campConfig, bonds);
    if (quote !== null) out(`pool pays now  ${amount(quote)} USDC for ${amount(bonds)} ${bond}`);
    const min = exitSaleMinimum(network, bonds, quote, nav, o.sellAtLeast);
    if (min.atLeast === null) {
      out(`Kept as ${bond}: ${min.why}. ${OWN_MINIMUM}`);
    } else {
      out(`sale minimum   ${amount(min.atLeast)} USDC for ${amount(bonds)} ${bond}`);
      if (o.dryRun) plannedSale = min.atLeast;
      else {
        const sale = await wallet.sell(bonds, min.atLeast);
        if (sale.sold) {
          keptBonds = 0n;
          out(`sold           ${amount(sale.usdc)} USDC  ${link(sale.hash)}`);
        } else {
          const why = {
            price: "the price is below your minimum",
            noQuote: "no quote",
            failed: `the sale failed${sale.error === undefined ? "" : ` (${sale.error})`}`,
            unknown: "the outcome is unknown; check the entry wallet before running again",
          }[sale.reason];
          if (sale.reason === "unknown") keptBonds = 0n;
          out(`Not sold: ${why}. Kept as ${bond} in the entry wallet.`);
          if (sale.reason === "price") out(OWN_MINIMUM);
        }
      }
    }
  }

  const memo = o.memo.type === "none" ? "none" : o.memo.value;
  const as = o.asUsdc ? "as USDC" : "(converted to XLM first)";
  if (o.dryRun) {
    // Nothing has moved yet: count what the steps above would bring into the entry wallet.
    const now = await wallet.exchangeSendAmounts().catch((error: unknown) => {
      if (error instanceof NothingToSendError) return { usdc: 0n, xlm: 0n };
      throw error;
    });
    const plan = dryRunSend(now, fromCamp, plannedSale);
    if (plan.usdc === 0n && plan.xlm === 0n) {
      out("Nothing to send: the entry wallet keeps its reserve and fee float.");
      out("Dry run: nothing was signed or sent.");
      process.exitCode = 1;
      return;
    }
    out(
      `send           about ${amount(plan.usdc)} USDC ${as} + about ${amount(plan.xlm)} XLM to ${o.to}, memo ${memo}`,
    );
    out(`               ${plan.note}`);
    out("Dry run: nothing was signed or sent.");
    return;
  }
  const amounts = await wallet.exchangeSendAmounts();
  out(
    `send           ${amount(amounts.usdc)} USDC ${as} + ${amount(amounts.xlm)} XLM to ${o.to}, memo ${memo}`,
  );
  try {
    const sent = await wallet.sendToExchange({
      destination: o.to,
      memo: o.memo.type === "none" ? "" : o.memo.value,
      noMemo: o.memo.type === "none",
      asXlm: !o.asUsdc,
    });
    const usdcPaid = sent.paid.usdc > 0n ? `${amount(sent.paid.usdc)} USDC and ` : "";
    out(`sent           ${usdcPaid}${amount(sent.paid.xlm)} XLM  ${link(sent.hash)}`);
  } catch (error) {
    if (!(error instanceof MaybeLandedError)) throw error;
    // Never sent again without knowing: the ledger says what became of it.
    const landed = await wallet.landedAfterAll(error.hash);
    if (landed !== true) {
      throw new Error(
        landed === null
          ? `no answer to the send: it may or may not have gone through. Open ${link(error.hash)} before running this again.`
          : `the send failed on the ledger; the money is in your entry wallet (${link(error.hash)}).`,
        { cause: error },
      );
    }
    out(`sent           (its answer was lost; it is on the ledger)  ${link(error.hash)}`);
  }
  // The send is done: a balance that cannot be read now is not a failure of it.
  const left = await wallet.account().catch(() => null);
  if (left !== null) {
    out(
      `stays          ${amount(left.xlm)} XLM in the entry wallet: its reserve, the fee float${o.asUsdc ? "" : " and what the conversion brought above its minimum"}`,
    );
  }
  if (keptBonds > 0n) {
    out(
      `stays          ${amount(keptBonds)} ${bond} in the entry wallet. Run the same command later to sell them, or see docs/EXIT.md (--write-entry-key).`,
    );
  }
}

/** The classic assets an account trusts; null when it does not exist. */
function trustedAssets(account: Horizon.AccountResponse | null): ClassicAsset[] | null {
  if (account === null) return null;
  return account.balances.flatMap((b) =>
    "asset_code" in b && "asset_issuer" in b
      ? [{ code: b.asset_code, issuer: b.asset_issuer }]
      : [],
  );
}

async function poolQuote(chain: Chain, cfg: CampConfig, bonds: bigint): Promise<bigint | null> {
  try {
    return (await chain.read(cfg.pool, "estimate_swap", [
      u32(cfg.ustryIdx),
      u32(cfg.usdcIdx),
      u128(bonds),
    ])) as bigint;
  } catch {
    return null;
  }
}

/**
 * The camp's address and whether it is deployed, by the factory's record. A
 * server that does not answer is an error, never `No camp`: the savings are
 * where they were.
 */
async function findCamp(
  chain: Chain,
  factory: string,
  address: () => Promise<string>,
): Promise<{ camp: string; exists: boolean }> {
  try {
    const camp = await address();
    return { camp, exists: (await chain.read(factory, "is_vault", [addr(camp)])) === true };
  } catch (error) {
    if (error instanceof CampAddressError) throw error;
    throw new Error(
      `the camp could not be read from ${chain.network.rpcUrl} (${error instanceof Error ? error.message.slice(0, 200) : String(error)}). This says nothing about your savings. Nothing was moved. Try again, or name another server with --rpc <url>.`,
      { cause: error },
    );
  }
}

/** A hint when neither `--network` nor a recovery file said which network these words are for. */
function otherNetwork(
  o: ExitOptions,
  origin: { network: string | null },
  network: EntryNetwork,
): string {
  if (o.network !== null || origin.network !== null) return "";
  return ` Nothing named the network: ${network} was assumed. For a mainnet camp add --network mainnet.`;
}

/** What moves from the camp into the entry wallet (zero for a direct transfer). */
interface CampMove {
  bonds: bigint;
  usdc: bigint;
  xlm: bigint;
  /** Whether anything left the camp (or would, in a dry run), to the entry wallet or elsewhere. */
  moved: boolean;
}

/**
 * Moves every camp balance to the entry account (or the direct address).
 * Returns what goes to the entry wallet: planned in a dry run; after a real
 * run only `bonds`, the bonds that were moved, is set.
 */
async function campOut(
  o: ExitOptions,
  chain: Chain,
  wallet: EntryWallet,
  camp: string,
  cfg: CampConfig,
  usdc: TrustAsset,
  ustry: TrustAsset | null,
  bond: string,
  link: (hash: string) => string,
): Promise<CampMove> {
  const entry = wallet.owner.entry;
  const destination = o.direct ?? entry;
  const direct =
    o.direct === null ? null : await chain.horizon.loadAccount(o.direct).catch(() => null);
  if (o.direct !== null) {
    out("A Soroban transfer carries no memo: an exchange deposit sent this way is not credited.");
    checkDirectTransfer(memoRequiredFromData(direct?.data_attr));
  }
  const xlmSac = Asset.native().contractId(chain.network.passphrase);
  const balanceOf = async (token: string) =>
    (await chain.read(token, "balance", [addr(camp)])) as bigint;
  const assets: { name: string; token: string; needs: TrustAsset[] }[] = [
    { name: bond, token: cfg.ustry, needs: o.direct === null && ustry !== null ? [ustry] : [] },
    { name: "USDC", token: cfg.usdc, needs: o.direct === null ? [usdc] : [] },
    { name: "XLM", token: xlmSac, needs: [] },
  ];
  const balances = await Promise.all(
    assets.map(async (a) => ({ ...a, amount: await balanceOf(a.token) })),
  );
  const mark = Number(await chain.read(camp, "lms_next_leaf"));
  out(`LMS mark       ${String(mark)}`);
  out(`fee source     ${wallet.feePayer.publicKey()}`);
  for (const b of balances) out(`in camp        ${amount(b.amount)} ${b.name}`);
  out(`goes to        ${destination}${o.direct === null ? " (your entry wallet)" : ""}`);
  if (o.direct !== null) {
    // Before any signature: the address must exist and trust each classic asset it receives.
    const problem = directTransferProblem(
      o.direct,
      trustedAssets(direct),
      balances.map((b) => ({
        name: b.name,
        amount: b.amount,
        asset: b.token === cfg.usdc ? usdc : b.token === cfg.ustry ? ustry : null,
      })),
    );
    if (problem !== null) throw new ExitUsageError(problem);
  }
  // An asset its issuer froze cannot move; it must not hold back the others.
  const stopped = await wallet.frozenAssets(camp, o.direct === null);
  const isFrozen = (b: { token: string }) =>
    (b.token === cfg.ustry && stopped.bonds) || (b.token === cfg.usdc && stopped.fuel);
  for (const b of balances) {
    if (b.amount > 0n && isFrozen(b)) {
      out(`stays in camp  ${amount(b.amount)} ${b.name}: its issuer has frozen it`);
    }
  }
  if (o.dryRun) {
    const planned = (token: string) => {
      const b = balances.find((x) => x.token === token);
      return o.direct !== null || b === undefined || isFrozen(b) ? 0n : b.amount;
    };
    return {
      ...{ bonds: planned(cfg.ustry), usdc: planned(cfg.usdc), xlm: planned(xlmSac) },
      moved: balances.some((b) => b.amount > 0n && !isFrozen(b)),
    };
  }

  let moved = false;
  let movedBonds = 0n;
  for (const b of balances) {
    if (b.amount === 0n || isFrozen(b)) continue;
    try {
      const r = await wallet.ownerCall(
        camp,
        calls.transfer(b.token, camp, destination, b.amount),
        b.needs,
        () => wallet.store.saveHold({ since: Date.now(), reason: "exit" }),
      );
      out(
        `moved          ${amount(b.amount)} ${b.name}, LMS leaf ${String(r.leaf)}  ${link(r.result.hash)}`,
      );
      moved = true;
      if (b.token === cfg.ustry && o.direct === null) movedBonds = b.amount;
    } catch (error) {
      if (error instanceof PreflightError) throw error;
      throw new Error(
        `${b.name} was not moved: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
  }
  return { bonds: movedBonds, usdc: 0n, xlm: 0n, moved };
}

main().catch((error: unknown) => {
  const usage = error instanceof ExitUsageError;
  process.stderr.write(`exit: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(usage ? 2 : 1);
});
