/**
 * The committed release wasm and its checksums (`wasm/SHA256SUMS`). The
 * deploy script refuses to upload a file whose SHA-256 differs from the
 * committed sum, and refuses an upload whose on-chain hash differs from it.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

/** `wasm/SHA256SUMS` under `root` as name (without `.wasm`) to hex SHA-256. */
export function readWasmSums(root = ROOT): Record<string, string> {
  const sums: Record<string, string> = {};
  for (const line of readFileSync(join(root, "wasm", "SHA256SUMS"), "utf8").split("\n")) {
    const m = /^([0-9a-f]{64}) {2}(\S+)\.wasm$/.exec(line.trim());
    if (m?.[1] !== undefined && m[2] !== undefined) sums[m[2]] = m[1];
  }
  return sums;
}

/**
 * Reads `wasm/<name>.wasm` under `root` (the repository by default) for each
 * name and checks it against `wasm/SHA256SUMS` there. Throws on a missing
 * sum or a different hash.
 */
export function checkedWasm(names: readonly string[], root = ROOT): Map<string, Uint8Array> {
  const sums = readWasmSums(root);
  const out = new Map<string, Uint8Array>();
  for (const name of names) {
    const expected = sums[name];
    if (expected === undefined) throw new Error(`wasm/SHA256SUMS has no entry for ${name}.wasm`);
    const wasm = new Uint8Array(readFileSync(join(root, "wasm", `${name}.wasm`)));
    const actual = createHash("sha256").update(wasm).digest("hex");
    if (actual !== expected) {
      throw new Error(`wasm/${name}.wasm has SHA-256 ${actual}, wasm/SHA256SUMS says ${expected}`);
    }
    out.set(name, wasm);
  }
  return out;
}
