/**
 * `stellar-bondfire`: the keeper process and a Stellar CLI plugin. On PATH,
 * `stellar bondfire <command>` runs it (any executable named
 * `stellar-<name>` is a plugin).
 *
 *   run         one keeper run over every camp (the hosted keeper)
 *   status      a camp's keeper pass, fuel, allowance and wait
 *   quote       the pool quote and the price ceiling's floor for an amount
 *   buy         a keeper buy with your own agent key (testnet)
 *   grant-local a practice camp with local keys and your own agent (testnet);
 *             `--agent published` grants the hosted keeper instead. The plan:
 *             `--every day|week|month`, `--amount 10` a buy, `--dip` for one
 *             more buy a period on a dip
 *
 * Secrets come from the environment only: AGENT_SECRET (hex seed),
 * FEE_PAYER_SECRET (S... key), CHANNELS_API_KEY, ANTHROPIC_API_KEY.
 * `run` pays keeper buys through Channels when CHANNELS_API_KEY is set,
 * otherwise from the local fee account.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Account, Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import {
  Chain,
  NETWORKS,
  SimulationError,
  addr,
  calls,
  campSalt,
  deployCamp,
  entryKeypair,
  i128,
  mlDsaFromSeed,
  mlDsaKeyHash,
  newSeed,
  nextLeaf,
  ownerLms,
  ownerMlDsa,
  ownerSigner,
  submitCampCall,
  toDecimal,
  toHex,
  fromHex,
} from "@bondfire/core";
import { MAX_BUYS, passValidUntil } from "@bondfire/core/entry";

import {
  agentFromSecret,
  campConfigOf,
  loadConfig,
  referenceFor,
  type KeeperNetwork,
} from "./config.ts";
import { LocalAccountFeePayer, selectFeePayer } from "./fee-payer/index.ts";
import { MIN_BUY, UNIT } from "./constants.ts";
import { runKeeper, submitBuy } from "./keeper.ts";
import { everyOf, parseAmount, parsePlan } from "./plan-args.ts";
import { DecisionLog } from "./log.ts";
import { LedgerClock, campWaiting, latestLedger, quote, readCamp } from "./reader.ts";

const USAGE =
  "usage: stellar bondfire <run|status|quote|buy|grant-local> [--network testnet] [--camp C...] [--amount 2.5] [--every day|week|month] [--dip]";

function args() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        network: { type: "string", default: "testnet" },
        camp: { type: "string" },
        amount: { type: "string" },
        "log-dir": { type: "string", default: "decision-log" },
        "buys-per-run": { type: "string", default: "20" },
        "model-calls": { type: "string", default: "20" },
        agent: { type: "string", default: "local" },
        every: { type: "string", default: "week" },
        dip: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`);
    process.exit(2);
  }
}
const { positionals, values } = args();

const out = (line: string) => process.stdout.write(`${line}\n`);
const usdc = toDecimal;

function network(): KeeperNetwork {
  const n = values.network;
  if (n !== "testnet" && n !== "mainnet") throw new Error("--network must be testnet or mainnet");
  return n;
}

function requireCamp(): string {
  const camp = values.camp;
  if (!camp || !/^C[A-Z2-7]{55}$/.test(camp)) throw new Error("--camp C... is required");
  return camp;
}

async function feePayer(chain: Chain): Promise<Keypair> {
  const secret = process.env["FEE_PAYER_SECRET"];
  if (secret) return Keypair.fromSecret(secret.trim());
  if (chain.network.friendbotUrl === null)
    throw new Error("FEE_PAYER_SECRET is required on mainnet");
  const kp = Keypair.random();
  await chain.friendbot(kp.publicKey());
  return kp;
}

async function cmdRun(): Promise<void> {
  const net = network();
  const cfg = loadConfig(net);
  const chain = new Chain(NETWORKS[net]);
  const secret = process.env["AGENT_SECRET"];
  if (!secret) throw new Error("AGENT_SECRET is required for the hosted keeper");
  if (net === "testnet" && process.env["BONDFIRE_NETWORK_GUARD"] === "mainnet") {
    throw new Error("this process is the mainnet keeper; it refuses testnet");
  }
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  const channelsApiKey = process.env["CHANNELS_API_KEY"];
  // With Channels, a local account is only the fallback and is never friendbot-funded here.
  const local =
    channelsApiKey && !process.env["FEE_PAYER_SECRET"]
      ? null
      : new LocalAccountFeePayer(await feePayer(chain));
  const simulationSource = local?.account.publicKey() ?? cfg.deployer;
  if (simulationSource === null) throw new Error(`config/${net}.json has no deployer`);
  const alert = (event: string, detail: Record<string, string | number>) =>
    process.stderr.write(`alert ${event} ${JSON.stringify(detail)}\n`);
  const payer = selectFeePayer({
    network: net,
    channelsApiKey,
    local,
    simulationSource,
    onFallback: (reason) => alert("fee_payer_fallback", { reason }),
  });
  out(`fee payer: ${payer.kind}; decider: ${apiKey ? cfg.model : "fixed rule"}`);
  const outcomes = await runKeeper({
    chain,
    cfg,
    agent: agentFromSecret(secret, cfg),
    feePayer: payer,
    anthropic: apiKey ? new Anthropic({ apiKey }) : null,
    model: cfg.model,
    log: new DecisionLog(values["log-dir"], net),
    reference: referenceFor(net, chain),
    modelCallsLeft: Number(values["model-calls"]),
    buysPerRun: Number(values["buys-per-run"]),
    ...(values.camp ? { only: [requireCamp()] } : {}),
    alert,
  });
  for (const o of outcomes) {
    if (o.result === "skipped") out(`${o.camp}  skipped  ${o.reason}`);
    else {
      const r = o.record.record;
      const who = r.decider === "model" ? "model" : `rule (${r.cause ?? ""})`;
      out(
        `${o.camp}  ${o.kind} ${r.action} ${usdc(r.amount)} USDC  by ${who}${o.result === "bought" ? `  tx ${o.hash}` : ""}`,
      );
    }
  }
}

async function cmdStatus(): Promise<void> {
  const net = network();
  const cfg = loadConfig(net);
  const chain = new Chain(NETWORKS[net]);
  const camp = requireCamp();
  const ledger = await latestLedger(chain);
  // A bring-your-own agent is eligible for its own camp: compare with the camp's own key.
  const keeper = (await chain.read(camp, "keeper")) as { agent_key_hash: Uint8Array } | null;
  const own = keeper ? { ...cfg, agentKeyHash: toHex(keeper.agent_key_hash) } : cfg;
  const state = await readCamp(chain, own, camp, ledger);
  const published = keeper && toHex(keeper.agent_key_hash) === cfg.agentKeyHash;
  if ("skip" in state) {
    out(JSON.stringify({ camp, ledger, eligible: false, reason: state.skip }));
    return;
  }
  // A dip buy waits for a price, not for a time.
  const waiting =
    state.kind === "dip" ? null : await campWaiting(chain, own, state, new LedgerClock(chain));
  out(
    JSON.stringify({
      camp,
      ledger,
      eligible: true,
      agent: published ? "published" : "own",
      due: state.kind,
      fuel_usdc: usdc(state.fuel),
      remaining_usdc: usdc(state.remaining),
      cap_usdc: usdc(state.cap),
      every: everyOf(state.keeper.period),
      amount_usdc: usdc(state.keeper.amount),
      dip_buying: state.keeper.buys === MAX_BUYS,
      max_price: usdc(state.keeper.max_price),
      valid_until_ledger: state.keeper.valid_until,
      buys: state.buys,
      hours_waiting:
        waiting === null
          ? null
          : Number.isFinite(waiting)
            ? Math.floor(waiting / 3600)
            : "older than retention",
    }),
  );
}

async function cmdQuote(): Promise<void> {
  const net = network();
  const cfg = loadConfig(net);
  const chain = new Chain(NETWORKS[net]);
  const camp = requireCamp();
  const keeper = (await chain.read(camp, "keeper")) as { max_price: bigint } | null;
  if (!keeper) throw new Error("this camp has no keeper's pass");
  const amount = parseAmount(values.amount ?? "1");
  const q = await quote(chain, cfg, amount, keeper.max_price);
  out(
    JSON.stringify({
      amount_usdc: usdc(amount),
      ustry_out: usdc(q.out),
      price: usdc(q.price),
      max_price: usdc(keeper.max_price),
      guard_floor: usdc(q.guardFloor),
      within_ceiling: q.out >= q.guardFloor,
    }),
  );
}

/** Your own agent's buy: only an amount; out_min is computed here, the contracts check the rest. */
async function cmdBuy(): Promise<void> {
  const net = network();
  if (net !== "testnet") throw new Error("a bring-your-own agent is supported on testnet only");
  const cfg = loadConfig(net);
  const chain = new Chain(NETWORKS[net]);
  const camp = requireCamp();
  const secret = process.env["AGENT_SECRET"];
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret.trim()))
    throw new Error("AGENT_SECRET (hex seed) is required");
  const agent = mlDsaFromSeed(fromHex(secret.trim()));
  const keeper = (await chain.read(camp, "keeper")) as {
    buy_rule: number;
    pay_rule: number;
    max_price: bigint;
  } | null;
  if (!keeper) throw new Error("this camp has no keeper's pass");
  const amount = parseAmount(values.amount);
  if (amount < MIN_BUY) throw new Error("the smallest buy is 1 USDC");
  const buyer = {
    chain,
    feePayer: new LocalAccountFeePayer(await feePayer(chain)),
    config: campConfigOf(cfg),
    agent,
  };
  // The notice goes to stderr so stdout stays one JSON object.
  const result = await submitBuy(buyer, camp, keeper, amount, (error) => {
    process.stderr.write(
      `first attempt failed, quoting again: ${error instanceof Error ? error.message : "refused"}\n`,
    );
  });
  out(JSON.stringify({ bought_usdc: usdc(amount), out_min: usdc(result.outMin), tx: result.hash }));
}

/**
 * A practice camp with local owner keys and a local agent key, granted with
 * the same on-chain limits as any camp. The keys are written to
 * ~/.config/bondfire/practice/<camp>.json (testnet play money only).
 */
async function cmdGrantLocal(): Promise<void> {
  const net = network();
  if (net !== "testnet") throw new Error("grant-local is testnet only");
  const plan = parsePlan(values.every, values.amount, values.dip);
  const cfg = loadConfig(net);
  const chain = new Chain(NETWORKS[net]);
  const cc = campConfigOf(cfg);
  const seed = newSeed();
  const keys = { mldsa: ownerMlDsa(seed, net), lms: ownerLms(seed, net) };
  const entry = entryKeypair(seed, net);
  await chain.friendbot(entry.publicKey());

  // Real testnet USDC for the camp: XLM to USDC on the DEX.
  const issuer = JSON.parse(
    readFileSync(new URL("../../../config/testnet.json", import.meta.url), "utf8"),
  ) as { assets: { usdcIssuer: string } };
  const usdcAsset = new Asset("USDC", issuer.assets.usdcIssuer);
  const account = await chain.horizon.loadAccount(entry.publicKey());
  const tx = (
    await chain.builder(new Account(account.accountId(), account.sequenceNumber()), "classic")
  )
    .addOperation(Operation.changeTrust({ asset: usdcAsset }))
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: "1000",
        destination: entry.publicKey(),
        destAsset: usdcAsset,
        destMin: "0.0000001",
      }),
    )
    .build();
  tx.sign(entry);
  await chain.horizon.submitTransaction(tx);

  const { camp } = await deployCamp(chain, entry, cfg.factory, keys, campSalt(seed, net));
  const held = (await chain.read(cfg.usdc, "balance", [addr(entry.publicKey())])) as bigint;
  await chain.invoke(entry, cfg.usdc, "transfer", [
    addr(entry.publicKey()),
    addr(camp),
    i128(held),
  ]);

  // `--agent published` grants this network's hosted keeper instead of a local agent.
  const hosted = values.agent === "published";
  const agentSeed = crypto.getRandomValues(new Uint8Array(32));
  const agentKeyHash = hosted
    ? fromHex(cfg.agentKeyHash)
    : mlDsaKeyHash(mlDsaFromSeed(agentSeed).publicKey);
  const reserves = (await chain.read(cfg.pool, "get_reserves")) as bigint[];
  const spot = ((reserves[cfg.usdcIdx] ?? 0n) * UNIT) / (reserves[cfg.ustryIdx] ?? 1n);
  const maxPrice = (spot * 103n) / 100n;
  const validUntil = passValidUntil(await latestLedger(chain));
  const leaf = await nextLeaf(chain, camp);
  await submitCampCall(
    chain,
    entry,
    calls.grantKeeper(camp, agentKeyHash, plan, maxPrice, validUntil),
    camp,
    ownerSigner(chain, cc, keys, leaf),
  );

  const dir = join(homedir(), ".config", "bondfire", "practice");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${camp}.json`);
  if (!existsSync(file)) {
    writeFileSync(
      file,
      JSON.stringify(
        {
          network: net,
          camp,
          seed: toHex(seed),
          agent: hosted ? "published" : "local",
          ...(hosted ? {} : { agentSecret: toHex(agentSeed) }),
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  }
  out(
    JSON.stringify({
      camp,
      fuel_usdc: usdc(held),
      every: everyOf(plan.period),
      amount_usdc: usdc(plan.amount),
      dip_buying: plan.buys === MAX_BUYS,
      max_price: usdc(maxPrice),
      keys_file: file,
      agent: hosted ? "published keeper" : "local agent",
      ...(hosted
        ? {}
        : {
            next: `AGENT_SECRET=$(jq -r .agentSecret ${file}) stellar bondfire buy --camp ${camp} --amount 2`,
          }),
    }),
  );
}

const commands: Record<string, () => Promise<void>> = {
  run: cmdRun,
  status: cmdStatus,
  quote: cmdQuote,
  buy: cmdBuy,
  "grant-local": cmdGrantLocal,
};

const command = commands[positionals[0] ?? ""];
if (!command) {
  out(USAGE);
  process.exit(positionals.length === 0 ? 0 : 2);
}

/** The vault's refusals of a pass's terms (`VaultError`). */
const VAULT_REFUSALS: Record<number, string> = {
  5304: "the amount is under 1 USDC, or the plan's buys together are over the limit for its period",
  5305: "the price ceiling is more than 5% over the pool's price",
  5306: "the end date is not within the next 31 days",
  5312: "the period is not a day, a week or 30 days",
};

/** One readable line for the failures a user can cause or fix: no record, not a camp, no network. */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : JSON.stringify(error);
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  if (code(error) === "ENOENT" && message.includes("config/")) {
    return `no deployment record config/${values.network}.json yet`;
  }
  if (message.includes("MissingValue") && values.camp !== undefined) {
    return `${values.camp} is not a Bondfire camp`;
  }
  const refused = error instanceof SimulationError ? error.contractCode : null;
  const term = refused === null ? undefined : VAULT_REFUSALS[refused];
  if (term !== undefined) return `the camp refused the pass: ${term} (#${String(refused)})`;
  const cause = (error as { cause?: unknown } | null)?.cause;
  const offline = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT", "ERR_NETWORK"];
  if (
    message === "fetch failed" ||
    offline.includes(String(code(error))) ||
    offline.includes(String(code(cause)))
  ) {
    return "could not reach the Stellar network: check your network or proxy and run it again";
  }
  return message;
}

command().catch((error: unknown) => {
  process.stderr.write(`error: ${describe(error)}\n`);
  process.exit(1);
});
