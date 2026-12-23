import { describe, expect, it } from "vitest";
import { frameSize } from "../src/scene/frame.ts";
import { computeLayout } from "../src/scene/scene.ts";

/** Width, height and device pixel ratio of tall screens: phones, tablets and narrow or upright windows. */
const TALL: [number, number, number][] = [
  [320, 568, 2],
  [360, 640, 3],
  [360, 640, 1],
  [390, 700, 3],
  [393, 760, 2.75],
  [412, 830, 2.625],
  [430, 850, 3],
  [500, 900, 1],
  [500, 900, 1.25],
  [768, 960, 2],
  [768, 1024, 1],
  [1080, 1750, 1],
];

describe("text on a tall screen", () => {
  it.each(TALL)("fits at %i x %i, ratio %d", (w, h, dpr) => {
    const L = computeLayout(w, h, dpr, "landing");
    const body = L.t * 11;
    expect(body).toBeGreaterThanOrEqual(16);
    expect(body).toBeLessThanOrEqual(w < 600 ? 18 : 28);
    // The title is 190 text pixels wide.
    expect(L.t * 190).toBeLessThan(w - 16);
    // The canvas stays sharp: a scene pixel is a whole number of device pixels.
    expect(L.sd).toBe(Math.round(L.sd));
    expect(L.W * L.u).toBeGreaterThanOrEqual(w);
  });

  it("keeps the desktop sizes", () => {
    expect(computeLayout(1280, 720, 1, "landing").t * 11).toBe(22);
    expect(computeLayout(1440, 900, 2, "landing").t * 11).toBe(16.5);
  });
});

describe("the frame around the page", () => {
  it.each([...TALL, [1280, 720, 1], [1440, 900, 2], [1920, 1080, 1], [844, 390, 3]] as const)(
    "leaves room for the page at %i x %i, ratio %d",
    (w, h, dpr) => {
      const { css, sd, rail } = frameSize(w, h, dpr, "landing");
      // Whole device pixels, and never more than a tenth of the width for both rails.
      expect(css * dpr).toBeCloseTo(sd * rail, 6);
      expect(2 * css).toBeLessThan(w / 10);
      const L = computeLayout(w - 2 * css, h - 2 * css, dpr, "landing");
      expect(L.t * 190).toBeLessThan(w - 2 * css);
      expect(L.t * 11).toBeGreaterThanOrEqual(16);
    },
  );
});
