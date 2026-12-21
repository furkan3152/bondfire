#!/usr/bin/env node
// registry_matches_wasm_sums: read-only. Asks the Stellar Registry on testnet,
// starting from the root registry in config/testnet.json, for every Bondfire
// wasm and contract name recorded there, and fails unless
//
//   - the channel ("unverified") resolves to the recorded channel contract,
//   - fetch_hash(name, version) and current_version(name) of each published
//     wasm equal wasm/SHA256SUMS and the recorded version,
//   - each registered contract ID is one the deployment record names
//     (config/testnet.json `contracts` or `assets.ustry`), and
//     fetch_contract_id(name) returns it, and that contract runs the recorded
//     wasm file of wasm/SHA256SUMS.
//
// Every problem is reported as one FAIL line; each read is tried up to three
// times, so a single RPC failure does not fail the run.
//
// Simulation only: nothing is signed or sent. Usage: node scripts/check-registry.mjs
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Account,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

const RPC_URL = process.env.BONDFIRE_TESTNET_RPC ?? "https://soroban-testnet.stellar.org";
const ATTEMPTS = 3;
// Simulation needs a source account but never loads or charges it.
const SIM_SOURCE = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");

const config = JSON.parse(readFileSync(new URL("../config/testnet.json", import.meta.url), "utf8"));
const sums = new Map(
  readFileSync(new URL("../wasm/SHA256SUMS", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [hash, file] = line.split(/\s+/);
      return [file, hash];
    }),
);
const reg = config.registry;
if (!reg) {
  console.error("config/testnet.json has no registry record");
  process.exit(1);
}

const server = new rpc.Server(RPC_URL);

// One read first, without retries: a network that cannot be reached prints
// one line instead of a failure per check after every retry.
try {
  await server.getLatestLedger();
} catch {
  console.error(
    `could not reach ${new URL(RPC_URL).host}: nothing was checked. Check your network or proxy and run it again.`,
  );
  process.exit(1);
}
console.log(
  `note: "${reg.channel}/" is the Stellar Registry's prefix for names from publishers it has not reviewed; it is not a failed check.`,
);

async function simulate(contractId, method, args) {
  const tx = new TransactionBuilder(SIM_SOURCE, { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  return server.simulateTransaction(tx);
}

// Retries transport failures only; an answer from the contract, including an
// error such as "no such name", is final.
async function withRetry(what, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= ATTEMPTS)
        throw new Error(`${what}: ${error.message ?? error}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

async function read(contractId, method, ...args) {
  const sim = await withRetry(method, () => simulate(contractId, method, args));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method}: ${sim.error}`);
  return scValToNative(sim.result.retval);
}

const str = (s) => nativeToScVal(s, { type: "string" });
// "unverified/bondfire-vault" lives in the channel contract as "bondfire-vault".
const local = (name) => name.slice(reg.channel.length + 1);

const problems = [];
let checked = 0;
function expect(what, got, want) {
  checked++;
  if (got === want) console.log(`ok   ${what}: ${got}`);
  else problems.push(`${what}: got ${got}, expected ${want}`);
}
// Runs one check; a failed read becomes a FAIL line instead of ending the run.
async function check(what, fn) {
  try {
    await fn();
  } catch (error) {
    checked++;
    problems.push(`${what}: ${String(error.message ?? error).split("\n")[0]}`);
  }
}

await check(`root registry: ${reg.channel}`, async () =>
  expect(
    `root registry: ${reg.channel}`,
    await read(reg.root, "fetch_contract_id", str(reg.channel)),
    reg.channelContract,
  ),
);

for (const w of reg.wasms) {
  const want = sums.get(w.file);
  if (!want) {
    problems.push(`${w.file} is not in wasm/SHA256SUMS`);
    continue;
  }
  const what = `wasm ${w.name}@${w.version} (${w.file})`;
  await check(what, async () => {
    const hash = Buffer.from(
      await read(
        reg.channelContract,
        "fetch_hash",
        str(local(w.name)),
        nativeToScVal(w.version, { type: "string" }),
      ),
    ).toString("hex");
    expect(what, hash, want);
  });
  await check(`wasm ${w.name} current version`, async () =>
    expect(
      `wasm ${w.name} current version`,
      await read(reg.channelContract, "current_version", str(local(w.name))),
      w.version,
    ),
  );
}

const deployed = new Set([...Object.values(config.contracts), config.assets.ustry]);
for (const c of reg.contracts) {
  checked++;
  if (deployed.has(c.id))
    console.log(`ok   contract ${c.name} is in the deployment record: ${c.id}`);
  else
    problems.push(`contract ${c.name}: ${c.id} is not in config/testnet.json contracts or assets`);
  await check(`contract ${c.name}`, async () =>
    expect(
      `contract ${c.name}`,
      await read(reg.channelContract, "fetch_contract_id", str(local(c.name))),
      c.id,
    ),
  );
  await check(`contract ${c.name} runs ${c.file}`, async () => {
    const code = await withRetry("getContractWasmByContractId", () =>
      server.getContractWasmByContractId(c.id),
    );
    const onChain = createHash("sha256").update(code).digest("hex");
    expect(`contract ${c.name} runs ${c.file}`, onChain, sums.get(c.file));
  });
}

if (problems.length > 0) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
console.log(`registry matches wasm/SHA256SUMS and config/testnet.json (${checked} checks)`);
