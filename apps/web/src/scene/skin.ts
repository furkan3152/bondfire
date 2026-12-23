/**
 * The textures of the owner app's page as CSS variables: wood grain,
 * planks, parchment, the dark wall behind the page. Each is a small canvas drawn
 * with `fillRect`, one canvas pixel per page pixel (--u), so the style sheet
 * scales it by a whole number. No image files.
 */
import { P, R, hash, layer, type Ctx } from "./art.ts";

const tile = (w: number, h: number, draw: (g: Ctx) => void): string => {
  const [c, g] = layer(w, h);
  draw(g);
  return `url("${c.toDataURL()}")`;
};

/** Strokes along the grain that wrap around, so the tile has no seam. */
function strokes(g: Ctx, w: number, h: number, n: number, col: string, max: number, seed: number) {
  for (let i = 0; i < n; i++) {
    const y = Math.floor(hash(i, seed) * h);
    const x = Math.floor(hash(i, seed + 1) * w);
    const len = 3 + Math.floor(hash(i, seed + 2) * max);
    for (let k = 0; k < len; k++) R(g, col, (x + k) % w, y);
  }
}

function knot(g: Ctx, x: number, y: number, dark: string, mid: string): void {
  R(g, dark, x + 1, y, 4, 1);
  R(g, dark, x, y + 1, 1, 2);
  R(g, dark, x + 5, y + 1, 1, 2);
  R(g, dark, x + 1, y + 3, 4, 1);
  R(g, mid, x + 2, y + 1, 2, 2);
}

const grain = (base: string, dark: string, light: string) =>
  tile(64, 24, (g) => {
    R(g, base, 0, 0, 64, 24);
    strokes(g, 64, 24, 30, dark, 13, 101);
    strokes(g, 64, 24, 9, light, 8, 131);
    knot(g, 40, 13, dark, dark);
  });

/** Boards side by side, each 12 pixels high, with a seam and the ends of a few boards. */
const planks = (base: string, dark: string, light: string, seam: string) =>
  tile(96, 24, (g) => {
    R(g, base, 0, 0, 96, 24);
    strokes(g, 96, 24, 40, dark, 15, 151);
    strokes(g, 96, 24, 10, light, 9, 171);
    for (const [y, end] of [
      [0, 22],
      [12, 70],
    ] as const) {
      R(g, light, 0, y, 96, 1);
      R(g, seam, 0, y + 11, 96, 1);
      R(g, seam, end, y, 1, 11);
      R(g, light, end + 1, y, 1, 11);
      R(g, seam, end - 3, y + 5);
      R(g, seam, end + 4, y + 5);
    }
  });

const paper = tile(64, 64, (g) => {
  R(g, P.parch, 0, 0, 64, 64);
  for (let i = 0; i < 90; i++) {
    const x = Math.floor(hash(i, 201) * 64);
    const y = Math.floor(hash(i, 202) * 64);
    const k = hash(i, 203);
    if (k < 0.5) R(g, "#e2d5b1", x, y);
    else if (k < 0.74) R(g, "#f2e9d0", x, y);
    else if (k < 0.92) R(g, "#e2d5b1", x, y, 2, 1);
    else R(g, "#d9c99f", x, y);
  }
});

/** The wall behind everything: dark boards 25 pixels high, with long grain, seams and nails. */
const wall = tile(240, 100, (g) => {
  R(g, "#291710", 0, 0, 240, 100);
  strokes(g, 240, 100, 210, "#1e100b", 26, 301);
  strokes(g, 240, 100, 70, "#331e15", 18, 331);
  for (const [i, ends] of [
    [0, [61, 190]],
    [1, [126]],
    [2, [22, 168]],
    [3, [97, 221]],
  ] as const) {
    const y = i * 25;
    R(g, "#331e15", 0, y, 240, 1);
    R(g, "#160b07", 0, y + 24, 240, 1);
    knot(g, 30 + i * 53, y + 9 + (i % 2) * 5, "#1a0d08", "#23130d");
    for (const x of ends) {
      R(g, "#160b07", x, y, 1, 24);
      R(g, "#331e15", x + 1, y, 1, 24);
      for (const [dx, dy] of [
        [-4, 5],
        [-4, 18],
        [5, 5],
        [5, 18],
      ] as const)
        R(g, "#4a3529", x + dx, y + dy);
    }
  }
});

const FLAKE = ["..#.#..", "...#...", "#..#..#", ".#####.", "#..#..#", "...#...", "..#.#.."];

/** A bent brass corner for a sheet of parchment, turned to each corner. */
const corner = (right: boolean, low: boolean) =>
  tile(7, 7, (g) => {
    const put = (col: string, x: number, y: number) => {
      R(g, col, right ? 6 - x : x, low ? 6 - y : y);
    };
    for (let i = 0; i < 7; i++) {
      put("#8a6636", i, 0);
      put("#8a6636", 0, i);
      if (i > 0 && i < 6) {
        put("#c9a46a", i, 1);
        put("#c9a46a", 1, i);
      }
    }
    put("#8a6636", 6, 1);
    put("#8a6636", 1, 6);
    put("#8a6636", 2, 2);
  });

/** A flake that falls behind the page. */
const flake = (rows: readonly string[]) =>
  tile(rows[0]?.length ?? 1, rows.length, (g) => {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) if (row[i] === "#") R(g, P.snL, i, j);
    });
  });

/** Writes every texture on the root element; called once, before the first render. */
export function skin(): void {
  const vars: Record<string, string> = {
    "--tx-wood": grain(P.wd, "#5f3421", "#8f5533"),
    "--tx-wood-lit": grain("#8a5233", "#6e3d26", "#a5663c"),
    "--tx-wood-red": grain("#8c2a1c", "#6f1f15", "#a63a28"),
    "--tx-planks": planks("#6a3b25", "#542d1c", "#7f4a2e", "#2c170f"),
    "--tx-paper": paper,
    "--tx-wall": wall,
    "--tx-c-tl": corner(false, false),
    "--tx-c-tr": corner(true, false),
    "--tx-c-bl": corner(false, true),
    "--tx-c-br": corner(true, true),
    "--tx-flake": flake(FLAKE),
    "--tx-flake-s": flake([".#.", "###", ".#."]),
  };
  const { style, classList } = document.documentElement;
  for (const [k, v] of Object.entries(vars)) style.setProperty(k, v);
  classList.add("desk-page");
}
