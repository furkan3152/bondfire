import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const testnet = readFileSync(new URL("./config/testnet.json", import.meta.url), "utf8");
const sites = readFileSync(new URL("./config/sites.json", import.meta.url), "utf8");

export default defineConfig({
  // The web app reads these build constants (apps/web/vite.config.ts sets them).
  define: { __NETWORK__: JSON.stringify("testnet"), __DEPLOYMENT__: testnet, __SITES__: sites },
  test: {
    // LMS key generation hashes a full tree; under coverage on a small CI runner it passes 5 s.
    testTimeout: 60_000,
    include: ["packages/*/test/**/*.test.ts", "apps/web/test/**/*.test.ts", "scripts/*.test.ts"],
    coverage: {
      provider: "v8",
      // The shared library and the keeper, whose buys move a camp's money.
      include: ["packages/core/src/**", "packages/keeper/src/**"],
      exclude: [
        // Network I/O (RPC, Horizon, friendbot). It runs for real in
        // `npm run demo` against the testnet deployment (testnet workflow);
        // its pure parts (instruction margin, RPC retry, footprint miss)
        // are tested in packages/core/test/chain.test.ts. The entry
        // wallet's chain I/O (entry/wallet.ts) is covered against an
        // in-memory ledger in packages/core/test/entry/wallet.test.ts.
        "packages/core/src/chain.ts",
        // The keeper's process entry point: argument parsing and wiring of
        // the tested modules. The hosted service runs it, and its buy is
        // `submitBuy`, tested in packages/keeper/test/fee-payer.test.ts.
        "packages/keeper/src/cli.ts",
      ],
      thresholds: {
        lines: 80,
        "packages/keeper/src/**": { lines: 80 },
      },
    },
  },
});
