import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";

import {
  campSalt,
  entryKeypair,
  mlDsaKeyHash,
  mlDsaSigData,
  newSeed,
  ownerLmsSeed,
  ownerMlDsa,
  seedToWords,
  wordsToSeed,
} from "../src/keys.ts";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i);
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("camp keys", () => {
  it("round-trips 32 bytes through 24 words", () => {
    const words = seedToWords(SEED);
    expect(words).toHaveLength(24);
    expect(toHex(wordsToSeed(words))).toBe(toHex(SEED));
    expect(toHex(wordsToSeed(words.map((w) => ` ${w.toUpperCase()} `)))).toBe(toHex(SEED));
  });

  it("rejects wrong words, wrong count and a bad checksum", () => {
    const words = seedToWords(SEED);
    expect(() => wordsToSeed(words.slice(0, 23))).toThrow();
    expect(() => wordsToSeed([...words.slice(0, 23), "notaword"])).toThrow();
    const swapped = [...words];
    [swapped[0], swapped[1]] = [swapped[1] ?? "", swapped[0] ?? ""];
    expect(() => wordsToSeed(swapped)).toThrow();
  });

  it("derives different, network-separated keys from one seed", () => {
    const t = ownerLmsSeed(SEED, "testnet");
    const m = ownerLmsSeed(SEED, "mainnet");
    expect(t.id).toHaveLength(16);
    expect(t.seed).toHaveLength(32);
    expect(toHex(t.seed)).not.toBe(toHex(m.seed));
    expect(toHex(campSalt(SEED, "testnet"))).not.toBe(toHex(campSalt(SEED, "mainnet")));
    expect(entryKeypair(SEED, "testnet").publicKey()).not.toBe(
      entryKeypair(SEED, "mainnet").publicKey(),
    );
    expect(toHex(ownerMlDsa(SEED, "testnet").publicKey)).not.toBe(
      toHex(ownerMlDsa(SEED, "mainnet").publicKey),
    );
  });

  it("is deterministic: the same words give the same entry address", () => {
    const a = entryKeypair(wordsToSeed(seedToWords(SEED)), "testnet").publicKey();
    expect(a).toBe(entryKeypair(SEED, "testnet").publicKey());
    expect(a).toMatch(/^G[A-Z2-7]{55}$/);
  });

  it("makes ML-DSA sig_data the verifier contract accepts: pk || signature over the message", () => {
    const key = ownerMlDsa(SEED, "testnet");
    const msg = new Uint8Array(32).fill(5);
    const data = mlDsaSigData(key, msg);
    expect(data).toHaveLength(1952 + 3309);
    expect(ml_dsa65.verify(data.slice(1952), msg, data.slice(0, 1952))).toBe(true);
    expect(mlDsaKeyHash(key.publicKey)).toHaveLength(32);
  });

  it("draws fresh random seeds", () => {
    expect(toHex(newSeed())).not.toBe(toHex(newSeed()));
  });
});
