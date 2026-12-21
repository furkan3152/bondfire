/**
 * What the mainnet service may do, from its deployment record: before
 * `config/mainnet.json` exists it only publishes its public keys and a "not
 * open yet" page; with a complete record that names its own agent key it
 * serves the web app and runs the keeper loop. Unit-tested in
 * test/mainnet.test.ts.
 */
import { existsSync, readFileSync } from "node:fs";
import { loadConfig, type KeeperConfig } from "@bondfire/keeper";

import type { FeeState } from "./fee-guard.ts";

export type Deployment =
  | { state: "ready"; cfg: KeeperConfig }
  | { state: "none" | "incomplete" | "no_agent_key" | "other_agent_key" | "unreadable" };

/** The record under `root` (the repository), checked against the service's agent key hash. */
export function readDeployment(agentKeyHash: string, root: URL): Deployment {
  const file = new URL("config/mainnet.json", root);
  if (!existsSync(file)) return { state: "none" };
  try {
    const record = JSON.parse(readFileSync(file, "utf8")) as { status?: string; agent?: unknown };
    if (record.status !== "complete") return { state: "incomplete" };
    if (record.agent === undefined) return { state: "no_agent_key" };
    const cfg = loadConfig("mainnet", root);
    return cfg.agentKeyHash === agentKeyHash
      ? { state: "ready", cfg }
      : { state: "other_agent_key" };
  } catch {
    return { state: "unreadable" };
  }
}

/**
 * Whether the web app is served: also when the record names another agent
 * key than this service holds, because camp owners still need the app then.
 */
export function appOpen(state: Deployment["state"]): boolean {
  return state === "ready" || state === "other_agent_key";
}

/** Why the keeper buys nothing now, for /healthz; null when it may buy. */
export function notBuying(
  deployment: Deployment["state"],
  switchedOn: boolean,
  fees: FeeState | null,
): string | null {
  if (deployment !== "ready") return `deployment_${deployment}`;
  if (!switchedOn) return "switched_off";
  if (fees === "ok") return null;
  return `fee_payer_${fees ?? "unreadable"}`;
}

/** A whole or decimal XLM amount from the environment, in stroops. */
export function xlmSetting(name: string, value: string | undefined, fallback: bigint): bigint {
  const text = value?.trim();
  if (text === undefined || text === "") return fallback;
  if (!/^\d{1,6}(\.\d{1,7})?$/.test(text)) throw new Error(`${name} is not an XLM amount`);
  const [whole = "0", part = ""] = text.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(part.padEnd(7, "0"));
}

/** The page every path shows until the app is open. */
export const NOT_OPEN_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#0b1026" />
    <meta name="robots" content="noindex" />
    <title>Not open yet · Bondfire</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center;
        background: #0b1026; color: #f4e9d8; font: 18px/1.5 system-ui, sans-serif; }
      main { padding: 24px; text-align: center; max-width: 34em; }
      a { color: #ffb347; }
    </style>
  </head>
  <body>
    <main>
      <h1>Not open yet</h1>
      <p>Bondfire on Stellar mainnet is not open. Do not send money to any address for it.</p>
      <p>
        <a href="https://bondfire-practice.onrender.com">Try it on testnet</a> ·
        <a href="https://github.com/furkan3152/bondfire">Source</a>
      </p>
    </main>
  </body>
</html>
`;
