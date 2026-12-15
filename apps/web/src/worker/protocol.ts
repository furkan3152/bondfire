/** Messages between the app and the key worker. Secrets never leave the worker. */
export interface OwnerPublicInfo {
  mldsaPublicKey: Uint8Array;
  mldsaKeyHash: Uint8Array;
  lmsPublicKey: Uint8Array;
  entry: string;
  salt: Uint8Array;
}

export type Request =
  | { op: "create" }
  | { op: "load"; seed: Uint8Array }
  | { op: "fromWords"; words: string[] }
  | { op: "words" }
  | { op: "seed" }
  | { op: "signDigest"; digest: Uint8Array; leaf: number }
  | { op: "pop"; message: Uint8Array }
  | { op: "signTx"; xdr: string; passphrase: string };

export type Response =
  | { op: "public"; info: OwnerPublicInfo }
  | { op: "words"; words: string[] }
  | { op: "seed"; seed: Uint8Array }
  | { op: "sigs"; mldsa: Uint8Array; lms: Uint8Array }
  | { op: "signedTx"; xdr: string };
