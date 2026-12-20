import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web app reads this build constant (apps/web/vite.config.ts sets it).
  define: { __NETWORK__: JSON.stringify("testnet") },
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/web/test/**/*.test.ts", "scripts/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/core/src/**"],
      // Network I/O only (RPC, Horizon, friendbot). It runs for real in
      // `npm run demo` against the testnet deployment (testnet workflow).
      // The entry wallet's chain I/O (entry/wallet.ts) is covered against an
      // in-memory ledger in packages/core/test/entry/wallet.test.ts.
      exclude: ["packages/core/src/chain.ts"],
      thresholds: { lines: 80 },
    },
  },
});
