/**
 * Who holds USTRY on Stellar mainnet and who buys it: the counts in
 * docs/WHY.md, read again. Read-only, no key.
 *
 *   npm run market
 *
 * Holders are the classic accounts Horizon lists (contracts are not among
 * them). Buys are the `trade` events of the Aquarius pool Bondfire uses, as
 * far back as the RPC server keeps them, about seven days.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { scValToNative, xdr } from "@stellar/stellar-sdk";

import { NETWORKS } from "../packages/core/src/chain.ts";
import { UNIT, toUnits } from "../packages/core/src/entry/units.ts";

/** One trade in the pool. */
export interface Trade {
  /** Who the pool paid out to: an account, or a contract that trades for one. */
  trader: string;
  /** The token paid in and how much of it, in units of 0.0000001. */
  paid: string;
  amount: bigint;
  at: string;
}

/** The middle value (the upper one of two); null without values. */
export function median(values: readonly bigint[]): bigint | null {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[sorted.length >> 1] ?? null;
}

/** Accounts by what they hold: any at all, one bond or more, and the middle of those. */
export function holders(balances: readonly bigint[]) {
  const oneOrMore = balances.filter((b) => b >= UNIT);
  return {
    listed: balances.length,
    holding: balances.filter((b) => b > 0n).length,
    oneOrMore: oneOrMore.length,
    median: median(oneOrMore),
  };
}

/** The purchases among the trades (`usdc` paid in), and who made the most of them. */
export function purchases(trades: readonly Trade[], usdc: string) {
  const buys = trades.filter((t) => t.paid === usdc);
  const by = new Map<string, number>();
  for (const b of buys) by.set(b.trader, (by.get(b.trader) ?? 0) + 1);
  const top = [...by].sort((a, b) => b[1] - a[1])[0] ?? null;
  return { count: buys.length, median: median(buys.map((b) => b.amount)), traders: by.size, top };
}

async function getJson(url: string, body?: unknown): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(
      url,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    ).catch(() => null);
    if (res?.ok) return res.json();
    if (attempt === 4) throw new Error(`${url} does not answer (${String(res?.status ?? "?")})`);
    await new Promise((r) => setTimeout(r, attempt * 1000));
  }
}

async function readBalances(asset: string): Promise<bigint[]> {
  interface Page {
    _links: { next: { href: string } };
    _embedded: {
      records: {
        balances: { asset_code?: string; asset_issuer?: string; balance: string }[];
      }[];
    };
  }
  const out: bigint[] = [];
  let url = `${NETWORKS.mainnet.horizonUrl}/accounts?asset=${asset}&limit=200`;
  for (;;) {
    const page = (await getJson(url)) as Page;
    if (page._embedded.records.length === 0) return out;
    for (const { balances } of page._embedded.records) {
      const line = balances.find((b) => `${b.asset_code ?? ""}:${b.asset_issuer ?? ""}` === asset);
      if (line) out.push(toUnits(line.balance));
    }
    url = page._links.next.href;
  }
}

async function readTrades(pool: string): Promise<Trade[]> {
  interface Rpc<T> {
    result?: T;
    error?: { message: string };
  }
  interface Events {
    latestLedger: number;
    cursor: string;
    events: { ledgerClosedAt: string; topic: string[]; value: string }[];
  }
  const rpc = async <T>(method: string, params: unknown): Promise<T> => {
    const reply = (await getJson(NETWORKS.mainnet.rpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    })) as Rpc<T>;
    if (reply.result === undefined) throw new Error(reply.error?.message ?? "empty RPC reply");
    return reply.result;
  };
  const value = (v: string): unknown => scValToNative(xdr.ScVal.fromXdr(v, "base64"));
  const topics = [[xdr.ScVal.scvSymbol("trade").toXdr("base64"), "*", "*", "*"]];
  const filters = [{ type: "contract", contractIds: [pool], topics }];
  const { oldestLedger } = await rpc<{ oldestLedger: number }>("getHealth", {});
  const out: Trade[] = [];
  // The oldest ledger moves on while this reads.
  let from: object = { startLedger: oldestLedger + 50, pagination: { limit: 1000 } };
  for (;;) {
    const page = await rpc<Events>("getEvents", { filters, ...from });
    for (const e of page.events) {
      const [, paid, , trader] = e.topic.map(value) as string[];
      const [amount] = value(e.value) as bigint[];
      out.push({
        trader: trader ?? "",
        paid: paid ?? "",
        amount: amount ?? 0n,
        at: e.ledgerClosedAt,
      });
    }
    // A cursor starts with its ledger, in the upper 32 bits.
    if (Number(BigInt(page.cursor.split("-")[0] ?? "0") >> 32n) >= page.latestLedger - 5)
      return out;
    from = { pagination: { cursor: page.cursor, limit: 1000 } };
  }
}

async function main(): Promise<void> {
  const { assets, pool } = JSON.parse(
    readFileSync(new URL("../config/mainnet.json", import.meta.url), "utf8"),
  ) as { assets: { usdc: string; ustryIssuer: string }; pool: { address: string } };
  const [balances, trades] = await Promise.all([
    readBalances(`USTRY:${assets.ustryIssuer}`),
    readTrades(pool.address),
  ]);
  const show = (n: bigint | null) => (n === null ? "none" : (Number(n) / Number(UNIT)).toFixed(2));
  const h = holders(balances);
  const p = purchases(trades, assets.usdc);
  console.log(`USTRY on Stellar mainnet, read ${new Date().toISOString()}`);
  console.log(`  accounts set up to hold it   ${String(h.listed)}`);
  console.log(`  accounts that hold some      ${String(h.holding)}`);
  console.log(
    `  with one bond or more        ${String(h.oneOrMore)}, median ${show(h.median)} bonds`,
  );
  console.log(`Purchases in the pool since ${trades[0]?.at ?? "(none)"}`);
  console.log(`  purchases                    ${String(p.count)}, median ${show(p.median)} USDC`);
  if (p.top) console.log(`  the most by one buyer        ${String(p.top[1])}, ${p.top[0]}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
