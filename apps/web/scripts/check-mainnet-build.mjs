#!/usr/bin/env node
// Builds the web app for mainnet and checks that it carries nothing of the
// practice site and no wallet kit: the gift page shares the origin that holds
// the owner's keys. Before the mainnet deploy there is no config/mainnet.json;
// the check then builds from a "check-only" stand-in (testnet contract IDs,
// the pinned mainnet assets), which no other build accepts. The stand-in and
// the build go to a temporary directory: nothing is written to the checkout.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../../../", import.meta.url);
const json = (name) => JSON.parse(readFileSync(new URL(name, root), "utf8"));
const temp = mkdtempSync(join(tmpdir(), "bondfire-mainnet-check-"));
const env = { ...process.env, VITE_NETWORK: "mainnet" };
delete env.VITE_DEPLOYMENT;

function writeStandIn() {
  const { contracts, agent, wasm } = json("config/testnet.json");
  const { usdc, ustry, pool, maxWeeklyLimit } = json("config/mainnet-inputs.json");
  const assets = {
    usdc: usdc.sac,
    usdcIssuer: usdc.issuer,
    ustry: ustry.sac,
    ustryIssuer: ustry.issuer,
    ustryLabel: "USTRY (Etherfuse)",
  };
  delete contracts.pustry;
  const file = join(temp, "stand-in.json");
  const record = { network: "mainnet", status: "check-only", contracts, assets, pool, agent, wasm };
  writeFileSync(file, JSON.stringify({ ...record, maxWeeklyLimit }));
  return file;
}

try {
  if (!existsSync(new URL("config/mainnet.json", root))) env.VITE_DEPLOYMENT = writeStandIn();
  const out = join(temp, "dist");
  const dist = pathToFileURL(`${out}/`);
  const build = spawnSync(
    "npx",
    ["vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "warn"],
    {
      cwd: fileURLToPath(new URL("apps/web/", root)),
      env,
      stdio: "inherit",
    },
  );
  if (build.status !== 0) throw new Error("the mainnet build failed");

  const forbidden =
    /play money|practice account|free test money|the bot is hacked|hacked bot|on this practice site|rogue keeper|pUSTRY|\/api\/practice|friendbot is|friendbot plays|friendbot did/i;
  // The landing links to the practice site; these two texts are the link and its description.
  const link = [/(?<=otherSite:.)Play money/, /Try the same app on testnet, with play money/];
  const walletKit =
    /StellarWalletsKit|stellar-wallets-kit|creit\.tech|swk-|albedo|xbull|metamask|connect a wallet/i;
  const problems = [];
  const files = readdirSync(dist, { recursive: true }).filter((f) => /\.(js|html|css)$/.test(f));
  for (const file of files) {
    const text = link.reduce(
      (t, allowed) => t.replace(allowed, ""),
      readFileSync(new URL(file, dist), "utf8"),
    );
    for (const found of [forbidden.exec(text), walletKit.exec(text)]) {
      if (!found) continue;
      problems.push(`${file}: ${text.slice(Math.max(0, found.index - 60), found.index + 60)}`);
    }
  }
  const all = files.map((f) => readFileSync(new URL(f, dist), "utf8")).join("");
  if (!all.includes("MAIN · real money")) problems.push("the network badge is missing");
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else
    console.log(
      `mainnet build: ${files.length} files, nothing of the practice site, no wallet kit`,
    );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
