/**
 * The camp's pixel art (SPEC 5.1): palette, dither and the static objects,
 * drawn with `fillRect` on one low-resolution grid. No image files; every
 * shape is code.
 */
export const P = {
  bar: "#05060c",
  sky0: "#0d1430",
  sky1: "#17224a",
  sky2: "#24346a",
  mtn: "#3d4f87",
  snS: "#7385b9",
  snL: "#b9c7e6",
  snH: "#eef2fa",
  pnD: "#0f1f2a",
  pnM: "#1d3a3c",
  wdD: "#3a2218",
  wd: "#77432a",
  wdL: "#b0703c",
  red: "#c0331f",
  redD: "#7d2216",
  org: "#f2861f",
  yel: "#ffd34a",
  core: "#fff4c2",
  grn: "#2f7d4f",
  warm: "#e2a37a",
  ice: "#8fe0f0",
  parch: "#eadfc0",
} as const;
export type Colour = (typeof P)[keyof typeof P];
export type Ctx = CanvasRenderingContext2D;

const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Ordered 4x4 dither: whether pixel (x, y) is on at level 0..16. */
export const dz = (x: number, y: number, level: number): boolean =>
  (B4[((y & 3) << 2) | (x & 3)] ?? 0) < level;

export function R(c: Ctx, col: string, x: number, y: number, w = 1, h = 1): void {
  c.fillStyle = col;
  c.fillRect(x, y, w, h);
}

/** A stable hash of two integers to [0, 1). */
export function hash(a: number, b = 0): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Draws a sprite given as rows of characters; `.` is transparent. */
export function sprite(
  c: Ctx,
  rows: readonly string[],
  map: Readonly<Record<string, string>>,
  x: number,
  y: number,
  flip = false,
): void {
  const w = rows[0]?.length ?? 0;
  for (let j = 0; j < rows.length; j++) {
    const row = rows[j] ?? "";
    for (let i = 0; i < w; i++) {
      const ch = row[flip ? w - 1 - i : i] ?? ".";
      const col = map[ch];
      if (ch !== "." && col) R(c, col, x + i, y + j);
    }
  }
}

export function layer(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const x = c.getContext("2d");
  if (!x) throw new Error("canvas unavailable");
  x.imageSmoothingEnabled = false;
  return [c, x];
}

// ---------- mountains (the ridge renderer of the second prototype) ----------

type Peak = readonly [x: number, height: number, width: number];

/** Peaks across a width, deterministic: a tall one near the middle, smaller ones either side. */
export function peaksFor(width: number, scale: number): Peak[] {
  const r = rng(23);
  const out: Peak[] = [];
  for (let x = -10; x < width + 30; x += Math.round(34 + r() * 22)) {
    const mid = 1 - Math.abs(x - width * 0.52) / (width * 0.7);
    out.push([
      x,
      Math.round(scale * (0.5 + 0.5 * mid) * (0.7 + r() * 0.3)),
      Math.round(40 + r() * 18),
    ]);
  }
  return out;
}

function ridgeY(x: number, peaks: readonly Peak[], base: number, seed: number): number {
  let h = 0;
  for (const [px, ph, pw] of peaks) {
    const v = ph - (Math.abs(x - px) * ph) / (pw / 2);
    if (v > h) h = v;
  }
  h += Math.round(Math.sin(x * 0.9 + seed) * 0.8 + Math.sin(x * 0.31 + seed * 2) * 1.2);
  return base - Math.max(0, Math.round(h));
}

/** Far peaks with snow on the moon side, then nearer, darker hills. */
export function mountains(
  c: Ctx,
  width: number,
  hz: number,
  peaks: readonly Peak[],
  hills: readonly Peak[],
): void {
  const base = hz - 2;
  for (let x = 0; x < width; x++) {
    const top = ridgeY(x, peaks, base, 1.7);
    const left = ridgeY(x - 1, peaks, base, 1.7);
    const right = ridgeY(x + 1, peaks, base, 1.7);
    const lit = right > left;
    const height = base - top;
    R(c, P.mtn, x, top, 1, hz + 2 - top);
    if (height > 12) {
      const depth = Math.round((height - 12) * 0.45) + 2 + (hash(x, 3) < 0.5 ? 0 : 1);
      for (let d = 0; d < depth; d++) {
        const yy = top + d;
        if (lit) R(c, d === depth - 1 ? P.snS : P.snL, x, yy);
        else if (dz(x, yy, d < depth - 1 ? 8 : 4)) R(c, P.snS, x, yy);
      }
    } else if (height > 5) R(c, P.snS, x, top);
  }
  const hb = hz + 2;
  for (let x = 0; x < width; x++) {
    const top = ridgeY(x, hills, hb, 4.2);
    R(c, P.sky2, x, top, 1, hz + 6 - top);
    R(c, P.mtn, x, top);
  }
}

/** A row of small snowy pines along the horizon. */
export function pineRow(c: Ctx, width: number, hz: number): void {
  const r = rng(5);
  for (let x = -2; x < width + 4; x += 4 + Math.floor(r() * 6)) {
    const h = 7 + Math.floor(r() * 8);
    const b = hz + 3 + Math.floor(r() * 2);
    for (let k = 0; k < h; k++) {
      const tier = k % 5;
      const half = Math.max(
        0,
        Math.floor(k * 0.42) + (tier < 2 ? 0 : 1) - (tier === 0 && k > 0 ? 2 : 0),
      );
      R(c, P.pnD, x - half, b - h + k, half * 2 + 1, 1);
      if (tier === 1 && k > 2) R(c, P.snS, x - half, b - h + k);
    }
  }
}

/**
 * Half-width of a foreground pine `h` rows tall, `k` rows below its tip: six
 * widening tiers, scaled by `s`, and never under 5 so a trunk 4 pixels from
 * the screen edge always covers it.
 */
export function bigPineHalf(h: number, k: number, s: number): number {
  const th = h / 6;
  const ti = Math.floor(k / th);
  const f = (k - ti * th) / th;
  return Math.max(5, Math.round((1 + (ti + 1) * 3 * (0.45 + 0.55 * f)) * s));
}

/** A tall, solid foreground pine silhouette framing a wide screen. */
export function bigPine(c: Ctx, cx: number, b: number, h: number, s: number): void {
  for (let k = 0; k < h; k++) {
    const hw = bigPineHalf(h, k, s);
    R(c, P.bar, cx - hw, b - h + k, hw * 2 + 1, 1);
  }
  R(c, P.bar, cx - 1, b - 2, 3, 8);
}

// ---------- objects ----------

/** The cabin with a wreath, and its lean-to woodshed of stacked logs (the bond supply). */
export function cabin(c: Ctx, x: number, b: number): void {
  const w = 44;
  const wh = 18;
  const cx = x + (w >> 1);
  const apex = b - wh - 14;
  R(c, P.wdD, cx + 9, apex + 1, 5, 12);
  R(c, P.wd, cx + 10, apex + 2, 1, 10);
  R(c, P.snH, cx + 8, apex, 7, 1);
  R(c, P.snL, cx + 9, apex + 1, 5, 1);
  for (let y = b - wh; y < b; y++) {
    const k = (b - 1 - y) % 3;
    R(c, k === 0 ? P.wdD : P.wd, x, y, w, 1);
    if (k === 2) for (let i = 0; i < w; i += 5) if (hash(i, y) < 0.4) R(c, P.wdL, x + i, y, 2, 1);
  }
  for (let y = b - wh + 1; y < b; y += 3) {
    R(c, P.wdL, x - 1, y, 1, 2);
    R(c, P.wdL, x + w, y, 1, 2);
  }
  const half0 = (w >> 1) + 4;
  for (let rr = 0; rr <= 14; rr++) {
    const y = b - wh - 1 - rr;
    const half = Math.round(half0 * (1 - rr / 14.5));
    for (let i = -half; i <= half; i++) {
      const e = half - Math.abs(i);
      let col: string;
      if (e === 0) col = P.snH;
      else if (e < 3) col = P.snL;
      else if (e === 3) col = P.wdD;
      else col = (i + 40) % 3 === 0 ? P.wdD : P.wd;
      if (rr === 0) col = Math.abs(i) > half - 2 ? P.snL : P.wdD;
      R(c, col, cx + i, y);
    }
  }
  R(c, P.snH, cx - 1, apex - 1, 3, 1);
  R(c, P.snH, x - 4, b - wh - 1, w + 8, 1);
  for (let i = -2; i < w + 3; i += 4)
    if (hash(i, 3) < 0.6) R(c, P.snH, x + i, b - wh, 1, 1 + (hash(i, 4) < 0.4 ? 1 : 0));
  R(c, P.wdD, cx - 2, apex + 6, 5, 3);
  R(c, P.yel, cx - 1, apex + 7, 3, 1);
  const wx = x + 5;
  const wy = b - 14;
  R(c, P.wdD, wx, wy, 12, 8);
  R(c, P.yel, wx + 1, wy + 1, 10, 6);
  R(c, P.core, wx + 1, wy + 1, 4, 2);
  R(c, P.wdD, wx + 6, wy + 1, 1, 6);
  R(c, P.wdD, wx + 1, wy + 4, 10, 1);
  R(c, P.snH, wx - 1, wy + 8, 14, 1);
  const dx = x + 27;
  R(c, P.wdD, dx, b - 14, 10, 14);
  R(c, P.wd, dx + 1, b - 13, 8, 13);
  for (let i = 3; i < 9; i += 3) R(c, P.wdD, dx + i, b - 13, 1, 13);
  R(c, P.yel, dx + 7, b - 6);
  const wcx = dx + 5;
  const wcy = b - 9;
  for (const [a, bb] of WREATH) R(c, P.grn, wcx + a, wcy + bb);
  R(c, P.red, wcx - 1, wcy + 2);
  R(c, P.red, wcx + 1, wcy + 2);
  R(c, P.red, wcx, wcy + 3);
  R(c, P.red, wcx + 2, wcy - 1);
  R(c, P.red, wcx - 2, wcy);
  // Lean-to woodshed: stacked log ends under a snowy roof.
  const sx = x + w + 1;
  const sw = 15;
  for (let i = 0; i < sw; i++) {
    const ry = b - 16 + Math.round((i * 6) / sw);
    R(c, P.wdD, sx + i, ry, 1, b - ry);
    R(c, P.snH, sx + i, ry - 2);
    R(c, P.snL, sx + i, ry - 1);
  }
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 4; col++) {
      const lx = sx + 1 + col * 3;
      const ly = b - 3 - row * 3;
      if (ly < b - 12 + Math.round((col * 3 * 6) / sw)) continue;
      R(c, P.wd, lx, ly, 3, 3);
      R(c, P.wdL, lx + 1, ly + 1);
    }
  R(c, P.wdD, sx + sw - 1, b - 10, 1, 10);
  for (let i = -3; i < w + sw + 2; i++) if (hash(i, 9) < 0.75) R(c, P.snH, x + i, b, 1, 1);
  for (let k = 1; k <= 3; k++)
    for (let i = -k; i < 12 + k; i++)
      if (dz(wx + i, b + k, k === 1 ? 8 : k === 2 ? 4 : 2)) R(c, P.warm, wx + i, b + k);
}
const WREATH: readonly (readonly [number, number])[] = [
  [-1, -2],
  [0, -2],
  [1, -2],
  [-2, -1],
  [2, -1],
  [-2, 0],
  [2, 0],
  [-2, 1],
  [2, 1],
  [-1, 2],
  [1, 2],
];

export interface Light {
  x: number;
  y: number;
  ph: number;
}

/** The Christmas tree; returns its garland lights and the star position. */
export function tree(c: Ctx, cx: number, b: number, h: number): { lights: Light[]; star: Light } {
  R(c, P.wdD, cx - 1, b - 4, 3, 4);
  const y0 = b - h + 3;
  const span = b - 4 - y0;
  const tiers = [
    [0, 0.24],
    [0.18, 0.47],
    [0.4, 0.72],
    [0.64, 1.0],
  ] as const;
  const maxHW = Math.round(h * 0.3);
  const lights: Light[] = [];
  tiers.forEach(([a, z], i) => {
    const ta = y0 + Math.round(a * span);
    const tz = y0 + Math.round(z * span);
    const hwA = 1 + i;
    const hwZ = Math.round((maxHW * (i + 1.4)) / 4.4);
    const hwAt = (y: number) => Math.round(lerp(hwA, hwZ, (y - ta) / Math.max(1, tz - ta)));
    for (let y = ta; y <= tz; y++) {
      const hw = hwAt(y);
      for (let xx = -hw; xx <= hw; xx++) R(c, xx < 1 ? P.pnM : P.pnD, cx + xx, y);
      if (dz(cx - hw, y, 10)) R(c, P.snS, cx - hw, y);
    }
    for (let xx = -hwZ; xx <= hwZ; xx++) {
      if (hash(xx, i) < 0.72) R(c, xx < 2 ? P.snL : P.snS, cx + xx, tz);
      if (Math.abs(xx) > hwZ - 3 && hash(xx, i + 9) < 0.6) R(c, P.snH, cx + xx, tz - 1);
    }
    for (let k = 0; k < 3; k++) {
      const f = (k + 0.6) / 3.2;
      const y = Math.round(lerp(ta + 2, tz - 2, f));
      const hw = hwAt(y);
      lights.push({
        x: cx + Math.round(lerp(-hw + 1, hw - 1, i % 2 ? 1 - f : f)),
        y,
        ph: (i * 3 + k) % 4,
      });
    }
  });
  return { lights, star: { x: cx, y: y0 - 2, ph: 0 } };
}

const BOXES = [
  [-14, 7, 5, P.red, P.yel],
  [5, 7, 6, P.grn, P.red],
  [-6, 5, 4, P.parch, P.red],
  [12, 5, 4, P.ice, P.red],
  [-20, 5, 4, P.yel, P.red],
] as const;
/** Presents under the tree: one per gift seen, up to five. */
export function presents(c: Ctx, cx: number, b: number, n: number): void {
  for (let i = 0; i < Math.min(n, BOXES.length); i++) {
    const box = BOXES[i];
    if (box) present(c, cx + box[0], box[1], box[2], box[3], box[4], b);
  }
}
export function present(
  c: Ctx,
  x: number,
  w: number,
  h: number,
  col: string,
  rib: string,
  b: number,
): void {
  const y = b - h + 1;
  R(c, P.snS, x - 1, b + 1, w + 2, 1);
  R(c, col, x, y, w, h);
  R(c, rib, x + (w >> 1), y, 1, h);
  R(c, rib, x, y + (h >> 1) - 1, w, 1);
  R(c, rib, x + (w >> 1) - 1, y - 1);
  R(c, rib, x + (w >> 1) + 1, y - 1);
}

/** USDC fuel waiting in the camp: a wood pile beside the fire, up to five logs. */
export function pile(c: Ctx, x: number, b: number, n: number): void {
  const lens = [10, 9, 8, 6, 5];
  const shown = Math.min(5, n);
  for (let i = 0; i < shown; i++) {
    const y = b - 2 - i * 2;
    const lx = x + (i % 2);
    const len = lens[i] ?? 5;
    R(c, P.wd, lx, y, len, 1);
    R(c, P.wdD, lx, y + 1, len, 1);
    R(c, P.wdL, lx + len - 1, y, 1, 2);
  }
  if (shown > 0) R(c, P.snH, x + 2, b - 1 - shown * 2, 4, 1);
}

export const SACK = ["..k...", ".kk...", ".wwww.", "wwwwww", "wLwwww", "wwwwLw", ".wwww."] as const;
export const SACK_MAP = { k: P.wdD, w: P.wdL, L: P.wd };
/** The entry wallet: a sack at the path into camp. */
export function sack(c: Ctx, x: number, b: number): void {
  sprite(c, SACK, SACK_MAP, x - 3, b - 6);
  R(c, P.snS, x - 3, b + 1, 6, 1);
}

/** The sled, parked by the path (Take out). */
export function sled(c: Ctx, x: number, y: number): void {
  R(c, P.red, x, y + 3, 11, 1);
  R(c, P.red, x + 10, y + 1, 1, 2);
  R(c, P.red, x + 9, y, 1, 1);
  R(c, P.wd, x + 1, y + 1, 8, 2);
  R(c, P.wdD, x + 1, y + 2, 8, 1);
  R(c, P.wd, x + 2, y - 1, 6, 1);
  R(c, P.wdL, x + 7, y - 1);
}

const STONES: readonly (readonly [number, number])[] = [
  [-9, 0],
  [-7, 2],
  [-3, 3],
  [1, 3],
  [5, 3],
  [8, 2],
  [9, 0],
];
export function stones(c: Ctx, cx: number, b: number): void {
  for (const [dx, dy] of STONES) {
    R(c, P.mtn, cx + dx - 1, b + dy - 1, 2, 1);
    R(c, P.wdD, cx + dx - 1, b + dy, 2, 1);
  }
}

/** A lantern's post and frame. */
export function lanternHousing(c: Ctx, x: number, b: number): void {
  R(c, P.wdD, x, b - 10, 1, 10);
  R(c, P.snH, x - 1, b, 3, 1);
  R(c, P.wdD, x - 2, b - 16, 5, 1);
  R(c, P.wdD, x - 2, b - 11, 5, 1);
  R(c, P.wdD, x - 2, b - 15, 1, 4);
  R(c, P.wdD, x + 2, b - 15, 1, 4);
  R(c, P.wdD, x, b - 17);
  R(c, P.snH, x - 1, b - 17);
  R(c, P.snH, x + 1, b - 17);
}

/** Lantern glass: the ML-DSA key is a lattice, the LMS key a chain of links. */
export function lanternGlass(
  c: Ctx,
  x: number,
  top: number,
  kind: 0 | 1,
  lit: boolean,
  cracked: boolean,
): void {
  for (let j = 0; j < 4; j++)
    for (let i = -1; i <= 1; i++) {
      const pat = kind === 0 ? (i + j) % 2 === 0 : i === 0 ? j % 2 === 1 : j % 2 === 0;
      R(c, lit ? (pat ? P.snH : P.ice) : pat ? P.snS : P.mtn, x + i, top + j);
    }
  if (kind === 1 && cracked) {
    R(c, P.bar, x - 1, top);
    R(c, P.bar, x, top + 1);
    R(c, P.bar, x + 1, top + 3);
  }
}

// ---------- small icons for the action plank (same grid) ----------

export type IconName = "wood" | "pass" | "sled" | "fire" | "key";
export const ICONS: Record<IconName, { rows: readonly string[]; map: Record<string, string> }> = {
  wood: {
    rows: [
      ".........",
      "......y..",
      ".....yyy.",
      "......y..",
      "bbbbbbbc.",
      "aaaaaaacc",
      "dddddddc.",
    ],
    map: { a: P.wd, b: P.wdL, c: P.wdL, d: P.wdD, y: P.yel },
  },
  pass: {
    rows: [
      "dddddddd.",
      "drrcccccd",
      "drrc...cd",
      "drrcccccd",
      "drrc..ccd",
      "drrcccccd",
      "dddddddd.",
    ],
    map: { d: P.wdD, r: P.red, c: P.core },
  },
  sled: {
    rows: [
      ".........",
      ".........",
      "rrrrrrr..",
      "RRRRRRR..",
      ".d....d..",
      "ddddddddd",
      "........d",
    ],
    map: { r: P.red, R: P.redD, d: P.wdD },
  },
  fire: {
    rows: [
      "...r.....",
      "...yr....",
      "..ryyr...",
      "..yccy...",
      ".ryccyr..",
      "ddddddd..",
      ".d...d...",
    ],
    map: { r: P.red, y: P.yel, c: P.core, d: P.wdD },
  },
  key: {
    rows: [
      ".........",
      ".yyy.....",
      "y...y....",
      "y...yyyyy",
      "y...y.y.y",
      ".yyy.....",
      ".........",
    ],
    map: { y: P.yel },
  },
};
export function icon(c: Ctx, name: IconName, x: number, y: number): void {
  const i = ICONS[name];
  sprite(c, i.rows, i.map, x, y);
}
