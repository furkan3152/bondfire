/**
 * The mainnet service's two keys, made from two random secrets that Render
 * generates and keeps (`generateValue: true` in render.mainnet.yaml), so no
 * person ever types, copies or sees a key. Each key comes from its own
 * secret with HKDF-SHA256 and its own label; only the public parts leave
 * the process (`/healthz`, `/agent.pub`).
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { mlDsaFromSeed, toHex, type MlDsaKeyPair } from "@bondfire/core";
import { Keypair } from "@stellar/stellar-sdk";

const LABELS = {
  agent: "bondfire/v1/mainnet/service/agent-ml-dsa-65",
  feePayer: "bondfire/v1/mainnet/service/fee-payer-ed25519",
} as const;

/** Render's generated value is 32 random bytes in base64: 44 characters. */
const MIN_SECRET_CHARS = 43;

export interface ServiceKeys {
  agent: MlDsaKeyPair;
  /** sha256 of the agent's public key, hex: what a keeper's pass names. */
  agentKeyHash: string;
  feePayer: Keypair;
}

function derive(secret: string, label: string): Uint8Array {
  const utf8 = (text: string) => new TextEncoder().encode(text);
  return hkdf(sha256, utf8(secret), undefined, utf8(label), 32);
}

/** Derives both keys; the secrets' text is used as it is, without surrounding whitespace. */
export function serviceKeys(agentSecret: string, feePayerSecret: string): ServiceKeys {
  const secrets = [agentSecret.trim(), feePayerSecret.trim()] as const;
  if (secrets.some((s) => s.length < MIN_SECRET_CHARS)) {
    throw new Error(`a service secret is shorter than ${MIN_SECRET_CHARS} characters`);
  }
  if (secrets[0] === secrets[1]) throw new Error("the two service secrets are the same");
  const agent = mlDsaFromSeed(derive(secrets[0], LABELS.agent));
  return {
    agent,
    agentKeyHash: toHex(sha256(agent.publicKey)),
    feePayer: Keypair.fromRawEd25519Seed(derive(secrets[1], LABELS.feePayer)),
  };
}
