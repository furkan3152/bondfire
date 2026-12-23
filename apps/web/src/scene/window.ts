/**
 * What hangs around the camp on the owner app's page, drawn like the camp
 * itself with `fillRect` on whole pixels: the carved picture window with its
 * garland, bows and snowy sill, the Bondfire sign on two ropes, the snow that
 * lies on boards, and the snowy ground at the end of the page.
 */
import { P, R, hash, layer, sprite, type Ctx } from "./art.ts";

/** The window's rails in window pixels: the sides and the top, and the sill. */
export const RAIL = 6;
export const SILL = 7;
/** How far the window's drawing reaches past its box: snow, bows and the sill's ends. */
const OVER = 5;
/** The narrowest camp the window shows, in window pixels: cabin, fire and tree all in view. */
const CAMP_W = 160;

/** Seconds between two steps of the lights. */
const TWINKLE = 900;
const INK = "#1c0f0a";
const WOOD_M = "#5c3322";
const LIGHTS = [P.red, P.yel, P.ice, P.org] as const;

/** One window pixel in CSS px for a window this wide: a whole number of device pixels. */
export function windowPixel(width: number, dpr: number): number {
  return Math.max(1, Math.floor((width * dpr) / (CAMP_W + 2 * RAIL))) / dpr;
}

const BOW = [
  "..rrr...rrr..",
  ".rRRRr.rRRRr.",
  "rRhRRRrRRRhRr",
  "rRhRRdydRRhRr",
  "rRRRRdydRRRRr",
  ".rRRRrdrRRRr.",
  "..rrrRrRrrr..",
  "...rRr.rRr...",
  "..rRr...rRr..",
  "..rRr...rRr..",
  ".rRr.....rRr.",
  ".rr.......rr.",
] as const;
const BOW_MAP = { r: P.redD, R: P.red, h: "#e8654a", d: P.redD, y: P.yel };

type Put = (col: string, along: number, across: number, n?: number) => void;

/** A rail `n` long: an outline, a lit edge, grained wood, a carved groove and a dark inner edge. */
function rail(put: Put, n: number, w: number, seed: number): void {
  put(INK, 0, 0, n);
  put(P.wdL, 0, 1, n);
  for (let k = 2; k < w - 2; k++) put(P.wd, 0, k, n);
  put(WOOD_M, 0, w - 2, n);
  put(INK, 0, w - 1, n);
  for (let a = 9; a < n - 14; a += 12 + Math.floor(hash(a, seed) * 20)) {
    const k = 2 + Math.floor(hash(a, seed + 1) * (w - 4));
    put(WOOD_M, a, k, 4 + Math.floor(hash(a, seed + 2) * 7));
    if (hash(a, seed + 3) < 0.4) put(P.wdL, a + 5, k === 2 ? 3 : 2, 3);
  }
}

/** A square block over a corner of the window, with a carved star. */
function block(g: Ctx, x: number, y: number): void {
  R(g, INK, x, y, 10, 10);
  R(g, P.wd, x + 1, y + 1, 8, 8);
  R(g, P.wdL, x + 1, y + 1, 8, 1);
  R(g, P.wdL, x + 1, y + 1, 1, 8);
  R(g, WOOD_M, x + 2, y + 8, 7, 1);
  R(g, WOOD_M, x + 8, y + 2, 1, 7);
  for (const [a, b] of [
    [4, 3],
    [5, 3],
    [3, 4],
    [3, 5],
    [6, 4],
    [6, 5],
    [4, 6],
    [5, 6],
  ] as const)
    R(g, P.wdD, x + a, y + b);
  R(g, P.wdL, x + 4, y + 4, 2, 2);
}

/** Snow lying along an upper edge from x to x + n: up to `deep` pixels, thin at both ends. */
export function drift(g: Ctx, x: number, y: number, n: number, deep: number, seed: number): void {
  for (let i = 0; i < n; i++) {
    const end = Math.min(i, n - 1 - i);
    const wave = hash(i >> 3, seed) * 0.6 + hash(i >> 1, seed + 1) * 0.4;
    const h = Math.min(end < 2 ? 1 : end < 5 ? deep - 1 : deep, 1 + Math.round(wave * (deep - 1)));
    R(g, P.snH, x + i, y - h, 1, h);
    R(g, P.snL, x + i, y - 1);
    // It hangs a little over the edge here and there.
    const lip = hash(i >> 1, seed + 5);
    if (end > 2 && lip < 0.42) R(g, P.snL, x + i, y);
    if (end > 3 && lip < 0.16) R(g, P.snS, x + i, y + 1);
  }
}

/** The garland's drop below its pins at `x`, 0 to 4 pixels. */
const drop = (x: number, swag: number): number => {
  const f = (((x % swag) + swag) % swag) / swag;
  return Math.round(4 * 4 * f * (1 - f) * 0.95);
};

/** A pine garland `n` long hung in whole swags, with lights. */
function garland(g: Ctx, n: number, top: number, swags: number, step: number): void {
  const swag = n / swags;
  for (let x = 0; x < n; x++) {
    const y = top + drop(x, swag);
    const h = hash(x, 3);
    R(g, P.pnD, x, y - 1, 1, 5);
    R(g, P.pnM, x, y, 1, 3);
    if (h < 0.5) R(g, P.grn, x, y + (h < 0.18 ? 0 : h < 0.36 ? 1 : 2));
    if (h > 0.66) R(g, P.pnM, x, y + 4);
    if (h < 0.2) R(g, P.pnM, x, y - 2);
    if (h > 0.9) R(g, P.snL, x, y - 1);
  }
  for (let i = 0, x = 7; x < n - 7; i++, x += 7) {
    const y = top + drop(x, swag) + 3;
    const col = LIGHTS[i % LIGHTS.length] ?? P.red;
    const on = (i + step) % 3 !== 0;
    R(g, P.pnD, x, y - 1, 2, 1);
    R(g, on ? col : P.redD, x, y, 2, 2);
    if (on) R(g, P.core, x, y);
  }
}

/** Draws on a canvas, again when its box changes size, and once per twinkle unless motion is reduced. */
abstract class Drawing {
  protected step = 0;
  private timer = 0;
  private readonly ro: ResizeObserver;
  private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    protected readonly canvas: HTMLCanvasElement,
    box: HTMLElement,
    twinkles: boolean,
  ) {
    this.ro = new ResizeObserver(() => {
      this.draw();
    });
    this.ro.observe(box);
    if (!twinkles) return;
    this.timer = window.setInterval(() => {
      if (this.still.matches || document.hidden) return;
      this.step++;
      this.draw();
    }, TWINKLE);
  }

  destroy(): void {
    this.ro.disconnect();
    window.clearInterval(this.timer);
  }

  /** The canvas `w` x `h` device pixels large, cleared. */
  protected size(w: number, h: number, dpr: number): Ctx | null {
    const { canvas } = this;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = `${String(w / dpr)}px`;
    canvas.style.height = `${String(h / dpr)}px`;
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    return g;
  }

  protected abstract draw(): void;
}

/** The window's wood, snow, garland and bows, around the box `.window`. */
export class WindowFrame extends Drawing {
  constructor(
    canvas: HTMLCanvasElement,
    private readonly box: HTMLElement,
  ) {
    super(canvas, box, true);
    this.draw();
  }

  protected draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const bw = this.box.clientWidth;
    const bh = this.box.clientHeight;
    if (bw === 0 || bh === 0) return;
    const fp = windowPixel(bw, dpr);
    const sd = fp * dpr;
    const ow = Math.round(bw * dpr);
    const oh = Math.round(bh * dpr);
    const m = OVER * sd;
    const g = this.size(ow + 2 * m, oh + 2 * m, dpr);
    if (!g) return;
    this.canvas.style.left = `${String(-OVER * fp)}px`;
    this.canvas.style.top = `${String(-OVER * fp)}px`;
    const W = Math.ceil(ow / sd);
    const H = Math.ceil(oh / sd);
    // The right and lower parts are measured from their own edges, so every rail stays whole.
    const from = (x: number, y: number) => {
      g.setTransform(sd, 0, 0, sd, m + x, m + y);
    };
    const across: Put = (c, a, b, n = 1) => {
      R(g, c, a, b, n, 1);
    };
    const down: Put = (c, a, b, n = 1) => {
      R(g, c, b, a, 1, n);
    };
    from(0, 0);
    // The rails throw a hard shadow on the picture.
    R(g, P.bar, RAIL, RAIL, W - 2 * RAIL, 1);
    R(g, P.bar, RAIL, RAIL, 1, H - RAIL - SILL);
    rail(down, H, RAIL, 3);
    from(ow - RAIL * sd, 0);
    // The right rail is lit on its inner edge, like the left one on its outer edge.
    rail(down, H, RAIL, 17);
    from(0, 0);
    rail(across, W, RAIL, 29);
    drift(g, -1, 0, W + 2, 3, 41);
    from(0, oh - SILL * sd);
    rail(across, W, SILL, 53);
    from(-1 * sd, oh - 9 * sd);
    block(g, 0, 0);
    from(ow - 9 * sd, oh - 9 * sd);
    block(g, 0, 0);
    // The ledge under the picture: wider than the window, with snow on it.
    from(0, oh - 4 * sd);
    const lw = W + 6;
    R(g, INK, -3, 0, lw, 6);
    R(g, P.wdL, -2, 1, lw - 2, 1);
    R(g, P.wd, -2, 2, lw - 2, 2);
    R(g, WOOD_M, -2, 4, lw - 2, 1);
    for (let x = 6; x < lw - 14; x += 15 + Math.floor(hash(x, 61) * 16))
      R(g, WOOD_M, x, 2 + (x % 2), 4 + Math.floor(hash(x, 62) * 6), 1);
    drift(g, -3, 1, lw, 3, 67);
    from(0, 0);
    garland(g, W, RAIL - 1, Math.max(3, Math.round(W / 26)), this.step);
    sprite(g, BOW, BOW_MAP, -3, 0);
    from(ow - 10 * sd, 0);
    sprite(g, BOW, BOW_MAP, 0, 0);
  }
}

// ---------- the sign ----------

const GLYPHS: Record<string, readonly string[]> = {
  B: [
    "#######..",
    "########.",
    "###..####",
    "###...###",
    "###..####",
    "########.",
    "########.",
    "###..####",
    "###...###",
    "###...###",
    "###..####",
    "########.",
    "#######..",
  ],
  o: [
    "..####..",
    ".######.",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    ".######.",
    "..####..",
  ],
  n: [
    "###.###.",
    "########",
    "####.###",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
  ],
  d: [
    ".....###",
    ".....###",
    ".....###",
    ".....###",
    "..######",
    ".#######",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    "###..###",
    ".#######",
    "..######",
  ],
  f: [
    "..####",
    ".#####",
    ".###..",
    ".###..",
    "######",
    "######",
    ".###..",
    ".###..",
    ".###..",
    ".###..",
    ".###..",
    ".###..",
    ".###..",
  ],
  i: ["###", "###", "###", "###", "###", "###", "###", "###", "###"],
  r: ["###.##", "######", "####..", "###...", "###...", "###...", "###...", "###...", "###..."],
  e: [
    "..####..",
    ".######.",
    "###..###",
    "###..###",
    "########",
    "########",
    "###.....",
    ".#######",
    "..#####.",
  ],
};
const WORD = "Bondfire";
const CAP = 13;
/** Letters like the fire: pale at the top, then gold, then ember. */
const RAMP = [
  P.core,
  P.core,
  "#ffe58a",
  P.yel,
  P.yel,
  P.yel,
  "#fbbf3a",
  "#fbbf3a",
  "#f7a32c",
  P.org,
  P.org,
  "#d96b1c",
  "#d96b1c",
] as const;
/** The dot of the i is a flame, in two pictures. */
const FLAME = [
  ["..r..", ".ro..", ".oyo.", "royyo", "oycyo", ".occo"],
  ["...r.", "..or.", ".oyo.", "oyyor", "oycyo", "occo."],
] as const;
const FLAME_MAP = { r: P.red, o: P.org, y: P.yel, c: P.core };

/** The sign's board in sign pixels, the ropes above it and the lights below. */
const BOARD = { w: 96, h: 29 };
const ROPE = 13;
export const SIGN = { w: BOARD.w + 8, h: ROPE + BOARD.h + 8 };

/** A board's face: grain, knots, a lit upper edge, a dark lower one, and an outline with cut corners. */
function board(g: Ctx, x: number, y: number, w: number, h: number, seed: number): void {
  R(g, INK, x + 1, y, w - 2, h);
  R(g, INK, x, y + 1, w, h - 2);
  R(g, P.wd, x + 1, y + 1, w - 2, h - 2);
  for (let j = 3; j < h - 3; j++) {
    for (let i = 2 + Math.floor(hash(j, seed) * 12); i < w - 8;) {
      const n = 4 + Math.floor(hash(i + j, seed + 1) * 13);
      const k = hash(i * 3 + j, seed + 2);
      if (k < 0.34) R(g, WOOD_M, x + i, y + j, Math.min(n, w - 3 - i), 1);
      else if (k > 0.9) R(g, "#8f5533", x + i, y + j, Math.min(n, w - 3 - i), 1);
      i += n + 3 + Math.floor(hash(i, seed + j) * 9);
    }
  }
  R(g, P.wdL, x + 1, y + 1, w - 2, 1);
  R(g, "#8f5533", x + 1, y + 2, 1, h - 4);
  R(g, WOOD_M, x + 1, y + h - 3, w - 2, 1);
  R(g, P.wdD, x + 1, y + h - 2, w - 2, 1);
}

/** A nail: a pale head with its own shadow. */
function nail(g: Ctx, x: number, y: number): void {
  R(g, INK, x - 1, y - 1, 4, 4);
  R(g, P.snL, x, y, 2, 2);
  R(g, P.snH, x, y);
  R(g, P.snS, x + 1, y + 1);
}

/** The hanging sign: ropes, board, snow, the lit name and a string of lights. */
export class Sign extends Drawing {
  constructor(canvas: HTMLCanvasElement) {
    super(canvas, document.documentElement, true);
    this.draw();
  }

  protected draw(): void {
    const dpr = window.devicePixelRatio || 1;
    // One sign pixel in CSS px, from the style sheet (--sp), as whole device pixels.
    const sp = parseFloat(getComputedStyle(this.canvas).getPropertyValue("--sp")) || 3;
    const sd = Math.max(1, Math.round(sp * dpr));
    const g = this.size(SIGN.w * sd, SIGN.h * sd, dpr);
    if (!g) return;
    g.setTransform(sd, 0, 0, sd, 0, 0);
    const x0 = 4;
    const y0 = ROPE;
    for (const rx of [x0 + 19, x0 + BOARD.w - 22]) {
      R(g, INK, rx - 1, 0, 5, ROPE + 4);
      for (let y = 0; y < ROPE + 3; y++) {
        R(g, "#c9a46a", rx, y, 3, 1);
        R(g, "#8a6636", rx + ((y + 1) % 3), y);
        R(g, "#e6cb94", rx + (y % 3), y);
      }
    }
    board(g, x0, y0, BOARD.w, BOARD.h, 5);
    nail(g, x0 + 20, y0 + 5);
    nail(g, x0 + BOARD.w - 21, y0 + 5);
    drift(g, x0, y0 + 1, 18, 3, 71);
    drift(g, x0 + 24, y0 + 1, BOARD.w - 48, 4, 73);
    drift(g, x0 + BOARD.w - 17, y0 + 1, 17, 3, 79);
    this.name(g, y0 + 10);
    this.lights(g, x0, y0 + BOARD.h - 2);
  }

  private name(g: Ctx, y0: number): void {
    const [ink, a] = layer(SIGN.w, SIGN.h);
    const [face, b] = layer(SIGN.w, SIGN.h);
    const width = Array.from(WORD).reduce((n, ch) => n + (GLYPHS[ch]?.[0]?.length ?? 0) + 2, -2);
    let x = Math.round((SIGN.w - width) / 2);
    let dot = 0;
    for (const ch of WORD) {
      const rows = GLYPHS[ch] ?? [];
      const top = CAP - rows.length;
      const cw = rows[0]?.length ?? 0;
      if (ch === "i") dot = x;
      rows.forEach((row, j) => {
        for (let i = 0; i < row.length; i++) {
          if (row[i] !== "#") continue;
          const X = x + i;
          const Y = y0 + top + j;
          R(a, INK, X - 1, Y - 1, 3, 4);
          const above = rows[j - 1]?.[i] === "#";
          const left = row[i - 1] === "#";
          const right = row[i + 1] === "#";
          const base = RAMP[top + j] ?? P.yel;
          // Snow on the tops, a light left edge and a darker right one.
          const col =
            j === 0 && hash(X, 91) < 0.86
              ? P.snH
              : !left && above
                ? (RAMP[Math.max(0, top + j - 3)] ?? base)
                : !right
                  ? (RAMP[Math.min(CAP - 1, top + j + 3)] ?? base)
                  : base;
          R(b, col, X, Y);
        }
      });
      x += cw + 2;
    }
    g.drawImage(ink, 0, 0);
    // The flame over the i, with a dark edge so it stands on the wood.
    const flame = FLAME[this.step % 2] ?? FLAME[0];
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const)
      sprite(g, flame, { r: INK, o: INK, y: INK, c: INK }, dot - 1 + dx, y0 - 3 + dy);
    sprite(g, flame, FLAME_MAP, dot - 1, y0 - 3);
    g.drawImage(face, 0, 0);
  }

  /** A string of lights under the board, in three swags. */
  private lights(g: Ctx, x0: number, y: number): void {
    const n = BOARD.w - 4;
    const at = (x: number) => y + 1 + Math.round(drop(x, n / 3) * 0.7);
    for (let x = 0; x < n; x++) R(g, P.pnD, x0 + 2 + x, at(x), 1, 1);
    for (let i = 0, x = 5; x < n - 3; i++, x += 9) {
      const on = (i + this.step) % 4 !== 0;
      const col = LIGHTS[i % LIGHTS.length] ?? P.red;
      const X = x0 + 2 + x;
      const Y = at(x) + 1;
      R(g, P.pnD, X, Y - 1, 2, 1);
      R(g, on ? col : P.redD, X, Y, 2, 3);
      if (on) R(g, P.core, X, Y);
    }
  }
}

// ---------- small canvases that follow the width of what they lie on ----------

/** Snow on the upper edge of a board. */
export function drawSnowCap(g: Ctx, w: number, h: number, seed: number): void {
  drift(g, 1, h - 2, w - 2, h - 2, seed);
}
