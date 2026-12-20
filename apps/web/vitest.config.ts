import { defineConfig } from "vitest/config";

// The web app's unit tests (the root config runs packages/*/test).
export default defineConfig({
  // The build-time network constant of vite.config.ts; the unit tests read testnet.
  define: { __NETWORK__: JSON.stringify("testnet") },
  test: { include: ["test/**/*.test.ts"] },
});
