/** How a rogue-keeper refusal is read and named (the requests themselves run in `npm run demo`). */
import type { Chain } from "@bondfire/core";
import { Account, Keypair, Networks, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { controlFor, rogueKeeper, rogueTarget } from "../src/rogue.ts";

const id = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));

/** The attack over the plan, with one refusal per simulation: `codes` in turn. */
async function overLimit(codes: number[]) {
  const left = [...codes];
  let ledgers = 0;
  const chain = {
    network: { passphrase: Networks.TESTNET },
    builder: (account: Account) =>
      Promise.resolve(
        new TransactionBuilder(account, {
          fee: "100",
          networkPassphrase: Networks.TESTNET,
        }).setTimeout(30),
      ),
    nextLedger: () => {
      ledgers++;
      return Promise.resolve();
    },
    rpc: {
      getAccount: (address: string) => Promise.resolve(new Account(address, "1")),
      // Later attacks of the list get 3002; only the first is looked at here.
      simulateTransaction: () =>
        Promise.resolve({ error: `HostError: Error(Contract, #${String(left.shift() ?? 3002)})` }),
    },
  } as unknown as Chain;
  const [first] = await rogueKeeper(
    chain,
    {
      factory: id(1),
      mldsaVerifier: id(2),
      lmsVerifier: id(3),
      pool: id(4),
      usdc: id(5),
      ustry: id(6),
      usdcIdx: 0,
      ustryIdx: 1,
    },
    // Every simulation is refused before the agent would sign.
    { publicKey: new Uint8Array(1952), secretKey: new Uint8Array(4032) },
    Keypair.random().publicKey(),
    {
      camp: id(7),
      ustryHeld: 0n,
      usdcHeld: 1_000_000_000n,
      rules: { buy: 1, pay: 2 },
      maxPrice: 12_000_000n,
      remaining: 100_000_000n,
    },
  );
  return { first, ledgers };
}

describe("the attack over the plan", () => {
  it("is tried again a ledger later when a buy in the same ledger hid the limit", async () => {
    const { first, ledgers } = await overLimit([5214, 3221]);
    expect(first).toMatchObject({ code: 3221, control: "spending limit", outcome: "refused" });
    expect(ledgers).toBe(1);
  });

  it("does not count one swap per ledger as proof of the limit", async () => {
    const { first } = await overLimit([5214, 5214]);
    expect(first).toMatchObject({ code: 5214, outcome: "refused_other" });
  });

  it("is tried once when the limit refuses it", async () => {
    const { first, ledgers } = await overLimit([3221]);
    expect(first).toMatchObject({ code: 3221, outcome: "refused" });
    expect(ledgers).toBe(0);
  });
});

describe("rogueTarget", () => {
  const LEDGER = 1_000_000;
  const cfg = { spendingLimit: id(8), swapGuard: id(9), usdc: id(5), ustry: id(6) };
  const target = (spent: bigint[]) => {
    const read = (contract: string, method: string) =>
      Promise.resolve(
        {
          keeper: {
            buy_rule: 3,
            pay_rule: 4,
            max_price: 12_000_000n,
            amount: 100_000_000n,
            buys: 2,
            period: 17_280,
          },
          get_spending_limit_data: {
            spending_limit: 200_000_000n,
            period_ledgers: 17_280,
            spending_history: spent.map((amount) => ({ amount, ledger_sequence: LEDGER - 9 })),
          },
          stats: { buys: spent.length, last_buy_ledger: LEDGER - 9 },
          balance: contract === cfg.usdc ? 500_000_000n : 7n,
        }[method],
      );
    return rogueTarget({ read } as unknown as Chain, cfg, id(7), LEDGER);
  };

  it("asks for more than one buy may spend, or than the period has left", async () => {
    expect(await target([])).toEqual({
      camp: id(7),
      rules: { buy: 3, pay: 4 },
      maxPrice: 12_000_000n,
      remaining: 100_000_000n,
      ustryHeld: 7n,
      usdcHeld: 500_000_000n,
    });
    // After the regular buy a second one still fits the plan: only more than that is refused.
    expect((await target([100_000_000n])).remaining).toBe(100_000_000n);
    expect((await target([100_000_000n, 60_000_001n])).remaining).toBe(39_999_999n);
    expect((await target([100_000_000n, 100_000_000n])).remaining).toBe(0n);
  });

  it("names the attack after the plan", async () => {
    expect((await overLimit([5204])).first).toMatchObject({
      name: "Spend more than your limit",
      control: "swap guard",
      outcome: "refused",
    });
  });
});

describe("controlFor", () => {
  it("names the spending limit, the swap guard and the camp's rules", () => {
    // "Send your dollars elsewhere": #3221 on a camp whose allowance is spent
    // (the live app after a full buy), #5202 while allowance remains (the demo).
    expect(controlFor(3221)).toBe("spending limit");
    expect(controlFor(5202)).toBe("swap guard");
    expect(controlFor(5204)).toBe("swap guard");
    expect(controlFor(5205)).toBe("swap guard");
    expect(controlFor(5214)).toBe("swap guard");
    expect(controlFor(3002)).toBe("camp rules");
    expect(controlFor(10)).toBe("other");
    expect(controlFor(null)).toBeNull();
  });
});
