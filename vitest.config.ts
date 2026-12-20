import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/web/test/**/*.test.ts"],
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
