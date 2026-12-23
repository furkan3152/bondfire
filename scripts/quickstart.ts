/**
 * Bondfire's contracts on a local Stellar network (Stellar Quickstart), with
 * no testnet and no secret:
 *
 *   docker run -d -p 8000:8000 stellar/quickstart --local
 *   npx tsx scripts/quickstart.ts
 *
 * What it runs on the local network, as real transactions except the three
 * refusals of steps 4 and 6, which are enforce-mode simulations:
 * 1. checks the network's protocol: the ML-DSA-65 verifier calls the ML-DSA
 *    host function of protocol 30, so an older network stops here;
 * 2. uploads the seven committed release wasm and checks each hash the
 *    network returns against wasm/SHA256SUMS;
 * 3. deploys the two verifiers, the swap guard, the spending-limit policy,
 *    pUSTRY, a local USDC (a classic asset of a throwaway issuer, with its
 *    Stellar Asset Contract) and the factory;
 * 4. asks the factory, in simulation, to deploy a camp whose ML-DSA proof of
 *    possession has one byte flipped, and requires the refusal: the ML-DSA
 *    host function fails and the host aborts the call (it reports
 *    Error(Context, InvalidAction)); step 5 then deploys with the same LMS
 *    proof and a correct ML-DSA proof;
 * 5. deploys a camp with real ML-DSA-65 and LMS proofs of possession and
 *    sweeps local USDC into it;
 * 6. requires the camp to refuse, in enforce-mode simulation, a transfer
 *    signed by the owner's ML-DSA key alone and one signed with a stranger's
 *    ML-DSA key plus the owner's LMS key;
 * 7. takes USDC out of the camp, signed by the owner's two keys (rule 0).
 *
 * Not covered here: the keeper's pass, the keeper buy and the rogue keeper.
 * They need the pUSTRY/USDC pool (the pass reads its reserves), and there is
 * no Aquarius router or pool on a local network. The factory's `pool` field
 * names the deployer account, so no swap can run. `npm run demo` covers
 * those steps on testnet.
 *
 * `BONDFIRE_LOCAL_URL` overrides the Quickstart URL (default
 * http://localhost:8000).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import { signVaultEntry } from "../packages/core/src/auth.ts";
import {
  SimulationError,
  calls,
  deployCamp,
  nextLeaf,
  ownerSigner,
  popMessage,
  predictCamp,
  prepareCampCall,
  submitCampCall,
  type CampConfig,
  type EntrySigner,
  type OwnerKeys,
} from "../packages/core/src/camp.ts";
import { Chain, retryRpc } from "../packages/core/src/chain.ts";
import {
  campSalt,
  entryKeypair,
  mlDsaKeyHash,
  mlDsaSigData,
  newSeed,
  ownerLms,
  ownerMlDsa,
} from "../packages/core/src/keys.ts";
import { addr, bytes, i128, str, struct, u32 } from "../packages/core/src/scval.ts";
import { isTransportError } from "./cli.ts";

const URL_BASE = process.env["BONDFIRE_LOCAL_URL"] ?? "http://localhost:8000";
const ML_DSA_PROTOCOL = 30;
const UNIT = 10_000_000n;
// The refusals step 4 and 6 must see. An invalid ML-DSA signature makes the
// host function fail, and the host then aborts the invocation; a camp whose
// rule 0 is not satisfied answers SmartAccountError::UnvalidatedContext of
// OpenZeppelin stellar-accounts 0.8 (code 3002).
const INVALID_ML_DSA = "Error(Context, InvalidAction)";
const NOT_AUTHORIZED = "Error(Contract, #3002)";
const ROOT = new URL("..", import.meta.url).pathname;
const WASM_NAMES = [
  "bondfire_verifier_ml_dsa_65",
  "bondfire_verifier_lms",
  "bondfire_swap_guard",
  "multisig_spending_limit_policy_example",
  "bondfire_vault",
  "bondfire_factory",
  "bondfire_practice_token",
] as const;

// Quickstart serves plain HTTP on localhost.
const chain = new Chain(
  {
    // The key derivation labels only know testnet and mainnet; the local
    // keys are throwaway and use the testnet label.
    name: "testnet",
    passphrase: Networks.STANDALONE,
    rpcUrl: `${URL_BASE}/rpc`,
    horizonUrl: URL_BASE,
    friendbotUrl: `${URL_BASE}/friendbot`,
  },
  { allowHttp: true },
);

const say = (step: string, detail = "") =>
  process.stdout.write(`${step}${detail ? `  ${detail}` : ""}\n`);

function sums(): Map<string, string> {
  const text = readFileSync(join(ROOT, "wasm", "SHA256SUMS"), "utf8");
  return new Map(
    text
      .trim()
      .split("\n")
      .map((line) => {
        const [hash = "", file = ""] = line.split(/\s+/);
        return [file.replace(/\.wasm$/, ""), hash];
      }),
  );
}

async function classic(source: Keypair, ops: ReturnType<typeof Operation.payment>[]) {
  const account = await retryRpc("loadAccount", () =>
    chain.horizon.loadAccount(source.publicKey()),
  );
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  }).setTimeout(120);
  for (const op of ops) builder.addOperation(op);
  const tx = builder.build();
  tx.sign(source);
  // The same signed transaction lands once at most, so a busy Horizon is asked again.
  return (await retryRpc("submitTransaction", () => chain.horizon.submitTransaction(tx))).hash;
}

async function balance(token: string, holder: string): Promise<bigint> {
  return (await chain.read(token, "balance", [addr(holder)])) as bigint;
}

/**
 * Runs `attempt`, which must be refused with the reason `expected`, and
 * returns that reason. The reason is the contract error (e.g.
 * "Error(Contract, #3002)") or, for a host failure such as an invalid ML-DSA
 * signature, the innermost host error. Any other failure, or a different
 * reason, is thrown, so an unrelated error never counts as the refusal.
 */
async function refused(
  what: string,
  expected: string,
  attempt: () => Promise<unknown>,
): Promise<string> {
  let reason: string | undefined;
  try {
    await attempt();
  } catch (error) {
    if (error instanceof SimulationError && error.contractCode !== null) {
      reason = `Error(Contract, #${String(error.contractCode)})`;
    } else {
      const text = error instanceof SimulationError ? error.detail : String(error);
      const reasons = [...text.matchAll(/Error\((\w+), (#?\w+)\)/g)].map((m) => m[0]);
      // A failed ML-DSA host function aborts the invocation: the host then
      // reports only Error(Context, InvalidAction), with no contract error.
      reason =
        reasons.find((r) => r.startsWith("Error(Contract")) ??
        reasons.find((r) => !r.startsWith("Error(Context")) ??
        reasons[0];
      if (reason === undefined) throw error;
    }
    if (reason !== expected) {
      throw new Error(`${what}: refused with ${reason}, expected ${expected}`, { cause: error });
    }
    return reason;
  }
  throw new Error(`${what}: the contracts accepted it`);
}

async function main(): Promise<void> {
  // 1. Protocol.
  const network = await chain.rpc.getNetwork();
  if (network.passphrase !== (Networks.STANDALONE as string)) {
    throw new Error(`${URL_BASE} is not a local network (${network.passphrase})`);
  }
  const protocol = Number(network.protocolVersion);
  if (protocol < ML_DSA_PROTOCOL) {
    throw new Error(
      `the local network runs protocol ${protocol}; the ML-DSA-65 verifier needs the ML-DSA host function of protocol ${ML_DSA_PROTOCOL}`,
    );
  }
  say("local network", `${URL_BASE}, protocol ${protocol}`);

  const deployer = Keypair.random();
  await chain.friendbot(deployer.publicKey());
  const me = deployer.publicKey();

  // 2. Wasm, checked against wasm/SHA256SUMS.
  const expected = sums();
  const hashes: Record<string, string> = {};
  for (const name of WASM_NAMES) {
    const wasm = new Uint8Array(readFileSync(join(ROOT, "wasm", `${name}.wasm`)));
    const local = createHash("sha256").update(wasm).digest("hex");
    if (local !== expected.get(name)) throw new Error(`wasm/${name}.wasm is not in SHA256SUMS`);
    const uploaded = await chain.uploadWasm(deployer, wasm);
    if (uploaded !== local) throw new Error(`${name}: network returned ${uploaded}`);
    hashes[name] = uploaded;
    say("uploaded", `${name} ${uploaded}`);
  }
  const h = (name: (typeof WASM_NAMES)[number]): string => hashes[name] ?? "";

  // 3. Shared contracts, local USDC and the factory.
  const mldsaVerifier = await chain.deploy(deployer, h("bondfire_verifier_ml_dsa_65"), []);
  const lmsVerifier = await chain.deploy(deployer, h("bondfire_verifier_lms"), []);
  const swapGuard = await chain.deploy(deployer, h("bondfire_swap_guard"), []);
  const spendingLimit = await chain.deploy(
    deployer,
    h("multisig_spending_limit_policy_example"),
    [],
  );
  const pUstry = await chain.deploy(deployer, h("bondfire_practice_token"), [
    str("Practice USTRY (local stand-in)"),
    str("pUSTRY"),
    i128(1_000_000n * UNIT),
    addr(me),
  ]);
  const issuer = Keypair.random();
  await chain.friendbot(issuer.publicKey());
  const usdcAsset = new Asset("USDC", issuer.publicKey());
  await chain.submitSoroban(issuer, Operation.createStellarAssetContract({ asset: usdcAsset }));
  const usdc = usdcAsset.contractId(chain.network.passphrase);
  const factory = await chain.deploy(deployer, h("bondfire_factory"), [
    bytes(Buffer.from(h("bondfire_vault"), "hex")),
    struct({
      mldsa_verifier: addr(mldsaVerifier),
      lms_verifier: addr(lmsVerifier),
      spending_limit: addr(spendingLimit),
      swap_guard: addr(swapGuard),
      // No pool on a local network (see the header): no swap can run.
      pool: addr(me),
      usdc: addr(usdc),
      ustry: addr(pUstry),
      usdc_idx: u32(0),
      ustry_idx: u32(1),
      max_weekly_limit: i128(100n * UNIT),
    }),
  ]);
  say(
    "deployed",
    JSON.stringify({ factory, mldsaVerifier, lmsVerifier, swapGuard, spendingLimit, pUstry, usdc }),
  );
  const camp: CampConfig = {
    factory,
    mldsaVerifier,
    lmsVerifier,
    pool: me,
    usdc,
    ustry: pUstry,
    usdcIdx: 0,
    ustryIdx: 1,
  };

  // 4. A forged ML-DSA proof of possession is refused.
  const seed = newSeed();
  const keys: OwnerKeys = { mldsa: ownerMlDsa(seed, "testnet"), lms: ownerLms(seed, "testnet") };
  const salt = campSalt(seed, "testnet");
  const predicted = await predictCamp(chain, factory, keys, salt);
  const keyHash = mlDsaKeyHash(keys.mldsa.publicKey);
  const message = popMessage(chain.network.passphrase, predicted, keyHash, keys.lms.publicKey());
  const forged = mlDsaSigData(keys.mldsa, message);
  forged[forged.length - 1] = (forged[forged.length - 1] ?? 0) ^ 1;
  const popRefusal = await refused("forged ML-DSA proof of possession", INVALID_ML_DSA, () =>
    chain.read(factory, "deploy", [
      bytes(keyHash),
      bytes(keys.lms.publicKey()),
      bytes(forged),
      bytes(keys.lms.sign(0, message)),
      bytes(salt),
    ]),
  );
  say("forged ML-DSA proof refused", popRefusal);

  // 5. The camp, with real proofs, and local USDC swept into it.
  const entry = entryKeypair(seed, "testnet");
  await chain.friendbot(entry.publicKey());
  await classic(entry, [Operation.changeTrust({ asset: usdcAsset })]);
  await classic(issuer, [
    Operation.payment({ destination: entry.publicKey(), asset: usdcAsset, amount: "50" }),
  ]);
  const { camp: vault, result: deployed } = await deployCamp(chain, entry, factory, keys, salt);
  say("camp deployed", `${vault} (ML-DSA-65 and LMS proofs, tx ${deployed.hash})`);
  const held = await balance(usdc, entry.publicKey());
  await chain.invoke(entry, usdc, "transfer", [addr(entry.publicKey()), addr(vault), i128(held)]);
  say("swept into the camp", `${held} USDC base units`);

  // 6. One owner key is not enough, and a stranger's ML-DSA key is not the owner's.
  const out = calls.transfer(usdc, vault, entry.publicKey(), 10n * UNIT);
  const stranger = ml_dsa65.keygen(crypto.getRandomValues(new Uint8Array(32)));
  const leaf = await nextLeaf(chain, vault);
  const onlyMlDsa: EntrySigner = (e, latest) =>
    signVaultEntry(e, {
      networkPassphrase: chain.network.passphrase,
      expirationLedger: latest + 36,
      ruleIds: [0],
      sign: (digest) => [
        {
          verifier: mldsaVerifier,
          keyData: mlDsaKeyHash(keys.mldsa.publicKey),
          sigData: mlDsaSigData(keys.mldsa, digest),
        },
      ],
    });
  const strangerAndLms: EntrySigner = (e, latest) =>
    signVaultEntry(e, {
      networkPassphrase: chain.network.passphrase,
      expirationLedger: latest + 36,
      ruleIds: [0],
      sign: (digest) => [
        {
          verifier: mldsaVerifier,
          keyData: mlDsaKeyHash(stranger.publicKey),
          sigData: mlDsaSigData(stranger, digest),
        },
        {
          verifier: lmsVerifier,
          keyData: keys.lms.publicKey(),
          sigData: keys.lms.sign(leaf, digest),
        },
      ],
    });
  for (const [name, signer] of [
    ["owner's ML-DSA key alone", onlyMlDsa],
    ["stranger's ML-DSA key with the owner's LMS key", strangerAndLms],
  ] as const) {
    const reason = await refused(name, NOT_AUTHORIZED, () =>
      prepareCampCall(chain, entry.publicKey(), out, vault, signer),
    );
    say("camp refused a transfer", `${name}: ${reason}`);
  }

  // 7. Take out with both owner keys.
  const takeLeaf = await nextLeaf(chain, vault);
  const takeOut = await submitCampCall(
    chain,
    entry,
    out,
    vault,
    ownerSigner(chain, camp, keys, takeLeaf),
  );
  const left = await balance(usdc, vault);
  if (left !== held - 10n * UNIT)
    throw new Error(`camp holds ${left}, expected ${held - 10n * UNIT}`);
  say("taken out with the owner's two keys", `10 USDC, LMS leaf ${takeLeaf}, tx ${takeOut.hash}`);
  say(
    "done",
    "not covered locally: keeper's pass, keeper buy, rogue keeper (they need the pool; see npm run demo)",
  );
}

main().catch((err: unknown) => {
  if (isTransportError(err)) {
    process.stderr.write(
      `no local network at ${URL_BASE}: start Stellar Quickstart first (docker run -d -p 8000:8000 stellar/quickstart --local) and wait until it answers.\n`,
    );
    process.exit(1);
  }
  const detail =
    process.env["DEBUG"] && err instanceof Error ? (err.stack ?? err.message) : undefined;
  process.stderr.write(
    `local run failed: ${detail ?? (err instanceof Error ? err.message : String(err))}\n`,
  );
  process.exit(1);
});
