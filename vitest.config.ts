import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/core/src/**"],
      // Network I/O only (RPC, Horizon, friendbot). It runs for real in
      // `npm run demo` against the testnet deployment (testnet workflow).
      exclude: ["packages/core/src/chain.ts"],
      thresholds: { lines: 80 },
    },
  },
});
