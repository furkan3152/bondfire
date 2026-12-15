import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// One build per network (SPEC 3.7): VITE_NETWORK=testnet|mainnet. The
// testnet build carries the practice routes; the mainnet build does not.
const network = process.env["VITE_NETWORK"] ?? "testnet";
if (network !== "testnet" && network !== "mainnet") throw new Error(`VITE_NETWORK=${network}`);

export default defineConfig({
  plugins: [react()],
  define: { __NETWORK__: JSON.stringify(network) },
  build: {
    outDir: "dist",
    target: "es2023",
    sourcemap: false,
    // Two pages: the owner app and the gift page (served from its own origin).
    rolldownOptions: { input: { app: "index.html", gift: "gift.html" } },
  },
  worker: { format: "es" },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
