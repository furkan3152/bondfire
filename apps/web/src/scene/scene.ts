/**
 * The night campsite (SPEC 5.1, 5.3): one low-resolution canvas scaled by
 * an integer number of device pixels, so every sprite sits on the same
 * grid. The scene fills the whole screen, sky to the top edge and snow to
 * the bottom edge. Phone: sheets rise from below while the camera lifts the
 * fire and both lanterns above them. Desktop: dark foreground pines stand
 * flush with the left and right edges; sheets open in a side panel and the
 * camera moves the fire clear of it.
 *
 * The page's text sits on a text grid that divides the scene grid exactly
 * (one scene pixel is `m` x `m` text pixels), set by the CSS variables this
 * class writes on the root element. Sprites step at 10 fps inside a 30 fps
 * loop that stops while the page is hidden; the loop allocates nothing.
 * `prefers-reduced-motion` shows still frames only.
 */
import {
  P,
  R,
  bigPine,
  bigPineHalf,
  cabin,
  dz,
  ease,
  hash,
  icon,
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
  type IconName,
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
  /** Device pixels per scene pixel, and text pixels per scene pixel. */
  sd: number;
  m: number;
  dpr: number;
  /** One scene pixel and one text pixel in CSS px. */
  u: number;
  t: number;
  port: boolean;
  /** A wide screen under 100 scene pixels tall (a phone on its side). */
  short: boolean;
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
  numY: number;
  plank: Box;
  panel: Box;
  cam: { x: number; y: number };
  sack: Pt;
  pile: Pt;
  keepIdle: Pt;
  keepUp: Pt;
  shed: Pt;
  sled: Pt;
  /** Kept clear of stars and snow: the numbers or the title. */
  text: Box;
  /** Landing only: where the three steps start. */
  stepsY: number;
}

const DPR_MIN_TEXT = 16;

/** The text block's size in CSS px (the numbers or the title), as measured on the page. */
export interface TextSize {
  w: number;
  h: number;
}

/**
 * The text block's size in text pixels before it is measured: the title
 * (44 + 22 x 1.4 on a wide screen, 44 + 11 x 1.4 on a phone, 2 scene pixels
 * apart) or the three numbers (33, 22 and 11 at line height 1.1).
 */
function estimateText(mode: Mode, port: boolean): { w: number; h: number; gap: number } {
  if (mode === "landing") return { w: port ? 190 : 240, h: port ? 60 : 75, gap: 2 };
  return { w: 130, h: 73, gap: 1 };
}

interface Pine {
  cx: number;
  b: number;
  h: number;
  s: number;
}

/**
 * The two foreground pines of a wide screen: trunk x, base row, height and
 * width scale. Under 214 pixels wide (narrower than 1280 x 720) they slim
 * down so the camp keeps its room; on a short screen (a phone on its side)
 * their trunks also stand 14 pixels further out, past the screen edges.
 */
function pines(W: number, H: number): readonly [Pine, Pine] {
  const s = Math.min(1, W / 214);
  const out = H < 100 ? 14 : 0;
  return [
    { cx: 4 - out, b: H + 6, h: Math.round(H * 1.5), s },
    { cx: W - 5 + out, b: H + 6, h: Math.round(H * 1.4), s },
  ];
}

/** The widest half-width of a pine over rows y0..y1. */
function pineReach(p: Pine, y0: number, y1: number): number {
  let r = 0;
  for (let y = y0; y <= y1; y++) {
    const k = y - (p.b - p.h);
    if (k >= 0 && k < p.h) r = Math.max(r, bigPineHalf(p.h, k, p.s));
  }
  return r;
}

export function computeLayout(
  vw: number,
  vh: number,
  dpr: number,
  mode: Mode,
  measured: TextSize | null = null,
): Layout {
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
  // The text block in scene pixels: measured when the page has drawn it.
  const est = estimateText(mode, port);
  const tw = measured ? Math.ceil(measured.w / u) : Math.ceil(est.w / m);
  const th = measured ? Math.ceil(measured.h / u) : Math.ceil(est.h / m) + est.gap;

  const L = { W, H, sd, m, dpr, u, t: tg / dpr, port, short: false, fx } as Layout;
  if (port) {
    L.hz = Math.round(H * 0.5);
    L.fb = Math.min(H - 58, L.hz + 54);
    L.cabinX = fx - 79;
    L.treeX = fx + 43;
    L.treeH = 50;
    L.lanDx = 22;
    L.numY = 28;
    // Phones get a taller plank: a label may need two lines under its icon.
    const ph = W < 150 ? 22 : 18;
    L.plank = { x: 2, y: H - ph - 4, w: W - 4, h: ph };
    const top = Math.max(50, Math.round(H * 0.3));
    L.panel = { x: 0, y: top, w: W, h: H - top };
  } else {
    // A short screen (a phone on its side) gets the thinnest plank a 48 px target allows.
    const short = H < 100;
    L.short = short;
    L.numY = Math.min(12, Math.max(6, Math.round(H * 0.07)));
    L.cabinX = fx - 91;
    L.treeX = fx + 58;
    L.treeH = Math.min(56, Math.round(H * 0.42));
    L.lanDx = 25;
    const pw = Math.min(W - 8, 156);
    const ph = short ? Math.max(10, Math.ceil(48 / u)) : 12;
    L.plank = { x: fx - (pw >> 1), y: H - ph - (short ? 2 : 4), w: pw, h: ph };
    // The lowest the fire may sit: lanterns and the sack above the plank.
    const fbMax = L.plank.y - 19;
    // The horizon sits under the text with room for the treeline (about 12 pixels).
    const hzMin = L.numY - 2 + th + 12;
    L.hz = Math.max(Math.round(H * 0.6), hzMin);
    L.fb = Math.min(fbMax, Math.max(Math.round(H * 0.77), L.hz + 11));
    if (L.fb - L.hz < 11) L.hz = L.fb - 11;
    const px = Math.round(W * 0.555);
    L.panel = { x: px, y: 2, w: W - 6 - px, h: H - 4 };
  }
  L.cabinBase = L.hz + (port ? 16 : 15);
  L.treeBase = L.hz + (port ? 25 : 24);
  if (!port) {
    // On a narrower wide screen the foreground pines reach into the camp: the
    // cabin (its roof eave 4 pixels left of the wall) and the tree (half-width
    // 0.3 of its height) move inward to stay clear of them by 2 pixels. The
    // cabin and its woodshed (59 pixels) still end 12 pixels left of the fire.
    // On a short screen the cabin stands as low as the fire, so the woodshed
    // ends 28 pixels left of it, clear of the lantern, the keeper and the
    // glow. Under 180 pixels wide (a small phone on its side) the lanterns
    // stand 22 pixels out, as on a phone, and the woodshed ends 26 pixels
    // left of the fire; the cabin's left end may then leave the screen.
    const [pl, pr] = pines(W, H);
    const clear = pl.cx + pineReach(pl, L.cabinBase - 34, L.cabinBase + 1) + 7;
    const narrow = L.short && W < 180;
    if (narrow) L.lanDx = 22;
    const near = narrow ? fx - 85 : L.short ? fx - 87 : fx - 71;
    L.cabinX = Math.max(L.cabinX, Math.min(clear, near));
    const tw = Math.round(L.treeH * 0.3);
    L.treeX = Math.min(L.treeX, pr.cx - pineReach(pr, L.treeBase - L.treeH, L.treeBase) - tw - 3);
  }
  L.lanBase = L.fb + 15;
  L.sack = { x: fx + (port ? 31 : 38), b: L.fb + (port ? 20 : 17) };
  L.pile = { x: fx + 10, b: L.fb + 1 };
  L.keepIdle = { x: fx - 16, b: L.fb + 1 };
  // The keeper first steps back behind the lantern line, then walks to the shed.
  L.keepUp = { x: fx - 16, b: L.fb - 6 };
  L.shed = { x: L.cabinX + 47, b: L.cabinBase + 3 };
  L.sled = port ? { x: fx - 42, b: L.fb + 26 } : { x: fx + 44, b: L.fb + 15 };
  L.cam = port
    ? { x: 0, y: Math.max(0, L.lanBase + 3 - L.panel.y) }
    : { x: Math.round(W * 0.2), y: 0 };
  // The text zone: numbers in the camp, the title on the landing.
  L.text = { x: fx - (tw >> 1) - 3, y: L.numY - 3, w: tw + 6, h: th + 4 };
  L.stepsY = mode === "landing" && port ? H + 4 : H;
  return L;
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
  private icons: IconName[] = [];
  private layers: {
    sky: HTMLCanvasElement;
    mtn: HTMLCanvasElement;
    gr: HTMLCanvasElement;
    fg: HTMLCanvasElement;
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
  private sheetP = 0;
  private sheetTarget = 0;
  private lastCam = "";
  private camHome: boolean | null = null;
  private stillTimer = 0;
  private textSize: TextSize | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private mode: Mode,
  ) {
    const g = canvas.getContext("2d", { alpha: false });
    if (!g) throw new Error("canvas unavailable");
    this.g = g;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.addEventListener("resize", this.onResize);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.setup();
    this.kick();
  }

  setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.setup();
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

  /**
   * The measured size of the numbers or the title (CSS px): stars, snow,
   * embers, the moon and the horizon keep clear of it.
   */
  setText(size: TextSize | null): void {
    const a = this.textSize;
    if (a === size) return;
    if (a && size && Math.abs(a.w - size.w) < 1 && Math.abs(a.h - size.h) < 1) return;
    this.textSize = size;
    this.setup();
    this.kick();
  }

  /** The action plank's icons, one per segment. */
  plank(icons: IconName[]): void {
    this.icons = icons;
    this.kick();
  }

  /** Opens or closes the sheet: the camera moves the fire clear of it. */
  sheet(open: boolean): void {
    this.sheetTarget = open ? 1 : 0;
    if (this.reduced) this.sheetP = this.sheetTarget;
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
    if (!this.running && !document.hidden) {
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
    const dt = this.last < 0 ? 0 : t - this.last;
    this.last = t;
    if (this.sheetP !== this.sheetTarget) {
      this.sheetP =
        this.sheetTarget > this.sheetP
          ? Math.min(1, this.sheetP + dt / 0.5)
          : Math.max(0, this.sheetP - dt / 0.4);
    }
    this.render(t);
  };

  // ---------- layout and CSS variables ----------

  private setup(): void {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const L = computeLayout(vw, vh, window.devicePixelRatio || 1, this.mode, this.textSize);
    this.layout = L;
    const left = Math.floor((vw * L.dpr - L.W * L.sd) / 2) / L.dpr;
    this.canvas.width = L.W;
    this.canvas.height = L.H;
    this.canvas.style.width = `${String(L.W * L.u)}px`;
    this.canvas.style.height = `${String(L.H * L.u)}px`;
    this.canvas.style.left = `${String(left)}px`;
    this.g.imageSmoothingEnabled = false;
    const root = document.documentElement;
    const vars: Record<string, number | string> = {
      "--u": `${String(L.u)}px`,
      "--t": `${String(L.t)}px`,
      "--ox": `${String(left)}px`,
      "--W": L.W,
      "--H": L.H,
      "--nx": L.fx,
      "--ny": L.numY,
      "--plx": L.plank.x,
      "--ply": L.plank.y,
      "--plw": L.plank.w,
      "--plh": L.plank.h,
      "--skx": L.sack.x - 8,
      "--sky": L.sack.b - 12,
      // `Rejected`: above the tallest flame, clear of the foreground pines and the side panel.
      "--rx": L.fx,
      "--ry": L.fb - 33,
      "--px": L.panel.x,
      "--py": L.panel.y,
      "--pw": L.panel.w,
      "--ph": L.panel.h,
      "--sy": L.stepsY,
      // The toast and the sack tip: under the numbers, above the fire, the cabin and the tree.
      "--ty": L.text.y + L.text.h + 1,
    };
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, String(v));
    root.classList.toggle("port", L.port);
    root.classList.toggle("land", !L.port);
    root.classList.toggle("short", L.short);
    this.lastCam = "";
    this.camHome = null;
    this.buildLayers();
    this.initFlakes();
  }

  private buildLayers(): void {
    const L = this.layout;
    const EX = 90;
    const EY = 150;
    const LW = L.W + EX;
    const LH = L.H + EY;
    const r = rng(7);
    const { hz } = L;
    const [sky, s] = layer(LW, LH);
    for (let y = 0; y < LH; y++) {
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
      R(s, a, 0, y, LW, 1);
      if (b) for (let x = 0; x < LW; x++) if (dz(x, y, lv)) R(s, b, x, y);
    }
    const ex = L.text;
    const exBottom = ex.y + ex.h;
    const nStars = Math.round((LW * hz) / 210);
    this.twinkle = [];
    const mr = L.port ? 5 : 6;
    // The moon keeps clear of the text: below it on a phone, beside it on a wide screen.
    let mx = Math.min(L.W - 16, Math.max(L.fx + 50, ex.x + ex.w + mr + 6));
    let my = Math.max(14, mr + 4);
    if (L.port) {
      // Beside the text when it leaves room, else under it: right of the tree's top, or left.
      const below = Math.max(Math.round(L.hz * 0.62), exBottom + mr + 6);
      if (L.W - 14 - mr - 4 >= ex.x + ex.w) [mx, my] = [L.W - 14, ex.y + 10];
      else if (below + mr < L.treeBase - L.treeH - 3) [mx, my] = [L.W - 22, below];
      else [mx, my] = [14, below];
    } else if (mx + mr >= L.W - 22) {
      // A narrow wide screen: not behind the menu button (22 pixels from the right edge, down
      // to row 14). Left of it when the text leaves room, else under it.
      const left = L.W - 24 - mr;
      if (left - mr > ex.x + ex.w + 1) mx = left;
      else my = 16 + mr;
    }
    // No star behind the badge or the menu: a band on a phone, the two top
    // corners on a wide screen.
    const chrome = (x: number, y: number) => (L.port ? y < 18 : y < 14 && (x < 56 || x > L.W - 26));
    const openDx = L.port ? 0 : Math.round(L.cam.x * 0.85);
    for (let i = 0; i < nStars; i++) {
      const x = Math.floor(r() * LW);
      const y = 2 + Math.floor(r() ** 1.4 * hz * 0.72);
      const k = r();
      if (x > ex.x - 2 && x < ex.x + ex.w + 2 && y > ex.y - 2 && y < ex.y + ex.h + 2) continue;
      // With the side panel open the numbers move with the camera and the sky
      // only 0.15 of it, so the sky behind their open position stays clear too.
      const ox = x + openDx;
      if (ox > ex.x - 2 && ox < ex.x + ex.w + 2 && y > ex.y - 2 && y < ex.y + ex.h + 2) continue;
      if (Math.hypot(x - mx, y - my) < mr + 9) continue;
      if (chrome(x, y)) continue;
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

    const [mtn, m] = layer(LW, LH);
    // Peaks stay under the text block.
    const scale = Math.max(
      0,
      Math.min(L.port ? Math.min(L.H * 0.15, L.W * 0.24) : L.H * 0.24, hz - 4 - exBottom),
    );
    mountains(
      m,
      LW,
      hz,
      peaksFor(LW, scale),
      peaksFor(LW + 17, scale * 0.35).map(([x, h, w]) => [x + 11, h, w + 10] as const),
    );
    pineRow(m, LW, hz);

    const [gr, q] = layer(LW, LH);
    for (let y = hz; y < LH; y++) {
      const dy = y - hz;
      for (let x = 0; x < LW; x++) {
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
    for (let y = p0; y < p1; y++) {
      const f = (y - p0) / (p1 - p0);
      const cx = Math.round(lerp(L.fx + 1, pbx, f * f));
      const w = Math.round(lerp(4, 11, f));
      for (let x = -w; x <= w; x++) {
        const e = Math.abs(x) / w;
        if (e < 0.5 || (e < 0.8 && dz(cx + x, y, 8))) R(q, P.snS, cx + x, y);
      }
      if (y % 6 === 0) R(q, P.mtn, cx + ((y / 6) % 2 ? 2 : -2), y);
    }

    const [fg, f] = layer(LW, LH);
    if (!L.port) {
      // Taller than the screen, so only their lower, wider tiers show: every
      // row of each pine is wider than its distance from the edge, so the
      // pines cover both edges from the top of the screen to the bottom.
      for (const p of pines(L.W, L.H)) bigPine(f, p.cx, p.b, p.h, p.s);
    }
    const [ob] = layer(LW, LH);
    this.layers = { sky, mtn, gr, fg, ob };
    this.buildObjects();
  }

  private buildObjects(): void {
    if (!this.layers) return;
    const L = this.layout;
    const o = this.layers.ob.getContext("2d");
    if (!o) return;
    o.clearRect(0, 0, this.layers.ob.width, this.layers.ob.height);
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

  private camX = 0;
  private camY = 0;

  private blit(c: HTMLCanvasElement, fx: number, fy: number): void {
    this.g.drawImage(c, -Math.round(this.camX * fx), -Math.round(this.camY * fy));
  }

  private render(t: number): void {
    const L = this.layout;
    const layers = this.layers;
    if (!layers) return;
    const g = this.g;
    const fr = Math.floor(t * 10);
    const k = ease(this.sheetP);
    this.camX = L.cam.x * k;
    this.camY = L.cam.y * k;
    const cx = Math.round(this.camX);
    const cy = Math.round(this.camY);
    const cam = `${String(cx)},${String(cy)}`;
    if (cam !== this.lastCam) {
      this.lastCam = cam;
      const root = document.documentElement.style;
      root.setProperty("--cx", String(this.camX));
      root.setProperty("--cy", String(this.camY));
    }
    // The plank and its labels show together, once the camera is home (styles.css).
    const home = this.sheetP < 0.05;
    if (home !== this.camHome) {
      this.camHome = home;
      document.documentElement.classList.toggle("cam-home", home);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    R(g, P.bar, 0, 0, L.W, L.H);
    this.blit(layers.sky, 0.15, 0.4);
    g.setTransform(1, 0, 0, 1, -Math.round(this.camX * 0.15), -Math.round(this.camY * 0.4));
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
    // The foreground pines frame the screen edges and stay put while the camera moves.
    this.blit(layers.fg, 0, 1);
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (home && this.icons.length > 0) this.drawPlank();
  }

  private glow(fr: number, t: number): void {
    const { tier } = this.state;
    if (tier === 0 && t - this.lightT > 2.5) return;
    const L = this.layout;
    const g = this.g;
    const tr = [10, 17, 24, 32][tier] ?? 17;
    const r = tr + (t < this.surgeUntil ? 6 : 0) + (fr % 7 === 0 ? 1 : 0);
    const ry = Math.round(r * 0.4);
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
    // Embers rise a short way above the flame and never into the text block.
    const burst = t - this.throwT < 1.4 ? 8 : 0;
    const z = L.text;
    for (let i = 0; i < 3 + burst; i++) {
      const life = (t * (0.45 + (i % 3) * 0.08) + i * 0.37) % 1;
      const y = base - Math.round(h * 0.55 + life * (8 + (i % 2) * 4));
      const x = cx + Math.round(Math.sin(i * 2.1 + t * 1.1 + life * 4) * (1 + life * 4));
      if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) continue;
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
    const x = Math.round(lerp(L.W + Math.round(this.camX) + 6, tx, k));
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
    const sx = L.W + Math.round(this.camX) + 4;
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

  /** Falling snow in two depths; flakes never cross the numbers or the title. */
  private snow(t: number, nearPass: boolean): void {
    const L = this.layout;
    const z = L.text;
    const zx = z.x - Math.round(this.camX);
    const zy = z.y - Math.round(this.camY);
    for (const f of this.flakes) {
      if (f.near !== nearPass) continue;
      const sp = f.near ? 10 : 4.5;
      const y = Math.floor((f.y + t * sp) % L.H);
      const x = Math.floor(
        (((f.x + Math.sin(t * 0.5 + f.ph) * f.a + t * (f.near ? 1.6 : 0.8)) % L.W) + L.W) % L.W,
      );
      if (x >= zx - 2 && x < zx + z.w + 2 && y >= zy - 2 && y < zy + z.h + 2) continue;
      R(this.g, f.near ? P.snH : P.snS, x, y);
    }
  }

  /** The snow-capped action plank, plain under its labels, an icon per action. */
  private drawPlank(): void {
    const { x, y, w, h } = this.layout.plank;
    const g = this.g;
    const n = this.icons.length;
    R(g, P.wd, x, y, w, h);
    R(g, P.wdL, x, y + 1, w, 1);
    R(g, P.wdD, x, y + h - 1, w, 1);
    R(g, P.wdD, x, y, w, 1);
    R(g, P.bar, x, y);
    R(g, P.bar, x + w - 1, y);
    R(g, P.bar, x, y + h - 1);
    R(g, P.bar, x + w - 1, y + h - 1);
    for (let i = 1; i < n; i++) {
      const sx = x + Math.round((w * i) / n);
      R(g, P.wdD, sx - 1, y + 2, 1, h - 3);
      R(g, P.wdL, sx, y + 2, 1, h - 3);
    }
    for (let i = 0; i < n; i++) {
      const sx = x + Math.round((w * i) / n);
      R(g, P.snS, sx + 2, y + 3);
      R(g, P.snS, sx + 2, y + h - 4);
      const name = this.icons[i];
      if (!name) continue;
      const segW = Math.round(w / n);
      // Phone: icon above the label. Desktop: icon left of the label.
      if (this.layout.port) icon(g, name, sx + (segW >> 1) - 4, y + 2);
      else icon(g, name, sx + 5, y + ((h - 7) >> 1));
    }
    R(g, P.snH, x + 1, y - 1, w - 2, 1);
    for (let i = 2; i < w - 2; i++) if (hash(i >> 2, 78) < 0.22) R(g, P.snH, x + i, y - 2);
  }
}
