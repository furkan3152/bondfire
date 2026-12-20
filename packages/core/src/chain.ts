/**
 * Network settings and the transaction pipeline shared by the scripts, the
 * keeper and the web app (SPEC 3.5): build, simulate in enforce mode,
 * assemble, sign the envelope, submit to RPC and wait for the result.
 */
import {
  Address,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";

import { TransactionFailedError } from "./entry/failure.ts";
import { fromHex, toHex } from "./hex.ts";

import type { Network } from "./keys.ts";

export interface NetworkSettings {
  name: Network;
  passphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  friendbotUrl: string | null;
}

export const NETWORKS: Record<Network, NetworkSettings> = {
  testnet: {
    name: "testnet",
    passphrase: Networks.TESTNET,
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    friendbotUrl: "https://friendbot.stellar.org",
  },
  mainnet: {
    name: "mainnet",
    passphrase: Networks.PUBLIC,
    rpcUrl: "https://mainnet.sorobanrpc.com",
    horizonUrl: "https://horizon.stellar.org",
    friendbotUrl: null,
  },
};

export interface ChainOptions {
  /**
   * Allow plain-HTTP RPC and Horizon URLs. Only for a local network (the
   * Quickstart container on localhost); never set it for testnet or mainnet.
   */
  allowHttp?: boolean;
}

/**
 * Extra CPU instructions declared over the simulated count: a share of the
 * count plus a fixed amount. The testnet RPC can return a simulation about
 * 1.2 million instructions short of what the transaction uses when it is
 * applied. It was observed to be the common case, not a rare one, when
 * the transaction touches a contract that another transaction changed a
 * few seconds earlier, for example a pool swap right after another swap on
 * the same pool, which is how the service's keeper loop sends them
 * (rebalance, buy, rebalance, buy).
 * Measured on testnet in December 2026 (docs/DESIGN.md, "Instruction
 * margin"): the rebalancer's swap uses 4,345,435 instructions and was
 * simulated at either 4,700,066 or 3,542,039; keeper buys use about 11.7
 * million and were sometimes simulated at about 11.39 million. A
 * transaction that runs out of declared instructions ends FAILED, spends
 * its fee and changes nothing else. The margin leaves about 0.87 million
 * instructions of headroom on a short-simulated rebalance swap; a gap twice
 * as large would still fail it.
 */
export const INSTRUCTION_MARGIN = { percent: 5, fixed: 1_500_000 } as const;

/**
 * Fee, in stroops per 10,000 instructions, added to the resource fee for
 * the margin. The network's `fee_rate_per_instructions_increment` read on
 * testnet and mainnet on 20 Dec 2026 was 3; this allows for a raise to 25.
 * The margin's 1.5 to 2.3 million instructions so add about 4,000 to 6,000
 * stroops (well under 0.001 XLM) to the maximum fee a call can be charged.
 */
export const MARGIN_FEE_PER_10K_INSTRUCTIONS = 25n;

/**
 * `rpc.assembleTransaction` with {@link INSTRUCTION_MARGIN} more
 * instructions than the simulation reported, and the resource fee raised by
 * the instruction fee of the margin ({@link MARGIN_FEE_PER_10K_INSTRUCTIONS}).
 * The instruction fee is the only part of the resource fee that depends on
 * the declared instructions. Footprint, read and write bytes and auth are
 * the simulation's, unchanged.
 */
export function assembleWithMargin(
  tx: Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
): Transaction {
  const data = sim.transactionData.build();
  const { instructions, diskReadBytes, writeBytes } = data.resources;
  const extra =
    Math.ceil((instructions * INSTRUCTION_MARGIN.percent) / 100) + INSTRUCTION_MARGIN.fixed;
  const raised =
    BigInt(sim.minResourceFee) +
    (BigInt(extra) * MARGIN_FEE_PER_10K_INSTRUCTIONS + 9_999n) / 10_000n;
  const transactionData = new SorobanDataBuilder(data)
    .setResources(instructions + extra, diskReadBytes, writeBytes)
    .setResourceFee(raised);
  return rpc
    .assembleTransaction(tx, { ...sim, transactionData, minResourceFee: raised.toString() })
    .build();
}

export class Chain {
  readonly rpc: rpc.Server;
  readonly horizon: Horizon.Server;

  constructor(
    readonly network: NetworkSettings,
    options: ChainOptions = {},
  ) {
    const allowHttp = options.allowHttp === true;
    this.rpc = new rpc.Server(network.rpcUrl, { allowHttp });
    this.horizon = new Horizon.Server(network.horizonUrl, { allowHttp });
  }

  /** Simulates `tx` and assembles it with the instruction margin; throws on a simulation error. */
  async prepare(tx: Transaction): Promise<Transaction> {
    const sim = await this.rpc.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
    if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation returned no result");
    return assembleWithMargin(tx, sim);
  }

  /**
   * Funds a new testnet account through friendbot, with retries, and
   * returns once the RPC server sees the account. Friendbot answers when
   * Horizon has the account; the RPC server can lag a ledger or more behind,
   * and a transaction built right away then fails with "Account not found".
   */
  async friendbot(account: string): Promise<void> {
    const url = this.network.friendbotUrl;
    if (url === null) throw new Error(`no friendbot on ${this.network.name}`);
    let last = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(`${url}?addr=${encodeURIComponent(account)}`);
      if (res.ok) return this.waitForAccount(account);
      last = `${res.status} ${await res.text()}`;
      if (last.includes("createAccountAlreadyExist")) return this.waitForAccount(account);
      await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
    }
    throw new Error(`friendbot failed for ${account}: ${last}`);
  }

  /** Waits until the RPC server sees `account` (about 30 s at most). */
  async waitForAccount(account: string, attempts = 30, delayMs = 1_000): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await this.accountExists(account)) return;
      await new Promise((r) => setTimeout(r, delayMs));
    }
    throw new Error(`the RPC server does not see ${account} after friendbot funded it`);
  }

  async accountExists(account: string): Promise<boolean> {
    try {
      await this.rpc.getAccount(account);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Submits one Soroban operation signed by `source`: simulate, assemble,
   * sign, send, wait. Throws with the transaction hash if it does not succeed.
   */
  async submitSoroban(source: Keypair, operation: xdr.Operation): Promise<SorobanResult> {
    const account = await this.rpc.getAccount(source.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.network.passphrase,
    })
      .addOperation(operation)
      .setTimeout(120)
      .build();
    const prepared = await this.prepare(tx);
    prepared.sign(source);
    return this.send(prepared);
  }

  /** Like {@link submitSoroban}, with the envelope signed by `signer` (e.g. a key worker). */
  async submitSorobanWith(signer: TxSigner, operation: xdr.Operation): Promise<SorobanResult> {
    const account = await this.rpc.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.network.passphrase,
    })
      .addOperation(operation)
      .setTimeout(120)
      .build();
    const prepared = await this.prepare(tx);
    return this.send(await signer.signTransaction(prepared));
  }

  /** Invokes `method` on `contract`, the envelope signed by `signer`. */
  async invokeWith(
    signer: TxSigner,
    contract: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<SorobanResult> {
    return this.submitSorobanWith(
      signer,
      Operation.invokeContractFunction({ contract, function: method, args }),
    );
  }

  /** Sends a signed transaction and waits for its final status. */
  async send(tx: Transaction): Promise<SorobanResult> {
    const sent = await this.rpc.sendTransaction(tx);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      const detail = sent.errorResult
        ? ` ${JSON.stringify(sent.errorResult.toXdrObject(), (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}`
        : "";
      throw new Error(`send failed (${sent.status}) for ${sent.hash}${detail}`);
    }
    const final = await this.rpc.pollTransaction(sent.hash, { attempts: 60 });
    if (final.status === rpc.Api.GetTransactionStatus.FAILED) {
      // An RPC that omits the diagnostic events gives `footprintMiss: false`,
      // so such a failure is never retried.
      throw new TransactionFailedError(sent.hash, isFootprintMiss(final.diagnosticEventsXdr ?? []));
    }
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`transaction ${sent.hash} ended ${final.status}`);
    }
    return { hash: sent.hash, ledger: final.ledger, returnValue: final.returnValue ?? null };
  }

  /** Read-only call: simulates `method` on `contract` and decodes the result. */
  async read(
    contract: string,
    method: string,
    args: xdr.ScVal[] = [],
    source?: string,
  ): Promise<unknown> {
    const from = source ?? Keypair.random().publicKey();
    const account = await this.accountForSimulation(from);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.network.passphrase,
    })
      .addOperation(Operation.invokeContractFunction({ contract, function: method, args }))
      .setTimeout(30)
      .build();
    const sim = await this.rpc.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} on ${contract}: ${sim.error}`);
    const ret = sim.result?.retval;
    return ret === undefined ? undefined : scValToNative(ret);
  }

  private async accountForSimulation(address: string) {
    try {
      return await this.rpc.getAccount(address);
    } catch {
      const { Account } = await import("@stellar/stellar-sdk");
      return new Account(address, "0");
    }
  }

  /** Uploads wasm and returns its hash (hex). Uploading a known hash is a no-op. */
  async uploadWasm(source: Keypair, wasm: Uint8Array): Promise<string> {
    const result = await this.submitSoroban(source, Operation.uploadContractWasm({ wasm }));
    if (result.returnValue === null) throw new Error("upload returned no hash");
    return toHex(scValToNative(result.returnValue) as Uint8Array);
  }

  /** Deploys a contract from an uploaded wasm with constructor arguments. */
  async deploy(
    source: Keypair,
    wasmHash: string,
    constructorArgs: xdr.ScVal[],
    salt?: Uint8Array,
  ): Promise<string> {
    const result = await this.submitSoroban(
      source,
      Operation.createCustomContract({
        address: new Address(source.publicKey()),
        wasmHash: fromHex(wasmHash),
        constructorArgs,
        ...(salt === undefined ? {} : { salt }),
      }),
    );
    if (result.returnValue === null) throw new Error("deploy returned no address");
    return scValToNative(result.returnValue) as string;
  }

  /** Invokes `method` on `contract`, signed by `source`. */
  async invoke(
    source: Keypair,
    contract: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<SorobanResult> {
    return this.submitSoroban(
      source,
      Operation.invokeContractFunction({ contract, function: method, args }),
    );
  }
}

/** Signs transaction envelopes without exposing the key (a Keypair or a worker). */
export interface TxSigner {
  publicKey(): string;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export function keypairSigner(kp: Keypair): TxSigner {
  return {
    publicKey: () => kp.publicKey(),
    signTransaction: (tx) => {
      tx.sign(kp);
      return Promise.resolve(tx);
    },
  };
}

export interface SorobanResult {
  hash: string;
  ledger: number;
  returnValue: xdr.ScVal | null;
}

/** An `ScVal` as `toXdrObject` returns it; strings and symbols may be string-like objects. */
interface WireVal {
  type?: number;
  sym?: string | { toString(): string };
  str?: string | { toString(): string };
  vec?: WireVal[];
  error?: { type?: number; code?: number };
}

/** `ScVal` wire type numbers (Stellar XDR `SCValType`) and the error kind of a footprint miss. */
const SCV_ERROR = 2;
const SCV_STRING = 14;
const SCV_SYMBOL = 15;
const SCV_VEC = 16;
const SCE_STORAGE = 3;
const SCEC_EXCEEDED_LIMIT = 5;

function wireStrings(v: WireVal | undefined): string[] {
  if (v === undefined) return [];
  if (v.type === SCV_STRING && v.str !== undefined) return [v.str.toString()];
  if (v.type === SCV_VEC && Array.isArray(v.vec)) return v.vec.flatMap(wireStrings);
  return [];
}

/**
 * True when the host stopped the transaction because the contracts touched
 * a ledger entry that its footprint does not list: an `error` diagnostic
 * event with `Error(Storage, ExceededLimit)` whose message says the access
 * was outside the footprint. The footprint comes from the simulation, so
 * this happens when contract state changes between simulation and
 * submission and the call then reads other entries (testnet transaction
 * a78b1b67...febfb: the pool's `get_reserves`). The transaction's
 * operations did nothing; only its fee and sequence number were spent.
 */
export function isFootprintMiss(events: readonly xdr.DiagnosticEvent[]): boolean {
  return events.some((ev) => {
    const wire = ev.toXdrObject() as {
      event?: { body?: { v0?: { topics?: WireVal[]; data?: WireVal } } };
    };
    const body = wire.event?.body?.v0;
    const [kind, err] = body?.topics ?? [];
    return (
      kind?.type === SCV_SYMBOL &&
      kind.sym?.toString() === "error" &&
      err?.type === SCV_ERROR &&
      err.error?.type === SCE_STORAGE &&
      err.error.code === SCEC_EXCEEDED_LIMIT &&
      wireStrings(body?.data).some((m) => /outside of the (correct )?footprint/.test(m))
    );
  });
}
