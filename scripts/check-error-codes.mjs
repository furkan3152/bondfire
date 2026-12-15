// Fails if two `#[contracterror]` variants in Bondfire's contracts share a
// code, or if a code falls outside its crate's range (SPEC 3.3).
//
// Usage: node scripts/check-error-codes.mjs [root]

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const RANGES = {
  "verifier-ml-dsa-65": [5100, 5109],
  "verifier-lms": [5110, 5129],
  "swap-guard": [5200, 5229],
  vault: [5300, 5329],
  factory: [5400, 5409],
  "practice-token": [5500, 5509],
};

const root = process.argv[2] ?? process.cwd();

function rustFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["target", "node_modules", ".git"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...rustFiles(path));
    else if (entry.name.endsWith(".rs")) out.push(path);
  }
  return out;
}

const seen = new Map();
const problems = [];
for (const file of rustFiles(join(root, "contracts"))) {
  const rel = relative(root, file);
  const crate = Object.keys(RANGES).find((c) => rel.split("/").includes(c));
  const text = readFileSync(file, "utf8");
  for (const block of text.matchAll(/#\[contracterror\][\s\S]*?enum\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    const [, enumName, body] = block;
    for (const [, variant, code] of body.matchAll(/(\w+)\s*=\s*(\d+)\s*,/g)) {
      const n = Number(code);
      const where = `${rel} ${enumName}::${variant}`;
      if (seen.has(n)) problems.push(`code ${n} used twice: ${seen.get(n)} and ${where}`);
      else seen.set(n, where);
      const range = crate && RANGES[crate];
      if (!range) problems.push(`${where}: no error range for this crate`);
      else if (n < range[0] || n > range[1])
        problems.push(`${where}: ${n} outside ${range[0]}–${range[1]}`);
    }
  }
}

for (const p of problems) console.error(p);
console.log(
  `checked ${seen.size} error codes: ${problems.length ? "problems found" : "unique and in range"}`,
);
process.exit(problems.length ? 1 : 0);
