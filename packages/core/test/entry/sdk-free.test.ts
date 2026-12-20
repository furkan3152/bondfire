/**
 * `@bondfire/core/entry` is loaded by the web app before the Stellar SDK
 * (apps/web/src/chain/constants.ts), so nothing it imports may pull the SDK
 * in. This walks the value imports from `src/entry/index.ts`; `import type`
 * and `export type` are erased and skipped.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/entry/index.ts");

/** Every module specifier a file loads at run time. */
function valueImports(source: string): string[] {
  const found: string[] = [];
  const re = /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const m of source.matchAll(re)) if (m[2] === undefined && m[3]) found.push(m[3]);
  return found;
}

/** The module graph from `file`: local files visited and bare packages reached. */
function graph(file: string, seen = new Set<string>(), packages = new Set<string>()) {
  if (seen.has(file)) return { seen, packages };
  seen.add(file);
  for (const spec of valueImports(readFileSync(file, "utf8"))) {
    if (spec.startsWith(".")) graph(resolve(dirname(file), spec), seen, packages);
    else packages.add(spec);
  }
  return { seen, packages };
}

describe("@bondfire/core/entry has no Stellar SDK import", () => {
  it("reaches no @stellar/stellar-sdk module from src/entry/index.ts", () => {
    const { seen, packages } = graph(ENTRY);
    expect(seen.size).toBeGreaterThan(10);
    expect([...packages].filter((p) => p.startsWith("@stellar/"))).toEqual([]);
    // Only files of `entry/` itself; the SDK-bound core modules sit outside it.
    expect([...seen].filter((f) => !f.startsWith(dirname(ENTRY)))).toEqual([]);
  });

  it("the walker sees a value import and skips a type-only one", () => {
    expect(
      valueImports(
        [
          'import { xdr } from "@stellar/stellar-sdk";',
          'import type { Chain } from "../chain.ts";',
          'export type { X } from "./x.ts";',
          'import { calls, type CampConfig } from "../camp.ts";',
          'export * from "./leaf.ts";',
        ].join("\n"),
      ),
    ).toEqual(["@stellar/stellar-sdk", "../camp.ts", "./leaf.ts"]);
  });
});
