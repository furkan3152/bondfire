import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const testnet = readFileSync(new URL("../../config/testnet.json", import.meta.url), "utf8");
const sites = readFileSync(new URL("../../config/sites.json", import.meta.url), "utf8");

// The web app's unit tests on their own; the root config runs them too.
export default defineConfig({
  // The build-time constants of vite.config.ts; the unit tests read testnet.
  define: { __NETWORK__: JSON.stringify("testnet"), __DEPLOYMENT__: testnet, __SITES__: sites },
  test: { include: ["test/**/*.test.ts"] },
});
