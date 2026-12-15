import { defineConfig, devices } from "@playwright/test";

// With PRACTICE_URL (the testnet service, which serves this app and the
// practice routes) the whole judge path runs; without it the static build
// is served by `vite preview` and the keeper steps are skipped.
const practice = process.env["PRACTICE_URL"];

export default defineConfig({
  testDir: "e2e",
  timeout: 15 * 60_000,
  expect: { timeout: 60_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: practice ?? "http://localhost:4173",
    trace: "off",
    acceptDownloads: true,
  },
  projects: [{ name: "pixel-7", use: { ...devices["Pixel 7"] } }],
  ...(practice
    ? {}
    : {
        webServer: {
          command: "npx vite preview --port 4173 --strictPort",
          url: "http://localhost:4173",
          reuseExistingServer: true,
        },
      }),
});
