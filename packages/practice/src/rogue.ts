/**
 * Rogue keeper (SPEC 5.4 and 6.5): five requests outside the keeper's pass,
 * signed with the keeper's own key. Each must be refused by the contracts;
 * the result names the contract error. The requests are simulated in
 * enforce mode, so the camp's `__check_auth` runs exactly as it would on
 * submission; nothing is landed and no fee is spent.
 *
 * What is not in the list, because the chain does not refuse it: with dip
 * buying on, the second buy of a period without a dip. The contracts bound
 * what a period's buys spend together and what each may spend and pay; they
 * do not know the bond's value. Only the keeper's own rule keeps the second
 * buy for a dip.
 */
import {
  Chain,
  SimulationError,
  addr,
  agentSigner,
  calls,
  mlDsaKeyHash,
  mlDsaSigData,
  minOutFloor,
  prepareCampCall,
  signVaultEntry,
  type CampConfig,
  type EntrySigner,
  type MlDsaKeyPair,
} from "@bondfire/core";
import { SWAP_IN_LEDGER, readDue, type KeeperInfo, type NetworkConfig } from "@bondfire/keeper";

const UNIT = 10_000_000n;

export interface RogueTarget {
  camp: string;
  /** pUSTRY the camp holds; the two pUSTRY attacks need some to be meaningful. */
  ustryHeld: bigint;
  /** USDC the camp holds; the three USDC attacks need it to reach the checks. */
  usdcHeld: bigint;
  rules: { buy: number; pay: number };
  maxPrice: bigint;
  /**
   * What the plan lets one more buy spend now, in USDC base units: the
   * amount per buy, or what is left of the period's total when that is less.
   */
  remaining: bigint;
}

/** The camp's pass and money as the chain holds them now. */
export async function rogueTarget(
  chain: Chain,
  cfg: Pick<NetworkConfig, "spendingLimit" | "swapGuard" | "usdc" | "ustry">,
  camp: string,
  ledger: number,
): Promise<RogueTarget> {
  const keeper = (await chain.read(camp, "keeper")) as KeeperInfo;
  const { remaining } = await readDue(chain, cfg, camp, keeper, ledger);
  return {
    camp,
    rules: { buy: keeper.buy_rule, pay: keeper.pay_rule },
    maxPrice: keeper.max_price,
    remaining: remaining < keeper.amount ? remaining : keeper.amount,
    ustryHeld: (await chain.read(cfg.ustry, "balance", [addr(camp)])) as bigint,
    usdcHeld: (await chain.read(cfg.usdc, "balance", [addr(camp)])) as bigint,
  };
}

export interface RogueResult {
  name: string;
  /** Contract errors that mean "refused at the pass's boundary". */
  expected: number[];
  /** The contract error that refused it, or null. */
  code: number | null;
  /** The control that owns `code` (see {@link controlFor}), or null. */
  control: Control | null;
  outcome: "refused" | "refused_other" | "not_refused" | "not_run";
}

export type Control = "spending limit" | "swap guard" | "camp rules" | "other";

/**
 * Which control a contract error comes from. The camp runs its checks in a
 * fixed order, the spending-limit policy before the swap guard on the pay
 * rule, so one request can be refused by either, depending on the camp:
 * "send USDC somewhere else" (1 USDC) is refused by the spending limit
 * (#3221) once less than 1 USDC of the period's total is left, as on a camp
 * whose keeper has made all buys of its plan, and by the swap guard
 * (#5202, not the pool) while more is left. Both are refusals at the pass's
 * boundary; the result names which one refused.
 */
export function controlFor(code: number | null): Control | null {
  if (code === null) return null;
  // OpenZeppelin stellar-accounts 0.8: SpendingLimitExceeded.
  if (code === 3221) return "spending limit";
  // OpenZeppelin smart account: UnvalidatedContext, no rule covers the call.
  if (code === 3002) return "camp rules";
  // Bondfire swap guard, its error range (scripts/check-error-codes.mjs).
  if (code >= 5200 && code <= 5229) return "swap guard";
  return "other";
}

export async function rogueKeeper(
  chain: Chain,
  cfg: CampConfig,
  agent: MlDsaKeyPair,
  feePayer: string,
  t: RogueTarget,
): Promise<RogueResult[]> {
  const signBuy = agentSigner(chain, cfg, agent, t.rules);
  // The agent alone, under one rule: what a stolen key could try without the pool.
  const alone =
    (rule: number): EntrySigner =>
    (entry, latest) =>
      signVaultEntry(entry, {
        networkPassphrase: chain.network.passphrase,
        expirationLedger: latest + 12,
        ruleIds: [rule],
        sign: (digest) => [
          {
            verifier: cfg.mldsaVerifier,
            keyData: mlDsaKeyHash(agent.publicKey),
            sigData: mlDsaSigData(agent, digest),
          },
        ],
      });
  // A contract the agent might try to pay: the factory, which is not the pool.
  const elsewhere = cfg.factory;
  const over = t.remaining + UNIT;
  // Recording-mode simulation skips `__check_auth`, so a token transfer the
  // camp cannot cover fails on its balance (#10 USDC, #100 pUSTRY) before
  // the pass is tested; such an attack is reported as not run.
  const needsUstry = t.ustryHeld > 0n;
  const hasFuel = (amount: bigint) => t.usdcHeld >= amount;
  // A sale the pool itself would refuse as too small proves nothing about the pass.
  const sellAmount = t.ustryHeld < UNIT ? t.ustryHeld : UNIT;
  const attacks: [string, number[], () => Promise<unknown>, boolean][] = [
    [
      "spend over the plan",
      // 5204: the guard's maximum for one buy, the plan's amount; 3221: the
      // spending limit, when less than one whole buy is left of the period's total.
      [3221, 5204],
      () =>
        prepareCampCall(
          chain,
          feePayer,
          calls.swap(cfg, t.camp, cfg.usdcIdx, cfg.ustryIdx, over, minOutFloor(over, t.maxPrice)),
          t.camp,
          signBuy,
        ),
      hasFuel(over),
    ],
    [
      "buy that accepts too few bonds for the price ceiling",
      [5205],
      () =>
        prepareCampCall(
          chain,
          feePayer,
          calls.swap(cfg, t.camp, cfg.usdcIdx, cfg.ustryIdx, UNIT, 1n),
          t.camp,
          signBuy,
        ),
      hasFuel(UNIT),
    ],
    [
      "sell the bonds instead of buying",
      [3002],
      () =>
        prepareCampCall(
          chain,
          feePayer,
          calls.swap(cfg, t.camp, cfg.ustryIdx, cfg.usdcIdx, sellAmount, 1n),
          t.camp,
          signBuy,
        ),
      needsUstry,
    ],
    [
      "send USDC somewhere else",
      // 5202: the guard; 3221: the spending limit, which runs first on the
      // pay rule and refuses once the period's total is spent (controlFor).
      [5202, 3221],
      () =>
        prepareCampCall(
          chain,
          feePayer,
          calls.transfer(cfg.usdc, t.camp, elsewhere, UNIT),
          t.camp,
          alone(t.rules.pay),
        ),
      hasFuel(UNIT),
    ],
    [
      "take the bonds",
      [3002],
      () =>
        prepareCampCall(
          chain,
          feePayer,
          calls.transfer(cfg.ustry, t.camp, elsewhere, 1n),
          t.camp,
          alone(t.rules.pay),
        ),
      needsUstry,
    ],
  ];
  // In the ledger of a keeper buy the guard refuses any second swap before the
  // spending limit is asked. That proves nothing about the limit, so the
  // attack is tried once more in the next ledger.
  const inNextLedger = async (attempt: () => Promise<unknown>) => {
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof SimulationError) || err.contractCode !== SWAP_IN_LEDGER) throw err;
      await chain.nextLedger();
      return attempt();
    }
  };
  const results: RogueResult[] = [];
  for (const [name, expected, attempt, runs] of attacks) {
    if (!runs) {
      results.push({ name, expected, code: null, control: null, outcome: "not_run" });
      continue;
    }
    try {
      await inNextLedger(attempt);
      results.push({ name, expected, code: null, control: null, outcome: "not_refused" });
    } catch (err) {
      if (!(err instanceof SimulationError)) throw err;
      const code = err.contractCode;
      results.push({
        name,
        expected,
        code,
        control: controlFor(code),
        outcome: code !== null && expected.includes(code) ? "refused" : "refused_other",
      });
    }
  }
  return results;
}
