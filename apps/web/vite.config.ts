import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

import { DeploymentRecordError, loadDeployment } from "./deployment.ts";

// One build per network (SPEC 3.7): VITE_NETWORK=testnet|mainnet. The
// testnet build carries the practice routes; the mainnet build does not.
const network = process.env["VITE_NETWORK"] ?? "testnet";
if (network !== "testnet" && network !== "mainnet") throw new Error(`VITE_NETWORK=${network}`);

/** The network's deployment record; VITE_DEPLOYMENT names another one (see loadDeployment). */
function deployment(): unknown {
  try {
    return loadDeployment(
      network === "mainnet" ? "mainnet" : "testnet",
      fileURLToPath(new URL("../..", import.meta.url)),
      process.env["VITE_DEPLOYMENT"],
    );
  } catch (error) {
    if (!(error instanceof DeploymentRecordError)) throw error;
    // One line instead of Vite's stack trace.
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

/**
 * Link previews need absolute addresses: the hosted testnet site's. A
 * mainnet build has no published address yet, so it gets no image tags.
 */
const SITE = network === "testnet" ? "https://bondfire-practice.onrender.com" : null;
const previewTags = (): Plugin => ({
  name: "preview-tags",
  transformIndexHtml: (_html, ctx) => {
    if (SITE === null) return [];
    const meta = (attrs: Record<string, string>) => ({
      tag: "meta",
      attrs,
      injectTo: "head" as const,
    });
    return [
      meta({
        property: "og:url",
        content: `${SITE}${ctx.path === "/gift.html" ? "/gift.html" : "/"}`,
      }),
      meta({ property: "og:image", content: `${SITE}/og.png` }),
      meta({ property: "og:image:alt", content: "A practice camp in the live testnet app" }),
      meta({ name: "twitter:card", content: "summary_large_image" }),
    ];
  },
});

export default defineConfig({
  plugins: [react(), previewTags()],
  define: { __NETWORK__: JSON.stringify(network), __DEPLOYMENT__: JSON.stringify(deployment()) },
  build: {
    outDir: "dist",
    target: "es2023",
    sourcemap: false,
    // Fonts stay files: the service's CSP allows fonts from 'self' only, not data: URLs.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    // Two pages: the owner app and the gift page (served from its own origin).
    rolldownOptions: { input: { app: "index.html", gift: "gift.html" } },
  },
  worker: { format: "es" },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
