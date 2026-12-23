/**
 * Network settings and the transaction pipeline shared by the scripts, the
 * keeper and the web app: build, simulate in enforce mode,
 * assemble, sign the envelope, submit to RPC and wait for the result.
 */
import {
  Account,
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

import { TransactionFailedError, TransactionTimeError } from "./entry/failure.ts";
import { CLASSIC_TX_FEE } from "./entry/reserve.ts";
import { LEDGER_SECONDS } from "./entry/time.ts";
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

/** Seconds a transaction stays valid after the network's current time. */
export const TX_VALID_SECONDS = 120;

/**
 * The inclusion fee (stroops) of every classic transaction: ten times the
 * protocol minimum of 100. Without surge pricing the network charges only
 * the minimum; under surge pricing this keeps a conversion or a send to an
 * exchange from being the first transaction left out of a full ledger.
 */
export const CLASSIC_FEE = Number(CLASSIC_TX_FEE);

/** Lowest and highest Soroban inclusion fee (stroops) offered; see {@link sorobanInclusionFee}. */
export const SOROBAN_INCLUSION_FEE = { min: 100, max: 10_000 } as const;

/**
 * The Soroban inclusion fee to offer: the 90th percentile of recent Soroban
 * inclusion fees (RPC `getFeeStats`), at least {@link SOROBAN_INCLUSION_FEE}
 * `min` and at most its `max` (0.001 XLM). Null or unreadable stats give the
 * minimum.
 */
export function sorobanInclusionFee(p90: string | null | undefined): number {
  const n = Number(p90);
  if (p90 === null || p90 === undefined || !Number.isFinite(n)) return SOROBAN_INCLUSION_FEE.min;
  return Math.min(Math.max(Math.ceil(n), SOROBAN_INCLUSION_FEE.min), SOROBAN_INCLUSION_FEE.max);
}

/** How long a network-time reading is reused before it is read again. */
const NETWORK_TIME_TTL_MS = 5 * 60 * 1000;

/**
 * How far a device clock ahead of the network time may extend a
 * transaction's upper time bound (seconds). The later of the two times is
 * used, so a network reading that is behind does not make a transaction
 * too late; this cap keeps a clock that is far ahead from making a
 * transaction valid, and polled, for hours.
 */
export const DEVICE_AHEAD_MAX_SECONDS = 600;

/** A device clock this far from the network time (ms) is named in a {@link TransactionTimeError}. */
const CLOCK_OFF_MS = 60 * 1000;
/** How long a fee-stats reading is reused. */
const FEE_STATS_TTL_MS = 60 * 1000;
/** Simulations of one call while a contract it reads changed in the simulated ledger. */
export const SETTLE_SIMULATIONS = 4;

/**
 * The contract instances in a simulation's footprint, read-only and
 * read-write.
 */
export function footprintInstances(data: SorobanDataBuilder): xdr.LedgerKey[] {
  return [...data.getReadOnly(), ...data.getReadWrite()].filter(
    (k) => k.type === "contractData" && k.contractData.key.type === "scvLedgerKeyContractInstance",
  );
}

/** Tries of one RPC read before its refusal, or its connection failure, is thrown. */
const RPC_ATTEMPTS = 4;
/** Wait before the second try; it doubles before each later one (1 s, 2 s, 4 s). */
const RPC_FIRST_DELAY_MS = 1_000;

/** An RPC request the server refused, with its answer in words. */
export class RpcRefusedError extends Error {
  override readonly name = "RpcRefusedError";

  constructor(
    readonly method: string,
    readonly answer: unknown,
  ) {
    super(`the Stellar RPC server refused ${method}: ${describeRefusal(answer)}`);
  }
}

function describeRefusal(answer: unknown): string {
  if (answer instanceof Error) return answer.message;
  try {
    return JSON.stringify(answer);
  } catch {
    return String(answer);
  }
}

/**
 * True for a refusal that says nothing about the request itself: a JSON-RPC
 * error object (the SDK rejects with the server's `error` member as it is,
 * not an Error; the public testnet RPC answers bursts this way, for example
 * -32001 "too heavy"), or an HTTP 429 or 5xx answer. A contract's own
 * refusal is a simulation result, not a rejection, so it is never retried.
 */
export function isRpcRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  const status = (error as { response?: { status?: unknown } }).response?.status;
  return typeof status === "number" && (status === 429 || status >= 500);
}

/**
 * True when the connection failed and no HTTP answer came (a reset or refused
 * connection, a failed name lookup, a timeout). The SDK's HTTP client throws
 * these as an Axios error without a `response`.
 */
function isConnectionFailure(error: unknown): boolean {
  const { isAxiosError, response } = error as { isAxiosError?: unknown; response?: unknown };
  return isAxiosError === true && response === undefined;
}

/**
 * Runs `request` and tries it again, with backoff, while the server refuses
 * it ({@link isRpcRefusal}) or cannot be reached; any other failure is thrown
 * at once. The last refusal is thrown as an {@link RpcRefusedError}, so it
 * reads in words; the last connection failure is thrown as it is, because the
 * callers tell "offline" from "refused" by it.
 * Only for requests that change nothing: a read or a simulation.
 */
export async function retryRpc<T>(
  method: string,
  request: () => Promise<T>,
  attempts = RPC_ATTEMPTS,
  firstDelayMs = RPC_FIRST_DELAY_MS,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const refused = isRpcRefusal(error);
      if (!refused && !isConnectionFailure(error)) throw error;
      if (attempt >= attempts) throw refused ? new RpcRefusedError(method, error) : error;
      await new Promise((r) => setTimeout(r, firstDelayMs * 2 ** (attempt - 1)));
    }
  }
}

/**
 * The SDK's RPC client with {@link retryRpc} on every read this repository
 * makes: the low-level requests the SDK's public reads (such as `getAccount`
 * and `getContractWasmByContractId`) call, plus `getNetwork`, `getFeeStats`
 * and `getHealth`, which call the server directly. `sendTransaction` is never
 * retried here: whether a refused send landed is decided by its caller from
 * the transaction hash. Its refusal still becomes an {@link RpcRefusedError}.
 */
class RetryingRpcServer extends rpc.Server {
  /** The newest ledger an answer about ledger entries or a simulation came from. */
  newestLedger = 0;
  /** The last sequence number each account used on the ledger, and when it was seen (device ms). */
  private readonly usedSequences = new Map<string, { sequence: bigint; at: number }>();

  /** Notes that `tx` reached the ledger, applied or failed: its sequence number is used. */
  reachedLedger(tx: Transaction): void {
    this.usedSequences.set(tx.source, { sequence: BigInt(tx.sequence), at: Date.now() });
  }

  /**
   * The account, never with a sequence number that a transaction of ours has
   * just used: one address can be several servers, and one that is a ledger
   * behind still answers with the old number, which the network refuses
   * (`txBadSeq`). Kept for {@link USED_SEQUENCE_TTL_MS}, so a testnet reset
   * does not leave a number from the old network behind.
   */
  override async getAccount(address: string): Promise<Account> {
    const account = await super.getAccount(address);
    const used = this.usedSequences.get(address);
    if (used === undefined || Date.now() - used.at > USED_SEQUENCE_TTL_MS) return account;
    return BigInt(account.sequenceNumber()) >= used.sequence
      ? account
      : new Account(address, used.sequence.toString());
  }

  /** Notes the ledger an answer came from. */
  private seen<T>(answer: T): T {
    const { latestLedger } = answer as { latestLedger?: unknown };
    if (typeof latestLedger === "number") {
      this.newestLedger = Math.max(this.newestLedger, latestLedger);
    }
    return answer;
  }

  override _getLedgerEntries(...keys: xdr.LedgerKey[]) {
    return retryRpc("getLedgerEntries", () => super._getLedgerEntries(...keys)).then((r) =>
      this.seen(r),
    );
  }
  override _getTransaction(hash: string) {
    return retryRpc("getTransaction", () => super._getTransaction(hash));
  }
  override _getEvents(request: rpc.Api.GetEventsRequest) {
    return retryRpc("getEvents", () => super._getEvents(request));
  }
  override _getLatestLedger() {
    return retryRpc("getLatestLedger", () => super._getLatestLedger());
  }
  override _getLedgers(request: rpc.Api.GetLedgersRequest) {
    return retryRpc("getLedgers", () => super._getLedgers(request));
  }
  override _getTransactions(request: rpc.Api.GetTransactionsRequest) {
    return retryRpc("getTransactions", () => super._getTransactions(request));
  }
  override getNetwork() {
    return retryRpc("getNetwork", () => super.getNetwork());
  }
  override getFeeStats() {
    return retryRpc("getFeeStats", () => super.getFeeStats());
  }
  override getHealth() {
    return retryRpc("getHealth", () => super.getHealth());
  }
  override _simulateTransaction(...args: Parameters<rpc.Server["_simulateTransaction"]>) {
    return retryRpc("simulateTransaction", () => super._simulateTransaction(...args)).then((r) =>
      this.seen(r),
    );
  }
  override async _sendTransaction(...args: Parameters<rpc.Server["_sendTransaction"]>) {
    try {
      return await super._sendTransaction(...args);
    } catch (error) {
      throw error instanceof Error ? error : new RpcRefusedError("sendTransaction", error);
    }
  }
}

/** How long a used sequence number is held against an older answer, ms. */
const USED_SEQUENCE_TTL_MS = 60_000;

/** Ledgers the RPC server may be ahead of what Horizon's latest ledger allows for ({@link Chain.signingLedger}). */
const LEDGER_AHEAD_MAX = 36;
/** The longest Horizon lag, in ledgers (an hour), that {@link Chain.signingLedger} allows for. */
const HORIZON_LAG_MAX = 3_600 / LEDGER_SECONDS;

/** Tries of a read whose answer is older than asked for, a second apart ({@link Chain.read}). */
const BEHIND_TRIES = 15;

export class Chain {
  readonly rpc: rpc.Server;
  readonly horizon: Horizon.Server;
  /** Network time minus device time, ms, and when it was read (device ms). */
  private clock: { offsetMs: number; readAt: number } | null = null;
  private fees: { inclusion: number; readAt: number } | null = null;
  private readonly newest: () => number;
  private readonly reachedLedger: (tx: Transaction) => void;

  constructor(
    readonly network: NetworkSettings,
    options: ChainOptions = {},
  ) {
    const allowHttp = options.allowHttp === true;
    const server = new RetryingRpcServer(network.rpcUrl, { allowHttp });
    this.rpc = server;
    this.newest = () => server.newestLedger;
    this.reachedLedger = (tx) => {
      server.reachedLedger(tx);
    };
    this.horizon = new Horizon.Server(network.horizonUrl, { allowHttp });
  }

  /**
   * The newest ledger the RPC server has answered from. One address can be
   * several servers, and a later answer can come from an older ledger (one in
   * twelve did on the mainnet server on 22 Dec 2026), so a check that must see
   * everything an earlier read could have seen names this ledger to
   * {@link read}.
   */
  get newestLedger(): number {
    return this.newest();
  }

  /**
   * The network's time, Unix seconds: the device clock corrected by the
   * offset to the latest ledger's close time on Horizon, read at most every
   * five minutes. When Horizon's latest ledger is behind the RPC server's,
   * the missing ledgers are added at {@link LEDGER_SECONDS} each, so a
   * Horizon that lags does not hold the time back. A ledger's close time is
   * at most a few seconds old, so the result errs early. Falls back to the
   * device clock when Horizon cannot be read.
   */
  async networkNow(): Promise<number> {
    const fresh = this.clock !== null && Date.now() - this.clock.readAt < NETWORK_TIME_TTL_MS;
    if (!fresh) {
      try {
        const [page, latest] = await Promise.all([
          this.horizon.ledgers().order("desc").limit(1).call(),
          this.rpc.getLatestLedger().catch(() => null),
        ]);
        const record = page.records[0];
        const closed = Date.parse(record?.closed_at ?? "");
        if (record !== undefined && Number.isFinite(closed)) {
          const behind = latest === null ? 0 : Math.max(0, latest.sequence - record.sequence);
          const now = closed + behind * LEDGER_SECONDS * 1000;
          this.clock = { offsetMs: now - Date.now(), readAt: Date.now() };
        }
      } catch {
        // Keep the last offset, or none: the device clock is used.
      }
    }
    return Math.floor((Date.now() + (this.clock?.offsetMs ?? 0)) / 1000);
  }

  /**
   * Time bounds for a new transaction: valid from now until `seconds` after
   * the later of the network's time ({@link networkNow}) and the device
   * clock, the device clock counting for at most
   * {@link DEVICE_AHEAD_MAX_SECONDS} ahead of the network. A device clock
   * that is behind, or a network reading that is behind, does not make
   * every transaction too late.
   */
  async timeBounds(seconds = TX_VALID_SECONDS): Promise<{ minTime: number; maxTime: number }> {
    const network = await this.networkNow();
    const device = Math.floor(Date.now() / 1000);
    const now = Math.min(Math.max(network, device), network + DEVICE_AHEAD_MAX_SECONDS);
    return { minTime: 0, maxTime: now + seconds };
  }

  /**
   * The {@link TransactionTimeError} for a refusal Stellar gave for a
   * transaction's time bounds. Drops the network-time reading, so the next
   * transaction reads it again, and names the device clock only when it is
   * more than a minute away from the network's time.
   */
  timeRefusal(kind: "late" | "early", hash: string | null = null): TransactionTimeError {
    const clockOff = this.clock !== null && Math.abs(this.clock.offsetMs) > CLOCK_OFF_MS;
    this.clock = null;
    return new TransactionTimeError(kind, hash, clockOff);
  }

  /** The Soroban inclusion fee to offer now ({@link sorobanInclusionFee}), stroops, as a string. */
  async inclusionFee(): Promise<string> {
    if (this.fees === null || Date.now() - this.fees.readAt >= FEE_STATS_TTL_MS) {
      let p90: string | null;
      try {
        p90 = (await this.rpc.getFeeStats()).sorobanInclusionFee.p90;
      } catch {
        p90 = null;
      }
      this.fees = { inclusion: sorobanInclusionFee(p90), readAt: Date.now() };
    }
    return String(this.fees.inclusion);
  }

  /**
   * The RPC server's latest ledger, for the expiration of a signature, once
   * Horizon's latest ledger confirms that it is not far ahead: a server that
   * names a ledger months away would get a signature it can hold back and
   * use until then. A Horizon that lags is allowed for by its ledger's age.
   * Throws before anything is signed.
   */
  async signingLedger(): Promise<number> {
    const [page, latest] = await Promise.all([
      this.horizon.ledgers().order("desc").limit(1).call(),
      this.rpc.getLatestLedger(),
    ]);
    const seen = page.records[0];
    const age = (Date.now() - Date.parse(seen?.closed_at ?? "")) / 1000 / LEDGER_SECONDS;
    const lag = Math.min(Math.max(age, 0), HORIZON_LAG_MAX);
    // Written so that an unreadable record (NaN) refuses too.
    if (seen === undefined || !(latest.sequence <= seen.sequence + lag + LEDGER_AHEAD_MAX)) {
      throw new Error("Stellar's servers disagree on the latest ledger. Nothing was signed.");
    }
    return latest.sequence;
  }

  /** Waits until the RPC server's latest ledger is at least `ledger` (about 15 s at most). */
  async waitForLedger(ledger: number, attempts = 15, delayMs = 1_000): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if ((await this.rpc.getLatestLedger()).sequence >= ledger) return;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  /** Waits for the ledger after the latest one. */
  async nextLedger(): Promise<void> {
    await this.waitForLedger((await this.rpc.getLatestLedger()).sequence + 1);
  }

  /**
   * Simulates `tx` and, while a contract instance in its footprint was last
   * changed in the very ledger the simulation ran on, waits for the next
   * ledger and simulates again (at most {@link SETTLE_SIMULATIONS} times).
   *
   * Why: the testnet pool's `get_reserves` simulated in a ledger in which the
   * pool itself changed returns a shorter footprint (the pool instance only)
   * than one simulated a ledger later (the pool, both token instances and
   * the pool's token balances). A transaction can only be applied in a later
   * ledger, so one built from the short simulation fails on chain with
   * "trying to access contract instance outside of the footprint"
   * (testnet transactions 2528e9cb...8ef3 and 0ab85dff...89e9, a keeper's
   * pass; 27 of 27 probes at delta 0 were short, 42 of 43 later ones full).
   * Every call that reads the pool (the keeper's pass, a keeper buy, a sale)
   * goes through here. RPC nodes are not always in step, so this lowers the
   * miss rate; the footprint-miss retry ({@link isFootprintMiss}) remains.
   */
  async simulateSettled(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse> {
    for (let attempt = 1; ; attempt++) {
      const sim = await this.rpc.simulateTransaction(tx);
      if (!rpc.Api.isSimulationSuccess(sim) || attempt >= SETTLE_SIMULATIONS) return sim;
      const keys = footprintInstances(sim.transactionData);
      if (keys.length === 0) return sim;
      const { entries } = await this.rpc.getLedgerEntries(...keys);
      const touched = entries.some((e) => (e.lastModifiedLedgerSeq ?? 0) >= sim.latestLedger);
      if (!touched) return sim;
      await this.waitForLedger(sim.latestLedger + 1);
    }
  }

  /** A new transaction builder from `account` with the network's fee and time bounds. */
  async builder(
    account: Account,
    kind: "soroban" | "classic" = "soroban",
  ): Promise<TransactionBuilder> {
    return new TransactionBuilder(account, {
      fee: kind === "classic" ? String(CLASSIC_FEE) : await this.inclusionFee(),
      networkPassphrase: this.network.passphrase,
      timebounds: await this.timeBounds(),
    });
  }

  /** Simulates `tx` ({@link simulateSettled}) and assembles it with the instruction margin; throws on a simulation error. */
  async prepare(tx: Transaction): Promise<Transaction> {
    const sim = await this.simulateSettled(tx);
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
    const tx = (await this.builder(account)).addOperation(operation).build();
    const prepared = await this.prepare(tx);
    prepared.sign(source);
    return this.send(prepared);
  }

  /** Like {@link submitSoroban}, with the envelope signed by `signer` (e.g. a key worker). */
  async submitSorobanWith(signer: TxSigner, operation: xdr.Operation): Promise<SorobanResult> {
    const account = await this.rpc.getAccount(signer.publicKey());
    const tx = (await this.builder(account)).addOperation(operation).build();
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

  /**
   * Sends a signed transaction and waits for its final status, for as long
   * as its time bound lasts plus a few ledgers, so an outcome is reported
   * unknown only once the transaction can no longer land.
   */
  async send(tx: Transaction): Promise<SorobanResult> {
    const sent = await this.rpc.sendTransaction(tx);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      const code = sent.errorResult?.result.type;
      if (code === "txTooLate" || code === "txTooEarly") {
        throw this.timeRefusal(code === "txTooLate" ? "late" : "early", sent.hash);
      }
      const detail = sent.errorResult
        ? ` ${JSON.stringify(sent.errorResult.toXdrObject(), (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}`
        : "";
      const name = code === undefined ? "" : ` ${code}`;
      throw new Error(`send failed (${sent.status}) for ${sent.hash}${name}${detail}`);
    }
    const final = await this.rpc.pollTransaction(sent.hash, {
      attempts: await this.pollAttempts(tx),
    });
    if (final.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) this.reachedLedger(tx);
    if (final.status === rpc.Api.GetTransactionStatus.FAILED) {
      // An RPC that omits the diagnostic events gives `footprintMiss: false`
      // and no contract codes, so such a failure is never retried and never
      // read as a price refusal.
      const events = final.diagnosticEventsXdr ?? [];
      throw new TransactionFailedError(sent.hash, isFootprintMiss(events), diagnosticCodes(events));
    }
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`transaction ${sent.hash} ended ${final.status}`);
    }
    return { hash: sent.hash, ledger: final.ledger, returnValue: final.returnValue ?? null };
  }

  /** One-second polls until `tx`'s upper time bound has passed, plus 20 (at least 30). */
  private async pollAttempts(tx: Transaction): Promise<number> {
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    if (maxTime === 0) return 60;
    return Math.max(30, maxTime - (await this.networkNow()) + 20);
  }

  /**
   * Read-only call: simulates `method` on `contract` and decodes the result.
   * An answer from a ledger before `since` is not used: the read is made
   * again every second, and throws when the server stays behind.
   */
  async read(
    contract: string,
    method: string,
    args: xdr.ScVal[] = [],
    source?: string,
    since = 0,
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
    let sim = await this.rpc.simulateTransaction(tx);
    for (let tries = 1; sim.latestLedger < since; tries++) {
      if (tries >= BEHIND_TRIES) {
        throw new Error(`the Stellar RPC server is behind ledger ${String(since)}`);
      }
      await new Promise((r) => setTimeout(r, 1_000));
      sim = await this.rpc.simulateTransaction(tx);
    }
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} on ${contract}: ${sim.error}`);
    const ret = sim.result?.retval;
    return ret === undefined ? undefined : scValToNative(ret);
  }

  private async accountForSimulation(address: string) {
    try {
      return await this.rpc.getAccount(address);
    } catch {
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

/** Contract error codes found in diagnostic events, innermost first. */
export function diagnosticCodes(events: xdr.DiagnosticEvent[]): number[] {
  const codes: number[] = [];
  for (const ev of events) {
    const text = JSON.stringify(ev.toXdrObject(), (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    for (const m of text.matchAll(
      /"contractCode":(\d+)|"contract":\{"code":(\d+)\}|"code":(\d+),"type":"sceContract"/g,
    )) {
      const n = Number(m[1] ?? m[2] ?? m[3]);
      if (!codes.includes(n)) codes.push(n);
    }
  }
  return codes;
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
