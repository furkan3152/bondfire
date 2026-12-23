import { defineConfig, devices } from "@playwright/test";

// With PRACTICE_URL (the testnet service, which serves this app and the
// practice routes) the whole camp flow runs; without it the static build
// is served by `vite preview` and the keeper steps are skipped.
const practice = process.env["PRACTICE_URL"];

export default defineConfig({
  testDir: "e2e",
  timeout: 15 * 60_000,
  expect: { timeout: 60_000 },
  retries: 0,
  // One camp at a time: both projects share the testnet pool.
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: practice ?? "http://localhost:4173",
    trace: "off",
    acceptDownloads: true,
  },
  // One column on a phone; the camp and the desk side by side on a desktop.
  projects: [
    { name: "pixel-7", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  ],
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
