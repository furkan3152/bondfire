// Generates noble-ml-dsa-65.json: one ML-DSA-65 key and signature made with
// @noble/post-quantum, the library the browser signer uses, so the contract
// test `mldsa_accepts_noble_signature` checks cross-implementation agreement.
//
// Run from an empty directory:
//   npm install --ignore-scripts @noble/post-quantum@0.8.0
//   node /path/to/generate-noble-vector.mjs > noble-ml-dsa-65.json
// The output is deterministic: fixed seed, fixed message, no extra entropy,
// empty context.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { createHash } from "node:crypto";

const hex = (b) => Buffer.from(b).toString("hex");
const seed = createHash("sha256").update("bondfire/test-vector/ml-dsa-65/seed").digest();
const message = createHash("sha256").update("bondfire/test-vector/ml-dsa-65/message").digest();
const { publicKey, secretKey } = ml_dsa65.keygen(new Uint8Array(seed));
const signature = ml_dsa65.sign(new Uint8Array(message), secretKey, { extraEntropy: false });
if (!ml_dsa65.verify(signature, new Uint8Array(message), publicKey)) throw new Error("self-check failed");

process.stdout.write(
  JSON.stringify(
    {
      generator: "@noble/post-quantum 0.8.0, ml_dsa65, extraEntropy false, empty context",
      message: hex(message),
      public_key: hex(publicKey),
      signature: hex(signature),
    },
    null,
    2,
  ) + "\n",
);
