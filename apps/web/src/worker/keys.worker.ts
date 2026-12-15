/// <reference lib="webworker" />
/**
 * The key worker (SPEC 3.8): the camp seed, the two post-quantum keys and
 * the entry key live here. The app asks for public keys and signatures over
 * digests it shows on the sign sheet; it never receives a secret, except the
 * seed itself for encrypted storage and the 24 words for the recovery file.
 */
import { Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  campSalt,
  entryKeypair,
  mlDsaKeyHash,
  mlDsaSigData,
  newSeed,
  ownerLms,
  ownerMlDsa,
  seedToWords,
  wordsToSeed,
  type LmsKey,
  type MlDsaKeyPair,
} from "@bondfire/core";

import type { Request, Response } from "./protocol.ts";

declare const __NETWORK__: "testnet" | "mainnet";
const network = __NETWORK__;

let seed: Uint8Array | null = null;
let mldsa: MlDsaKeyPair | null = null;
let lms: LmsKey | null = null;

function open(s: Uint8Array): Response {
  seed = s;
  mldsa = ownerMlDsa(s, network);
  // Builds the 1,024-leaf tree once; signing then needs no recomputation.
  lms = ownerLms(s, network);
  return {
    op: "public",
    info: {
      mldsaPublicKey: mldsa.publicKey,
      mldsaKeyHash: mlDsaKeyHash(mldsa.publicKey),
      lmsPublicKey: lms.publicKey(),
      entry: entryKeypair(s, network).publicKey(),
      salt: campSalt(s, network),
    },
  };
}

function need<T>(v: T | null): T {
  if (v === null) throw new Error("no camp key is open");
  return v;
}

function handle(req: Request): Response {
  switch (req.op) {
    case "create":
      return open(newSeed());
    case "load":
      return open(req.seed);
    case "fromWords":
      return open(wordsToSeed(req.words));
    case "words":
      return { op: "words", words: seedToWords(need(seed)) };
    case "seed":
      return { op: "seed", seed: need(seed) };
    case "signDigest":
      return {
        op: "sigs",
        mldsa: mlDsaSigData(need(mldsa), req.digest),
        lms: need(lms).sign(req.leaf, req.digest),
      };
    case "pop":
      // Proofs of possession use LMS leaf 0 (vault constructor).
      return {
        op: "sigs",
        mldsa: mlDsaSigData(need(mldsa), req.message),
        lms: need(lms).sign(0, req.message),
      };
    case "signTx": {
      const expected: string = network === "testnet" ? Networks.TESTNET : Networks.PUBLIC;
      if (req.passphrase !== expected) throw new Error("wrong network");
      const tx = TransactionBuilder.fromXdr(req.xdr, req.passphrase);
      tx.sign(entryKeypair(need(seed), network));
      return { op: "signedTx", xdr: tx.toXdr() };
    }
  }
}

self.onmessage = (event: MessageEvent<{ id: number; req: Request }>) => {
  const { id, req } = event.data;
  try {
    self.postMessage({ id, ok: true, res: handle(req) });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : "worker error",
    });
  }
};
