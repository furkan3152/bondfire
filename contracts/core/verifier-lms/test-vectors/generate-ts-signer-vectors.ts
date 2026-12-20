// Generates ts-signer.json: LMS signatures made by the TypeScript signer the
// browser and keeper use (packages/core/src/lms.ts), so the contract test
// `lms_accepts_ts_signer_vectors` checks that the verifier accepts them.
//
// Run from the repository root:
//   npx tsx contracts/core/verifier-lms/test-vectors/generate-ts-signer-vectors.ts \
//     > contracts/core/verifier-lms/test-vectors/ts-signer.json
// The output is deterministic: fixed I, SEED, messages and randomizers.

import { createHash } from "node:crypto";

import { LmsKey, verify } from "../../../../packages/core/src/lms.ts";

const sha256 = (label: string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(label).digest());
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

const key = LmsKey.fromSeed(
  sha256("bondfire/test-vector/lms/I").slice(0, 16),
  sha256("bondfire/test-vector/lms/SEED"),
);
const publicKey = key.publicKey();

// The first leaves, the middle, the start of the vault's reserved band and
// the last leaf. Messages are 32-byte digests, as the vault signs, plus one
// empty message.
const leaves = [0, 1, 2, 511, 991, 992, 1023];
const fields: Record<string, string | number> = {
  generator: "packages/core/src/lms.ts LmsKey, LMS_SHA256_M32_H10 / LMOTS_SHA256_N32_W4",
  public_key: hex(publicKey),
  count: leaves.length + 1,
};
const vectors: [number, Uint8Array][] = leaves.map((q) => [
  q,
  sha256(`bondfire/test-vector/lms/message/${q}`),
]);
vectors.push([3, new Uint8Array(0)]);
vectors.forEach(([q, message], i) => {
  const signature = key.sign(q, message, sha256(`bondfire/test-vector/lms/c/${i}`));
  if (!verify(publicKey, message, signature)) throw new Error(`self-check failed at leaf ${q}`);
  fields[`q_${i}`] = q;
  fields[`message_${i}`] = hex(message);
  fields[`signature_${i}`] = hex(signature);
});

process.stdout.write(JSON.stringify(fields, null, 2) + "\n");
