#!/usr/bin/env node
// render_yaml_secrets_not_synced: every secret in the Render blueprints is
// declared by name only: `sync: false` for a secret a
// person enters, `generateValue: true` for one Render makes and nobody sees.
// The mainnet service also deploys a commit only when its checks pass.
import { readFileSync } from "node:fs";

const ENTERED = new Set([
  "AGENT_SECRET",
  "FEE_PAYER_SECRET",
  "REBALANCER_SECRET",
  "ANTHROPIC_API_KEY",
  "CHANNELS_API_KEY",
  "DATA_DEPLOY_KEY",
  "FEEDBACK_DATABASE_URL",
]);
const GENERATED = new Set(["AGENT_ROOT_SECRET", "FEE_PAYER_ROOT_SECRET"]);
for (const file of ["render.yaml", "render.mainnet.yaml"]) {
  const lines = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split("\n");
  const problems = [];
  let checked = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*- key: ([A-Z0-9_]+)\s*$/.exec(lines[i]);
    if (!m || !(ENTERED.has(m[1]) || GENERATED.has(m[1]))) continue;
    checked++;
    const body = [];
    for (
      let j = i + 1;
      j < lines.length && !/^\s*- /.test(lines[j]) && lines[j].trim() !== "";
      j++
    ) {
      if (!lines[j].trim().startsWith("#")) body.push(lines[j].trim());
    }
    const want = GENERATED.has(m[1]) ? "generateValue: true" : "sync: false";
    if (body.length !== 1 || body[0] !== want) problems.push(`${m[1]}: needs only ${want}`);
  }
  if (checked === 0) problems.push("no secrets found; the check is not reading the file correctly");
  if (file === "render.mainnet.yaml" && !lines.includes("    autoDeployTrigger: checksPass")) {
    problems.push("needs autoDeployTrigger: checksPass");
  }
  if (problems.length > 0) {
    console.error(problems.map((p) => `${file}: ${p}`).join("\n"));
    process.exit(1);
  }
  console.log(`checked ${checked} secret(s) in ${file}: names only`);
}
