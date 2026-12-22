/**
 * Read-only check of the external mainnet contracts and assets that a
 * mainnet deployment uses (`config/mainnet-inputs.json`).
 *
 *   npx tsx scripts/mainnet-check.ts
 *
 * Uses no key and sends nothing. Each line it prints is one piece of
 * evidence: where the value was read and what it was. Any difference from
 * the pinned value stops it with an error, and `scripts/deploy.ts` runs the
 * same check before it builds a single mainnet transaction.
 *
 * What it checks, for each pinned value:
 * - RPC: the network passphrase is the mainnet one.
 * - USDC and USTRY: the issuer account (Horizon) has the pinned home domain
 *   and all four pinned authorization flags; the issuer's own `stellar.toml`
 *   on that domain lists the asset; the SAC ID derived from `code:issuer`
 *   and the mainnet passphrase equals the pinned one; the SAC is on chain
 *   (`name()`, `decimals()`). The StellarExpert Top 50 asset list (SEP-42)
 *   is read too, but it is a ranking that changes, so an asset missing from
 *   it is a printed warning, not a failure; the issuer's toml, Horizon and
 *   the derived contract are the authority.
 * - Aquarius pool: its wasm hash, type, fee and token order (pinned
 *   `usdcIdx`/`ustryIdx`); the Aquarius router lists it for the pair; both
 *   reserves and both SAC balances held by the pool are above zero.
 * - RedStone feed: its wasm hash and a USTRY price; a price older than
 *   `NAV_MAX_AGE` is a warning (only the apps read the feed).
 * - The second XLM price, that every conversion of the app is compared with:
 *   the same feed's price of the native asset, whose contract is derived
 *   from the passphrase, next to Horizon's quote. A price the app would not
 *   use now (old, or more than 3% away) is a warning: it converts nothing
 *   until the two agree.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Address, Asset, Networks, xdr } from "@stellar/stellar-sdk";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { NAV_MAX_AGE } from "../packages/core/src/entry/nav.ts";
import {
  XLM_PRICE_MAX_AGE,
  checkXlmQuote,
  freshXlmPrice,
} from "../packages/core/src/entry/price.ts";
import { UNIT, toDecimal, toUnits } from "../packages/core/src/entry/units.ts";
import {
  MAINNET_REDSTONE_FEED,
  MAINNET_USTRY_SAC,
  MAINNET_XLM_SAC,
  readMainnetNav,
  readMainnetXlm,
} from "../packages/core/src/nav.ts";
import { addr, vec } from "../packages/core/src/scval.ts";

interface Flags {
  auth_required: boolean;
  auth_revocable: boolean;
  auth_immutable: boolean;
  auth_clawback_enabled: boolean;
}

interface AssetInput {
  code: string;
  issuer: string;
  sac: string;
  homeDomain: string;
  flags: Flags;
}

export interface MainnetInputs {
  usdc: AssetInput;
  ustry: AssetInput;
  pool: {
    address: string;
    router: string;
    wasmHash: string;
    poolType: string;
    feeFraction: number;
    usdcIdx: number;
    ustryIdx: number;
  };
  navFeed: { address: string; wasmHash: string };
  /** The second source of the XLM price: a feed, its name for XLM and the age it is used up to. */
  xlmPrice: { feed: string; asset: string; maxAgeSeconds: number };
  assetList: string;
  maxWeeklyLimit: string;
}

/** What the check read from the chain, for the deployment record. */
export interface CheckedMainnet {
  inputs: MainnetInputs;
  usdcIdx: number;
  ustryIdx: number;
  ledger: number;
  nav7: bigint;
  navTimestamp: number;
}

export function loadMainnetInputs(): MainnetInputs {
  const file = new URL("../config/mainnet-inputs.json", import.meta.url);
  return JSON.parse(readFileSync(file, "utf8")) as MainnetInputs;
}

class CheckFailed extends Error {}

/** The issuer flags every asset input must pin, all four of them. */
export const FLAG_NAMES = [
  "auth_required",
  "auth_revocable",
  "auth_immutable",
  "auth_clawback_enabled",
] as const satisfies readonly (keyof Flags)[];

function expect(ok: boolean, what: string): void {
  if (!ok) throw new CheckFailed(`mainnet check failed: ${what}`);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new CheckFailed(`mainnet check failed: ${url} answered ${res.status}`);
  return res.json();
}

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new CheckFailed(`mainnet check failed: ${url} answered ${res.status}`);
  return res.text();
}

/** The `[[CURRENCIES]]` entries of a stellar.toml, as `code:issuer` strings. */
export function tomlCurrencies(toml: string): string[] {
  return toml
    .split(/^\s*\[\[CURRENCIES\]\]\s*$/m)
    .slice(1)
    .map((block) => block.split(/^\s*\[/m)[0] ?? "")
    .map((block) => {
      const code = /^\s*code\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const issuer = /^\s*issuer\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      return code && issuer ? `${code}:${issuer}` : "";
    })
    .filter((s) => s !== "");
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Hex sha256 of the wasm a contract instance runs (read from the chain). */
export async function contractWasmHash(chain: Chain, contract: string): Promise<string> {
  return sha256(await chain.rpc.getContractWasmByContractId(contract));
}

type AssetList = { code?: string; issuer?: string; contract?: string }[] | null;

async function checkAsset(
  chain: Chain,
  label: string,
  a: AssetInput,
  assetList: AssetList,
  log: (line: string) => void,
  warn: (line: string) => void,
): Promise<void> {
  const account = (await getJson(`${chain.network.horizonUrl}/accounts/${a.issuer}`)) as {
    home_domain?: string;
    flags: Flags;
  };
  expect(
    account.home_domain === a.homeDomain,
    `${label} issuer home domain ${account.home_domain ?? "(none)"}`,
  );
  for (const k of FLAG_NAMES) {
    expect(typeof a.flags[k] === "boolean", `${label} flag ${k} is not pinned`);
    expect(
      account.flags[k] === a.flags[k],
      `${label} issuer flag ${k} is ${String(account.flags[k])}`,
    );
  }
  log(
    `${label} issuer ${a.issuer} (Horizon): home_domain ${a.homeDomain}, ` +
      FLAG_NAMES.map((k) => `${k} ${String(a.flags[k])}`).join(", "),
  );

  const tomlUrl = `https://${a.homeDomain}/.well-known/stellar.toml`;
  const listed = tomlCurrencies(await getText(tomlUrl));
  expect(
    listed.includes(`${a.code}:${a.issuer}`),
    `${tomlUrl} does not list ${a.code}:${a.issuer}`,
  );
  log(`${label} ${tomlUrl} lists ${a.code}:${a.issuer}`);

  if (assetList !== null) {
    const entry = assetList.find((x) => x.code === a.code && x.issuer === a.issuer);
    if (entry === undefined) {
      warn(
        `${label} ${a.code}:${a.issuer} is not in the asset list today (a ranking; not required)`,
      );
    } else {
      // A listed entry with another contract would be a real contradiction.
      expect(
        entry.contract === a.sac,
        `asset list entry for ${a.code} has contract ${String(entry.contract)}`,
      );
      log(`${label} asset list entry ${a.code}:${a.issuer} -> ${a.sac}`);
    }
  }

  const derived = new Asset(a.code, a.issuer).contractId(Networks.PUBLIC);
  expect(derived === a.sac, `${label} SAC derived from code:issuer is ${derived}`);
  const name = await chain.read(a.sac, "name");
  const decimals = await chain.read(a.sac, "decimals");
  expect(name === `${a.code}:${a.issuer}`, `${label} SAC name() is ${String(name)}`);
  expect(decimals === 7, `${label} SAC decimals() is ${String(decimals)}`);
  log(
    `${label} SAC ${a.sac}: derived from code:issuer, on chain, name() ${String(name)}, decimals() 7`,
  );
}

/**
 * Runs every check against mainnet and returns what it read. Throws on the
 * first difference from `config/mainnet-inputs.json`; `warn` receives what
 * is worth reading but does not stop a deployment.
 */
export async function checkMainnet(
  log: (line: string) => void,
  warn: (line: string) => void,
  chain = new Chain(NETWORKS.mainnet),
): Promise<CheckedMainnet> {
  const inputs = loadMainnetInputs();
  const { usdc, ustry, pool, navFeed, xlmPrice } = inputs;

  const network = await chain.rpc.getNetwork();
  const mainnetPassphrase: string = Networks.PUBLIC;
  expect(network.passphrase === mainnetPassphrase, `RPC passphrase is ${network.passphrase}`);
  const latest = await chain.rpc.getLatestLedger();
  log(
    `RPC ${chain.network.rpcUrl}: mainnet passphrase, ledger ${latest.sequence}, protocol ${latest.protocolVersion}`,
  );

  // The client code reads the same IDs from its own constants.
  expect(navFeed.address === MAINNET_REDSTONE_FEED, "feed differs from packages/core/src/nav.ts");
  expect(ustry.sac === MAINNET_USTRY_SAC, "USTRY SAC differs from packages/core/src/nav.ts");
  expect(
    xlmPrice.feed === navFeed.address &&
      xlmPrice.asset === MAINNET_XLM_SAC &&
      xlmPrice.maxAgeSeconds === XLM_PRICE_MAX_AGE,
    "the XLM price source differs from packages/core/src/nav.ts and entry/price.ts",
  );

  let assets: AssetList = null;
  try {
    const list = (await getJson(inputs.assetList)) as {
      name?: string;
      assets: { code?: string; issuer?: string; contract?: string }[];
    };
    assets = list.assets;
    log(
      `asset list ${inputs.assetList} (${list.name ?? "unnamed"}, ${list.assets.length} assets) read`,
    );
  } catch (err) {
    warn(
      `asset list ${inputs.assetList} not read (${err instanceof Error ? err.message : String(err)}); not required`,
    );
  }
  await checkAsset(chain, "USDC", usdc, assets, log, warn);
  await checkAsset(chain, "USTRY", ustry, assets, log, warn);

  const poolHash = await contractWasmHash(chain, pool.address);
  expect(poolHash === pool.wasmHash, `pool wasm hash is ${poolHash}`);
  const poolType = await chain.read(pool.address, "pool_type");
  const fee = await chain.read(pool.address, "get_fee_fraction");
  const tokens = (await chain.read(pool.address, "get_tokens")) as string[];
  const reserves = (await chain.read(pool.address, "get_reserves")) as bigint[];
  const killed = await chain.read(pool.address, "get_is_killed_swap");
  expect(poolType === pool.poolType, `pool type is ${String(poolType)}`);
  expect(fee === pool.feeFraction, `pool fee fraction is ${String(fee)}`);
  expect(
    tokens.length === 2 && tokens.includes(usdc.sac) && tokens.includes(ustry.sac),
    `pool tokens are ${tokens.join(", ")}`,
  );
  expect(killed === false, "pool swaps are killed");
  const usdcIdx = tokens.indexOf(usdc.sac);
  const ustryIdx = tokens.indexOf(ustry.sac);
  expect(
    usdcIdx === pool.usdcIdx && ustryIdx === pool.ustryIdx,
    `pool token order is usdc_idx ${usdcIdx}, ustry_idx ${ustryIdx}, pinned ${pool.usdcIdx}, ${pool.ustryIdx}`,
  );
  const [r0, r1] = reserves;
  expect(
    r0 !== undefined && r1 !== undefined && r0 > 0n && r1 > 0n,
    "pool reserves are not both above zero",
  );
  log(
    `pool ${pool.address}: wasm ${poolHash}, ${String(poolType)}, fee ${String(fee)}/10000, swaps open, ` +
      `tokens [${tokens.join(", ")}] (usdc_idx ${usdcIdx}, ustry_idx ${ustryIdx}), ` +
      `reserves ${tokens.map((t, i) => `${toDecimal(reserves[i] ?? 0n)} ${t === usdc.sac ? "USDC" : "USTRY"}`).join(", ")}`,
  );
  for (const [label, sac] of [
    ["USDC", usdc.sac],
    ["USTRY", ustry.sac],
  ] as const) {
    const held = (await chain.read(sac, "balance", [addr(pool.address)])) as bigint;
    expect(held > 0n, `pool holds no ${label}`);
    log(`${label} SAC balance(pool) ${toDecimal(held)}`);
  }
  const pools = (await chain.read(pool.router, "get_pools", [
    vec(tokens.map((t) => addr(t))),
  ])) as Record<string, string>;
  expect(
    Object.values(pools).includes(pool.address),
    `router ${pool.router} does not list the pool`,
  );
  log(
    `router ${pool.router} get_pools([pair]) lists the pool (${Object.keys(pools).length} pools for the pair)`,
  );

  const feedHash = await contractWasmHash(chain, navFeed.address);
  expect(feedHash === navFeed.wasmHash, `feed wasm hash is ${feedHash}`);
  const { nav7, timestamp } = await readMainnetNav(chain);
  const age = Math.floor(Date.now() / 1000) - timestamp;
  expect(nav7 > 0n, `USTRY NAV is ${nav7}`);
  // No contract reads the feed, so an old price does not stop a deployment.
  if (age > NAV_MAX_AGE) warn(`USTRY NAV is ${age} s old, over ${NAV_MAX_AGE}; not required`);
  log(
    `RedStone feed ${navFeed.address}: wasm ${feedHash}, USTRY NAV ${toDecimal(nav7)}, ${age} s old`,
  );

  const xlmSac = Asset.native().contractId(Networks.PUBLIC);
  expect(xlmSac === xlmPrice.asset, `XLM's asset contract is ${xlmSac}`);
  const xlm = await readMainnetXlm(chain);
  const quote = await chain.horizon
    .strictSendPaths(Asset.native(), "100", [new Asset(usdc.code, usdc.issuer)])
    .call();
  const quoted = toUnits(quote.records[0]?.destination_amount ?? "0");
  const now = Math.floor(Date.now() / 1000);
  try {
    checkXlmQuote(100n * UNIT, quoted, freshXlmPrice(xlm, now));
  } catch (err) {
    warn(`${err instanceof Error ? err.message : String(err)} The app converts nothing until then`);
  }
  log(
    `RedStone feed XLM (${xlmSac}): ${toDecimal(xlm.nav7)} USD, ${now - xlm.timestamp} s old; Horizon quotes 100 XLM at ${toDecimal(quoted)} USDC`,
  );

  return { inputs, usdcIdx, ustryIdx, ledger: latest.sequence, nav7, navTimestamp: timestamp };
}

/** Contract-instance ledger key (used to check that a recorded contract exists). */
export function instanceKey(contract: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`mainnet check, read-only, ${new Date().toISOString()}\n`);
  checkMainnet(
    (line) => process.stdout.write(`ok  ${line}\n`),
    (line) => process.stdout.write(`warn ${line}\n`),
  ).then(
    () => process.stdout.write("all mainnet inputs match config/mainnet-inputs.json\n"),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
