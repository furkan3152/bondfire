/**
 * LMS signer and verifier for `LMS_SHA256_M32_H10` with `LMOTS_SHA256_N32_W4`
 * (RFC 8554). One key signs at most 1,024 messages, leaf `q` from 0 to 1,023.
 *
 * Private keys are derived from `I` and `SEED` as in RFC 8554 Appendix A, so
 * the key is reproducible from the camp seed. The whole Merkle tree (all
 * public, 64 KB) is computed once and can be cached; signing then needs one
 * one-time key and the stored path.
 *
 * LMS is stateful: the caller must never sign two messages with one leaf.
 * Bondfire's vault enforces this on-chain with its leaf mark; the client also
 * keeps its own counter.
 */
import { sha256 } from "@noble/hashes/sha2.js";

export const LMS_TYPE = 6; // LMS_SHA256_M32_H10
export const LMOTS_TYPE = 3; // LMOTS_SHA256_N32_W4
export const LEAVES = 1024;
export const PUBLIC_KEY_LEN = 56;
export const SIGNATURE_LEN = 2508;

const N = 32;
const P = 67;
const H = 10;
const LS = 4;
const D_PBLC = [0x80, 0x80];
const D_MESG = [0x81, 0x81];
const D_LEAF = [0x82, 0x82];
const D_INTR = [0x83, 0x83];

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The 67 base-16 digits of `Q || Cksm(Q)` (RFC 8554, Algorithm 2 and 3). */
function digits(q: Uint8Array): number[] {
  const out: number[] = [];
  let sum = 0;
  for (const b of q) {
    out.push(b >> 4, b & 0x0f);
    sum += 15 - (b >> 4) + (15 - (b & 0x0f));
  }
  const cksm = (sum << LS) & 0xffff;
  out.push(cksm >> 12, (cksm >> 8) & 0x0f, (cksm >> 4) & 0x0f);
  return out;
}

/**
 * Runs Winternitz chain `i` of leaf `q` from step `from` (inclusive) to `to`
 * (exclusive), starting at `value`.
 */
function chain(
  id: Uint8Array,
  q: number,
  i: number,
  value: Uint8Array,
  from: number,
  to: number,
): Uint8Array {
  const buf = new Uint8Array(16 + 4 + 2 + 1 + N);
  buf.set(id, 0);
  buf.set(u32(q), 16);
  buf[20] = (i >> 8) & 0xff;
  buf[21] = i & 0xff;
  buf.set(value, 23);
  for (let j = from; j < to; j++) {
    buf[22] = j;
    buf.set(sha256(buf), 23);
  }
  return buf.slice(23);
}

/** Hashes the ends of the 67 chains into the one-time public key `K`. */
function otsKey(id: Uint8Array, q: number, ends: Uint8Array[]): Uint8Array {
  return sha256(concat(id, u32(q), D_PBLC, ...ends));
}

function leafHash(id: Uint8Array, node: number, k: Uint8Array): Uint8Array {
  return sha256(concat(id, u32(node), D_LEAF, k));
}

function interiorHash(id: Uint8Array, node: number, left: Uint8Array, right: Uint8Array) {
  return sha256(concat(id, u32(node), D_INTR, left, right));
}

/** An LMS key pair with its whole tree in memory. */
export class LmsKey {
  /** `tree[node]` for node numbers 1..2047; the root is node 1. */
  private readonly tree: Uint8Array[];

  private constructor(
    readonly id: Uint8Array,
    private readonly seed: Uint8Array,
    tree: Uint8Array[],
  ) {
    this.tree = tree;
  }

  /**
   * Builds the key from its identifier `I` (16 bytes) and `SEED` (32 bytes):
   * 1,024 one-time public keys and the tree over them.
   */
  static fromSeed(id: Uint8Array, seed: Uint8Array): LmsKey {
    if (id.length !== 16 || seed.length !== 32)
      throw new Error("LMS I must be 16 bytes and SEED 32");
    const tree: Uint8Array[] = new Array<Uint8Array>(2 * LEAVES);
    for (let q = 0; q < LEAVES; q++) {
      const ends: Uint8Array[] = [];
      for (let i = 0; i < P; i++) ends.push(chain(id, q, i, privateValue(id, seed, q, i), 0, 15));
      tree[LEAVES + q] = leafHash(id, LEAVES + q, otsKey(id, q, ends));
    }
    for (let node = LEAVES - 1; node >= 1; node--) {
      tree[node] = interiorHash(id, node, node2(tree, 2 * node), node2(tree, 2 * node + 1));
    }
    return new LmsKey(id.slice(), seed.slice(), tree);
  }

  /** The 56-byte public key `u32 type || u32 otstype || I || T[1]`. */
  publicKey(): Uint8Array {
    return concat(u32(LMS_TYPE), u32(LMOTS_TYPE), this.id, node2(this.tree, 1));
  }

  /**
   * Signs `message` with leaf `q`. `c` is the 32-byte randomizer; unless
   * given (tests pass a fixed one) it is derived from the key and the
   * message, `C = H(I || u32str(q) || u16str(0xFFFD) || u8str(0xFF) || SEED
   * || message)`. This derivation is this project's own: it is modelled on
   * the private-key derivation of RFC 8554 Appendix A, with the message
   * added so that two messages never share a randomizer.
   * The same leaf and message so give the same signature bytes: signing a
   * message again (a retry after a reload, such as a camp's leaf-0 proof of
   * possession) reveals nothing new about that one-time key. Two different
   * messages under one leaf still weaken it; the leaf rule prevents that.
   */
  sign(q: number, message: Uint8Array, c?: Uint8Array): Uint8Array {
    if (!Number.isInteger(q) || q < 0 || q >= LEAVES) throw new Error(`LMS leaf ${q} out of range`);
    const randomizer = c ?? randomizerFor(this.id, this.seed, q, message);
    if (randomizer.length !== N) throw new Error("LMS randomizer must be 32 bytes");
    const d = digits(sha256(concat(this.id, u32(q), D_MESG, randomizer, message)));
    const y: Uint8Array[] = [];
    for (let i = 0; i < P; i++) {
      y.push(chain(this.id, q, i, privateValue(this.id, this.seed, q, i), 0, d[i] ?? 0));
    }
    const path: Uint8Array[] = [];
    let node = LEAVES + q;
    for (let level = 0; level < H; level++) {
      path.push(node2(this.tree, node ^ 1));
      node >>= 1;
    }
    return concat(u32(q), u32(LMOTS_TYPE), randomizer, ...y, u32(LMS_TYPE), ...path);
  }
}

function node2(tree: Uint8Array[], node: number): Uint8Array {
  const v = tree[node];
  if (v === undefined) throw new Error(`missing tree node ${node}`);
  return v;
}

/**
 * The derived randomizer of {@link LmsKey.sign}. Index 0xFFFD is outside
 * the chain indexes 0..66 of {@link privateValue}, so it never equals a
 * private value.
 */
function randomizerFor(
  id: Uint8Array,
  seed: Uint8Array,
  q: number,
  message: Uint8Array,
): Uint8Array {
  return sha256(concat(id, u32(q), [0xff, 0xfd], [0xff], seed, message));
}

/** `x_q[i] = H(I || u32str(q) || u16str(i) || u8str(0xff) || SEED)` (RFC 8554 Appendix A). */
function privateValue(id: Uint8Array, seed: Uint8Array, q: number, i: number): Uint8Array {
  return sha256(concat(id, u32(q), [(i >> 8) & 0xff, i & 0xff], [0xff], seed));
}

function readU32(b: Uint8Array, o: number): number {
  return (
    (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0
  );
}

/** The leaf index of an LMS signature. */
export function signatureLeaf(signature: Uint8Array): number {
  if (signature.length < 4) throw new Error("LMS signature too short");
  return readU32(signature, 0);
}

/**
 * Verifies an LMS signature (RFC 8554, Algorithm 6). Returns `false` for a
 * wrong or malformed signature.
 */
export function verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== PUBLIC_KEY_LEN || signature.length !== SIGNATURE_LEN) return false;
  if (readU32(publicKey, 0) !== LMS_TYPE || readU32(publicKey, 4) !== LMOTS_TYPE) return false;
  const q = readU32(signature, 0);
  if (q >= LEAVES || readU32(signature, 4) !== LMOTS_TYPE) return false;
  if (readU32(signature, 8 + N + P * N) !== LMS_TYPE) return false;
  const id = publicKey.slice(8, 24);
  const c = signature.slice(8, 8 + N);
  const d = digits(sha256(concat(id, u32(q), D_MESG, c, message)));
  const ends: Uint8Array[] = [];
  for (let i = 0; i < P; i++) {
    const yi = signature.slice(8 + N + i * N, 8 + N + (i + 1) * N);
    ends.push(chain(id, q, i, yi, d[i] ?? 0, 15));
  }
  let node = LEAVES + q;
  let tmp = leafHash(id, node, otsKey(id, q, ends));
  const pathStart = 8 + N + P * N + 4;
  for (let level = 0; level < H; level++) {
    const sibling = signature.slice(pathStart + level * N, pathStart + (level + 1) * N);
    tmp =
      node % 2 === 1
        ? interiorHash(id, node >> 1, sibling, tmp)
        : interiorHash(id, node >> 1, tmp, sibling);
    node >>= 1;
  }
  const root = publicKey.slice(24);
  return tmp.every((b, i) => b === root[i]);
}
