/**
 * Deploys Bondfire to testnet from the committed release wasm in `wasm/`
 * and writes `config/testnet.json`.
 *
 *   npx tsx scripts/deploy.ts testnet
 *
 * What it does, all as real testnet transactions by one deployer account:
 * 1. uploads the wasm of the two verifiers, the swap guard, the
 *    OpenZeppelin spending-limit policy, the vault, the factory and the
 *    practice token, and deploys one instance of each shared contract;
 * 2. deploys `pUSTRY` (the labelled testnet stand-in for USTRY) with its
 *    whole supply minted to the deployer;
 * 3. buys real Circle testnet USDC and test AQUA on the testnet DEX;
 * 4. creates a pUSTRY/USDC pool through the Aquarius testnet router (the
 *    same pool code as mainnet) and seeds it at the USTRY NAV read from the
 *    mainnet RedStone feed;
 * 5. deploys the factory with the network configuration.
 *
 * The deployer's secret key is read from `BONDFIRE_DEPLOYER_SECRET` or from
 * `~/.config/bondfire/testnet-deployer.secret` (created and friendbot-funded
 * on first use); it is never written to the repository. Mainnet deployment
 * is a separate, reviewed step and is refused here.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { addr, bytes, i128, str, struct, u128, u32, vec } from "../packages/core/src/scval.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const WASM = (name: string) => new Uint8Array(readFileSync(join(ROOT, "wasm", `${name}.wasm`)));

// Pinned testnet and mainnet identifiers (SPEC 3.9, docs/DESIGN.md "Verified on day 0").
const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TESTNET_USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const TESTNET_AQUA_ISSUER = "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER";
const TESTNET_AQUARIUS_ROUTER = "CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD";
const MAINNET_REDSTONE_FEED = "CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF";
const MAINNET_USTRY_SAC = "CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR";

const UNIT = 10_000_000n; // 7 decimals
const PUSTRY_SUPPLY = 1_000_000n * UNIT;
const POOL_FEE_FRACTION = 30; // 0.30%, as the mainnet pool
const MAX_WEEKLY_LIMIT = 100n * UNIT; // SPEC decision 12
const USDC_TARGET = 2_000n; // USDC per pool side, bought on the testnet DEX

function deployerKey(): Keypair {
  const fromEnv = process.env["BONDFIRE_DEPLOYER_SECRET"];
  if (fromEnv) return Keypair.fromSecret(fromEnv);
  const dir = join(homedir(), ".config", "bondfire");
  const file = join(dir, "testnet-deployer.secret");
  if (existsSync(file)) return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kp = Keypair.random();
  writeFileSync(file, kp.secret() + "\n", { mode: 0o600 });
  return kp;
}

function log(step: string, detail = ""): void {
  process.stdout.write(`${step}${detail ? `: ${detail}` : ""}\n`);
}

/** USTRY NAV from the mainnet RedStone feed, in 7-decimal USDC units. */
async function mainnetNav(): Promise<{ nav7: bigint; timestamp: bigint }> {
  const mainnet = new Chain(NETWORKS.mainnet);
  const decimals = (await mainnet.read(MAINNET_REDSTONE_FEED, "decimals")) as number;
  const assetArg = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), addr(MAINNET_USTRY_SAC)]);
  const data = (await mainnet.read(MAINNET_REDSTONE_FEED, "lastprice", [assetArg])) as {
    price: bigint;
    timestamp: bigint;
  } | null;
  if (data === null) throw new Error("RedStone feed returned no USTRY price");
  const nav7 = (data.price * UNIT) / 10n ** BigInt(decimals);
  return { nav7, timestamp: data.timestamp };
}

async function classic(
  chain: Chain,
  source: Keypair,
  ops: ReturnType<typeof Operation.changeTrust>[],
) {
  const account = await chain.horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  }).setTimeout(120);
  for (const op of ops) tx.addOperation(op);
  const built = tx.build();
  built.sign(source);
  const res = await chain.horizon.submitTransaction(built);
  return res.hash;
}

async function main(): Promise<void> {
  const target = process.argv[2];
  if (target !== "testnet")
    throw new Error("usage: tsx scripts/deploy.ts testnet (mainnet is a separate reviewed step)");
  const chain = new Chain(NETWORKS.testnet);
  const deployer = deployerKey();
  const me = deployer.publicKey();
  log("deployer", me);
  if (!(await chain.accountExists(me))) {
    await chain.friendbot(me);
    log("friendbot", "funded the deployer");
  }

  // 1. Wasm and shared contracts.
  const hashes: Record<string, string> = {};
  for (const name of [
    "bondfire_verifier_ml_dsa_65",
    "bondfire_verifier_lms",
    "bondfire_swap_guard",
    "multisig_spending_limit_policy_example",
    "bondfire_vault",
    "bondfire_factory",
    "bondfire_practice_token",
  ]) {
    hashes[name] = await chain.uploadWasm(deployer, WASM(name));
    log("uploaded", `${name} ${hashes[name]}`);
  }
  const h = (name: string): string => {
    const v = hashes[name];
    if (v === undefined) throw new Error(`no hash for ${name}`);
    return v;
  };
  const mldsaVerifier = await chain.deploy(deployer, h("bondfire_verifier_ml_dsa_65"), []);
  const lmsVerifier = await chain.deploy(deployer, h("bondfire_verifier_lms"), []);
  const swapGuard = await chain.deploy(deployer, h("bondfire_swap_guard"), []);
  const spendingLimit = await chain.deploy(
    deployer,
    h("multisig_spending_limit_policy_example"),
    [],
  );
  log("contracts", JSON.stringify({ mldsaVerifier, lmsVerifier, swapGuard, spendingLimit }));

  // 2. pUSTRY.
  const pUstry = await chain.deploy(deployer, h("bondfire_practice_token"), [
    str("Practice USTRY (testnet stand-in)"),
    str("pUSTRY"),
    i128(PUSTRY_SUPPLY),
    addr(me),
  ]);
  log("pUSTRY", pUstry);

  // 3. Testnet USDC and AQUA from the testnet DEX.
  const usdc = new Asset("USDC", TESTNET_USDC_ISSUER);
  const aqua = new Asset("AQUA", TESTNET_AQUA_ISSUER);
  const quote = await chain.horizon.strictSendPaths(Asset.native(), "1000", [usdc]).call();
  const best = quote.records[0];
  if (best === undefined) throw new Error("no XLM -> USDC path on the testnet DEX");
  const perThousand = Number(best.destination_amount);
  const xlmNeeded = Math.ceil((Number(USDC_TARGET) / perThousand) * 1000 * 1.02);
  const minUsdc = (Number(USDC_TARGET) * 0.98).toFixed(7);
  const dexHash = await classic(chain, deployer, [
    Operation.changeTrust({ asset: usdc }),
    Operation.changeTrust({ asset: aqua }),
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: String(xlmNeeded),
      destination: me,
      destAsset: usdc,
      destMin: minUsdc,
      path: [],
    }),
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: "5",
      destination: me,
      destAsset: aqua,
      destMin: "2",
      path: [],
    }),
  ]);
  log("testnet DEX", `bought USDC and AQUA in ${dexHash}`);
  const usdcBalance = BigInt(
    Math.floor(
      Number(
        (await chain.horizon.loadAccount(me)).balances.find(
          (b) =>
            "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === TESTNET_USDC_ISSUER,
        )?.balance ?? "0",
      ) * 1e7,
    ),
  );

  // 4. pUSTRY/USDC pool through the Aquarius router, seeded at the mainnet NAV.
  const { nav7, timestamp } = await mainnetNav();
  log("mainnet NAV", `${Number(nav7) / 1e7} (RedStone, timestamp ${timestamp})`);
  const tokens = [pUstry, TESTNET_USDC_SAC].sort((a, b) =>
    Buffer.compare(Buffer.from(StrKey.decodeContract(a)), Buffer.from(StrKey.decodeContract(b))),
  );
  const init = await chain.invoke(deployer, TESTNET_AQUARIUS_ROUTER, "init_standard_pool", [
    addr(me),
    vec(tokens.map(addr)),
    u32(POOL_FEE_FRACTION),
  ]);
  if (!init.returnValue) throw new Error("init_standard_pool returned no value");
  const [poolIndex, pool] = scValToNative(init.returnValue) as [Uint8Array, string];
  log("pool", `${pool} (index ${Buffer.from(poolIndex).toString("hex")})`);
  const usdcSeed = (usdcBalance * 95n) / 100n;
  const ustrySeed = (usdcSeed * UNIT) / nav7;
  const amounts = tokens.map((t) => (t === pUstry ? ustrySeed : usdcSeed));
  await chain.invoke(deployer, TESTNET_AQUARIUS_ROUTER, "deposit", [
    addr(me),
    vec(tokens.map(addr)),
    bytes(poolIndex),
    vec(amounts.map(u128)),
    u128(0n),
  ]);
  const poolTokens = (await chain.read(pool, "get_tokens")) as string[];
  const usdcIdx = poolTokens.indexOf(TESTNET_USDC_SAC);
  const ustryIdx = poolTokens.indexOf(pUstry);
  log(
    "seeded",
    `${Number(usdcSeed) / 1e7} USDC and ${Number(ustrySeed) / 1e7} pUSTRY; usdc_idx ${usdcIdx}, ustry_idx ${ustryIdx}`,
  );

  // 5. Factory.
  const config = struct({
    mldsa_verifier: addr(mldsaVerifier),
    lms_verifier: addr(lmsVerifier),
    spending_limit: addr(spendingLimit),
    swap_guard: addr(swapGuard),
    pool: addr(pool),
    usdc: addr(TESTNET_USDC_SAC),
    ustry: addr(pUstry),
    usdc_idx: u32(usdcIdx),
    ustry_idx: u32(ustryIdx),
    max_weekly_limit: i128(MAX_WEEKLY_LIMIT),
  });
  const factory = await chain.deploy(deployer, h("bondfire_factory"), [
    bytes(Buffer.from(h("bondfire_vault"), "hex")),
    config,
  ]);
  log("factory", factory);

  const poolWasm = await chain.rpc.getContractWasmByContractId(pool);
  const poolWasmHash = createHash("sha256").update(poolWasm).digest("hex");

  const out = {
    network: "testnet",
    deployedAt: new Date().toISOString(),
    deployer: me,
    wasm: hashes,
    contracts: { factory, mldsaVerifier, lmsVerifier, swapGuard, spendingLimit },
    assets: {
      usdc: TESTNET_USDC_SAC,
      usdcIssuer: TESTNET_USDC_ISSUER,
      ustry: pUstry,
      ustryLabel: "pUSTRY (testnet stand-in)",
    },
    pool: {
      address: pool,
      index: Buffer.from(poolIndex).toString("hex"),
      router: TESTNET_AQUARIUS_ROUTER,
      wasmHash: poolWasmHash,
      usdcIdx,
      ustryIdx,
      feeFraction: POOL_FEE_FRACTION,
      seededAtNav: Number(nav7) / 1e7,
    },
    maxWeeklyLimit: MAX_WEEKLY_LIMIT.toString(),
  };
  mkdirSync(join(ROOT, "config"), { recursive: true });
  writeFileSync(join(ROOT, "config", "testnet.json"), JSON.stringify(out, null, 2) + "\n");
  log("wrote", "config/testnet.json");
}

main().catch((err: unknown) => {
  process.stderr.write(`deploy failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
