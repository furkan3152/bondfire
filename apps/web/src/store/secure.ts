/**
 * Key storage at rest (SPEC 3.8): the seed is encrypted with a
 * non-extractable AES-GCM key kept in IndexedDB, and opened only after the
 * 6-digit PIN. The PIN is a screen lock, not strong encryption: it stops a
 * borrowed phone, not malware or a copied browser profile.
 */
import type { EntryStore, ExitHold, LeafChoice, PendingState } from "@bondfire/core/entry";

const DB = "bondfire";
const STORE = "kv";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("IndexedDB unavailable"));
    };
  });
}

async function get<T>(key: string): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = d.transaction(STORE).objectStore(STORE).get(key);
    r.onsuccess = () => {
      resolve(r.result as T | undefined);
    };
    r.onerror = () => {
      reject(r.error ?? new Error("read failed"));
    };
  });
}

async function put(key: string, value: unknown): Promise<void> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("write failed"));
    };
  });
}

export interface StoredCamp {
  network: string;
  iv: Uint8Array;
  sealed: ArrayBuffer;
  pinSalt: Uint8Array;
  pinHash: Uint8Array;
  /**
   * Highest LMS leaf handed to a signature, persisted before it leaves;
   * null after a restore, until the first signature (restore gap, SPEC 3.8).
   */
  lmsCounter: number | null;
  camp: string | null;
  /** The camp's entry wallet address (public), so a restore can say which camp it replaces. */
  entry?: string;
  createdAt: number;
  /** The owner entry signed but not yet seen to land, and the expired-unlanded count. */
  pending?: PendingState;
  /** The exit hold (decision 27). */
  hold?: ExitHold | null;
  /** Last fresh NAV, 7 decimals, as a decimal string. */
  lastNav?: string | null;
  /** XLM an owner request was refused for (its fee), stroops, as a decimal string. */
  feeNeed?: string | null;
}

const key = (network: string) => `camp:${network}`;

async function wrapKey(): Promise<CryptoKey> {
  const existing = await get<CryptoKey>("wrap");
  if (existing) return existing;
  const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  await put("wrap", k);
  return k;
}

async function pinHash(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations: 310_000 },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export const isPin = (pin: string) => /^\d{6}$/.test(pin);

/** The PIN field's value: the first six digits of whatever was typed or pasted ("246-810" -> "246810"). */
export const pinDigits = (input: string) => input.replace(/\D/g, "").slice(0, 6);

/** This browser already holds a different camp; it was not replaced. */
export class CampExistsError extends Error {
  constructor(readonly entry: string | null) {
    super("This browser already holds another camp.");
  }
}

/**
 * The record kept when a seed is stored again: everything of the same
 * camp, nothing of another one (its leaf counter, address, pending entry
 * or exit hold would be wrong for the new seed).
 */
export function nextRecord(
  previous: StoredCamp | undefined,
  same: boolean,
  fresh: Omit<StoredCamp, "lmsCounter" | "camp" | "createdAt">,
  restored: boolean,
  now: number,
): StoredCamp {
  if (previous === undefined || !same) {
    return { ...fresh, lmsCounter: restored ? null : 0, camp: null, createdAt: now };
  }
  return {
    ...previous,
    ...fresh,
    lmsCounter: restored ? null : previous.lmsCounter,
  };
}

/** Whether the stored record holds `seed` (the seed is opened with the device key, no PIN). */
export async function storedSeedIs(network: string, seed: Uint8Array): Promise<boolean | null> {
  const stored = await loadCamp(network);
  if (!stored) return null;
  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: new Uint8Array(stored.iv) },
        await wrapKey(),
        stored.sealed,
      ),
    );
    return plain.length === seed.length && plain.every((b, i) => b === seed[i]);
  } catch {
    return false;
  }
}

/**
 * Stores the seed under the PIN. `restored` marks a camp opened from its
 * recovery file on this device: its leaf counter is unknown, so the first
 * owner signature uses the restore gap. A record of another seed is never
 * replaced unless `replace` says the owner agreed; then nothing of it is kept.
 * Returns whether the browser promised not to delete its storage by itself.
 */
export async function saveCamp(
  network: string,
  seed: Uint8Array,
  pin: string,
  opts: { restored?: boolean; replace?: boolean; entry?: string } = {},
): Promise<boolean> {
  if (!isPin(pin)) throw new Error("PIN must be 6 digits");
  const previous = await get<StoredCamp>(key(network));
  const same = previous === undefined ? true : (await storedSeedIs(network, seed)) === true;
  if (!same && opts.replace !== true) throw new CampExistsError(previous?.entry ?? null);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await wrapKey(),
    new Uint8Array(seed),
  );
  const pinSalt = crypto.getRandomValues(new Uint8Array(16));
  await put(
    key(network),
    nextRecord(
      previous,
      same,
      {
        network,
        iv,
        sealed,
        pinSalt,
        pinHash: await pinHash(pin, pinSalt),
        ...(opts.entry === undefined ? {} : { entry: opts.entry }),
      },
      opts.restored === true,
      Date.now(),
    ),
  );
  try {
    return await navigator.storage.persist();
  } catch {
    // Best effort; the recovery file is the backup.
    return false;
  }
}

export async function loadCamp(network: string): Promise<StoredCamp | undefined> {
  return get<StoredCamp>(key(network));
}

export async function unlock(network: string, pin: string): Promise<Uint8Array> {
  const stored = await loadCamp(network);
  if (!stored) throw new Error("no camp on this device");
  const h = await pinHash(pin, stored.pinSalt);
  if (h.length !== stored.pinHash.length || h.some((b, i) => b !== stored.pinHash[i]))
    throw new Error("wrong PIN");
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(stored.iv) },
      await wrapKey(),
      stored.sealed,
    ),
  );
}

export async function setCampAddress(network: string, camp: string, entry: string): Promise<void> {
  const stored = await loadCamp(network);
  if (stored && ownRecord(stored, entry)) await put(key(network), { ...stored, camp });
}

/**
 * Whether the stored record is the camp of the entry wallet `entry`; records
 * of before the address was kept name none. Another tab can replace the
 * camp while this one still works with the earlier keys: its leaf counter,
 * pending entry and hold must not reach the other camp's record.
 */
export const ownRecord = (stored: Pick<StoredCamp, "entry">, entry: string): boolean =>
  stored.entry === undefined || stored.entry === entry;

/** The stored record of the entry wallet `entry`; throws when this browser no longer holds it. */
async function recordOf(network: string, entry: string): Promise<StoredCamp> {
  const stored = await loadCamp(network);
  if (!stored || !ownRecord(stored, entry)) throw new Error("no camp on this device");
  return stored;
}

/** Reads and updates the stored camp record under a Web Lock. */
async function update<T>(
  network: string,
  entry: string,
  change: (stored: StoredCamp) => { next: StoredCamp | null; out: T },
): Promise<T> {
  const run = async () => {
    const stored = await recordOf(network, entry);
    const { next, out } = change(stored);
    if (next) await put(key(network), next);
    return out;
  };
  return "locks" in navigator ? navigator.locks.request(`lms:${network}`, run) : run();
}

/**
 * The entry wallet's device state on IndexedDB. The LMS leaf rule (SPEC
 * 3.8): the leaf is chosen from the stored counter and the counter is
 * stored, under a Web Lock, before the signature leaves the worker. A leaf
 * is never handed out twice. Only the record of the entry wallet `entry` is
 * read or written ({@link ownRecord}).
 */
export function entryStore(network: string, entry: string): EntryStore {
  const read = () => recordOf(network, entry);
  const change = <T>(f: (stored: StoredCamp) => { next: StoredCamp | null; out: T }) =>
    update(network, entry, f);
  const write = (fields: Partial<StoredCamp>) =>
    change((stored) => ({ next: { ...stored, ...fields }, out: undefined }));
  const big = (v: string | null | undefined) => (v === null || v === undefined ? null : BigInt(v));
  return {
    reserveLeaf: (choose: (local: number | null) => LeafChoice) =>
      change((stored) => {
        const choice = choose(stored.lmsCounter);
        return { next: { ...stored, lmsCounter: choice.leaf }, out: choice };
      }),
    loadPending: async () => (await read()).pending ?? { entry: null, expiredUnlanded: 0 },
    savePending: (state: PendingState) => write({ pending: state }),
    loadHold: async () => (await read()).hold ?? null,
    saveHold: (hold: ExitHold | null) => write({ hold }),
    loadLastNav: async () => big((await read()).lastNav),
    saveLastNav: (nav: bigint) => write({ lastNav: nav.toString() }),
    loadFeeNeed: async () => big((await read()).feeNeed),
    saveFeeNeed: (fee: bigint | null) => write({ feeNeed: fee === null ? null : fee.toString() }),
  };
}
