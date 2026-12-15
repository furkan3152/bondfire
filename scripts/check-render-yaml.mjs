#!/usr/bin/env node
// render_yaml_secrets_not_synced: every secret in render.yaml is declared
// with `sync: false` and carries no value (SPEC 3.7, "Secrets").
import { readFileSync } from "node:fs";

const SECRETS = new Set([
  "AGENT_SECRET",
  "FEE_PAYER_SECRET",
  "REBALANCER_SECRET",
  "ANTHROPIC_API_KEY",
  "CHANNELS_API_KEY",
  "DATA_DEPLOY_KEY",
]);
const lines = readFileSync(new URL("../render.yaml", import.meta.url), "utf8").split("\n");
const problems = [];
let checked = 0;
for (let i = 0; i < lines.length; i++) {
  const m = /^\s*- key: ([A-Z0-9_]+)\s*$/.exec(lines[i]);
  if (!m || !SECRETS.has(m[1])) continue;
  checked++;
  const body = [];
  for (let j = i + 1; j < lines.length && !/^\s*- /.test(lines[j]) && lines[j].trim() !== ""; j++) {
    body.push(lines[j].trim());
  }
  if (!body.includes("sync: false")) problems.push(`${m[1]}: missing sync: false`);
  if (body.some((b) => b.startsWith("value:") || b.startsWith("generateValue:"))) {
    problems.push(`${m[1]}: carries a value`);
  }
}
if (checked === 0)
  problems.push("no secrets found; the check is not reading render.yaml correctly");
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`checked ${checked} secret(s) in render.yaml: names only`);
