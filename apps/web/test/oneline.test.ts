/**
 * A failure shows as one line: an Error's first line, the message of the
 * plain `{ code, message }` object the RPC client throws (never
 * "[object Object]"), and `Can't reach Stellar.` for a network failure.
 */
import { describe, expect, it } from "vitest";

import { oneLine } from "../src/ui/common.tsx";

const cantReach = "Can't reach Stellar.";

describe("oneLine", () => {
  it("reads the message of a plain JSON-RPC error object", () => {
    expect(oneLine({ code: -32603, message: "x\ny" }, cantReach)).toBe("x");
  });

  it("keeps the first line of an Error and names a network failure", () => {
    expect(oneLine(new Error("first\nsecond"), cantReach)).toBe("first");
    expect(oneLine(new TypeError("Failed to fetch"), cantReach)).toBe(cantReach);
  });

  it("falls back to the string form of anything else", () => {
    expect(oneLine({ code: 1 }, cantReach)).toBe("[object Object]");
    expect(oneLine("plain", cantReach)).toBe("plain");
  });
});
