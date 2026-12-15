#!/usr/bin/env node
// npm audit of the run-time dependencies, failing on high or critical
// advisories, with reviewed exceptions (the npm counterpart of deny.toml).
import { execFileSync } from "node:child_process";

const EXCEPTIONS = [
  {
    id: "GHSA-mrhx-c7xc-m3w5",
    pkg: "zod",
    // zod 3.22.4 is pinned by @reown/appkit-wallet (WalletConnect), a fixed
    // dependency of Stellar Wallets Kit 2.8.0. Every zod 3.x is affected and
    // the fix exists only in 4.x, which appkit-wallet does not accept. The
    // gift page enables WalletConnect only with a Reown project ID, which is
    // not configured, so this code is never loaded; the gift page is a
    // separate origin that holds no keys.
    onlyUnder: "@reown/appkit-wallet",
  },
];

function run(args) {
  try {
    return execFileSync("npm", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    // npm audit and npm ls exit non-zero when they find something.
    return error.stdout;
  }
}

const report = JSON.parse(run(["audit", "--omit=dev", "--json"]));
const failures = [];
for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
  for (const via of v.via) {
    if (typeof via !== "object" || !["high", "critical"].includes(via.severity)) continue;
    const id = via.url.split("/").pop();
    const exception = EXCEPTIONS.find((e) => e.id === id && e.pkg === name);
    if (!exception) {
      failures.push(`${via.severity} ${name} ${id}: ${via.title}`);
      continue;
    }
    // The exception holds only while every affected copy sits under its parent.
    const tree = JSON.parse(run(["ls", name, "--all", "--json"]));
    const paths = [];
    const walk = (node, path) => {
      for (const [dep, child] of Object.entries(node.dependencies ?? {})) {
        const next = [...path, dep];
        if (dep === name && child.version && !child.version.startsWith("4."))
          paths.push(next.join(" > "));
        walk(child, next);
      }
    };
    walk(tree, []);
    const outside = paths.filter((p) => !p.includes(exception.onlyUnder));
    if (outside.length > 0)
      failures.push(`${id} reached outside ${exception.onlyUnder}: ${outside.join("; ")}`);
    else console.log(`reviewed exception ${id} (${name}) only under ${exception.onlyUnder}`);
  }
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("npm audit: no high or critical advisory outside the reviewed exceptions");
