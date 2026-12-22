/**
 * What `scripts/proof.ts` reads, decoded and compared without a network:
 * contract values as plain data, recorded transactions from Horizon, and the
 * claims about a camp's owner rule and the mainnet transactions on record.
 */
import { scValToNative, xdr } from "@stellar/stellar-sdk";

import { toUnits } from "../packages/core/src/entry/units.ts";
import { toHex } from "../packages/core/src/hex.ts";
import { isTransportError } from "./cli.ts";
import type { MAINNET_RECORDED } from "./recorded.ts";

// ---------- decoding helpers (contract values come back as plain data) ----------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function field(v: unknown, ...path: (string | number)[]): unknown {
  let cur = v;
  for (const key of path) {
    if (typeof key === "number") cur = Array.isArray(cur) ? (cur[key] as unknown) : undefined;
    else cur = isRecord(cur) ? cur[key] : undefined;
  }
  return cur;
}
export function list(v: unknown): unknown[] {
  return Array.isArray(v) ? (v as unknown[]) : [];
}
export function hex(v: unknown): string {
  return v instanceof Uint8Array ? toHex(v) : "";
}
export function text(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" || typeof v === "bigint" ? `${v}` : "";
}
/** `["External", verifier, key bytes]` -> `{ verifier, key }`. */
export function external(signer: unknown): { verifier: string; key: string } | null {
  if (field(signer, 0) !== "External") return null;
  return { verifier: text(field(signer, 1)), key: hex(field(signer, 2)) };
}
/** JSON form of an XDR value (snake_case keys, bigints as strings). */
function plain(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)),
  ) as unknown;
}

// ---------- endpoints that do not answer ----------

/** An endpoint that gave no usable answer: that says nothing about any claim. */
export class NoAnswerError extends Error {
  override readonly name = "NoAnswerError";
}

/**
 * True when `error` means the server was not reached, refused, or answered
 * with an HTTP error, as opposed to an answer that contradicts a claim.
 */
export function isNoAnswer(error: unknown): boolean {
  if (isTransportError(error)) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "NoAnswerError" || error.name === "RpcRefusedError") return true;
  if (error.name === "TimeoutError") return true;
  return typeof (error as { response?: { status?: unknown } }).response?.status === "number";
}

// ---------- recorded transactions ----------

export interface HorizonTx {
  successful: boolean;
  ledger: number;
  created_at: string;
  source_account: string;
  fee_charged: string;
  envelope_xdr: string;
}
export interface HorizonOp {
  function: string;
  parameters: { value: string; type: string }[];
  asset_balance_changes?:
    | { asset_code?: string; asset_issuer?: string; from: string; to: string; amount: string }[]
    | null;
}

/** The call, its arguments and the camp signature of a recorded transaction. */
export interface Recorded {
  tx: HorizonTx;
  /** The calls the camp signed, in pre-order; only the first is sure to have run. */
  signed: string[];
  contract: string;
  method: string;
  args: unknown[];
  /** The camp whose signature the transaction carries. */
  account: string;
  ruleIds: number[];
  signers: { verifier: string; key: string }[];
  balances: NonNullable<HorizonOp["asset_balance_changes"]>;
}

export function decodeRecorded(tx: HorizonTx, op: HorizonOp | undefined): Recorded {
  const args = (op?.parameters ?? []).map(
    (p): unknown => scValToNative(xdr.ScVal.fromXdr(p.value, "base64")) as unknown,
  );
  const envelope = plain(xdr.TransactionEnvelope.fromXdr(tx.envelope_xdr, "base64"));
  const inner = field(envelope, "tx", "tx") ?? field(envelope, "tx_fee_bump", "tx");
  const auth = list(field(inner, "operations", 0, "body", "invoke_host_function", "auth"));
  const sig = field(auth[0], "credentials", "address_v2");
  const signature = list(field(sig, "signature", "map"));
  const ruleIds = list(field(signature[0], "val", "vec")).map((v) => Number(field(v, "u32")));
  const signers = list(field(signature[1], "val", "map")).map((s) => ({
    verifier: text(field(s, "key", "vec", 1, "address")),
    key: text(field(s, "key", "vec", 2, "bytes")),
  }));
  const tree = (node: unknown): string[] => [
    text(field(node, "function", "contract_fn", "function_name")),
    ...list(field(node, "sub_invocations")).flatMap(tree),
  ];
  return {
    tx,
    signed: tree(field(auth[0], "root_invocation")),
    contract: text(args[0]),
    method: text(args[1]),
    args: args.slice(2),
    account: text(field(sig, "address")),
    ruleIds,
    signers,
    balances: op?.asset_balance_changes ?? [],
  };
}

// ---------- claims ----------

export interface Verifiers {
  mldsaVerifier: string;
  lmsVerifier: string;
}

/** The two owner signatures: one checked by each verifier, and nothing else. */
export function bothOwners(signers: readonly { verifier: string }[], v: Verifiers): boolean {
  return (
    signers.length === 2 &&
    [v.mldsaVerifier, v.lmsVerifier].every((id) => signers.some((s) => s.verifier === id))
  );
}

/**
 * True when `rule` (rule 0) covers every call, never expires and has exactly
 * the two owner signers and no policy: OpenZeppelin stellar-accounts then
 * requires both signatures.
 */
export function ownerRuleNeedsBoth(rule: unknown, v: Verifiers): boolean {
  return (
    field(rule, "context_type", 0) === "Default" &&
    Array.isArray(field(rule, "policies")) &&
    list(field(rule, "policies")).length === 0 &&
    field(rule, "valid_until") === null &&
    bothOwners(
      list(field(rule, "signers")).map((s) => external(s) ?? { verifier: "" }),
      v,
    )
  );
}

/** The mainnet deployment as the recorded transactions must name it. */
export interface MainnetNames {
  contracts: Verifiers;
  assets: { usdc: string; usdcIssuer: string; ustry: string; ustryIssuer: string };
  pool: { address: string };
  agent: { keyHash: string };
}
type Facts = Pick<typeof MAINNET_RECORDED, "camp" | "usdc" | "ustry">;

/** Signed by the camp under rule 0 with both owner keys. */
function byOwner(r: Recorded, names: MainnetNames, camp: string): boolean {
  return (
    r.account === camp &&
    r.ruleIds.length > 0 &&
    r.ruleIds.every((id) => id === 0) &&
    bothOwners(r.signers, names.contracts)
  );
}

/** True when Horizon reports exactly this movement of an asset in `r`. */
function moved(
  r: Recorded,
  want: { code: string; issuer: string; from: string; to: string; amount: bigint },
): boolean {
  const same = r.balances.filter(
    (b) => b.asset_code === want.code && b.asset_issuer === want.issuer,
  );
  const [only] = same;
  return (
    only !== undefined &&
    same.length === 1 &&
    only.from === want.from &&
    only.to === want.to &&
    toUnits(only.amount) === want.amount
  );
}

/** The owner gave the hosted keeper's key a pass for the camp, with both owner keys. */
export function isMainnetPass(r: Recorded, names: MainnetNames, facts: Facts): boolean {
  return (
    r.tx.successful &&
    r.contract === facts.camp &&
    r.method === "grant_keeper" &&
    byOwner(r, names, facts.camp) &&
    hex(r.args[0]) === names.agent.keyHash
  );
}

/** The keeper's key alone bought the recorded USTRY for the recorded USDC, into the camp. */
export function isMainnetBuy(r: Recorded, names: MainnetNames, facts: Facts): boolean {
  const pool = names.pool.address;
  const [signer] = r.signers;
  return (
    r.tx.successful &&
    r.contract === pool &&
    r.method === "swap" &&
    r.account === facts.camp &&
    text(r.args[0]) === facts.camp &&
    r.args[3] === facts.usdc &&
    r.ruleIds.length > 0 &&
    r.ruleIds.every((id) => id !== 0) &&
    r.signers.length === 1 &&
    signer?.verifier === names.contracts.mldsaVerifier &&
    signer.key === names.agent.keyHash &&
    moved(r, {
      code: "USDC",
      issuer: names.assets.usdcIssuer,
      from: facts.camp,
      to: pool,
      amount: facts.usdc,
    }) &&
    moved(r, {
      code: "USTRY",
      issuer: names.assets.ustryIssuer,
      from: pool,
      to: facts.camp,
      amount: facts.ustry,
    })
  );
}

/** The owner moved all the bought USTRY out of the camp, with both owner keys. */
export function isMainnetTakeOut(r: Recorded, names: MainnetNames, facts: Facts): boolean {
  return (
    r.tx.successful &&
    r.contract === names.assets.ustry &&
    r.method === "transfer" &&
    byOwner(r, names, facts.camp) &&
    text(r.args[0]) === facts.camp &&
    r.args[2] === facts.ustry &&
    moved(r, {
      code: "USTRY",
      issuer: names.assets.ustryIssuer,
      from: facts.camp,
      to: text(r.args[1]),
      amount: facts.ustry,
    })
  );
}
