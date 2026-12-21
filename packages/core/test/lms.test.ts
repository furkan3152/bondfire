import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { LmsKey, SIGNATURE_LEN, signatureLeaf, verify } from "../src/lms.ts";

const vector = JSON.parse(
  readFileSync(
    new URL(
      "../../../contracts/core/verifier-lms/test-vectors/rfc8554-tc2-top.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { public_key: string; message: string; signature: string };

const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// RFC 8554 Appendix F, Test Case 2, top-level tree (Appendix A private key
// generation): SEED and I as printed in the RFC.
const TC2_SEED = hex("558b8966c48ae9cb898b423c83443aae014a72f1b1ab5cc85cf1d892903b5439");
const TC2_ID = hex("d08fabd4a2091ff0a8cb4ed834e74534");

describe("LMS H10/W4", () => {
  const key = LmsKey.fromSeed(TC2_ID, TC2_SEED);

  it("reproduces the RFC 8554 test case 2 public key from its seed", () => {
    expect(toHex(key.publicKey())).toBe(vector.public_key);
  });

  it("reproduces the RFC 8554 signature byte for byte given its randomizer", () => {
    const rfc = hex(vector.signature);
    const c = rfc.slice(8, 40);
    const sig = key.sign(3, hex(vector.message), c);
    expect(toHex(sig)).toBe(vector.signature);
    expect(sig.length).toBe(SIGNATURE_LEN);
    expect(signatureLeaf(sig)).toBe(3);
  });

  it("verifies the RFC signature and rejects any changed byte", () => {
    const pk = hex(vector.public_key);
    const msg = hex(vector.message);
    const sig = hex(vector.signature);
    expect(verify(pk, msg, sig)).toBe(true);
    for (const i of [0, 3, 9, 40, 1000, 2183, 2190, 2507]) {
      const bad = sig.slice();
      bad[i] = (bad[i] ?? 0) ^ 1;
      expect(verify(pk, msg, bad)).toBe(false);
    }
    const otherMsg = msg.slice();
    otherMsg[0] = (otherMsg[0] ?? 0) ^ 1;
    expect(verify(pk, otherMsg, sig)).toBe(false);
  });

  it("signs any leaf, and each signature verifies only for its message", () => {
    const pk = key.publicKey();
    for (const q of [0, 1, 991, 992, 1023]) {
      const msg = new TextEncoder().encode(`message ${q}`);
      const sig = key.sign(q, msg);
      expect(verify(pk, msg, sig)).toBe(true);
      expect(verify(pk, new TextEncoder().encode("other"), sig)).toBe(false);
    }
  });

  it("signs the same leaf and message to the same bytes (a retry reveals nothing new)", () => {
    const pk = key.publicKey();
    const msg = new TextEncoder().encode("proof of possession");
    const once = key.sign(0, msg);
    expect(toHex(key.sign(0, msg))).toBe(toHex(once));
    expect(verify(pk, msg, once)).toBe(true);
    // C = H(I || u32(q) || 0xFFFD || 0xFF || SEED || message), modelled on RFC 8554 Appendix A.
    const c = createHash("sha256")
      .update(TC2_ID)
      .update(Uint8Array.of(0, 0, 0, 0, 0xff, 0xfd, 0xff))
      .update(TC2_SEED)
      .update(msg)
      .digest();
    expect(toHex(once.slice(8, 40))).toBe(c.toString("hex"));
    // Another message or another leaf gives another randomizer.
    const other = key.sign(0, new TextEncoder().encode("another message"));
    expect(toHex(other.slice(8, 40))).not.toBe(toHex(once.slice(8, 40)));
    expect(toHex(key.sign(1, msg).slice(8, 40))).not.toBe(toHex(once.slice(8, 40)));
  });

  it("refuses leaves outside 0..1023 and malformed inputs", () => {
    expect(() => key.sign(1024, new Uint8Array())).toThrow();
    expect(() => key.sign(-1, new Uint8Array())).toThrow();
    expect(() => LmsKey.fromSeed(new Uint8Array(15), TC2_SEED)).toThrow();
    expect(verify(new Uint8Array(55), new Uint8Array(), hex(vector.signature))).toBe(false);
    expect(verify(hex(vector.public_key), new Uint8Array(), new Uint8Array(2507))).toBe(false);
  });
});

describe("ts-signer vectors the LMS verifier contract accepts", () => {
  // contracts/core/verifier-lms/test-vectors/ts-signer.json is what the
  // contract test `lms_accepts_ts_signer_vectors` verifies. It must be what
  // this signer produces today, from the generator's fixed inputs
  // (test-vectors/generate-ts-signer-vectors.ts), byte for byte.
  const file = JSON.parse(
    readFileSync(
      new URL("../../../contracts/core/verifier-lms/test-vectors/ts-signer.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, string | number>;
  const label = (s: string) => Uint8Array.from(createHash("sha256").update(s).digest());

  it("ts-signer.json equals the output of packages/core/src/lms.ts", () => {
    const key = LmsKey.fromSeed(
      label("bondfire/test-vector/lms/I").slice(0, 16),
      label("bondfire/test-vector/lms/SEED"),
    );
    const vectors: [number, Uint8Array][] = [0, 1, 2, 511, 991, 992, 1023].map((q) => [
      q,
      label(`bondfire/test-vector/lms/message/${String(q)}`),
    ]);
    vectors.push([3, new Uint8Array(0)]);
    const expected: Record<string, string | number> = {
      generator: "packages/core/src/lms.ts LmsKey, LMS_SHA256_M32_H10 / LMOTS_SHA256_N32_W4",
      public_key: toHex(key.publicKey()),
      count: vectors.length,
    };
    vectors.forEach(([q, message], i) => {
      expected[`q_${String(i)}`] = q;
      expected[`message_${String(i)}`] = toHex(message);
      expected[`signature_${String(i)}`] = toHex(
        key.sign(q, message, label(`bondfire/test-vector/lms/c/${String(i)}`)),
      );
    });
    expect(file).toEqual(expected);
  });
});
