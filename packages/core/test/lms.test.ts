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

  it("refuses leaves outside 0..1023 and malformed inputs", () => {
    expect(() => key.sign(1024, new Uint8Array())).toThrow();
    expect(() => key.sign(-1, new Uint8Array())).toThrow();
    expect(() => LmsKey.fromSeed(new Uint8Array(15), TC2_SEED)).toThrow();
    expect(verify(new Uint8Array(55), new Uint8Array(), hex(vector.signature))).toBe(false);
    expect(verify(hex(vector.public_key), new Uint8Array(), new Uint8Array(2507))).toBe(false);
  });
});
