import { defineConfig } from "vitest/config";

// Unit tests of the deployment scripts (no network), run from the repository root:
//   npx vitest run --config scripts/vitest.config.ts
export default defineConfig({
  test: { include: ["scripts/*.test.ts"] },
});
