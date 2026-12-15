/**
 * Camp keys. One 32-byte seed per camp, shown to the user as 24 words
 * (BIP-39 English wordlist, used only as an encoding of the 32 bytes).
 * Every key comes from the seed with HKDF-SHA256 and a domain-separated
 * label (SPEC 3.8, decision 27):
 *
 *   HKDF(seed, "bondfire/v1/" || network || "/ml-dsa")        owner ML-DSA-65 key seed
 *   HKDF(seed, "bondfire/v1/" || network || "/lms")           LMS I (16) || SEED (32)
 *   HKDF(seed, "bondfire/v1/" || network || "/salt")          factory deploy salt
 *   HKDF(seed, "bondfire/v1/" || network || "/ed25519-entry") entry wallet key
 *
 * The entry key is deliberately not a SEP-5 path, so the 24 words typed into
 * another wallet app reveal nothing.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { Keypair } from "@stellar/stellar-sdk";

import { LmsKey } from "./lms.ts";

export type Network = "testnet" | "mainnet";

export const SEED_LEN = 32;

/** A new random camp seed. */
export function newSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(SEED_LEN));
}

/** The 24 words for a seed. */
export function seedToWords(seed: Uint8Array): string[] {
  if (seed.length !== SEED_LEN) throw new Error("seed must be 32 bytes");
  return entropyToMnemonic(seed, wordlist).split(" ");
}

/** The seed for 24 words; throws on a wrong word or checksum. */
export function wordsToSeed(words: readonly string[]): Uint8Array {
  const phrase = words.map((w) => w.trim().toLowerCase()).join(" ");
  if (words.length !== 24 || !validateMnemonic(phrase, wordlist)) {
    throw new Error("These are not 24 valid camp words.");
  }
  return mnemonicToEntropy(phrase, wordlist);
}

function derive(seed: Uint8Array, network: Network, purpose: string, length: number): Uint8Array {
  if (seed.length !== SEED_LEN) throw new Error("seed must be 32 bytes");
  const info = new TextEncoder().encode(`bondfire/v1/${network}/${purpose}`);
  return hkdf(sha256, seed, undefined, info, length);
}

/** The owner's ML-DSA-65 key pair. */
export interface MlDsaKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export function ownerMlDsa(seed: Uint8Array, network: Network): MlDsaKeyPair {
  return mlDsaFromSeed(derive(seed, network, "ml-dsa", 32));
}

export function mlDsaFromSeed(keySeed: Uint8Array): MlDsaKeyPair {
  return ml_dsa65.keygen(keySeed);
}

/** `I` (16 bytes) and `SEED` (32 bytes) of the owner's LMS key. */
export function ownerLmsSeed(
  seed: Uint8Array,
  network: Network,
): { id: Uint8Array; seed: Uint8Array } {
  const material = derive(seed, network, "lms", 48);
  return { id: material.slice(0, 16), seed: material.slice(16) };
}

/** The owner's LMS key with its whole tree (about a second of hashing). */
export function ownerLms(seed: Uint8Array, network: Network): LmsKey {
  const { id, seed: lmsSeed } = ownerLmsSeed(seed, network);
  return LmsKey.fromSeed(id, lmsSeed);
}

/** The factory salt of this camp. */
export function campSalt(seed: Uint8Array, network: Network): Uint8Array {
  return derive(seed, network, "salt", 32);
}

/** The entry wallet: a classic Stellar account only this seed controls. */
export function entryKeypair(seed: Uint8Array, network: Network): Keypair {
  return Keypair.fromRawEd25519Seed(derive(seed, network, "ed25519-entry", 32));
}

/** `sha256(ML-DSA public key)`: the `key_data` of an ML-DSA signer. */
export function mlDsaKeyHash(publicKey: Uint8Array): Uint8Array {
  return sha256(publicKey);
}

/**
 * `sig_data` for the ML-DSA verifier: `public key || signature` over
 * `message`, with an empty context string (FIPS 204, pure ML-DSA).
 */
export function mlDsaSigData(key: MlDsaKeyPair, message: Uint8Array): Uint8Array {
  const signature = ml_dsa65.sign(message, key.secretKey);
  const out = new Uint8Array(key.publicKey.length + signature.length);
  out.set(key.publicKey, 0);
  out.set(signature, key.publicKey.length);
  return out;
}
