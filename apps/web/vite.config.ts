import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

import { DeploymentRecordError, loadDeployment } from "./deployment.ts";

// One build per network: VITE_NETWORK=testnet|mainnet. The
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

/** Where the two hosted sites live; the landing of each links to the other. */
const SITES = JSON.parse(
  readFileSync(new URL("../../config/sites.json", import.meta.url), "utf8"),
) as { mainnet: string; practice: string };
/** Link previews need absolute addresses. */
const SITE = network === "testnet" ? SITES.practice : SITES.mainnet;
const previewTags = (): Plugin => ({
  name: "preview-tags",
  transformIndexHtml: (_html, ctx) => {
    const meta = (attrs: Record<string, string>) => ({
      tag: "meta",
      attrs,
      injectTo: "head" as const,
    });
    return [
      meta({
        property: "og:url",
        content: `${SITE}${ctx.path === "/index.html" ? "/" : ctx.path}`,
      }),
      meta({ property: "og:image", content: `${SITE}/og.png` }),
      meta({
        property: "og:image:alt",
        content: "The Bondfire app: a snowy camp at night with a cabin and a fire",
      }),
      meta({ name: "twitter:card", content: "summary_large_image" }),
    ];
  },
});

export default defineConfig({
  plugins: [react(), previewTags()],
  define: {
    __NETWORK__: JSON.stringify(network),
    __DEPLOYMENT__: JSON.stringify(deployment()),
    __SITES__: JSON.stringify(SITES),
  },
  build: {
    outDir: "dist",
    target: "es2023",
    sourcemap: false,
    // Fonts stay files: the service's CSP allows fonts from 'self' only, not data: URLs.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    // The owner app and the gift page; the feedback page is on the practice site only.
    rolldownOptions: {
      input: {
        app: "index.html",
        gift: "gift.html",
        ...(network === "testnet" ? { feedback: "feedback.html" } : {}),
      },
    },
  },
  worker: { format: "es" },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
