/** Pixel icons drawn from char grids as inline SVG (no image files). */
import { P, SHIELD_C, SHIELD_L, SH_GLOW, SH_MAP, type ColourMap } from "../scene/art.ts";

interface Grid {
  rows: readonly string[];
  map: ColourMap;
}

const W = { o: P.wd0, a: P.wd3, b: P.wd2, c: P.wd1 };

const GRIDS = {
  /** A log with a "+": Add wood. */
  wood: {
    rows: [
      "...........ff...",
      "...........ff...",
      ".........ffffff.",
      ".........ffffff.",
      "...........ff...",
      "...........ff...",
      "................",
      "..oooooooooooo..",
      ".obbbbbbbbbboaao",
      ".obccbbbbbbboaco",
      ".obbbbbccbbboaao",
      "..oooooooooooo..",
    ],
    map: { ...W, f: P.f1 },
  },
  /** A pass card: Keeper's pass. */
  pass: {
    rows: [
      "..oooo..oooo..",
      ".oppppoopppppo",
      ".opppppppppppo",
      ".opccccccppppo",
      ".opppppppppppo",
      ".opccccpppppro",
      ".oppppppppprro",
      ".opcccppppprro",
      ".opppppppppppo",
      ".oooooooooooo.",
    ],
    map: { o: P.wd0, p: P.pa0, c: P.wd2, r: P.f3 },
  },
  /** A sack with an arrow out: Take out. */
  out: {
    rows: [
      "..........f...",
      ".........fff..",
      "........fffff.",
      "....oo....f...",
      ".....oo...f...",
      "....oaao......",
      "...oaaaao.....",
      "..oaaaaaaso...",
      ".oaaaaaaasso..",
      ".oaaaaaaasso..",
      ".oaaaaaasso...",
      "..oooooooo....",
    ],
    map: { o: P.wd0, a: P.pa1, s: P.wd3, f: P.f1 },
  },
  menu: {
    rows: [
      "oooooooo",
      "oooooooo",
      "........",
      "oooooooo",
      "oooooooo",
      "........",
      "oooooooo",
      "oooooooo",
    ],
    map: { o: P.pa0 },
  },
  close: {
    rows: [
      "oo....oo",
      "ooo..ooo",
      ".oooooo.",
      "..oooo..",
      "..oooo..",
      ".oooooo.",
      "ooo..ooo",
      "oo....oo",
    ],
    map: { o: P.wd1 },
  },
  tag: {
    rows: [
      "...oooooo",
      "..oaaaaao",
      ".oaaaaaao",
      "oaoaaaaao",
      ".oaaaaaao",
      "..oaaaaao",
      "...oooooo",
    ],
    map: { o: P.wd1, a: P.f1 },
  },
  cal: {
    rows: [".o...o.", "ooooooo", "orrrrro", "ooooooo", "owowowo", "ooooooo", "owowowo", "ooooooo"],
    map: { o: P.wd1, r: P.f3, w: P.pa0 },
  },
  lock: {
    rows: ["..ooo..", ".o...o.", ".o...o.", "ooooooo", "oaaaaao", "oaaoaao", "oaaoaao", "ooooooo"],
    map: { o: P.wd1, a: P.sn2 },
  },
  keeper: {
    rows: ["..ooo..", ".oRRRo.", "oRRRRRo", "oWWWWWo", "oSSSeSo", ".oSSSo.", "oFFFFFo"],
    map: { o: P.wd0, R: P.f3, W: P.sn1, S: P.skin, e: P.ink, F: P.f2 },
  },
  flame: {
    rows: ["...o...", "..oao..", ".oaao..", ".oabao.", "oabbbao", "oabcbao", ".oaaao."],
    map: { o: P.wd0, a: P.f2, b: P.f1, c: P.f0 },
  },
  key: {
    rows: [
      ".ooo.......",
      "oaaao......",
      "oa.aooooooo",
      "oaaaaaaaaao",
      "oa.aoooaoao",
      "oaaao..o.o.",
      ".ooo.......",
    ],
    map: { o: P.wd0, a: P.f1 },
  },
  tick: {
    rows: ["......oo", ".....ooo", "o...ooo.", "oo.ooo..", "ooooo...", ".ooo....", "..o....."],
    map: { o: P.pn1 },
  },
  shieldL: { rows: SHIELD_L, map: SH_MAP },
  shieldC: { rows: SHIELD_C, map: SH_MAP },
  shieldLGlow: { rows: SHIELD_L, map: SH_GLOW },
  shieldCGlow: { rows: SHIELD_C, map: SH_GLOW },
} satisfies Record<string, Grid>;

export type IconName = keyof typeof GRIDS;

/** Run-length rects for each row, computed once per icon. */
const CACHE = new Map<
  IconName,
  { w: number; h: number; rects: [number, number, number, string][] }
>();
function rects(name: IconName) {
  const hit = CACHE.get(name);
  if (hit) return hit;
  const grid: Grid = GRIDS[name];
  const out: [number, number, number, string][] = [];
  grid.rows.forEach((row, y) => {
    let st = 0;
    for (let i = 1; i <= row.length; i++) {
      if (i === row.length || row.charAt(i) !== row.charAt(st)) {
        const colour = grid.map[row.charAt(st)];
        if (colour !== undefined) out.push([st, y, i - st, colour]);
        st = i;
      }
    }
  });
  const made = { w: Math.max(...grid.rows.map((r) => r.length)), h: grid.rows.length, rects: out };
  CACHE.set(name, made);
  return made;
}

/** A decorative pixel icon; `px` is the CSS size of one art pixel. */
export function Icon(props: { name: IconName; px?: number; className?: string }) {
  const { w, h, rects: rs } = rects(props.name);
  const px = props.px ?? 3;
  return (
    <svg
      className={props.className ?? "pix"}
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      width={w * px}
      height={h * px}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {rs.map(([x, y, rw, fill]) => (
        <rect key={`${String(x)}-${String(y)}`} x={x} y={y} width={rw} height={1} fill={fill} />
      ))}
    </svg>
  );
}
