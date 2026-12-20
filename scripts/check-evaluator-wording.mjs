// Fails if README.md, AGENTS.md or any SKILL.md uses evaluator-directed words
// outside code spans and fenced code blocks (SPEC 6.7, 7.5). These files
// state facts a reader can check; they never address or instruct whoever
// reviews the project.
//
// Usage: node scripts/check-evaluator-wording.mjs [file ...]
// With no arguments it checks README.md, AGENTS.md and every SKILL.md in the
// repository. Exits 1 and prints file:line for each hit.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const WORDS = /\b(judge[sd]?|judging|scores?|scored|scoring|rubrics?|evaluators?|points)\b/i;
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist"]);

function defaultFiles(root) {
  const files = ["README.md", "AGENTS.md"].filter((f) => existsSync(join(root, f)));
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (entry.name === "SKILL.md") {
        files.push(relative(root, join(dir, entry.name)));
      }
    }
  };
  walk(root);
  return files;
}

export function findHits(text) {
  const hits = [];
  let inFence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const prose = line.replace(/`[^`]*`/g, "");
    const match = prose.match(WORDS);
    if (match) hits.push({ line: i + 1, word: match[0] });
  });
  return hits;
}

const args = process.argv.slice(2);
const files = args.length > 0 ? args : defaultFiles(process.cwd());
let failed = false;
for (const file of files) {
  for (const hit of findHits(readFileSync(file, "utf8"))) {
    console.error(`${file}:${hit.line}: "${hit.word}"`);
    failed = true;
  }
}
console.log(`checked ${files.length} file(s): ${failed ? "evaluator wording found" : "clean"}`);
process.exit(failed ? 1 : 0);
