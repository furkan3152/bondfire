import { readFileSync } from "node:fs";
import {
  Address,
  Networks,
  buildAuthorizationEntryPreimage,
  hash,
  inspectAuthEntry,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import {
  authDigest,
  authPayload,
  countInvocations,
  entrySignaturePayload,
  signVaultEntry,
} from "../src/auth.ts";

const vectors = JSON.parse(
  readFileSync(new URL("./fixtures/auth-vectors.json", import.meta.url), "utf8"),
) as Record<string, string>;
const v = (k: string): string => {
  const value = vectors[k];
  if (value === undefined) throw new Error(`missing ${k}`);
  return value;
};
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("OpenZeppelin auth encoding (same bytes as the Rust types)", () => {
  it("auth digest", () => {
    expect(toHex(authDigest(v("account"), new Uint8Array(32).fill(7), [1, 2]))).toBe(
      v("digest_rules_1_2"),
    );
  });

  it("AuthPayload with sorted signers", () => {
    const payload = authPayload(
      [
        {
          verifier: v("verifier_b"),
          keyData: new Uint8Array(4).fill(2),
          sigData: new Uint8Array(3).fill(0xbb),
        },
        {
          verifier: v("verifier_a"),
          keyData: new Uint8Array(4).fill(9),
          sigData: new Uint8Array(3).fill(0xa9),
        },
        {
          verifier: v("verifier_a"),
          keyData: new Uint8Array(4).fill(1),
          sigData: new Uint8Array(3).fill(0xa1),
        },
      ],
      [0],
    );
    expect(payload.toXdr("hex")).toBe(v("auth_payload_xdr"));
  });

  it("rejects a non-contract verifier", () => {
    expect(() =>
      authPayload(
        [
          {
            verifier: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
            keyData: new Uint8Array(1),
            sigData: new Uint8Array(1),
          },
          { verifier: v("verifier_a"), keyData: new Uint8Array(1), sigData: new Uint8Array(1) },
        ],
        [0],
      ),
    ).toThrow(/not a contract/);
  });
});

function invocation(
  fn: string,
  subs: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(v("account")).toScAddress(),
        functionName: fn,
        args: [],
      }),
    ),
    subInvocations: subs,
  });
}

function entry(root: xdr.SorobanAuthorizedInvocation, v2 = false): xdr.SorobanAuthorizationEntry {
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(v("account")).toScAddress(),
    nonce: 42n,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials: v2
      ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds)
      : xdr.SorobanCredentials.sorobanCredentialsAddress(creds),
    rootInvocation: root,
  });
}

describe("signVaultEntry", () => {
  const swap = invocation("swap", [invocation("transfer")]);

  it("counts invocations in pre-order", () => {
    expect(countInvocations(swap)).toBe(2);
    expect(
      countInvocations(invocation("a", [invocation("b", [invocation("c")]), invocation("d")])),
    ).toBe(4);
  });

  for (const v2 of [false, true]) {
    it(`signs the digest of the host payload and stores the AuthPayload (${v2 ? "v2" : "legacy"} credentials)`, async () => {
      let signed: Uint8Array | undefined;
      const unsigned = entry(swap, v2);
      const out = await signVaultEntry(unsigned, {
        networkPassphrase: Networks.TESTNET,
        expirationLedger: 1234,
        ruleIds: [1, 2],
        sign: (digest) => {
          signed = digest;
          return [
            {
              verifier: v("verifier_a"),
              keyData: new Uint8Array([1]),
              sigData: new Uint8Array([2]),
            },
          ];
        },
      });
      const info = inspectAuthEntry(out);
      expect(info.signatureExpirationLedger).toBe(1234);
      expect(info.address).toBe(v("account"));

      const payload = hash(
        buildAuthorizationEntryPreimage(unsigned, 1234, Networks.TESTNET).toXdr(),
      );
      expect(toHex(entrySignaturePayload(out, Networks.TESTNET, 1234))).toBe(toHex(payload));
      expect(signed && toHex(signed)).toBe(toHex(authDigest(v("account"), payload, [1, 2])));
    });
  }

  it("refuses rule ids that do not match the invocation count", async () => {
    await expect(
      signVaultEntry(entry(swap), {
        networkPassphrase: Networks.TESTNET,
        expirationLedger: 1,
        ruleIds: [0],
        sign: () => [],
      }),
    ).rejects.toThrow(/2 invocations need 2 rule ids/);
  });
});
