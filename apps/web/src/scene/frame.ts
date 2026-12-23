/**
 * The Christmas frame around the page: a wooden picture frame with snow on
 * its rails, a pine garland with lights along the top and a bow in the two
 * upper corners. Drawn like the scene, with `fillRect` on its pixel grid.
 */
import { P, R, hash, sprite, type Ctx } from "./art.ts";
import { Drawing, garland } from "./drawing.ts";
import { computeLayout } from "./scene.ts";

/** The rails' width in frame pixels, on a tall screen and on a wide one. */
const RAIL = { port: 3, land: 5 } as const;
/** Between two points where the garland is pinned, in frame pixels. */
const SWAG = 26;

/** One frame pixel in device pixels, and the rails' width in CSS pixels. */
export function frameSize(
  vw: number,
  vh: number,
  dpr: number,
): { sd: number; rail: number; css: number } {
  const L = computeLayout(vw, vh, dpr);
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

export class Frame extends Drawing {
  constructor(canvas: HTMLCanvasElement) {
    super(canvas, null);
  }

  protected draw(): void {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    const { sd, rail: w } = frameSize(vw, vh, dpr);
    const cw = Math.round(vw * dpr);
    const ch = Math.round(vh * dpr);
    const g = this.size(cw, ch, dpr);
    if (!g) return;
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
    // A whole number of swags, so both ends hang from a corner.
    garland(g, W, w - 2, Math.max(1, Math.round(W / SWAG)), 2, this.step);
    sprite(g, BOW, BOW_MAP, 0, w - 3);
    from(cw - 9 * sd, 0);
    sprite(g, BOW, BOW_MAP, 0, w - 3);
  }

  /** Snow lying along a rail, one to three pixels deep; `y` is the rail's upper edge. */
  private snow(g: Ctx, W: number, y: number): void {
    for (let x = 0; x < W; x++) {
      const deep = hash(x >> 2, y + 9) + hash(x >> 4, y + 5);
      if (deep < 0.55) continue;
      R(g, P.snH, x, y, 1, 1);
      if (deep > 1.1) R(g, P.snL, x, y + 1, 1, 1);
    }
  }
}
