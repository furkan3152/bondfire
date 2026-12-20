import { defineConfig } from "vitest/config";

// The web app's unit tests (the root config runs packages/*/test).
export default defineConfig({
  test: { include: ["test/**/*.test.ts"] },
});
