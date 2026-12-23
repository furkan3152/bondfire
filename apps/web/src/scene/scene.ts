/**
 * The night campsite: one low-resolution canvas scaled by an integer number
 * of device pixels, so every sprite sits on the same grid.
 *
 * On the owner app the camp is a picture in a window on the page
 * ({@link windowLayout}): it follows the size of that window and writes its
 * CSS variables on the picture's own element.
 *
 * On the gift and feedback pages it fills the screen ({@link computeLayout}),
 * moved aside (on a phone up) by a fixed `cam`, clear of the page's sheet. The
 * page's text there sits on a grid that divides the scene grid exactly, set by
 * the CSS variables this class writes on the root element.
 *
 * Sprites step at 10 fps inside a 30 fps loop that stops while the page is
 * hidden or the window is scrolled away. `prefers-reduced-motion` shows still
 * frames only.
 */
import { frameSize } from "./frame.ts";
import {
  P,
  R,
  cabin,
  dz,
  ease,
  hash,
  lanternGlass,
  lanternHousing,
  layer,
  lerp,
  mountains,
  peaksFor,
  pile,
  pineRow,
  present,
  presents,
  rng,
  sack,
  sled,
  sprite,
  stones,
  tree,
  type Ctx,
  type Light,
} from "./art.ts";

export type Mode = "landing" | "camp" | "gift";
export type Moment = "buy" | "light" | "sign" | "deflect" | "gift" | "sled";

export interface SceneState {
  /** 0 = no fire yet, 1..3 = tiers by camp value (log scale). */
  tier: 0 | 1 | 2 | 3;
  /** Logs in the fire (bonds), 0..5. */
  logs: number;
  /** Wood pile beside the fire (USDC fuel waiting in the camp), 0..5. */
  wood: number;
  /** The sack at the path: money waits in the entry wallet. */
  sack: boolean;
  /** The keeper stands by the fire while a pass is in force. */
  keeper: boolean;
  /** Presents under the tree: gifts seen on this device, 0..5. */
  presents: number;
  /** The LMS lantern shows cracks from leaf 900. */
  cracked: boolean;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Pt {
  x: number;
  b: number;
}

/** Everything placed in scene pixels. */
export interface Layout {
  W: number;
  H: number;
  /** Device pixels per scene pixel. */
  sd: number;
  dpr: number;
  /** One scene pixel and one text pixel in CSS px. */
  u: number;
  t: number;
  port: boolean;
  fx: number;
  hz: number;
  fb: number;
  cabinX: number;
  cabinBase: number;
  treeX: number;
  treeBase: number;
  treeH: number;
  lanDx: number;
  lanBase: number;
  /** The sheet's place on a full screen; empty in a window. */
  panel: Box;
  /** How far a full screen's picture is moved aside. */
  cam: { x: number; y: number };
  sack: Pt;
  pile: Pt;
  keepIdle: Pt;
  keepUp: Pt;
  shed: Pt;
  sled: Pt;
}

const DPR_MIN_TEXT = 16;

/** The camp that fills the screen of the gift and feedback pages, beside (on a phone above) their sheet. */
export function computeLayout(vw: number, vh: number, dpr: number): Layout {
  const port = vw / vh < 0.9;
  // Text pixel: the smallest whole number of device pixels that keeps body
  // text (11 text pixels per em in Pixelify Sans) at 16 CSS px or more.
  // A tall screen may use half a device pixel: rounding up to a whole one
  // made body text 22 CSS px in a narrow window on an ordinary monitor.
  const least = port ? Math.min(24, Math.max(DPR_MIN_TEXT, vw / 44)) : DPR_MIN_TEXT;
  const step = port ? 2 : 1;
  let tg = Math.ceil(((least * dpr) / 11) * step - 1e-9) / step;
  const target = (vw * dpr) / (port ? 120 : 220);
  // At least two text pixels per scene pixel on a phone and three on a wide
  // screen, so the art keeps its size next to the text (also at 200% zoom).
  let m = Math.max(port ? 2 : 3, Math.round(target / tg));
  // A scene pixel stays a whole number of device pixels.
  if (m * tg !== Math.round(m * tg)) m = Math.max(2, 2 * Math.round(target / tg / 2));
  // A large wide screen grows the text pixel with the scene pixel instead,
  // keeping 3 or 4 text pixels per scene pixel, so text keeps its size next
  // to the art (both stay whole numbers of device pixels).
  if (!port) {
    let k = Math.floor(m / 3);
    while (m % k !== 0) k--;
    tg *= k;
    m /= k;
  }
  const sd = m * tg;
  const W = Math.ceil((vw * dpr) / sd);
  const H = Math.ceil((vh * dpr) / sd);
  const u = sd / dpr;
  const fx = W >> 1;
  const L = { W, H, sd, dpr, u, t: tg / dpr, port, fx } as Layout;
  if (port) {
    L.hz = Math.round(H * 0.5);
    L.fb = Math.min(H - 58, L.hz + 54);
    L.cabinX = fx - 79;
    L.treeX = fx + 43;
    L.treeH = 50;
    L.lanDx = 22;
    const top = Math.max(50, Math.round(H * 0.3));
    L.panel = { x: 0, y: top, w: W, h: H - top };
  } else {
    L.cabinX = fx - 91;
    L.treeX = fx + 58;
    L.treeH = Math.min(56, Math.round(H * 0.42));
    L.lanDx = 25;
    L.hz = Math.round(H * 0.6);
    // The lanterns and the sack stand above the lower edge.
    L.fb = Math.min(H - 35, Math.max(Math.round(H * 0.77), L.hz + 11));
    if (L.fb - L.hz < 11) L.hz = L.fb - 11;
    const px = Math.round(W * 0.555);
    L.panel = { x: px, y: 2, w: W - 6 - px, h: H - 4 };
  }
  L.cabinBase = L.hz + (port ? 16 : 15);
  L.treeBase = L.hz + (port ? 25 : 24);
  if (!port) {
    // On a narrower wide screen the cabin (its roof eave 4 pixels left of the
    // wall) and the tree (half-width 0.3 of its height) move inward to stay on
    // the screen. The cabin and its woodshed (59 pixels) still end 12 pixels
    // left of the fire. On a short screen the cabin stands as low as the fire,
    // so the woodshed ends 28 pixels left of it, clear of the lantern, the
    // keeper and the glow. Under 180 pixels wide (a small phone on its side)
    // the lanterns stand 22 pixels out, as on a phone, and the woodshed ends
    // 26 pixels left of the fire; the cabin's left end may then leave the screen.
    const clear = 7;
    const short = H < 100;
    const narrow = short && W < 180;
    if (narrow) L.lanDx = 22;
    const near = narrow ? fx - 85 : short ? fx - 87 : fx - 71;
    L.cabinX = Math.max(L.cabinX, Math.min(clear, near));
    const tw = Math.round(L.treeH * 0.3);
    L.treeX = Math.min(L.treeX, W - tw - 4);
  }
  Object.assign(L, aroundFire(L));
  L.cam = port
    ? { x: 0, y: Math.max(0, L.lanBase + 3 - L.panel.y) }
    : { x: Math.round(W * 0.2), y: 0 };
  return L;
}

/** What stands around the fire, from the fire's place and the cabin's. */
function aroundFire(at: Pick<Layout, "fx" | "fb" | "cabinX" | "cabinBase">) {
  const { fx, fb } = at;
  return {
    lanBase: fb + 15,
    sack: { x: fx + 38, b: fb + 16 },
    pile: { x: fx + 10, b: fb + 1 },
    keepIdle: { x: fx - 16, b: fb + 1 },
    // The keeper first steps back behind the lantern line, then walks to the shed.
    keepUp: { x: fx - 16, b: fb - 6 },
    shed: { x: at.cabinX + 47, b: at.cabinBase + 3 },
    sled: { x: fx + 45, b: fb + 14 },
  };
}

/** The window's rails in window pixels: the sides and the top, and the sill. */
export const RAIL = 6;
export const SILL = 7;
/** The narrowest camp the window shows, in window pixels: cabin, fire and tree all in view. */
const CAMP_W = 160;

/** One window pixel in CSS px for a window this wide: a whole number of device pixels. */
export function windowPixel(width: number, dpr: number): number {
  return Math.max(1, Math.floor((width * dpr) / (CAMP_W + 2 * RAIL))) / dpr;
}

/**
 * The camp as a picture `bw` x `bh` CSS px large, one scene pixel `u` CSS px:
 * nothing is written on it, so the sky holds only the moon and the stars.
 */
function windowLayout(bw: number, bh: number, u: number, dpr: number): Layout {
  const W = Math.ceil(bw / u - 1e-6);
  const H = Math.ceil(bh / u - 1e-6);
  const fx = W >> 1;
  const ground = Math.min(62, Math.max(42, Math.round(H * 0.45)));
  const hz = H - ground;
  const fb = hz + Math.round(ground * 0.44);
  const treeH = Math.min(58, Math.max(38, Math.round(H * 0.43)));
  const cabinX = Math.max(fx - 91, Math.min(7, fx - 71));
  const cabinBase = hz + 15;
  return {
    W,
    H,
    sd: Math.round(u * dpr),
    dpr,
    u,
    t: u,
    port: false,
    fx,
    hz,
    fb,
    cabinX,
    cabinBase,
    treeX: Math.min(fx + 58, W - Math.round(treeH * 0.3) - 5),
    treeBase: hz + 24,
    treeH,
    lanDx: 25,
    panel: { x: 0, y: H, w: 0, h: 0 },
    cam: { x: 0, y: 0 },
    ...aroundFire({ fx, fb, cabinX, cabinBase }),
  };
}

// ---------- keeper ----------

const KEEPER = {
  stand: [
    "h......",
    ".ggg...",
    "ggggg..",
    "sssos..",
    "sssss..",
    "rrrrr..",
    "rcccccs",
    ".cccc..",
    ".cccc..",
    ".d.d...",
    ".k.k...",
  ],
  walkA: [
    "h......",
    ".ggg...",
    "ggggg..",
    "sssos..",
    "sssss..",
    "rrrrr..",
    "rcccc..",
    ".ccccs.",
    ".cccc..",
    "d...d..",
    "k...k..",
  ],
  walkB: [
    ".h.....",
    ".ggg...",
    "ggggg..",
    "sssos..",
    "sssss..",
    "rrrrr..",
    "rcccc..",
    ".cccc..",
    ".cccs..",
    "..dd...",
    "..kk...",
  ],
  warm: [
    "h......",
    ".ggg...",
    "ggggg..",
    "sssos..",
    "sssss..",
    "rrrrrss",
    "rcccc..",
    ".cccc..",
    ".cccc..",
    ".d.d...",
    ".k.k...",
  ],
} as const;
type Frame = keyof typeof KEEPER;
const KMAP = { h: P.snH, g: P.grn, s: P.warm, o: P.bar, r: P.red, c: P.wd, d: P.pnD, k: P.wdD };
/** Walking speed, scene pixels per second. */
const WALK = 14;

interface Flake {
  x: number;
  y: number;
  ph: number;
  near: boolean;
  a: number;
}

const LIGHT_COLS = [P.red, P.yel, P.ice, P.snH] as const;
const FIRE_DIMS = [
  [0, 0],
  [3, 9],
  [5, 16],
  [7, 23],
] as const;
const FIRE_LOGS: readonly (readonly [number, number, number, number])[] = [
  [-3, 2, 2, -1],
  [-2, -1, 3, 2],
  [1, 1, -1, 1],
  [0, 0, 1, -2],
  [-1, -2, 2, 0],
];

export class Scene {
  layout!: Layout;
  private readonly g: Ctx;
  private state: SceneState = {
    tier: 2,
    logs: 3,
    wood: 2,
    sack: false,
    keeper: true,
    presents: 0,
    cracked: false,
  };
  private layers: {
    sky: HTMLCanvasElement;
    mtn: HTMLCanvasElement;
    gr: HTMLCanvasElement;
    ob: HTMLCanvasElement;
  } | null = null;
  private lights: Light[] = [];
  private star: Light = { x: 0, y: 0, ph: 0 };
  private twinkle: Light[] = [];
  private flakes: Flake[] = [];
  private readonly reduced: boolean;
  private readonly t0 = performance.now();
  private running = false;
  private last = -1;
  private raf = 0;
  private resizeTimer = 0;
  // Moment clocks, in seconds since start; negative means none.
  private buyT = -99;
  private throwT = -99;
  private surgeUntil = -99;
  private litUntil = -99;
  private flareT = -99;
  private giftT = -99;
  private sledT = -99;
  private lightT = -99;
  private stillTimer = 0;
  /** The fire's glow, drawn once per size. */
  private readonly glows = new Map<number, HTMLCanvasElement>();
  /** When the camp is a picture on the page: its window's size as last drawn, and whether it is in view. */
  private drawnSize = "";
  private inView = true;
  private readonly watch: { disconnect(): void }[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private mode: Mode,
    /** The window (`.window`) this camp is the picture of; null fills the screen. */
    private readonly box: HTMLElement | null = null,
  ) {
    const g = canvas.getContext("2d", { alpha: false });
    if (!g) throw new Error("canvas unavailable");
    this.g = g;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (box === null) window.addEventListener("resize", this.onResize);
    else {
      const size = new ResizeObserver(() => {
        // The first report is the size it was just drawn at.
        if (this.sizeOf(box) !== this.drawnSize) this.onResize();
      });
      size.observe(box);
      const view = new IntersectionObserver(
        (seen) => {
          this.inView = seen.at(-1)?.isIntersecting ?? true;
          if (this.inView) this.kick();
          else this.running = false;
        },
        { rootMargin: "100px" },
      );
      view.observe(box);
      this.watch.push(size, view);
    }
    document.addEventListener("visibilitychange", this.onVisibility);
    this.setup();
    this.kick();
  }

  setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.buildObjects();
    this.kick();
  }

  set(state: SceneState): void {
    const rebuild =
      state.wood !== this.state.wood ||
      state.sack !== this.state.sack ||
      state.presents !== this.state.presents;
    this.state = state;
    if (rebuild) this.buildObjects();
    this.kick();
  }

  play(kind: Moment): void {
    const t = this.now();
    if (kind === "buy") {
      this.buyT = t + 0.2;
      this.throwT = -99;
    } else if (kind === "sign") this.litUntil = t + 3;
    else if (kind === "deflect") {
      this.flareT = t + 0.5;
      this.litUntil = Math.max(this.litUntil, t + 2);
    } else if (kind === "gift") {
      // Reduced motion: no flight; the new present under the tree is the still.
      if (!this.reduced) this.giftT = t;
    } else if (kind === "sled") this.sledT = this.reduced ? t - 5 : t;
    else this.lightT = t;
    this.kick();
    if (this.reduced) {
      // A still frame of the moment's end state, then the idle still again.
      clearTimeout(this.stillTimer);
      this.stillTimer = window.setTimeout(() => {
        this.litUntil = this.flareT = this.sledT = this.lightT = this.buyT = -99;
        this.render(this.now());
      }, 3000);
    }
  }

  destroy(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.stillTimer);
    window.removeEventListener("resize", this.onResize);
    for (const w of this.watch) w.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  /** Seconds since start; with reduced motion the clock stands still, so every frame is the same. */
  private now(): number {
    if (this.reduced) return 100;
    return (performance.now() - this.t0) / 1000;
  }

  private readonly onResize = () => {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.setup();
      this.kick();
    }, 80);
  };

  private readonly onVisibility = () => {
    if (document.hidden) this.running = false;
    else this.kick();
  };

  private kick(): void {
    if (this.reduced) {
      this.render(this.now());
      return;
    }
    if (!this.running && !document.hidden && this.inView) {
      this.running = true;
      this.last = -1;
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private readonly frame = () => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const t = this.now();
    if (t - this.last < 1 / 30) return;
    this.last = t;
    this.render(t);
  };

  // ---------- layout and CSS variables ----------

  private sizeOf(box: HTMLElement): string {
    return `${String(box.clientWidth)} ${String(box.clientHeight)} ${String(window.devicePixelRatio)}`;
  }

  /** Draws the camp in the room the window's rails leave it. */
  private setupWindow(box: HTMLElement): void {
    this.drawnSize = this.sizeOf(box);
    const dpr = window.devicePixelRatio || 1;
    const u = windowPixel(box.clientWidth, dpr);
    const bw = Math.max(u, box.clientWidth - 2 * RAIL * u);
    const bh = Math.max(u, box.clientHeight - (RAIL + SILL) * u);
    const L = windowLayout(bw, bh, u, dpr);
    this.layout = L;
    if (this.canvas.width !== L.W) this.canvas.width = L.W;
    if (this.canvas.height !== L.H) this.canvas.height = L.H;
    this.canvas.style.width = `${String(L.W * u)}px`;
    this.canvas.style.height = `${String(L.H * u)}px`;
    this.g.imageSmoothingEnabled = false;
    box.style.setProperty("--fp", `${String(u)}px`);
    const vars: Record<string, number | string> = {
      "--u": `${String(u)}px`,
      "--skx": L.sack.x - 8,
      "--sky": L.sack.b - 12,
      "--rx": L.fx,
      "--ry": L.fb - 33,
    };
    const picture = this.canvas.parentElement ?? box;
    for (const [k, v] of Object.entries(vars)) picture.style.setProperty(k, String(v));
    this.buildLayers();
    this.initFlakes();
  }

  private setup(): void {
    if (this.box !== null) {
      this.setupWindow(this.box);
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const page = document.documentElement.clientWidth || window.innerWidth;
    // The scene fills what the frame around the page leaves.
    const rail = frameSize(page, window.innerHeight, dpr).css;
    const vw = page - 2 * rail;
    const vh = window.innerHeight - 2 * rail;
    const L = computeLayout(vw, vh, dpr);
    this.layout = L;
    const left = Math.floor((vw * L.dpr - L.W * L.sd) / 2) / L.dpr;
    // Setting a canvas's size clears it: with the same size the last picture stays until the next one.
    if (this.canvas.width !== L.W) this.canvas.width = L.W;
    if (this.canvas.height !== L.H) this.canvas.height = L.H;
    this.canvas.style.width = `${String(L.W * L.u)}px`;
    this.canvas.style.height = `${String(L.H * L.u)}px`;
    this.canvas.style.left = `${String(left)}px`;
    this.g.imageSmoothingEnabled = false;
    const root = document.documentElement;
    const vars: Record<string, number | string> = {
      "--u": `${String(L.u)}px`,
      "--t": `${String(L.t)}px`,
      "--ox": `${String(left)}px`,
      "--fr": `${String(rail)}px`,
      "--px": L.panel.x,
      "--py": L.panel.y,
      "--pw": L.panel.w,
      "--ph": L.panel.h,
    };
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, String(v));
    root.classList.toggle("port", L.port);
    root.classList.toggle("land", !L.port);
    this.buildLayers();
    this.initFlakes();
  }

  private buildLayers(): void {
    const L = this.layout;
    this.glows.clear();
    // A full screen's picture is drawn larger, by what `cam` can bring in from the right and below.
    const more = this.box === null;
    const w = L.W + (more ? 90 : 0);
    const h = L.H + (more ? 150 : 0);
    // Stars and peaks are spread over this width in both, so the camp's sky is the same.
    const LW = L.W + 90;
    const r = rng(7);
    const { hz } = L;
    const [sky, s] = layer(w, h);
    for (let y = 0; y < h; y++) {
      const f = y / Math.max(1, hz);
      let a: string = P.sky2;
      let b: string | null = null;
      let lv = 0;
      if (f < 0.3) a = P.sky0;
      else if (f < 0.48) {
        a = P.sky0;
        b = P.sky1;
        lv = 4 + 4 * Math.floor(((f - 0.3) / 0.18) * 3);
      } else if (f < 0.62) a = P.sky1;
      else if (f < 0.82) {
        a = P.sky1;
        b = P.sky2;
        lv = 4 + 4 * Math.floor(((f - 0.62) / 0.2) * 3);
      }
      R(s, a, 0, y, w, 1);
      if (b) for (let x = 0; x < w; x++) if (dz(x, y, lv)) R(s, b, x, y);
    }
    const nStars = Math.round((LW * hz) / 210);
    this.twinkle = [];
    const mr = L.port ? 5 : 6;
    // High on the right; in a window between the fire and the tree, under the garland and the sign.
    const [mx, my] =
      this.box !== null
        ? [L.fx + Math.round(L.W * 0.2), Math.round(L.H * 0.21)]
        : L.port
          ? [L.W - 14, 35]
          : [Math.min(L.W - 16, L.fx + 50), 14];
    for (let i = 0; i < nStars; i++) {
      const x = Math.floor(r() * LW);
      const y = 2 + Math.floor(r() ** 1.4 * hz * 0.72);
      const k = r();
      if (Math.hypot(x - mx, y - my) < mr + 9) continue;
      if (k < 0.04 && this.twinkle.length < 5) {
        this.twinkle.push({ x, y, ph: r() * 6 });
        continue;
      }
      R(s, k < 0.7 ? P.snS : k < 0.93 ? P.snL : P.snH, x, y);
    }
    // The moon, with a stepped halo.
    for (let y = -mr - 8; y <= mr + 8; y++)
      for (let x = -mr - 8; x <= mr + 8; x++) {
        const d = Math.sqrt(x * x + y * y);
        const X = mx + x;
        const Y = my + y;
        if (d <= mr + 0.3) R(s, x - y > mr * 0.9 && d > mr - 2 ? P.snL : P.snH, X, Y);
        else if (d <= mr + 2.5) {
          if (dz(X, Y, 8)) R(s, P.sky2, X, Y);
        } else if (d <= mr + 5.5) {
          if (dz(X, Y, 6)) R(s, P.sky1, X, Y);
        } else if (d <= mr + 8 && dz(X, Y, 2)) R(s, P.sky1, X, Y);
      }
    R(s, P.snL, mx - 2, my - 1, 2, 1);
    R(s, P.snL, mx + 1, my + 2);
    R(s, P.snL, mx - 1, my + 3, 2, 1);

    const [mtn, m] = layer(w, h);
    const scale = L.port ? Math.min(L.H * 0.15, L.W * 0.24) : L.H * 0.24;
    mountains(
      m,
      LW,
      hz,
      peaksFor(LW, scale),
      peaksFor(LW + 17, scale * 0.35).map(([x, up, wide]) => [x + 11, up, wide + 10] as const),
    );
    pineRow(m, LW, hz);

    const [gr, q] = layer(w, h);
    for (let y = hz; y < h; y++) {
      const dy = y - hz;
      for (let x = 0; x < w; x++) {
        let c: string = P.snL;
        if (dy < 2) c = P.snS;
        else if (dy < 6) c = dz(x, y, 16 - (dy - 1) * 4) ? P.snS : P.snL;
        R(q, c, x, y);
      }
    }
    // The path from the bottom into camp.
    const p0 = L.fb + 4;
    const p1 = L.H + 40;
    const pbx = L.fx + (L.port ? 6 : 14);
    for (let y = p0; y < h; y++) {
      const f = (y - p0) / (p1 - p0);
      const cx = Math.round(lerp(L.fx + 1, pbx, f * f));
      const half = Math.round(lerp(4, 11, f));
      for (let x = -half; x <= half; x++) {
        const e = Math.abs(x) / half;
        if (e < 0.5 || (e < 0.8 && dz(cx + x, y, 8))) R(q, P.snS, cx + x, y);
      }
      if (y % 6 === 0) R(q, P.mtn, cx + ((y / 6) % 2 ? 2 : -2), y);
    }

    const [ob] = layer(w, h);
    this.layers = { sky, mtn, gr, ob };
    this.buildObjects();
  }

  private buildObjects(): void {
    if (!this.layers) return;
    const L = this.layout;
    const o = this.layers.ob.getContext("2d");
    if (!o) return;
    o.clearRect(0, 0, this.layers.ob.width, this.layers.ob.height);
    if (!L.port) {
      // The wood starts at both edges of a wide screen, behind the cabin and the tree.
      for (const [x, down, size] of [
        [L.W + 15, 8, 0.6],
        [L.W - 3, 8, 0.62],
        [L.W + 7, 19, 0.86],
        [8, 7, 0.58],
        [-3, 17, 0.84],
      ] as const)
        tree(o, x, L.hz + down, Math.round(L.treeH * size));
    }
    cabin(o, L.cabinX, L.cabinBase);
    const tr = tree(o, L.treeX, L.treeBase, L.treeH);
    this.lights = tr.lights;
    this.star = tr.star;
    presents(o, L.treeX, L.treeBase, this.state.presents);
    if (this.mode !== "landing") pile(o, L.pile.x, L.pile.b, this.state.wood);
    if (this.state.sack && this.mode === "camp") sack(o, L.sack.x, L.sack.b);
    stones(o, L.fx, L.fb);
  }

  private initFlakes(): void {
    const L = this.layout;
    const r = rng(11);
    const area = L.W * L.H;
    const far = Math.round(area / 430);
    const near = Math.round(area / 1500);
    this.flakes = [];
    for (let i = 0; i < far + near; i++)
      this.flakes.push({
        x: r() * L.W,
        y: r() * L.H,
        ph: r() * 6.28,
        near: i >= far,
        a: 0.6 + r() * 1.2,
      });
  }

  // ---------- render ----------

  private blit(c: HTMLCanvasElement, fx: number, fy: number): void {
    const { cam } = this.layout;
    this.g.drawImage(c, -Math.round(cam.x * fx), -Math.round(cam.y * fy));
  }

  private render(t: number): void {
    const L = this.layout;
    const layers = this.layers;
    if (!layers) return;
    const g = this.g;
    const fr = Math.floor(t * 10);
    const cx = L.cam.x;
    const cy = L.cam.y;
    g.setTransform(1, 0, 0, 1, 0, 0);
    R(g, P.bar, 0, 0, L.W, L.H);
    this.blit(layers.sky, 0.15, 0.4);
    g.setTransform(1, 0, 0, 1, -Math.round(cx * 0.15), -Math.round(cy * 0.4));
    for (const s of this.twinkle) {
      const v = Math.sin(t * 0.9 + s.ph);
      R(g, v > -0.2 ? P.snH : P.snS, s.x, s.y);
      if (v > 0.85) {
        R(g, P.snS, s.x - 1, s.y);
        R(g, P.snS, s.x + 1, s.y);
        R(g, P.snS, s.x, s.y - 1);
        R(g, P.snS, s.x, s.y + 1);
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    this.blit(layers.mtn, 0.4, 0.86);
    this.snow(t, false);
    this.blit(layers.gr, 1, 1);
    g.setTransform(1, 0, 0, 1, -cx, -cy);
    this.glow(fr, t);
    g.setTransform(1, 0, 0, 1, 0, 0);
    this.blit(layers.ob, 1, 1);
    g.setTransform(1, 0, 0, 1, -cx, -cy);
    this.smoke(t);
    this.treeLights(t);
    this.parkedSled(t);
    this.keeper(t);
    lanternHousing(g, L.fx - L.lanDx, L.lanBase);
    lanternHousing(g, L.fx + L.lanDx, L.lanBase);
    this.lanterns(t);
    this.fire(t, fr);
    this.thrown(t);
    this.gift(t);
    this.rogue(t);
    g.setTransform(1, 0, 0, 1, 0, 0);
    this.snow(t, true);
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  private glow(fr: number, t: number): void {
    const { tier } = this.state;
    if (tier === 0 && t - this.lightT > 2.5) return;
    const L = this.layout;
    const tr = [10, 17, 24, 32][tier] ?? 17;
    const r = tr + (t < this.surgeUntil ? 6 : 0) + (fr % 7 === 0 ? 1 : 0);
    let light = this.glows.get(r);
    if (light === undefined) {
      light = this.drawGlow(r);
      this.glows.set(r, light);
    }
    this.g.drawImage(light, L.fx - r, L.fb - Math.round(r * 0.4));
  }

  private drawGlow(r: number): HTMLCanvasElement {
    const L = this.layout;
    const ry = Math.round(r * 0.4);
    const [light, g] = layer(2 * r + 1, 2 * ry + 1);
    g.translate(r - L.fx, ry - L.fb);
    for (let y = -ry; y <= ry; y++)
      for (let x = -r; x <= r; x++) {
        const d = (x * x) / (r * r) + (y * y) / (ry * ry);
        if (d > 1) continue;
        const X = L.fx + x;
        const Y = L.fb + y;
        if (Y < L.hz) continue;
        if (d < 0.2) R(g, P.warm, X, Y);
        else if (d < 0.42) R(g, dz(X, Y, 8) ? P.warm : P.parch, X, Y);
        else if (d < 0.68) {
          if (dz(X, Y, 8)) R(g, P.parch, X, Y);
        } else if (dz(X, Y, 3)) R(g, P.parch, X, Y);
      }
    return light;
  }

  private fire(t: number, fr: number): void {
    const L = this.layout;
    const g = this.g;
    const lighting = t - this.lightT < 2.5;
    let tier: number = this.state.tier;
    if (lighting) tier = Math.max(tier, Math.min(2, Math.floor((t - this.lightT) * 1.2) + 1));
    const surge = t < this.surgeUntil ? 1 : 0;
    const dims = FIRE_DIMS[Math.min(3, tier + (tier > 0 ? surge : 0))] ?? FIRE_DIMS[0];
    const hw = dims[0];
    const h = dims[1];
    const cx = L.fx;
    const base = L.fb - 2;
    const logs = Math.min(FIRE_LOGS.length, this.state.logs);
    const span = Math.max(hw, 3);
    // Kindling, always there; the logs on top are the bonds held.
    R(g, P.wdD, cx - span - 2, base + 2, span * 2 + 5, 1);
    R(g, P.wdD, cx - span, base + 1, 2, 1);
    R(g, P.wdD, cx + span - 1, base + 1, 2, 1);
    for (let i = 0; i < logs; i++) {
      const l = FIRE_LOGS[i];
      if (!l) continue;
      const x0 = l[0] * span - (i === 0 ? 0 : 1);
      const x1 = l[2] * span + 1;
      const n = Math.max(Math.abs(x1 - x0), 1);
      for (let s = 0; s <= n; s++) {
        const X = cx + Math.round(lerp(x0, x1, s / n));
        const Y = base + 1 + Math.round(lerp(l[1], l[3], s / n));
        R(g, P.wd, X, Y);
        R(g, P.wdD, X, Y + 1);
      }
      R(g, P.wdL, cx + x0, base + 1 + l[1]);
      R(g, P.wdL, cx + x1, base + 1 + l[3]);
    }
    if (tier === 0) return;
    for (let i = 0; i < 4; i++)
      if (hash(i, fr >> 2) < 0.6)
        R(
          g,
          hash(i + 5, fr >> 2) < 0.5 ? P.org : P.red,
          cx + Math.round((hash(i, 3) - 0.5) * hw * 2.4),
          base + 1 + (i % 2),
        );
    for (let c = -hw; c <= hw; c++) {
      const n = hash(c + 31, fr);
      const prof = 1 - (Math.abs(c) / (hw + 1)) ** 1.6;
      const colH = Math.max(1, Math.round(h * prof * (0.74 + 0.26 * n)));
      for (let y = 0; y < colH; y++) {
        const rel = y / colH;
        const dist = Math.abs(c) / (hw + 0.5);
        const sway =
          y > h * 0.45 ? Math.round(Math.sin(fr * 0.8 + y * 0.3) * (y > h * 0.75 ? 1.4 : 0.8)) : 0;
        let col: string;
        if (y === colH - 1 && colH > 2) col = P.red;
        else if (rel < 0.45 && dist < 0.5) col = P.core;
        else if (rel < 0.72 && dist < 0.8) col = P.yel;
        else if (rel < 0.92) col = P.org;
        else col = P.red;
        R(g, col, cx + c + sway, base - y);
      }
    }
    for (let i = 0; i < 3; i++) {
      const c = Math.round((hash(i, fr >> 1) - 0.5) * hw * 1.4);
      const y = Math.round(h * 0.78 + ((fr + i * 3) % 6));
      R(g, i === 1 ? P.org : P.red, cx + c, base - y);
    }
    // Embers rise a short way above the flame.
    const burst = t - this.throwT < 1.4 ? 8 : 0;
    for (let i = 0; i < 3 + burst; i++) {
      const life = (t * (0.45 + (i % 3) * 0.08) + i * 0.37) % 1;
      const y = base - Math.round(h * 0.55 + life * (8 + (i % 2) * 4));
      const x = cx + Math.round(Math.sin(i * 2.1 + t * 1.1 + life * 4) * (1 + life * 4));
      if (hash(i, fr) > 0.2) R(g, life < 0.35 ? P.yel : life < 0.7 ? P.org : P.red, x, y);
    }
  }

  private treeLights(t: number): void {
    const g = this.g;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      if (!l) continue;
      const on = (t * 0.9 + l.ph * 0.75) % 3 < 2.1;
      R(g, on ? (LIGHT_COLS[(i + Math.floor(t / 3)) % 4] ?? P.yel) : P.pnD, l.x, l.y);
    }
    const s = this.star;
    R(g, P.yel, s.x - 1, s.y, 3, 1);
    R(g, P.yel, s.x, s.y - 1, 1, 3);
    R(g, P.core, s.x, s.y);
    if (Math.floor(t / 1.3) % 2 === 0) {
      R(g, P.yel, s.x - 2, s.y);
      R(g, P.yel, s.x + 2, s.y);
      R(g, P.yel, s.x, s.y - 2);
    }
  }

  /** Both lanterns light together on an owner signature and flare on a rejected attack. */
  private lanterns(t: number): void {
    const flare = t - this.flareT < 1.2 && t >= this.flareT;
    const lit = t < this.litUntil || flare;
    this.lantern(0, t, lit, flare);
    this.lantern(1, t, lit, flare);
  }

  private lantern(kind: 0 | 1, t: number, lit: boolean, flare: boolean): void {
    const L = this.layout;
    const g = this.g;
    const x = L.fx + (kind === 0 ? -L.lanDx : L.lanDx);
    const gy = L.lanBase - 15;
    if (lit) {
      const rad = flare ? 11 + Math.round(Math.sin((t - this.flareT) * 12)) : 7;
      for (let y = -rad; y <= rad; y++)
        for (let xx = -rad; xx <= rad; xx++) {
          const d = Math.sqrt(xx * xx + y * y);
          if (d < 3 || d > rad) continue;
          if (dz(x + xx, gy + 2 + y, d < rad * 0.55 ? 8 : 3)) R(g, P.ice, x + xx, gy + 2 + y);
        }
    }
    lanternGlass(g, x, gy, kind, lit, this.state.cracked);
  }

  /** The keeper's place this frame, written into one reused object. */
  private readonly kp = { x: 0, b: 0, face: 1 as 1 | -1, frame: "stand" as Frame, carry: false };

  private along(p: number, back: boolean): void {
    const L = this.layout;
    const a = L.keepIdle;
    const up = L.keepUp;
    const s = L.shed;
    const d1 = Math.abs(a.b - up.b);
    const d2 = Math.hypot(up.x - s.x, up.b - s.b);
    const dist = p * (d1 + d2);
    if (dist < d1) {
      this.kp.x = a.x;
      this.kp.b = Math.round(lerp(a.b, up.b, dist / d1));
    } else {
      this.kp.x = Math.round(lerp(up.x, s.x, (dist - d1) / d2));
      this.kp.b = Math.round(lerp(up.b, s.b, (dist - d1) / d2));
    }
    this.kp.face = back ? 1 : -1;
  }

  private keeperPos(t: number): void {
    const L = this.layout;
    const a = L.keepIdle;
    const s = L.shed;
    const leg =
      (Math.abs(a.b - L.keepUp.b) + Math.hypot(L.keepUp.x - s.x, L.keepUp.b - s.b)) / WALK;
    const e = t - this.buyT;
    const kp = this.kp;
    const step: Frame = Math.floor(t * 6) % 2 ? "walkA" : "walkB";
    kp.carry = false;
    if (e >= 0 && e < leg) {
      this.along(e / leg, false);
      kp.frame = step;
    } else if (e >= leg && e < leg + 0.7) {
      kp.x = s.x;
      kp.b = s.b;
      kp.face = -1;
      kp.frame = "stand";
      kp.carry = true;
    } else if (e >= leg + 0.7 && e < 2 * leg + 0.7) {
      this.along(1 - (e - leg - 0.7) / leg, true);
      kp.frame = step;
      kp.carry = true;
    } else {
      if (e >= 2 * leg + 0.7 && e < 2 * leg + 1.2 && this.throwT < this.buyT) {
        this.throwT = t;
        this.surgeUntil = t + 1.4;
      }
      kp.x = a.x;
      kp.b = a.b;
      kp.face = 1;
      kp.frame =
        e >= 2 * leg + 0.7 && e < 2 * leg + 1.2
          ? "warm"
          : Math.floor(t / 1.6) % 2
            ? "warm"
            : "stand";
    }
  }

  private keeper(t: number): void {
    if (!this.state.keeper || this.mode === "gift") return;
    const g = this.g;
    this.keeperPos(t);
    const k = this.kp;
    const x = k.x - 3;
    const y = k.b - 11;
    R(g, P.snS, x, k.b, 6, 1);
    sprite(g, KEEPER[k.frame], KMAP, x, y, k.face < 0);
    if (k.carry) {
      const lx = k.face > 0 ? x - 3 : x + 1;
      R(g, P.wd, lx, y + 4, 9, 1);
      R(g, P.wdD, lx, y + 5, 9, 1);
      R(g, P.wdL, k.face > 0 ? lx + 8 : lx, y + 4, 1, 2);
    }
  }

  private thrown(t: number): void {
    const e = t - this.throwT;
    if (e < 0 || e > 0.45) return;
    const L = this.layout;
    const g = this.g;
    const k = e / 0.45;
    const a = L.keepIdle;
    const x = Math.round(lerp(a.x + 2, L.fx, k));
    const y = Math.round(lerp(a.b - 8, L.fb - 4, k) - Math.sin(k * Math.PI) * 8);
    if (Math.floor(e * 14) % 2) {
      R(g, P.wd, x - 2, y, 5, 1);
      R(g, P.wdD, x - 2, y + 1, 5, 1);
    } else {
      R(g, P.wd, x, y - 2, 1, 5);
      R(g, P.wdD, x + 1, y - 2, 1, 5);
    }
  }

  /** The sled waits by the path; on a take-out it slides away down the path. */
  private parkedSled(t: number): void {
    if (this.mode === "gift") return;
    const L = this.layout;
    const e = t - this.sledT;
    const p = L.sled;
    if (e < 0 || e > 3.2) {
      if (e > 3.2 && e < 12) return; // gone for a while, then back at its place
      sled(this.g, p.x, p.b - 4);
      return;
    }
    const k = ease(Math.min(1, e / 3));
    const x = Math.round(lerp(p.x, L.fx + (L.port ? 6 : 14) - 5, k));
    const y = Math.round(lerp(p.b - 4, L.H + 12, k));
    sled(this.g, x, y);
  }

  private gift(t: number): void {
    const e = t - this.giftT;
    if (e < 0 || e > 1.4) return;
    const L = this.layout;
    const k = Math.min(1, e / 1.2);
    const tx = L.treeX + 12;
    const tb = L.treeBase;
    const x = Math.round(lerp(L.W + Math.round(this.layout.cam.x) + 6, tx, k));
    const y = Math.round(lerp(tb - 30, tb - 4, k) - Math.sin(k * Math.PI) * 14);
    present(this.g, x, 5, 4, P.ice, P.red, y + 3);
  }

  private rogue(t: number): void {
    const e = t - this.flareT + 0.5;
    if (e < 0 || e > 1.6) return;
    const L = this.layout;
    const g = this.g;
    const tx = L.fx + L.lanDx + 3;
    const ty = L.lanBase - 13;
    const sx = L.W + Math.round(this.layout.cam.x) + 4;
    const k = e < 0.5 ? e / 0.5 : 1 - (e - 0.5) / 0.5;
    if (k <= 0) return;
    const x = Math.round(lerp(sx, tx, k));
    const y = Math.round(lerp(ty - 10, ty, k));
    R(g, P.red, x, y, 4, 1);
    R(g, P.core, x, y);
    R(g, P.org, x + 4, y, 2, 1);
  }

  private smoke(t: number): void {
    const L = this.layout;
    const g = this.g;
    const cx = L.cabinX + 33;
    const cy = L.cabinBase - 32;
    for (let i = 0; i < 5; i++) {
      const life = (t * 0.07 + i / 5) % 1;
      const x = cx + Math.round(life * 12 + Math.sin(t * 0.6 + i));
      const y = cy - Math.round(life * 26) - 1;
      const sz = 1 + Math.floor(life * 3);
      const lv = Math.round(10 * (1 - life));
      for (let a = 0; a < sz; a++)
        for (let b = 0; b < sz; b++) if (dz(x + a, y + b, lv)) R(g, P.snS, x + a, y + b);
    }
  }

  /** Falling snow in two depths. */
  private snow(t: number, nearPass: boolean): void {
    const L = this.layout;
    for (const f of this.flakes) {
      if (f.near !== nearPass) continue;
      const sp = f.near ? 10 : 4.5;
      const y = Math.floor((f.y + t * sp) % L.H);
      const x = Math.floor(
        (((f.x + Math.sin(t * 0.5 + f.ph) * f.a + t * (f.near ? 1.6 : 0.8)) % L.W) + L.W) % L.W,
      );
      R(this.g, f.near ? P.snH : P.snS, x, y);
    }
  }
}
