/**
 * The Christmas frame around the page: a wooden picture frame with snow on
 * its rails, a pine garland with lights along the top and a bow in the two
 * upper corners. Drawn like the scene, with `fillRect` on its pixel grid.
 */
import { P, R, hash, type Ctx } from "./art.ts";
import { computeLayout, type Mode } from "./scene.ts";

/** The rails' width in frame pixels, on a tall screen and on a wide one. */
const RAIL = { port: 3, land: 5 } as const;
/** Between two points where the garland is pinned, in frame pixels. */
const SWAG = 26;
const LIGHTS = [P.red, P.yel, P.ice, P.org] as const;
/** Seconds between two steps of the lights. */
const TWINKLE = 0.9;

/** One frame pixel in device pixels, and the rails' width in CSS pixels. */
export function frameSize(
  vw: number,
  vh: number,
  dpr: number,
  mode: Mode,
): { sd: number; rail: number; css: number } {
  const L = computeLayout(vw, vh, dpr, mode);
  const rail = L.port ? RAIL.port : RAIL.land;
  return { sd: L.sd, rail, css: (rail * L.sd) / dpr };
}

const BOW = [
  ".rr...rr.",
  "rRRr.rRRr",
  "rRdRyRdRr",
  "rRRr.rRRr",
  ".rrRdRrr.",
  "..rR.Rr..",
  ".rR...Rr.",
  ".r.....r.",
] as const;
const BOW_MAP: Record<string, string> = { r: P.redD, R: P.red, d: P.redD, y: P.yel };

function sprite(
  c: Ctx,
  rows: readonly string[],
  map: Record<string, string>,
  x: number,
  y: number,
) {
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const col = map[row.charAt(i)];
      if (col !== undefined) R(c, col, x + i, y + j);
    }
  });
}

/** One rail from 0 to `n` along `a`, `w` wide along `b`: dark edges, a light row and a little grain. */
function rail(put: (col: string, a: number, b: number, n?: number) => void, n: number, w: number) {
  put(P.wdD, 0, 0, n);
  put(P.wdL, 0, 1, n);
  put(P.wd, 0, 2, n);
  if (w > 4) put(P.wd, 0, 3, n);
  put(P.wdD, 0, w - 1, n);
  // Long strokes at uneven distances; short even ones would look like the holes of a film.
  for (let a = 8; a < n - 12; a += 14 + Math.floor(hash(a, w) * 22)) {
    put(P.wdD, a, w > 4 && hash(a, 7) < 0.5 ? 3 : 2, 3 + Math.floor(hash(a, 11) * 5));
  }
}

/** The garland's drop below its pins at `x`, 0 to 4 frame pixels. */
const drop = (x: number, swag: number): number => {
  const f = (((x % swag) + swag) % swag) / swag;
  return Math.round(4 * 4 * f * (1 - f) * 0.9);
};

export class Frame {
  private readonly g: Ctx;
  private timer = 0;
  private step = 0;
  private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly mode: Mode,
  ) {
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d canvas");
    this.g = g;
    this.draw();
    window.addEventListener("resize", this.draw);
    this.timer = window.setInterval(() => {
      if (this.still.matches || document.hidden) return;
      this.step++;
      this.draw();
    }, TWINKLE * 1000);
  }

  destroy(): void {
    window.removeEventListener("resize", this.draw);
    window.clearInterval(this.timer);
  }

  private readonly draw = (): void => {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    const { sd, rail: w } = frameSize(vw, vh, dpr, this.mode);
    const cw = Math.round(vw * dpr);
    const ch = Math.round(vh * dpr);
    const { canvas, g } = this;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      canvas.style.width = `${String(cw / dpr)}px`;
      canvas.style.height = `${String(ch / dpr)}px`;
    } else {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cw, ch);
    }
    const W = Math.ceil(cw / sd);
    const H = Math.ceil(ch / sd);
    // The right and the bottom rail are measured from their own edges, so both stay whole.
    const from = (x: number, y: number) => {
      g.setTransform(sd, 0, 0, sd, x, y);
    };
    const across = (col: string, a: number, b: number, n = 1) => {
      R(g, col, a, b, n, 1);
    };
    const down = (col: string, a: number, b: number, n = 1) => {
      R(g, col, b, a, 1, n);
    };
    from(0, 0);
    rail(down, H, w);
    from(cw - w * sd, 0);
    rail(down, H, w);
    from(0, ch - w * sd);
    rail(across, W, w);
    this.snow(g, W, -1);
    from(0, 0);
    rail(across, W, w);
    this.snow(g, W, 0);
    this.garland(g, W, w);
    sprite(g, BOW, BOW_MAP, 0, w - 3);
    from(cw - 9 * sd, 0);
    sprite(g, BOW, BOW_MAP, 0, w - 3);
  };

  /** Snow lying along a rail, one to three pixels deep; `y` is the rail's upper edge. */
  private snow(g: Ctx, W: number, y: number): void {
    for (let x = 0; x < W; x++) {
      const deep = hash(x >> 2, y + 9) + hash(x >> 4, y + 5);
      if (deep < 0.55) continue;
      R(g, P.snH, x, y, 1, 1);
      if (deep > 1.1) R(g, P.snL, x, y + 1, 1, 1);
    }
  }

  private garland(g: Ctx, W: number, w: number): void {
    // A whole number of swags, so both ends hang from a corner.
    const swag = W / Math.max(1, Math.round(W / SWAG));
    const top = w - 2;
    for (let x = 0; x < W; x++) {
      const y = top + drop(x, swag);
      const h = hash(x, 3);
      R(g, P.pnD, x, y - 1, 1, 4);
      R(g, P.pnM, x, y, 1, 2);
      if (h < 0.45) R(g, P.grn, x, y + (h < 0.2 ? 0 : 1), 1, 1);
      // Needles stand out on both sides.
      if (h > 0.7) R(g, P.pnM, x, y + 3, 1, 1);
      if (h < 0.18) R(g, P.pnM, x, y - 1, 1, 1);
    }
    for (let i = 0, x = 6; x < W - 6; i++, x += 7) {
      const y = top + drop(x, swag) + 2;
      const col = LIGHTS[i % LIGHTS.length] ?? P.red;
      const on = (i + this.step) % 3 !== 0;
      R(g, P.pnD, x, y - 1, 2, 1);
      R(g, on ? col : P.redD, x, y, 2, 2);
      if (on) R(g, P.core, x, y, 1, 1);
    }
  }
}
