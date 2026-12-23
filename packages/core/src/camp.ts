/**
 * Camp operations shared by the web app, the scripts and the keeper:
 * deploying a camp, owner actions under rule 0 (ML-DSA-65 + LMS) and keeper
 * buys under the agent rules.
 *
 * Every Soroban call follows the same steps: simulate in recording mode, compare
 * the camp's recorded authorization with the call and sign an entry built
 * here ({@link campAuthEntry}), simulate again in enforce mode with the
 * signed entry (so `__check_auth` is metered), assemble, sign the envelope
 * with the fee payer and submit.
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  Operation,
  hash,
  StrKey,
  inspectAuthEntry,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

import { countInvocations, signVaultEntry, type ExternalSignature } from "./auth.ts";
import {
  assembleWithMargin,
  diagnosticCodes,
  type Chain,
  type SorobanResult,
  type TxSigner,
} from "./chain.ts";

export { diagnosticCodes };
import { CampAddressError, TransactionFailedError } from "./entry/failure.ts";
import { OwnerAuthError } from "./entry/owner-flow.ts";
import {
  decodeKeeperInfo,
  decodeLastPlan,
  type BuyHistory,
  type LastPlan,
  type Plan,
} from "./entry/plan.ts";
import { passState, type PassState } from "./entry/time.ts";
import { mlDsaKeyHash, mlDsaSigData, type MlDsaKeyPair } from "./keys.ts";
import { signatureLeaf, type LmsKey } from "./lms.ts";
import { addr, bytes, i128, u128, u32, vec } from "./scval.ts";

/** Ledgers an owner's signed entry stays valid. */
export const OWNER_AUTH_LEDGERS = 36;
/** Domain of the proof-of-possession message (vault `POP_DOMAIN`). */
const POP_DOMAIN = new TextEncoder().encode("bondfire/v1/pop");
/** Ledgers a keeper's signed entry stays valid. */
export const AGENT_AUTH_LEDGERS = 12;

export interface ContractCall {
  contract: string;
  method: string;
  args: xdr.ScVal[];
  /**
   * The calls this one makes in the camp's name, which its authorization
   * must carry, exactly: a pool swap's transfer of what it sells. None when
   * absent.
   */
  carries?: ContractCall[];
}

export interface CampConfig {
  factory: string;
  mldsaVerifier: string;
  lmsVerifier: string;
  pool: string;
  usdc: string;
  ustry: string;
  usdcIdx: number;
  ustryIdx: number;
}

/** Signs the camp's entry; gets the entry and the latest ledger. */
export type EntrySigner = (
  entry: xdr.SorobanAuthorizationEntry,
  latestLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

/**
 * Builds, authorizes and submits `call` with `feePayer` as the transaction
 * source. Entries for `camp` are signed by `signCamp`; any other address
 * entry fails the call (the camp's actions need no other signer). A
 * footprint miss is retried once with the same signed entries
 * ({@link sendCampCall}).
 */
export async function submitCampCall(
  chain: Chain,
  feePayer: Keypair,
  call: ContractCall,
  camp: string,
  signCamp: EntrySigner,
): Promise<SorobanResult> {
  const entries = await authorizeCampCall(chain, feePayer.publicKey(), call, camp, signCamp);
  return sendCampCall(chain, async () => {
    const prepared = await assembleCampCall(chain, feePayer.publicKey(), call, entries);
    prepared.sign(feePayer);
    return prepared;
  });
}

/** {@link submitCampCall} with the envelope signed by a {@link TxSigner}. */
export async function submitCampCallWith(
  chain: Chain,
  feePayer: TxSigner,
  call: ContractCall,
  camp: string,
  signCamp: EntrySigner,
): Promise<SorobanResult> {
  const entries = await authorizeCampCall(chain, feePayer.publicKey(), call, camp, signCamp);
  return sendCampCall(chain, async () =>
    feePayer.signTransaction(await assembleCampCall(chain, feePayer.publicKey(), call, entries)),
  );
}

/**
 * Sends the envelope `envelope()` builds; builds and sends it once more when
 * the first transaction failed with a footprint miss
 * ({@link TransactionFailedError} with `footprintMiss`), and after no other
 * failure.
 *
 * `envelope` must reuse entries that are already signed and must not call
 * the entry signer again. For an owner signer this is what keeps one LMS
 * leaf from signing two messages: the failed transaction rolled back
 * `lms_next_leaf`, so a fresh signature would use the same leaf (`nextLeaf`
 * returns it again), and a fresh recording simulation would give a new
 * nonce, so a new digest. Reusing the signed entries signs nothing: the
 * signature covers the entry's nonce, expiration and invocation, not the
 * footprint, and the failed transaction rolled back the nonce too. The
 * retry spends a second fee; an RPC that returns no diagnostic events gives
 * no retry.
 */
export async function sendCampCall(
  chain: Pick<Chain, "send"> & Partial<Pick<Chain, "nextLedger">>,
  envelope: () => Promise<Transaction>,
): Promise<SorobanResult> {
  return againOnFootprintMiss(
    FOOTPRINT_TRIES,
    async () => chain.send(await envelope()),
    () => undefined,
    () => chain.nextLedger?.() ?? Promise.resolve(),
  );
}

/**
 * Sends of one signed call while each fails with a footprint miss. Two
 * misses in a row were seen on testnet when the pool changed in two
 * consecutive ledgers, so one retry was not enough.
 */
export const FOOTPRINT_TRIES = 3;

/**
 * Runs `submit` up to `tries` times while it fails with a footprint miss
 * ({@link TransactionFailedError} with `footprintMiss`): the transaction
 * reached the ledger and did nothing but spend its fee. Any other failure is
 * thrown at once, and so is the last miss. `onMiss` hears each miss that is
 * tried again; `pause` runs before each retry (the next ledger, so the new
 * simulation does not read the ledger that just changed the pool).
 */
export async function againOnFootprintMiss(
  tries: number,
  submit: () => Promise<SorobanResult>,
  onMiss: (miss: TransactionFailedError) => void = () => undefined,
  pause: () => Promise<void> = () => Promise.resolve(),
): Promise<SorobanResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await submit();
    } catch (error) {
      if (!(error instanceof TransactionFailedError && error.footprintMiss)) throw error;
      if (attempt >= tries) throw error;
      onMiss(error);
      await pause();
    }
  }
}

/** Everything of {@link submitCampCall} except the envelope signature and the retry. */
export async function prepareCampCall(
  chain: Chain,
  feePayer: string,
  call: ContractCall,
  camp: string,
  signCamp: EntrySigner,
): Promise<Transaction> {
  const entries = await authorizeCampCall(chain, feePayer, call, camp, signCamp);
  return assembleCampCall(chain, feePayer, call, entries);
}

/** One unsigned transaction invoking `call` from `feePayer` at `sequence`. */
async function buildCall(
  chain: Chain,
  feePayer: string,
  sequence: string,
  call: ContractCall,
  auth?: xdr.SorobanAuthorizationEntry[],
): Promise<Transaction> {
  return (await chain.builder(new Account(feePayer, sequence)))
    .addOperation(
      Operation.invokeContractFunction({
        contract: call.contract,
        function: call.method,
        args: call.args,
        ...(auth === undefined ? {} : { auth }),
      }),
    )
    .build();
}

/** The authorized invocation of `call`, with what it {@link ContractCall.carries}. */
function invocationOf(call: ContractCall): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(call.contract).toScAddress(),
        functionName: call.method,
        args: call.args,
      }),
    ),
    subInvocations: (call.carries ?? []).map(invocationOf),
  });
}

/**
 * The camp's authorization entry for `call`, to be signed. A signed entry
 * can be used by whoever holds it, so nothing the RPC server says is signed:
 * the entry is built here from the call, with a random nonce, and `recorded`
 * (the recording simulation's entries) must be one entry of the camp that
 * authorizes exactly this call: same contract, function and argument XDR,
 * and no calls under it but those the call {@link ContractCall.carries}.
 * Anything else throws {@link OwnerAuthError} before a leaf is reserved. The
 * expiration ledger is set when the entry is signed.
 */
export function campAuthEntry(
  recorded: readonly xdr.SorobanAuthorizationEntry[],
  call: ContractCall,
  camp: string,
): xdr.SorobanAuthorizationEntry {
  const [entry, ...more] = recorded;
  if (entry === undefined) throw new OwnerAuthError("none");
  // One LMS leaf never signs two digests (a one-time key reused).
  if (more.length > 0) throw new OwnerAuthError("several");
  const { address } = inspectAuthEntry(entry);
  if (address !== camp) throw new OwnerAuthError("foreign", address ?? "the fee payer");
  const rootInvocation = invocationOf(call);
  if (entry.rootInvocation.toXdr("base64") !== rootInvocation.toXdr("base64")) {
    throw new OwnerAuthError("otherCall");
  }
  const credentials = new xdr.SorobanAddressCredentials({
    address: new Address(camp).toScAddress(),
    nonce: new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigInt64(0),
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    // The address-bound form (CAP-71) where the network records it.
    credentials:
      entry.credentials.type === "sorobanCredentialsAddressV2"
        ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
    rootInvocation,
  });
}

/**
 * Recording simulation of `call`, then the camp's entry for it
 * ({@link campAuthEntry}) signed by `signCamp`. Any other entry fails the
 * call before anything is signed.
 */
export async function authorizeCampCall(
  chain: Chain,
  feePayer: string,
  call: ContractCall,
  camp: string,
  signCamp: EntrySigner,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  const account = await chain.rpc.getAccount(feePayer);
  const recording = await chain.rpc.simulateTransaction(
    await buildCall(chain, feePayer, account.sequenceNumber(), call),
  );
  if (rpc.Api.isSimulationError(recording)) throw new SimulationError(recording.error);
  const entry = campAuthEntry(recording.result?.auth ?? [], call, camp);
  return [await signCamp(entry, await chain.signingLedger())];
}

/**
 * Enforce-mode simulation of `call` with the signed `entries` (the camp's
 * `__check_auth` runs and is metered) on the fee payer's current sequence
 * number, then the assembled, unsigned transaction. Signs nothing. The
 * simulation waits out a contract change in its own ledger
 * ({@link Chain.simulateSettled}).
 */
export async function assembleCampCall(
  chain: Chain,
  feePayer: string,
  call: ContractCall,
  entries: xdr.SorobanAuthorizationEntry[],
): Promise<Transaction> {
  const account = await chain.rpc.getAccount(feePayer);
  const tx = await buildCall(chain, feePayer, account.sequenceNumber(), call, entries);
  const enforced = await chain.simulateSettled(tx);
  if (rpc.Api.isSimulationError(enforced)) {
    throw new SimulationError(enforced.error, diagnosticCodes(enforced.events));
  }
  return assembleWithMargin(tx, enforced);
}

/** A simulation that the contracts rejected, with the host's reason. */
export class SimulationError extends Error {
  constructor(
    readonly detail: string,
    readonly eventCodes: number[] = [],
  ) {
    super(`rejected in simulation: ${detail.split("\n")[0] ?? detail}`);
  }

  /** The contract error that caused the rejection, e.g. 5303, if any. */
  get contractCode(): number | null {
    const fromEvents = this.eventCodes[0];
    if (fromEvents !== undefined) return fromEvents;
    const m = /Error\(Contract, #(\d+)\)/.exec(this.detail);
    return m?.[1] === undefined ? null : Number(m[1]);
  }
}

/** The owner's two keys and the camp they control. */
export interface OwnerKeys {
  mldsa: MlDsaKeyPair;
  lms: LmsKey;
}

/**
 * An entry signer for rule 0 with LMS leaf `leaf`: every invocation of the
 * tree uses rule 0, and both owner keys sign the digest.
 */
export function ownerSigner(
  chain: Chain,
  config: CampConfig,
  keys: OwnerKeys,
  leaf: number,
): EntrySigner {
  return (entry, latest) =>
    signVaultEntry(entry, {
      networkPassphrase: chain.network.passphrase,
      expirationLedger: latest + OWNER_AUTH_LEDGERS,
      ruleIds: new Array<number>(countInvocations(entry.rootInvocation)).fill(0),
      sign: (digest): ExternalSignature[] => [
        {
          verifier: config.mldsaVerifier,
          keyData: mlDsaKeyHash(keys.mldsa.publicKey),
          sigData: mlDsaSigData(keys.mldsa, digest),
        },
        {
          verifier: config.lmsVerifier,
          keyData: keys.lms.publicKey(),
          sigData: keys.lms.sign(leaf, digest),
        },
      ],
    });
}

/** An entry signer for a keeper buy: rules `[buy, pay]` and the agent key. */
export function agentSigner(
  chain: Chain,
  config: CampConfig,
  agent: MlDsaKeyPair,
  rules: { buy: number; pay: number },
): EntrySigner {
  return (entry, latest) =>
    signVaultEntry(entry, {
      networkPassphrase: chain.network.passphrase,
      expirationLedger: latest + AGENT_AUTH_LEDGERS,
      ruleIds: [rules.buy, rules.pay],
      sign: (digest): ExternalSignature[] => [
        {
          verifier: config.mldsaVerifier,
          keyData: mlDsaKeyHash(agent.publicKey),
          sigData: mlDsaSigData(agent, digest),
        },
      ],
    });
}

/** The leaf the next owner signature must use, read from the chain. */
export async function nextLeaf(chain: Pick<Chain, "read">, camp: string): Promise<number> {
  return Number(await chain.read(camp, "lms_next_leaf"));
}

/**
 * The proof-of-possession message for a camp address: the vault's
 * `pop_message`, `sha256(domain || network id || XDR(camp) || key hash || LMS key)`.
 */
export function popMessage(
  networkPassphrase: string,
  camp: string,
  mldsaKeyHashBytes: Uint8Array,
  lmsPublicKey: Uint8Array,
): Uint8Array {
  const parts = [
    POP_DOMAIN,
    hash(new TextEncoder().encode(networkPassphrase)),
    new Address(camp).toScVal().toXdr(),
    mldsaKeyHashBytes,
    lmsPublicKey,
  ];
  const input = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    input.set(p, o);
    o += p.length;
  }
  return hash(input);
}

/** The public values a camp's address commits to. */
export interface CampOwner {
  mldsaKeyHash: Uint8Array;
  lmsPublicKey: Uint8Array;
  salt: Uint8Array;
}

/**
 * The address the factory gives a camp of these keys, computed here: the
 * contract ID of a deploy by `factory` with the salt
 * `sha256(XDR((key hash, LMS key, salt)))` (`chain_salt` in the factory).
 */
export function campAddress(passphrase: string, factory: string, owner: CampOwner): string {
  const { mldsaKeyHash, lmsPublicKey, salt } = owner;
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(factory).toScAddress(),
          salt: hash(vec([mldsaKeyHash, lmsPublicKey, salt].map(bytes)).toXdr()),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

/**
 * {@link campAddress}, compared with the factory's own `predict_address`: an
 * RPC server that names another address is wrong or lying, and
 * {@link CampAddressError} stops before anything is shown, funded or sent.
 */
export async function checkedCampAddress(
  chain: Pick<Chain, "read" | "network">,
  factory: string,
  owner: CampOwner,
): Promise<string> {
  const camp = campAddress(chain.network.passphrase, factory, owner);
  const args = [owner.mldsaKeyHash, owner.lmsPublicKey, owner.salt].map(bytes);
  if ((await chain.read(factory, "predict_address", args)) !== camp) throw new CampAddressError();
  return camp;
}

/** The camp address of these keys and salt ({@link checkedCampAddress}). */
export function predictCamp(
  chain: Pick<Chain, "read" | "network">,
  factory: string,
  keys: OwnerKeys,
  salt: Uint8Array,
): Promise<string> {
  return checkedCampAddress(chain, factory, {
    mldsaKeyHash: mlDsaKeyHash(keys.mldsa.publicKey),
    lmsPublicKey: keys.lms.publicKey(),
    salt,
  });
}

/**
 * Times a camp deploy is sent while it fails with a footprint miss. The
 * factory numbers its camps from one shared counter, so a deploy by anyone
 * else that lands between this deploy's simulation and its ledger moves the
 * entry it writes out of its footprint (testnet transaction 4fd961ca...dba7).
 * One deploy lands per number, so a crowd needs more tries than a pair.
 */
export const DEPLOY_TRIES = 8;

/**
 * The wait before a deploy is sent again: one to three ledgers, chosen at
 * random, so deploys that collided do not all come back in the same ledger.
 */
export async function spreadDeploys(
  chain: Partial<Pick<Chain, "nextLedger">>,
  random: () => number = Math.random,
): Promise<void> {
  const ledgers = 1 + Math.floor(random() * 3);
  for (let i = 0; i < ledgers; i++) await chain.nextLedger?.();
}

/**
 * Deploys the camp through the factory with both proofs of possession (LMS
 * leaf 0). `feePayer` is the owner's entry wallet.
 *
 * The proofs are signed once and sent by {@link sendDeploy}, which retries a
 * footprint miss with the same signature bytes.
 */
export async function deployCamp(
  chain: Pick<Chain, "read" | "invoke" | "network"> & Partial<Pick<Chain, "nextLedger">>,
  feePayer: Keypair,
  factory: string,
  keys: OwnerKeys,
  salt: Uint8Array,
  onMiss?: (miss: TransactionFailedError) => void,
): Promise<{ camp: string; result: SorobanResult }> {
  const camp = await predictCamp(chain, factory, keys, salt);
  const keyHash = mlDsaKeyHash(keys.mldsa.publicKey);
  const lmsPublicKey = keys.lms.publicKey();
  const message = popMessage(chain.network.passphrase, camp, keyHash, lmsPublicKey);
  const pop = { mldsa: mlDsaSigData(keys.mldsa, message), lms: keys.lms.sign(0, message) };
  const result = await sendDeploy(
    (args) => chain.invoke(feePayer, factory, "deploy", args),
    camp,
    { mldsaKeyHash: keyHash, lmsPublicKey, salt },
    pop,
    () => spreadDeploys(chain),
    onMiss,
  );
  return { camp, result };
}

/** The proofs of possession over a camp's {@link popMessage}: ML-DSA and LMS leaf 0. */
export interface DeployProofs {
  mldsa: Uint8Array;
  lms: Uint8Array;
}

/**
 * Sends the factory's `deploy` with proofs that are already signed, through
 * `submit` (which builds, simulates, signs and sends one transaction with
 * these arguments). A deploy that failed with a footprint miss is simulated
 * and sent again, up to {@link DEPLOY_TRIES} times, with the same signature
 * bytes, so LMS leaf 0 never signs twice. `pause` runs before each further
 * try ({@link spreadDeploys}) and `onMiss` hears each miss. Refuses proofs
 * whose LMS signature is not at leaf 0, and a camp at another address than
 * `camp`.
 */
export async function sendDeploy(
  submit: (args: xdr.ScVal[]) => Promise<SorobanResult>,
  camp: string,
  owner: CampOwner,
  pop: DeployProofs,
  pause: () => Promise<void>,
  onMiss?: (miss: TransactionFailedError) => void,
): Promise<SorobanResult> {
  if (signatureLeaf(pop.lms) !== 0) throw new Error("proof of possession must use leaf 0");
  const args = [
    bytes(owner.mldsaKeyHash),
    bytes(owner.lmsPublicKey),
    bytes(pop.mldsa),
    bytes(pop.lms),
    bytes(owner.salt),
  ];
  const result = await againOnFootprintMiss(DEPLOY_TRIES, () => submit(args), onMiss, pause);
  const deployed =
    result.returnValue === null ? null : (scValToNative(result.returnValue) as string);
  if (deployed !== camp)
    throw new Error(`factory deployed ${deployed ?? "nothing"}, expected ${camp}`);
  return result;
}

const planArgs = (plan: Plan): xdr.ScVal[] => [i128(plan.amount), u32(plan.buys), u32(plan.period)];

/** Calls of the owner and keeper flows. */
export const calls = {
  grantKeeper(
    camp: string,
    agentKeyHash: Uint8Array,
    plan: Plan,
    maxPrice: bigint,
    validUntil: number,
  ): ContractCall {
    return {
      contract: camp,
      method: "grant_keeper",
      args: [bytes(agentKeyHash), ...planArgs(plan), i128(maxPrice), u32(validUntil)],
    };
  },
  updateKeeper(camp: string, plan: Plan, maxPrice: bigint, validUntil: number): ContractCall {
    return {
      contract: camp,
      method: "update_keeper",
      args: [...planArgs(plan), i128(maxPrice), u32(validUntil)],
    };
  },
  revokeKeeper(camp: string): ContractCall {
    return { contract: camp, method: "revoke_keeper", args: [] };
  },
  transfer(token: string, from: string, to: string, amount: bigint): ContractCall {
    return { contract: token, method: "transfer", args: [addr(from), addr(to), i128(amount)] };
  },
  swap(
    config: CampConfig,
    user: string,
    inIdx: number,
    outIdx: number,
    inAmount: bigint,
    outMin: bigint,
  ): ContractCall {
    return {
      contract: config.pool,
      method: "swap",
      args: [addr(user), u32(inIdx), u32(outIdx), u128(inAmount), u128(outMin)],
      carries: [
        calls.transfer(
          inIdx === config.usdcIdx ? config.usdc : config.ustry,
          user,
          config.pool,
          inAmount,
        ),
      ],
    };
  },
};

/** The smallest `out_min` the swap guard accepts: `ceil(in * 1e7 / max_price)`. */
export function minOutFloor(inAmount: bigint, maxPrice: bigint): bigint {
  const scaled = inAmount * 10_000_000n;
  return (scaled + maxPrice - 1n) / maxPrice;
}

/** A camp's keeper's pass as the chain holds it, with its state at `ledger`. */
export interface PassView extends Plan {
  maxPrice: bigint;
  /** The vault refuses a keeper buy at or after this ledger. */
  validUntil: number;
  /** The swap guard refuses a keeper buy before this ledger; null when the guard has no rule. */
  notBefore: number | null;
  /** sha256 of the keeper's public key, hex. */
  agentKeyHash: string;
  buyRule: number;
  payRule: number;
  state: PassState;
}

/**
 * Reads a camp's pass: the vault's `keeper()` and the swap guard's rule for
 * its buy rule (`not_before`). Null when the camp has no keeper.
 */
export async function readPass(
  chain: Pick<Chain, "read">,
  camp: string,
  swapGuard: string,
  ledger: number,
): Promise<PassView | null> {
  const k = decodeKeeperInfo(await chain.read(camp, "keeper"));
  if (k === null) return null;
  const rule = (await chain.read(swapGuard, "rule", [addr(camp), u32(k.buyRule)])) as {
    not_before: number;
  } | null;
  const notBefore = rule ? rule.not_before : null;
  return {
    amount: k.amount,
    buys: k.buys,
    period: k.period,
    maxPrice: k.maxPrice,
    validUntil: k.validUntil,
    notBefore,
    agentKeyHash: [...k.agentKeyHash].map((b) => b.toString(16).padStart(2, "0")).join(""),
    buyRule: k.buyRule,
    payRule: k.payRule,
    state: passState({ validUntil: k.validUntil, notBefore }, ledger),
  };
}

/**
 * What decides when a new pass may first buy ({@link BuyHistory}): the swap
 * guard's statistics and the pass's `not_before`, and the vault's record of
 * its earlier plans, which no function returns and is read from the
 * contract's instance storage. Throws when any of it cannot be read.
 */
export async function readBuyHistory(
  chain: Pick<Chain, "read" | "rpc">,
  camp: string,
  swapGuard: string,
  pass: Pick<PassView, "period" | "notBefore"> | null,
): Promise<BuyHistory> {
  const stats = (await chain.read(swapGuard, "stats", [addr(camp)])) as {
    buys: number;
    last_buy_ledger: number;
  };
  const lastPlan = await readLastPlan(chain, camp);
  if (pass !== null && (pass.notBefore === null || lastPlan === null)) {
    throw new Error("the camp's pass cannot be read");
  }
  return {
    buys: stats.buys,
    lastBuyLedger: stats.last_buy_ledger,
    lastPlan,
    current:
      pass === null || pass.notBefore === null
        ? null
        : { period: pass.period, notBefore: pass.notBefore },
  };
}

/** The vault's `LastPlan` from its instance storage; null when it never installed a plan. */
async function readLastPlan(chain: Pick<Chain, "rpc">, camp: string): Promise<LastPlan | null> {
  const { entries } = await chain.rpc.getLedgerEntries(new Contract(camp).getFootprint());
  const data = entries[0]?.val;
  if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") {
    throw new Error("the camp cannot be read");
  }
  for (const { key, val } of data.contractData.val.instance.storage ?? []) {
    const name: unknown = scValToNative(key);
    if (Array.isArray(name) && name[0] === "LastPlan") return decodeLastPlan(scValToNative(val));
  }
  return null;
}
