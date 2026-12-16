/**
 * The pixel art of the camp, drawn in code (SPEC 5.1, 5.3): one palette,
 * deterministic noise, char-grid sprites, the hanging sign, the log frame
 * and the textures the page uses as CSS backgrounds. No image files.
 */

/** The palette. Every pixel on the page comes from these colours. */
export const P = {
  sky0: "#060a1c",
  sky1: "#0b1431",
  sky2: "#13214d",
  sky3: "#1d326e",
  aur: "#3fd9a8",
  sn0: "#f3f7ff",
  sn1: "#c4d2ee",
  sn2: "#8597c7",
  sn3: "#4f5f92",
  pn0: "#0c2430",
  pn1: "#1a4a4f",
  wd0: "#24130c",
  wd1: "#4f2c19",
  wd2: "#86502b",
  wd3: "#c3803f",
  f0: "#fff4c0",
  f1: "#ffcf3a",
  f2: "#ff8a1c",
  f3: "#dc4318",
  f4: "#7e1d12",
  pa0: "#f2e3bd",
  pa1: "#d6bb86",
  ink: "#1a1020",
  skin: "#e8b48c",
} as const;

export type Colour = (typeof P)[keyof typeof P];
export type ColourMap = Readonly<Record<string, string>>;

/** A small deterministic generator (no Math.random in the art). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

/** Hash noise in [0, 1) for a pixel. */
export function hash(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export type Ctx = CanvasRenderingContext2D;

/** Draws a char-grid sprite; '.' and unmapped characters are empty. */
export function spr(
  g: Ctx,
  rows: readonly string[],
  map: ColourMap,
  x: number,
  y: number,
  flip = false,
): void {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? "";
    for (let c = 0; c < row.length; c++) {
      const colour = map[row.charAt(c)];
      if (colour === undefined) continue;
      g.fillStyle = colour;
      g.fillRect(flip ? x + row.length - 1 - c : x + c, y + r, 1, 1);
    }
  }
}

// ------------------------------------------------------------------ sprites

/** The keeper: knit cap, scarf, a pass card on the belt. Faces right. */
export const KEEPER = [
  "....WW.....",
  "...oRRRo...",
  "..oRRRRRo..",
  "..oRRRRrro.",
  "..oWwWwWWo.",
  "..oSSSSSSo.",
  "..oSSSSeSo.",
  "..ooSSSSo..",
  ".oFFFFFFFo.",
  ".oCFfCCCCo.",
  ".oCFfCCMMo.",
  ".oCCCCCMMo.",
  ".obbbbPPbo.",
  ".oCCCCPPCo.",
  "..oCCCCCo..",
  "..oTToTTo..",
  "..oBBoBBo..",
  "..ooo.ooo..",
] as const;
export const KEEPER_STEP = [
  ...KEEPER.slice(0, 15),
  "..oTTooTTo.",
  "..oBBo.oBBo",
  "..ooo..ooo.",
] as const;
export const KEEPER_BLINK = KEEPER.map((r, i) => (i === 6 ? r.replace("e", "S") : r));
export const KMAP: ColourMap = {
  o: P.wd0,
  W: P.sn0,
  w: P.sn1,
  R: P.f3,
  r: P.f4,
  S: P.skin,
  e: P.ink,
  F: P.f2,
  f: P.f3,
  C: P.pn1,
  M: P.f3,
  b: P.wd1,
  P: P.pa0,
  T: P.sn3,
  B: P.wd1,
};

/** Shields: lattice face (ML-DSA) and chain face (LMS). */
export const SHIELD_L = [
  "ooooooooooo",
  "oGGGGGGGGGo",
  "oGkKkkKkkGo",
  "oGKkKkkKkGo",
  "oGkkKkKkkGo",
  "oGkKkKkKkGo",
  "oGKkkKkkKGo",
  ".oGkKkKkGo.",
  ".oGKkkkKGo.",
  "..oGkKkGo..",
  "...oGKGo...",
  "....oGo....",
  ".....o.....",
] as const;
export const SHIELD_C = [
  "ooooooooooo",
  "oGGGGGGGGGo",
  "oGdcccccdGo",
  "oGdcdddcdGo",
  "oGdcccccdGo",
  "oGdddcdddGo",
  "oGddcccddGo",
  ".oGdcdcdGo.",
  ".oGdcdcdGo.",
  "..oGcccGo..",
  "...oGdGo...",
  "....oGo....",
  ".....o.....",
] as const;
export const SH_MAP: ColourMap = { o: P.wd0, G: P.sn2, k: P.sky3, K: P.sn1, d: P.wd1, c: P.sn1 };
export const SH_GLOW: ColourMap = { o: P.wd0, G: P.f1, k: P.sky3, K: P.f0, d: P.wd1, c: P.f0 };

export const SACK = [
  "...ooo....",
  "..obbbo...",
  "...oso....",
  "..oaaao...",
  ".oaaaaao..",
  "oaaaaaaao.",
  "oaaaccaao.",
  "oaaacaaso.",
  "oaaaaaaso.",
  ".oaaaasso.",
  "..ooooooo.",
] as const;
export const SACK_MAP: ColourMap = { o: P.wd0, b: P.wd1, s: P.wd3, a: P.pa1, c: P.wd2 };

export const LANTERN = [".oo.", "oooo", "oabo", "obco", "oabo", "oooo"] as const;

// ------------------------------------------------------------------ the logo

const GLYPH: Record<string, readonly string[]> = {
  B: [
    "######.",
    "##...##",
    "##...##",
    "##..##.",
    "######.",
    "##...##",
    "##...##",
    "##...##",
    "##...##",
    "##...##",
    "######.",
  ],
  o: ["", "", "", "", ".####.", "##..##", "##..##", "##..##", "##..##", "##..##", ".####."],
  n: ["", "", "", "", "#####.", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##"],
  d: [
    "....##",
    "....##",
    "....##",
    "....##",
    ".#####",
    "##..##",
    "##..##",
    "##..##",
    "##..##",
    "##..##",
    ".#####",
  ],
  f: [
    "..###",
    ".##..",
    ".##..",
    ".##..",
    "#####",
    ".##..",
    ".##..",
    ".##..",
    ".##..",
    ".##..",
    ".##..",
  ],
  i: ["", "", "", "", "##", "##", "##", "##", "##", "##", "##"],
  r: ["", "", "", "", "##.###", "####..", "###...", "##....", "##....", "##....", "##...."],
  e: ["", "", "", "", ".####.", "##..##", "##..##", "######", "##....", "##....", ".#####"],
};
const ROWCOL = [P.f0, P.f0, P.f0, P.f0, P.f0, P.f1, P.f1, P.f1, P.f2, P.f2, P.f3];
const FLAME_A = ["..o.", ".oao", "oabo", "obco", ".oo."];
const FLAME_B = [".o..", "oao.", "oabo", "obco", ".oo."];
const FLAME_MAP: ColourMap = { o: P.wd0, a: P.f2, b: P.f1, c: P.f0 };

/** Pixels of the word, computed once. */
const LOGO: { pts: [number, number][]; on: Set<number>; dots: number[] } = (() => {
  const pts: [number, number][] = [];
  const on = new Set<number>();
  const dots: number[] = [];
  let x = 0;
  for (const ch of "Bondfire") {
    const gl = GLYPH[ch] ?? [];
    let w = 0;
    for (let r = 0; r < 11; r++) {
      const row = gl[r] ?? "";
      w = Math.max(w, row.length);
      for (let c = 0; c < row.length; c++)
        if (row.charAt(c) === "#") {
          pts.push([x + c, r]);
          on.add((x + c) * 64 + r);
        }
    }
    if (ch === "i") dots.push(x);
    x += w + 1;
  }
  return { pts, on, dots };
})();
const LOGO_W = 51;

function drawLogo(g: Ctx, x0: number, y0: number, k: number) {
  g.fillStyle = P.wd0;
  for (const [x, y] of LOGO.pts) {
    g.fillRect(x0 + x - 1, y0 + y - 1, 3, 3);
    g.fillRect(x0 + x, y0 + y + 2, 2, 1);
  }
  for (const [x, y] of LOGO.pts) {
    g.fillStyle = ROWCOL[y] ?? P.f3;
    g.fillRect(x0 + x, y0 + y, 1, 1);
  }
  g.fillStyle = "#fffbe8";
  for (const [x, y] of LOGO.pts)
    if (!LOGO.on.has((x - 1) * 64 + y) && y < 6) g.fillRect(x0 + x, y0 + y, 1, 1);
  // The dot of the i is a small flame.
  for (const ix of LOGO.dots) spr(g, k ? FLAME_A : FLAME_B, FLAME_MAP, x0 + ix - 1, y0 - 1);
}

export const SIGN_W = 72;
export const SIGN_BOARD = 26;

/** The hanging sign with the word mark; `rope` is in art pixels. */
export function drawSign(g: Ctx, rope: number, k: number): void {
  const W = SIGN_W;
  const H = rope + SIGN_BOARD + 5;
  g.clearRect(0, 0, W, H);
  const top = rope;
  for (const rx of [12, W - 13]) {
    for (let y = 0; y < top + 3; y++) {
      g.fillStyle = (y + rx) % 3 === 0 ? P.wd1 : P.wd3;
      g.fillRect(rx, y, 1, 1);
      g.fillStyle = P.wd1;
      g.fillRect(rx + 1, y, 1, 1);
    }
  }
  const bx = 1;
  const by = top + 2;
  const bw = W - 2;
  const bh = SIGN_BOARD - 4;
  g.fillStyle = P.wd0;
  g.fillRect(bx, by, bw, bh);
  g.fillStyle = P.wd2;
  g.fillRect(bx + 1, by + 1, bw - 2, bh - 2);
  const R = rng(19);
  for (let y = by + 2; y < by + bh - 1; y += 2) {
    for (let i = 0; i < 3; i++) {
      const gx = bx + 2 + Math.floor(R() * (bw - 14));
      const gl = 4 + Math.floor(R() * 10);
      g.fillStyle = R() < 0.75 ? P.wd1 : P.wd3;
      g.fillRect(gx, y, gl, 1);
    }
  }
  g.fillStyle = P.wd1;
  g.fillRect(bx + 1, by + 11, bw - 2, 1);
  g.fillRect(bx + 1, by + bh - 2, bw - 2, 1);
  g.fillStyle = P.wd3;
  g.fillRect(bx + 1, by + 1, bw - 2, 1);
  g.fillRect(bx + 1, by + 12, bw - 2, 1);
  for (const nx of [12, W - 13]) {
    g.fillStyle = P.sn3;
    g.fillRect(nx, by + 2, 2, 2);
    g.fillStyle = P.sn1;
    g.fillRect(nx, by + 2, 1, 1);
  }
  for (let x = bx - 1; x < bx + bw + 1; x++) {
    const h =
      2 +
      Math.max(0, Math.round(1.4 * Math.sin(x / 4.3) + 0.8 * Math.sin(x / 1.9 + 1))) +
      (x > 18 && x < 34 ? 1 : 0);
    g.fillStyle = P.sn0;
    g.fillRect(x, by - h + 1, 1, h);
    g.fillStyle = P.sn1;
    g.fillRect(x, by + 1, 1, hash(x, 9) < 0.25 ? 2 : 1);
  }
  for (const [ix, il] of [
    [6, 3],
    [9, 2],
    [28, 4],
    [31, 2],
    [50, 3],
    [63, 2],
    [66, 4],
  ] as const) {
    g.fillStyle = P.sn1;
    g.fillRect(ix, by + bh, 1, il);
    g.fillStyle = P.sn0;
    g.fillRect(ix, by + bh, 1, 1);
  }
  drawLogo(g, Math.floor((W - LOGO_W) / 2), by + 5, k);
}

// ------------------------------------------------------------------ the log frame (desktop)

const SNOWFLAKE = [
  "o...o...o",
  ".o..o..o.",
  "..o.o.o..",
  "...ooo...",
  "ooooooooo",
  "...ooo...",
  "..o.o.o..",
  ".o..o..o.",
  "o...o...o",
];

export function drawFrame(f: Ctx, W: number, H: number, B: number): void {
  const px = (c: string, x: number, y: number, w = 1, h = 1) => {
    f.fillStyle = c;
    f.fillRect(x | 0, y | 0, w, h);
  };
  f.clearRect(0, 0, W, H);
  const R = rng(5);
  px(P.wd0, 0, 0, W, H);
  px(P.wd2, 1, 1, W - 2, H - 2);
  for (let i = 0; i < (W + H) * 1.2; i++) {
    const horiz = R() < W / (W + H);
    const c = R() < 0.8 ? P.wd1 : P.wd3;
    if (horiz) {
      const x = Math.floor(R() * W);
      const y = R() < 0.5 ? 2 + Math.floor(R() * (B - 4)) : H - B + 2 + Math.floor(R() * (B - 4));
      px(c, x, y, 3 + Math.floor(R() * 8), 1);
    } else {
      const y = Math.floor(R() * H);
      const x = R() < 0.5 ? 2 + Math.floor(R() * (B - 4)) : W - B + 2 + Math.floor(R() * (B - 4));
      px(c, x, y, 1, 3 + Math.floor(R() * 8));
    }
  }
  px(P.wd3, 1, 1, W - 2, 1);
  px(P.wd3, 1, 1, 1, H - 2);
  px(P.wd1, 1, H - 2, W - 2, 1);
  px(P.wd1, W - 2, 1, 1, H - 2);
  px(P.wd1, 4, 4, W - 8, 1);
  px(P.wd1, 4, 4, 1, H - 8);
  px(P.wd1, 4, H - 5, W - 8, 1);
  px(P.wd1, W - 5, 4, 1, H - 8);
  px(P.wd3, 5, 5, W - 10, 1);
  px(P.wd3, 5, 5, 1, H - 10);
  px(P.wd3, 5, H - 4, W - 10, 1);
  px(P.wd3, W - 4, 5, 1, H - 10);
  f.clearRect(B, B, W - 2 * B, H - 2 * B);
  px(P.wd0, B - 1, B - 1, W - 2 * B + 2, 1);
  px(P.wd0, B - 1, B - 1, 1, H - 2 * B + 2);
  px(P.wd0, B - 1, H - B, W - 2 * B + 2, 1);
  px(P.wd0, W - B, B - 1, 1, H - 2 * B + 2);
  for (const [cx, cy] of [
    [0, 0],
    [W - 11, 0],
    [0, H - 11],
    [W - 11, H - 11],
  ] as const) {
    px(P.wd0, cx, cy, 11, 11);
    px(P.wd1, cx + 1, cy + 1, 9, 9);
    spr(f, SNOWFLAKE, { o: P.wd3 }, cx + 1, cy + 1);
    px(P.sn1, cx + 5, cy + 5);
  }
  for (let x = 40; x < W - 40; x += 48) {
    px(P.wd0, x, 3, 4, 4);
    px(P.wd3, x + 1, 4, 2, 2);
    px(P.wd0, x, H - 7, 4, 4);
    px(P.wd3, x + 1, H - 6, 2, 2);
  }
  for (let x = 0; x < W; x++) {
    const h = 1 + Math.round(1.5 + Math.sin(x / 9) * 1.2 + Math.sin(x / 3.7) * 0.6);
    px(P.sn0, x, 0, 1, h);
    px(P.sn1, x, h, 1, 1);
  }
  for (let x = B; x < W - B; x++) {
    const h = Math.max(0, Math.round(1 + Math.sin(x / 7) * 1.3));
    if (h) {
      px(P.sn1, x, H - B - h + 1, 1, h);
      px(P.sn0, x, H - B - h + 1, 1, 1);
    }
  }
  for (let x = B + 3; x < W - B - 3; x += 5 + Math.floor(hash(x, 1) * 9)) {
    const l = 2 + Math.floor(hash(x, 2) * 4);
    px(P.sn1, x, B, 1, l);
    px(P.sn0, x, B, 1, 1);
    if (l > 3) px(P.sn1, x + 1, B, 1, 1);
  }
}

// ------------------------------------------------------------------ textures for the page

function texture(w: number, h: number, paint: (g: Ctx) => void): string | null {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) return null;
  paint(g);
  try {
    return `url(${c.toDataURL()})`;
  } catch {
    return null;
  }
}

function plank(base: string, grain: string, hi: string, seed: number): string | null {
  return texture(48, 16, (g) => {
    const R = rng(seed);
    g.fillStyle = base;
    g.fillRect(0, 0, 48, 16);
    for (let y = 1; y < 16; y += 2) {
      const x = Math.floor(R() * 48);
      const len = 6 + Math.floor(R() * 18);
      g.fillStyle = R() < 0.7 ? grain : hi;
      for (let i = 0; i < len; i++)
        g.fillRect((x + i) % 48, y + (i > len / 2 && R() < 0.3 ? 1 : 0), 1, 1);
    }
    g.fillStyle = grain;
    g.fillRect(31, 7, 3, 2);
    g.fillRect(32, 6, 1, 4);
  });
}

/** The snow cap that lies on planks and the action bar. */
function snowcap(): string | null {
  return texture(24, 6, (g) => {
    for (let x = 0; x < 24; x++) {
      const h = 2 + Math.max(0, Math.round(1.4 * Math.sin((x / 24) * Math.PI * 4) + hash(x, 3)));
      g.fillStyle = P.sn0;
      g.fillRect(x, 6 - h, 1, h - 1);
      g.fillStyle = P.sn1;
      g.fillRect(x, 5, 1, 1);
    }
  });
}

/**
 * Generates the wood, ember, parchment and snow textures once and sets them
 * as CSS custom properties; the stylesheet falls back to flat colours.
 */
export function installTextures(root: HTMLElement = document.documentElement): void {
  const set = (name: string, value: string | null) => {
    if (value) root.style.setProperty(name, value);
  };
  set("--tex-wood", plank(P.wd2, P.wd1, P.wd3, 7));
  set("--tex-wood-dark", plank(P.wd1, P.wd0, P.wd2, 13));
  set("--tex-ember", plank(P.f2, P.f3, P.f1, 11));
  set("--tex-snowcap", snowcap());
  set(
    "--tex-parch",
    texture(32, 32, (g) => {
      const R = rng(3);
      g.fillStyle = P.pa0;
      g.fillRect(0, 0, 32, 32);
      g.fillStyle = P.pa1;
      for (let i = 0; i < 22; i++) g.fillRect(Math.floor(R() * 32), Math.floor(R() * 32), 1, 1);
      g.fillStyle = "#fff9e6";
      for (let i = 0; i < 8; i++) g.fillRect(Math.floor(R() * 32), Math.floor(R() * 32), 1, 1);
    }),
  );
}
