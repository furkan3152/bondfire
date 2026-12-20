import { readFileSync } from "node:fs";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  Address,
  Keypair,
  Networks,
  StrKey,
  inspectAuthEntry,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { authDigest, entrySignaturePayload } from "../src/auth.ts";
import {
  AGENT_AUTH_LEDGERS,
  DEPLOY_TRIES,
  OWNER_AUTH_LEDGERS,
  SimulationError,
  agentSigner,
  calls,
  deployCamp,
  diagnosticCodes,
  minOutFloor,
  ownerSigner,
  popMessage,
  type CampConfig,
} from "../src/camp.ts";
import { Chain, NETWORKS, type SorobanResult } from "../src/chain.ts";
import { TransactionFailedError } from "../src/entry/failure.ts";
import { mlDsaFromSeed, mlDsaKeyHash } from "../src/keys.ts";
import { struct, u32 } from "../src/scval.ts";
import { toHex } from "../src/hex.ts";
import { LmsKey, signatureLeaf, verify as lmsVerify } from "../src/lms.ts";

const vectors = JSON.parse(
  readFileSync(new URL("./fixtures/auth-vectors.json", import.meta.url), "utf8"),
) as Record<string, string>;
const v = (k: string): string => {
  const value = vectors[k];
  if (value === undefined) throw new Error(`missing ${k}`);
  return value;
};

const CAMP = v("account");
const config: CampConfig = {
  factory: CAMP,
  mldsaVerifier: v("verifier_a"),
  lmsVerifier: v("verifier_b"),
  pool: v("verifier_b"),
  usdc: v("verifier_a"),
  ustry: v("verifier_b"),
  usdcIdx: 0,
  ustryIdx: 1,
};
const chain = new Chain(NETWORKS.testnet);

function invocation(
  contract: string,
  fn: string,
  subs: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contract).toScAddress(),
        functionName: fn,
        args: [],
      }),
    ),
    subInvocations: subs,
  });
}

function unsignedEntry(root: xdr.SorobanAuthorizedInvocation): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: new Address(CAMP).toScAddress(),
        nonce: 7n,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: root,
  });
}

interface DecodedSigner {
  verifier: string;
  keyData: Uint8Array;
  sigData: Uint8Array;
}

function mapOf(v: xdr.ScVal | undefined): xdr.ScMapEntry[] {
  if (v?.type !== "scvMap" || v.map === null) throw new Error("expected a map");
  return v.map;
}
function vecOf(v: xdr.ScVal | undefined): xdr.ScVal[] {
  if (v?.type !== "scvVec" || v.vec === null) throw new Error("expected a vec");
  return v.vec;
}
function bytesOf(v: xdr.ScVal | undefined): Uint8Array {
  if (v?.type !== "scvBytes") throw new Error("expected bytes");
  return new Uint8Array(v.bytes.value);
}
function symOf(v: xdr.ScVal | undefined): string {
  if (v?.type !== "scvSymbol") throw new Error("expected a symbol");
  return v.sym.toString();
}

/** Reads the OpenZeppelin `AuthPayload` back out of a signed entry. */
function decodePayload(entry: xdr.SorobanAuthorizationEntry): {
  ruleIds: number[];
  signers: DecodedSigner[];
} {
  const [signer] = inspectAuthEntry(entry).signers;
  if (!signer) throw new Error("no signer node");
  const fields = new Map(mapOf(signer.rawSignature).map((e) => [symOf(e.key), e.val]));
  const ruleIds = vecOf(fields.get("context_rule_ids")).map((x) => {
    if (x.type !== "scvU32") throw new Error("expected u32");
    return x.u32;
  });
  const signers = mapOf(fields.get("signers")).map((e) => {
    const [tag, verifier, keyData] = vecOf(e.key);
    if (symOf(tag) !== "External" || verifier?.type !== "scvAddress") {
      throw new Error("not an external signer");
    }
    return {
      verifier: Address.fromScAddress(verifier.address).toString(),
      keyData: bytesOf(keyData),
      sigData: bytesOf(e.val),
    };
  });
  return { ruleIds, signers };
}

/** Splits the ML-DSA verifier's `public key || signature` and checks it. */
function mlDsaVerifies(sigData: Uint8Array, message: Uint8Array): boolean {
  const publicKey = sigData.slice(0, 1952);
  return ml_dsa65.verify(sigData.slice(1952), message, publicKey);
}

describe("popMessage", () => {
  it("matches the vault's pop_message (Rust fixture)", () => {
    const message = popMessage(
      v("pop_network_passphrase"),
      CAMP,
      Buffer.from(v("pop_mldsa_key_hash"), "hex"),
      Buffer.from(v("pop_lms_pk"), "hex"),
    );
    expect(toHex(message)).toBe(v("pop_message"));
  });

  it("binds the network", () => {
    const a = popMessage(Networks.TESTNET, CAMP, new Uint8Array(32), new Uint8Array(56));
    const b = popMessage(Networks.PUBLIC, CAMP, new Uint8Array(32), new Uint8Array(56));
    expect(toHex(a)).not.toBe(toHex(b));
  });
});

describe("owner and agent signers (real ML-DSA-65 and LMS)", () => {
  const owner = {
    mldsa: mlDsaFromSeed(new Uint8Array(32).fill(1)),
    lms: LmsKey.fromSeed(new Uint8Array(16).fill(2), new Uint8Array(32).fill(3)),
  };
  const agent = mlDsaFromSeed(new Uint8Array(32).fill(4));

  it("owner: rule 0 for every invocation, both keys sign the digest at the given leaf", async () => {
    const root = invocation(CAMP, "transfer", [invocation(config.usdc, "transfer")]);
    const unsigned = unsignedEntry(root);
    const out = await ownerSigner(chain, config, owner, 5)(unsigned, 1000);

    const info = inspectAuthEntry(out);
    expect(info.signatureExpirationLedger).toBe(1000 + OWNER_AUTH_LEDGERS);
    const { ruleIds, signers } = decodePayload(out);
    expect(ruleIds).toEqual([0, 0]);

    const digest = authDigest(
      CAMP,
      entrySignaturePayload(out, Networks.TESTNET, 1000 + OWNER_AUTH_LEDGERS),
      ruleIds,
    );
    const mldsa = signers.find((s) => s.verifier === config.mldsaVerifier);
    const lms = signers.find((s) => s.verifier === config.lmsVerifier);
    if (!mldsa || !lms) throw new Error("missing signer");
    expect(toHex(mldsa.keyData)).toBe(toHex(mlDsaKeyHash(owner.mldsa.publicKey)));
    expect(mlDsaVerifies(mldsa.sigData, digest)).toBe(true);
    expect(toHex(lms.keyData)).toBe(toHex(owner.lms.publicKey()));
    expect(signatureLeaf(lms.sigData)).toBe(5);
    expect(lmsVerify(lms.keyData, digest, lms.sigData)).toBe(true);

    // The signatures cover this entry only: another nonce gives another digest.
    const otherDigest = authDigest(CAMP, new Uint8Array(32), ruleIds);
    expect(lmsVerify(lms.keyData, otherDigest, lms.sigData)).toBe(false);
    expect(mlDsaVerifies(mldsa.sigData, otherDigest)).toBe(false);
  });

  it("agent: rules [buy, pay] and one ML-DSA signature", async () => {
    const root = invocation(config.pool, "swap", [invocation(config.usdc, "transfer")]);
    const out = await agentSigner(chain, config, agent, { buy: 3, pay: 4 })(
      unsignedEntry(root),
      50,
    );
    const { ruleIds, signers } = decodePayload(out);
    expect(ruleIds).toEqual([3, 4]);
    expect(signers).toHaveLength(1);
    const [only] = signers;
    if (!only) throw new Error("missing signer");
    expect(only.verifier).toBe(config.mldsaVerifier);
    expect(toHex(only.keyData)).toBe(toHex(mlDsaKeyHash(agent.publicKey)));
    const digest = authDigest(
      CAMP,
      entrySignaturePayload(out, Networks.TESTNET, 50 + AGENT_AUTH_LEDGERS),
      ruleIds,
    );
    expect(mlDsaVerifies(only.sigData, digest)).toBe(true);
  });

  it("agent: refuses a tree that is not exactly swap + transfer", async () => {
    const root = invocation(config.pool, "swap");
    await expect(
      agentSigner(chain, config, agent, { buy: 3, pay: 4 })(unsignedEntry(root), 50),
    ).rejects.toThrow(/1 invocations need 1 rule ids/);
  });
});

describe("call builders", () => {
  it("grant_keeper arguments in contract order", () => {
    const call = calls.grantKeeper(CAMP, new Uint8Array(32).fill(9), 100n, 1_100_000n, 77);
    expect(call.contract).toBe(CAMP);
    expect(call.method).toBe("grant_keeper");
    expect(call.args.map((a) => a.type)).toEqual(["scvBytes", "scvI128", "scvI128", "scvU32"]);
  });

  it("swap arguments use u32 indexes and u128 amounts", () => {
    const call = calls.swap(config, CAMP, 0, 1, 10n, 9n);
    expect(call.contract).toBe(config.pool);
    expect(call.args.map((a) => a.type)).toEqual([
      "scvAddress",
      "scvU32",
      "scvU32",
      "scvU128",
      "scvU128",
    ]);
  });

  it("update, revoke and transfer", () => {
    expect(calls.updateKeeper(CAMP, 1n, 2n, 3).args).toHaveLength(3);
    expect(calls.revokeKeeper(CAMP).args).toHaveLength(0);
    const t = calls.transfer(config.usdc, CAMP, CAMP, 5n);
    expect(t.method).toBe("transfer");
    expect(t.args[0] && Address.fromScVal(t.args[0]).toString()).toBe(CAMP);
  });
});

describe("struct", () => {
  it("sorts fields by key, as Soroban requires for contract types", () => {
    const val = struct({ b: u32(2), a: u32(1) });
    if (val.type !== "scvMap" || val.map === null) throw new Error("expected a map");
    expect(val.map.map((e) => (e.key.type === "scvSymbol" ? e.key.sym.toString() : ""))).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("minOutFloor (same rounding as the swap guard)", () => {
  it("rounds up", () => {
    // 10 USDC at a max price of 1.1 USDC per USTRY: 9.0909091 USTRY at least.
    expect(minOutFloor(100_000_000n, 11_000_000n)).toBe(90_909_091n);
    expect(minOutFloor(110_000_000n, 11_000_000n)).toBe(100_000_000n);
    expect(minOutFloor(1n, 10_000_000n)).toBe(1n);
  });
});

describe("simulation errors", () => {
  it("prefers the innermost contract code from diagnostic events", () => {
    const err = new SimulationError("HostError: Error(Auth, InvalidAction)\nmore", [5205, 3002]);
    expect(err.contractCode).toBe(5205);
    expect(err.message).toBe("rejected in simulation: HostError: Error(Auth, InvalidAction)");
  });

  it("falls back to the code in the host message", () => {
    expect(new SimulationError("HostError: Error(Contract, #5303)").contractCode).toBe(5303);
    expect(new SimulationError("HostError: Error(Budget, ExceededLimit)").contractCode).toBe(null);
  });

  it("reads contract error codes from diagnostic events", () => {
    const contractId = StrKey.decodeContract(CAMP);
    const event = (code: number) =>
      new xdr.DiagnosticEvent({
        inSuccessfulContractCall: false,
        event: new xdr.ContractEvent({
          ext: xdr.ExtensionPoint.v0(),
          contractId: new xdr.ContractId(contractId),
          type: xdr.ContractEventType.diagnostic,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: [
                xdr.ScVal.scvSymbol("error"),
                xdr.ScVal.scvError(xdr.ScError.sceContract(code)),
              ],
              data: xdr.ScVal.scvVoid(),
            }),
          ),
        }),
      });
    expect(diagnosticCodes([event(5202), event(3002), event(5202)])).toEqual([5202, 3002]);
  });
});

describe("deployCamp (real ML-DSA-65 and LMS, a factory double)", () => {
  const keys = {
    mldsa: mlDsaFromSeed(new Uint8Array(32).fill(5)),
    lms: LmsKey.fromSeed(new Uint8Array(16).fill(6), new Uint8Array(32).fill(7)),
  };
  const salt = new Uint8Array(32).fill(8);
  const FACTORY = config.mldsaVerifier;

  /**
   * The factory's `predict_address` and `deploy`: `deploy` fails with the
   * next entry of `failures` (a footprint miss unless given) and then
   * returns `deployed`.
   */
  function factory(failures: TransactionFailedError[] = [], deployed = CAMP) {
    const sent: Uint8Array[][] = [];
    const fake = {
      network: NETWORKS.testnet,
      read: (contract: string, method: string) =>
        contract === FACTORY && method === "predict_address"
          ? Promise.resolve(CAMP)
          : Promise.reject(new Error(`unexpected read ${method}`)),
      invoke: (_source: Keypair, contract: string, method: string, args: xdr.ScVal[]) => {
        if (contract !== FACTORY || method !== "deploy") throw new Error(`unexpected ${method}`);
        sent.push(args.map((a) => scValToNative(a) as Uint8Array));
        const failure = failures.shift();
        if (failure !== undefined) return Promise.reject(failure);
        return Promise.resolve<SorobanResult>({
          hash: "deploy",
          ledger: 1,
          returnValue: new Address(deployed).toScVal(),
        });
      },
    };
    return { fake, sent };
  }
  const miss = (n: number) => new TransactionFailedError(String(n).repeat(64), true);

  it("sends both proofs of possession over the camp's pop message, LMS at leaf 0", async () => {
    const { fake, sent } = factory();
    const out = await deployCamp(fake, Keypair.random(), FACTORY, keys, salt);
    expect(out.camp).toBe(CAMP);
    const [keyHash, lmsKey, mldsaPop, lmsPop, sentSalt] = sent[0] ?? [];
    if (!keyHash || !lmsKey || !mldsaPop || !lmsPop || !sentSalt) throw new Error("missing args");
    const message = popMessage(Networks.TESTNET, CAMP, keyHash, lmsKey);
    expect(toHex(keyHash)).toBe(toHex(mlDsaKeyHash(keys.mldsa.publicKey)));
    expect(toHex(lmsKey)).toBe(toHex(keys.lms.publicKey()));
    expect(mlDsaVerifies(mldsaPop, message)).toBe(true);
    expect(signatureLeaf(lmsPop)).toBe(0);
    expect(lmsVerify(lmsKey, message, lmsPop)).toBe(true);
    expect(toHex(sentSalt)).toBe(toHex(salt));
  });

  it("sends the same signed bytes again after a footprint miss; leaf 0 signs once", async () => {
    const { fake, sent } = factory([miss(1), miss(2)]);
    const missed: string[] = [];
    await deployCamp(fake, Keypair.random(), FACTORY, keys, salt, (m) => missed.push(m.hash));
    expect(sent).toHaveLength(DEPLOY_TRIES);
    const asHex = sent.map((args) => args.map(toHex));
    expect(asHex[1]).toEqual(asHex[0]);
    expect(asHex[2]).toEqual(asHex[0]);
    expect(missed).toEqual([miss(1).hash, miss(2).hash]);
  });

  it("stops after the last try, and at once on a failure that is not a footprint miss", async () => {
    const misses = Array.from({ length: DEPLOY_TRIES }, (_, i) => miss(i + 1));
    const last = misses.at(-1);
    const tooMany = factory(misses);
    await expect(deployCamp(tooMany.fake, Keypair.random(), FACTORY, keys, salt)).rejects.toBe(
      last,
    );
    expect(tooMany.sent).toHaveLength(DEPLOY_TRIES);

    const other = factory([new TransactionFailedError("f".repeat(64), false)]);
    await expect(deployCamp(other.fake, Keypair.random(), FACTORY, keys, salt)).rejects.toThrow(
      "ended FAILED",
    );
    expect(other.sent).toHaveLength(1);
  });

  it("refuses a camp at another address than the predicted one", async () => {
    const elsewhere = StrKey.encodeContract(Buffer.alloc(32, 9));
    const { fake } = factory([], elsewhere);
    await expect(deployCamp(fake, Keypair.random(), FACTORY, keys, salt)).rejects.toThrow(
      `factory deployed ${elsewhere}, expected ${CAMP}`,
    );
  });
});
