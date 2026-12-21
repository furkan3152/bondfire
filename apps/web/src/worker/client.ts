/** Promise wrapper around the key worker. */
import type { OwnerPublicInfo, Request, Response } from "./protocol.ts";

type Pending = { resolve: (r: Response) => void; reject: (e: Error) => void };

export class KeyWorker {
  private readonly worker = new Worker(new URL("./keys.worker.ts", import.meta.url), {
    type: "module",
  });
  private readonly pending = new Map<number, Pending>();
  private next = 1;
  /** The worker's script failed to load; no call can be answered. */
  private failed = false;
  /**
   * Watches owner signatures for the sign sheet: each two-key digest
   * signature, and each transaction the entry key signs (its XDR, for the fee).
   */
  observer:
    ((event: { kind: "digest" } | { kind: "tx"; xdr: string; passphrase: string }) => void) | null =
    null;

  constructor() {
    this.worker.onmessage = (
      e: MessageEvent<{ id: number; ok: boolean; res?: Response; error?: string }>,
    ) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok && e.data.res) p.resolve(e.data.res);
      else p.reject(new Error(e.data.error ?? "worker error"));
    };
    // The worker's script did not load (offline, a redeploy): every waiting call fails now,
    // and so does every later one, instead of waiting for an answer that never comes.
    this.worker.onerror = () => {
      this.failed = true;
      for (const p of this.pending.values()) p.reject(new KeyWorkerFailed());
      this.pending.clear();
    };
  }

  private call(req: Request): Promise<Response> {
    const id = this.next++;
    if (this.failed) return Promise.reject(new KeyWorkerFailed());
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, req });
    });
  }

  async open(
    req: Extract<Request, { op: "create" | "load" | "fromWords" }>,
  ): Promise<OwnerPublicInfo> {
    const r = await this.call(req);
    if (r.op !== "public") throw new Error("unexpected worker reply");
    return r.info;
  }

  async words(): Promise<string[]> {
    const r = await this.call({ op: "words" });
    if (r.op !== "words") throw new Error("unexpected worker reply");
    return r.words;
  }

  async seed(): Promise<Uint8Array> {
    const r = await this.call({ op: "seed" });
    if (r.op !== "seed") throw new Error("unexpected worker reply");
    return r.seed;
  }

  async signDigest(
    digest: Uint8Array,
    leaf: number,
  ): Promise<{ mldsa: Uint8Array; lms: Uint8Array }> {
    const r = await this.call({ op: "signDigest", digest, leaf });
    if (r.op !== "sigs") throw new Error("unexpected worker reply");
    this.observer?.({ kind: "digest" });
    return { mldsa: r.mldsa, lms: r.lms };
  }

  async pop(message: Uint8Array): Promise<{ mldsa: Uint8Array; lms: Uint8Array }> {
    const r = await this.call({ op: "pop", message });
    if (r.op !== "sigs") throw new Error("unexpected worker reply");
    return { mldsa: r.mldsa, lms: r.lms };
  }

  async signTx(xdr: string, passphrase: string): Promise<string> {
    this.observer?.({ kind: "tx", xdr, passphrase });
    const r = await this.call({ op: "signTx", xdr, passphrase });
    if (r.op !== "signedTx") throw new Error("unexpected worker reply");
    return r.xdr;
  }
}

/** The key worker could not run; no key was made or opened. */
export class KeyWorkerFailed extends Error {
  constructor() {
    super("key worker failed to load");
    this.name = "KeyWorkerFailed";
  }
}
