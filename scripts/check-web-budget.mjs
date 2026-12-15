#!/usr/bin/env node
// owner_app_shell_under_150kb: the first-load JavaScript and CSS of the owner
// app (the entry chunk, its static imports and the stylesheet) stay under
// 150 KB gzip (SPEC 5.3). The SDK, the sheets and the key worker load later.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dist = new URL("../apps/web/dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const first = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
// Static imports of the entry chunk load before first paint too.
const seen = new Set();
const queue = [...first];
while (queue.length > 0) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  if (!file.endsWith(".js")) continue;
  const code = readFileSync(new URL(file, dist), "utf8");
  for (const m of code.matchAll(/^import\s*(?:[^"']*from\s*)?["']\.\/([^"']+\.js)["']/gm))
    queue.push(`assets/${m[1]}`);
}
let total = 0;
for (const file of seen) {
  const size = gzipSync(readFileSync(new URL(file, dist))).length;
  total += size;
  console.log(`${(size / 1024).toFixed(1).padStart(7)} KB  ${file}`);
}
console.log(`${(total / 1024).toFixed(1).padStart(7)} KB  first load (limit 150 KB)`);
if (total > 150 * 1024) process.exit(1);
