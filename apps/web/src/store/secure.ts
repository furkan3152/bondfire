/**
 * Key storage at rest (SPEC 3.8): the seed is encrypted with a
 * non-extractable AES-GCM key kept in IndexedDB, and opened only after the
 * 6-digit PIN. The PIN is a screen lock, not strong encryption: it stops a
 * borrowed phone, not malware or a copied browser profile.
 */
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
  /** Highest LMS leaf handed to a signature, persisted before it leaves. */
  lmsCounter: number;
  camp: string | null;
  createdAt: number;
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

export async function saveCamp(network: string, seed: Uint8Array, pin: string): Promise<void> {
  if (!isPin(pin)) throw new Error("PIN must be 6 digits");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await wrapKey(),
    new Uint8Array(seed),
  );
  const pinSalt = crypto.getRandomValues(new Uint8Array(16));
  const previous = await get<StoredCamp>(key(network));
  await put(key(network), {
    network,
    iv,
    sealed,
    pinSalt,
    pinHash: await pinHash(pin, pinSalt),
    lmsCounter: previous?.lmsCounter ?? 0,
    camp: previous?.camp ?? null,
    createdAt: previous?.createdAt ?? Date.now(),
  } satisfies StoredCamp);
  try {
    await navigator.storage.persist();
  } catch {
    // Best effort; the recovery file is the backup.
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

export async function setCampAddress(network: string, camp: string): Promise<void> {
  const stored = await loadCamp(network);
  if (stored) await put(key(network), { ...stored, camp });
}

/**
 * The LMS leaf rule (SPEC 3.8): `leaf = max(local counter, on-chain mark)`,
 * and the incremented counter is stored under a Web Lock before the
 * signature leaves the worker. A leaf is never handed out twice.
 */
export async function reserveLeaf(network: string, onChainNext: number): Promise<number> {
  const run = async () => {
    const stored = await loadCamp(network);
    if (!stored) throw new Error("no camp on this device");
    const leaf = Math.max(stored.lmsCounter + 1, onChainNext);
    await put(key(network), { ...stored, lmsCounter: leaf });
    return leaf;
  };
  return "locks" in navigator ? navigator.locks.request(`lms:${network}`, run) : run();
}
