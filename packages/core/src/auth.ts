/**
 * Signing a camp's Soroban authorization entry (SPEC 3.5).
 *
 * The host gives an account's `__check_auth` a 32-byte `signature_payload`,
 * the hash of the authorization entry. OpenZeppelin smart accounts then ask
 * every `External` signer to sign
 *
 *   sha256(XDR(AuthDigestPreimage { account, signature_payload, context_rule_ids }))
 *
 * and read the signatures from an `AuthPayload { context_rule_ids, signers }`
 * passed as the entry's credentials signature.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  Address,
  StrKey,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  hash,
  inspectAuthEntry,
  xdr,
} from "@stellar/stellar-sdk";

/** One `Signer::External(verifier, key_data)` with its signature. */
export interface ExternalSignature {
  verifier: string;
  keyData: Uint8Array;
  sigData: Uint8Array;
}

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const u32Vec = (ids: readonly number[]) => xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvU32(id)));

/** The `AuthDigestPreimage` struct as an `ScVal` (a map with sorted keys). */
export function authDigestPreimage(
  account: string,
  signaturePayload: Uint8Array,
  ruleIds: readonly number[],
): xdr.ScVal {
  if (signaturePayload.length !== 32) throw new Error("signature payload must be 32 bytes");
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("account"), val: new Address(account).toScVal() }),
    new xdr.ScMapEntry({ key: sym("context_rule_ids"), val: u32Vec(ruleIds) }),
    new xdr.ScMapEntry({
      key: sym("signature_payload"),
      val: xdr.ScVal.scvBytes(signaturePayload),
    }),
  ]);
}

/** The message every `External` signer of the account signs. */
export function authDigest(
  account: string,
  signaturePayload: Uint8Array,
  ruleIds: readonly number[],
): Uint8Array {
  return sha256(authDigestPreimage(account, signaturePayload, ruleIds).toXdr());
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

/**
 * The `AuthPayload` struct as an `ScVal`. Its signer map is sorted the way
 * the host orders `Signer::External(Address, Bytes)` keys: by verifier
 * contract id, then by key bytes.
 */
export function authPayload(
  signatures: readonly ExternalSignature[],
  ruleIds: readonly number[],
): xdr.ScVal {
  const sorted = [...signatures].sort((a, b) => {
    const byVerifier = compareBytes(contractIdBytes(a.verifier), contractIdBytes(b.verifier));
    return byVerifier !== 0 ? byVerifier : compareBytes(a.keyData, b.keyData);
  });
  const signers = sorted.map(
    (s) =>
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvVec([
          sym("External"),
          new Address(s.verifier).toScVal(),
          xdr.ScVal.scvBytes(s.keyData),
        ]),
        val: xdr.ScVal.scvBytes(s.sigData),
      }),
  );
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("context_rule_ids"), val: u32Vec(ruleIds) }),
    new xdr.ScMapEntry({ key: sym("signers"), val: xdr.ScVal.scvMap(signers) }),
  ]);
}

function contractIdBytes(contract: string): Uint8Array {
  if (!StrKey.isValidContract(contract))
    throw new Error(`verifier ${contract} is not a contract address`);
  return StrKey.decodeContract(contract);
}

/** Number of invocations in an authorization tree, in pre-order. */
export function countInvocations(invocation: xdr.SorobanAuthorizedInvocation): number {
  return 1 + invocation.subInvocations.reduce((n, sub) => n + countInvocations(sub), 0);
}

/**
 * The 32-byte payload the host passes to `__check_auth` for `entry` once its
 * expiration ledger is `expirationLedger`. Handles both the legacy and the
 * address-bound (CAP-71 v2) credential forms.
 */
export function entrySignaturePayload(
  entry: xdr.SorobanAuthorizationEntry,
  networkPassphrase: string,
  expirationLedger: number,
): Uint8Array {
  return hash(buildAuthorizationEntryPreimage(entry, expirationLedger, networkPassphrase).toXdr());
}

export interface SignEntryOptions {
  networkPassphrase: string;
  expirationLedger: number;
  /** Rule id for each invocation of the tree, in pre-order. */
  ruleIds: readonly number[];
  /** Produces the signatures over the digest. */
  sign: (digest: Uint8Array) => Promise<ExternalSignature[]> | ExternalSignature[];
}

/**
 * Signs a camp's authorization entry: the SDK sets the expiration ledger and
 * computes the host payload; this computes the digest the camp's signers
 * sign and stores the `AuthPayload` as the credentials signature. Returns a
 * signed copy.
 */
export async function signVaultEntry(
  entry: xdr.SorobanAuthorizationEntry,
  opts: SignEntryOptions,
): Promise<xdr.SorobanAuthorizationEntry> {
  const info = inspectAuthEntry(entry);
  if (info.address === null) throw new Error("the entry has no address credentials");
  const invocations = countInvocations(entry.rootInvocation);
  if (opts.ruleIds.length !== invocations) {
    throw new Error(
      `${invocations} invocations need ${invocations} rule ids, got ${opts.ruleIds.length}`,
    );
  }
  const account = info.address;
  return authorizeEntry(
    entry,
    async (_preimage, payload) => ({
      signatureScVal: authPayload(
        await opts.sign(authDigest(account, payload, opts.ruleIds)),
        opts.ruleIds,
      ),
    }),
    opts.expirationLedger,
    opts.networkPassphrase,
  );
}
