import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const testnet = readFileSync(new URL("../../config/testnet.json", import.meta.url), "utf8");

// The web app's unit tests (the root config runs packages/*/test).
export default defineConfig({
  // The build-time constants of vite.config.ts; the unit tests read testnet.
  define: { __NETWORK__: JSON.stringify("testnet"), __DEPLOYMENT__: testnet },
  test: { include: ["test/**/*.test.ts"] },
});
