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
 * wallet then sells the USTRY at or above max(NAV, quote) less 0.5% and sends
 * on to the exchange as one classic transaction with the required memo; the
 * JS SDK's SEP-29 check stays on. See docs/EXIT.md for every option and for
 * the equivalent raw `stellar` CLI calls.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";

import {
  Chain,
  EntryWallet,
  ExitUsageError,
  MemoryEntryStore,
  NETWORKS,
  PreflightError,
  campSalt,
  checkDirectTransfer,
  checkMemoRequired,
  isMuxedAddress,
  calls,
  entryKeypair,
  freshNav,
  keypairSigner,
  memoRequiredFromData,
  mlDsaSigData,
  ownerLms,
  ownerMlDsa,
  parseExitArgs,
  predictCamp,
  readMainnetNav,
  saleMinimum,
  splitSecretInput,
  toDecimal,
  wordsToSeed,
  addr,
  u128,
  u32,
  type CampConfig,
  type ExitOptions,
  type TrustAsset,
} from "../packages/core/src/index.ts";

interface DeploymentRecord {
  contracts: { factory: string; mldsaVerifier: string; lmsVerifier: string };
  assets: { usdc: string; usdcIssuer: string; ustry: string; ustryIssuer?: string };
  pool: { address: string; usdcIdx: number; ustryIdx: number };
}

const out = (line: string) => process.stdout.write(`${line}\n`);
const amount = (units: bigint) => toDecimal(units);

function loadDeployment(network: string): DeploymentRecord {
  const file = new URL(`../config/${network}.json`, import.meta.url);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeploymentRecord;
  } catch {
    throw new ExitUsageError(`No deployment record config/${network}.json.`);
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

/** The camp words and the fee source's secret, from files or standard input. */
async function readSecrets(o: ExitOptions): Promise<{ words: string[]; feeKey: string | null }> {
  const needFeeKey = o.feeSource !== null;
  const fromFile = (path: string) => readFileSync(path, "utf8");
  const wordsInStdin = o.wordsFile === null;
  const feeInStdin = needFeeKey && o.feeSourceKeyFile === null;
  const stdin =
    wordsInStdin || feeInStdin
      ? splitSecretInput(await readStdin(), wordsInStdin, feeInStdin)
      : null;
  const words =
    stdin?.words ?? splitSecretInput(fromFile(o.wordsFile ?? ""), true, false).words ?? [];
  const feeKey = !needFeeKey
    ? null
    : (stdin?.feeKey ?? splitSecretInput(fromFile(o.feeSourceKeyFile ?? ""), false, true).feeKey);
  return { words, feeKey };
}

async function main(): Promise<void> {
  // Every refusal of the command line comes before the words are read.
  const o = parseExitArgs(process.argv.slice(2));
  if (
    o.to !== null &&
    !StrKey.isValidEd25519PublicKey(o.to) &&
    !StrKey.isValidMed25519PublicKey(o.to)
  ) {
    throw new ExitUsageError("--to is not a valid Stellar address. Nothing was sent.");
  }
  const deployment = loadDeployment(o.network);
  const chain = new Chain({
    ...NETWORKS[o.network],
    ...(o.rpcUrl === null ? {} : { rpcUrl: o.rpcUrl }),
    ...(o.horizonUrl === null ? {} : { horizonUrl: o.horizonUrl }),
  });
  // SEP-29 before anything is read or signed: --no-memo to an account that
  // requires a memo is refused here, not after the camp transfers.
  if (o.to !== null && o.memo?.type === "none" && !isMuxedAddress(o.to)) {
    const account = await chain.horizon.loadAccount(o.to).catch(() => null);
    checkMemoRequired(o.memo, false, memoRequiredFromData(account?.data_attr));
  }

  const { words, feeKey } = await readSecrets(o);
  const seed = wordsToSeed(words);
  const entry = entryKeypair(seed, o.network);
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
  if (o.network === "mainnet" && ustryIssuer === undefined) {
    throw new Error("the mainnet deployment record has no USTRY issuer");
  }
  const ustry: TrustAsset | null =
    o.network === "testnet" || ustryIssuer === undefined
      ? null
      : { code: "USTRY", issuer: ustryIssuer };

  const keys = { mldsa: ownerMlDsa(seed, o.network), lms: ownerLms(seed, o.network) };
  const salt = campSalt(seed, o.network);
  const camp = await predictCamp(chain, campConfig.factory, keys, salt);
  const wallet = new EntryWallet(
    chain,
    {
      network: o.network,
      camp: campConfig,
      usdc,
      ustry,
      ...(o.feeSource === null ? {} : { feePayer }),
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

  out(`network        ${o.network}`);
  out(`entry wallet   ${entry.publicKey()} (not post-quantum)`);
  out(`camp           ${camp}`);

  let movedBonds = 0n;
  if (!o.entryOnly) {
    const exists = await chain.rpc
      .getContractWasmByContractId(camp)
      .then(() => true)
      .catch(() => false);
    if (!exists) {
      out("No camp is deployed for these words on this network.");
    } else {
      movedBonds = await campOut(o, chain, wallet, camp, campConfig, usdc, ustry);
    }
  }

  if (o.to === null || o.memo === null) {
    if (!o.dryRun) out("Done. The money is in your entry wallet.");
    return;
  }

  // The sale of the USTRY just taken out, at or above the printed minimum.
  if (movedBonds > 0n) {
    const nav =
      o.network === "mainnet"
        ? await readMainnetNav()
            .then((n) => freshNav(n, Math.floor(Date.now() / 1000)))
            .catch(() => null)
        : null;
    const min = saleMinimum(
      o.network,
      movedBonds,
      await poolQuote(chain, campConfig, movedBonds),
      nav,
    );
    if (min.atLeast === null) {
      out(
        `Kept as USTRY: ${min.reason === "navUnavailable" ? "NAV unavailable" : "no quote"}. Sell later in the app.`,
      );
    } else {
      out(`sale minimum   ${amount(min.atLeast)} USDC for ${amount(movedBonds)} USTRY`);
      const sale = await wallet.sell(movedBonds, min.atLeast);
      if (sale.sold) out(`sold           ${amount(sale.usdc)} USDC  ${sale.hash}`);
      else out("Price below your minimum. Kept as USTRY in the entry wallet.");
    }
  }

  const amounts = await wallet.exchangeSendAmounts();
  out(
    `send           ${amount(amounts.usdc)} USDC ${o.asUsdc ? "as USDC" : "as XLM"} + ${amount(amounts.xlm)} XLM to ${o.to}, memo ${o.memo.type === "none" ? "none" : o.memo.value}`,
  );
  if (o.dryRun) return;
  const sent = await wallet.sendToExchange({
    destination: o.to,
    memo: o.memo.type === "none" ? "" : o.memo.value,
    noMemo: o.memo.type === "none",
    asXlm: !o.asUsdc,
  });
  out(`sent           ${sent.hash}`);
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

/** Moves every camp balance to the entry account (or the direct address). Returns USTRY moved to the entry. */
async function campOut(
  o: ExitOptions,
  chain: Chain,
  wallet: EntryWallet,
  camp: string,
  cfg: CampConfig,
  usdc: TrustAsset,
  ustry: TrustAsset | null,
): Promise<bigint> {
  const entry = wallet.owner.entry;
  const destination = o.direct ?? entry;
  if (o.direct !== null) {
    out("A Soroban transfer carries no memo: an exchange deposit sent this way is not credited.");
    const account = await chain.horizon.loadAccount(o.direct).catch(() => null);
    checkDirectTransfer(memoRequiredFromData(account?.data_attr));
  }
  const xlmSac = Asset.native().contractId(chain.network.passphrase);
  const balanceOf = async (token: string) =>
    (await chain.read(token, "balance", [addr(camp)])) as bigint;
  const assets: { name: string; token: string; needs: TrustAsset[] }[] = [
    { name: "USTRY", token: cfg.ustry, needs: o.direct === null && ustry !== null ? [ustry] : [] },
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
  if (o.dryRun) return 0n;

  let movedBonds = 0n;
  for (const b of balances) {
    if (b.amount === 0n) continue;
    try {
      const r = await wallet.ownerCall(
        camp,
        calls.transfer(b.token, camp, destination, b.amount),
        b.needs,
        () => wallet.store.saveHold({ since: Date.now(), reason: "exit" }),
      );
      out(
        `moved          ${amount(b.amount)} ${b.name}, LMS leaf ${String(r.leaf)}  ${r.result.hash}`,
      );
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
  return movedBonds;
}

main().catch((error: unknown) => {
  const usage = error instanceof ExitUsageError;
  process.stderr.write(`exit: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(usage ? 2 : 1);
});
