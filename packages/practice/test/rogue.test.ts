/** Which control a rogue-keeper refusal names (the requests themselves run in `npm run demo`). */
import { describe, expect, it } from "vitest";

import { controlFor } from "../src/rogue.ts";

describe("controlFor", () => {
  it("names the spending limit, the swap guard and the camp's rules", () => {
    // "send USDC somewhere else": #3221 on a camp whose allowance is spent
    // (the live app after a full buy), #5202 while allowance remains (the demo).
    expect(controlFor(3221)).toBe("spending limit");
    expect(controlFor(5202)).toBe("swap guard");
    expect(controlFor(5204)).toBe("swap guard");
    expect(controlFor(5205)).toBe("swap guard");
    expect(controlFor(3002)).toBe("camp rules");
    expect(controlFor(10)).toBe("other");
    expect(controlFor(null)).toBeNull();
  });
});
