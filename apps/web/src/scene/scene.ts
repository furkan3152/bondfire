/**
 * The night campsite (SPEC 5.1, 5.3), drawn in code. The scene follows the
 * chain: the fire grows with the camp's value (3 tiers), logs are bonds, the
 * wood pile is USDC fuel, the sack is the entry wallet, the keeper stands by
 * the fire while a pass is in force and walks a log into it on a buy, the two
 * shields glow on an owner signature and deflect a rogue keeper, and a gift
 * log flies in from the edge.
 *
 * Sprites step at 10 fps inside a 30 fps loop that stops while the page is
 * hidden. Static layers are cached and redrawn only on layout or a change of
 * state; the loop draws into preallocated particles and allocates nothing.
 * `prefers-reduced-motion` shows still frames only.
 */
import {
  KEEPER,
  KEEPER_BLINK,
  KEEPER_STEP,
  KMAP,
  LANTERN,
  P,
  SACK,
  SACK_MAP,
  SHIELD_C,
  SHIELD_L,
  SH_GLOW,
  SH_MAP,
  SIGN_BOARD,
  SIGN_W,
  drawFrame,
  drawSign,
  hash,
  rng,
  spr,
  type Ctx,
} from "./art.ts";

export type Moment = "buy" | "light" | "sign" | "gift" | "deflect";

export interface SceneState {
  /** 0 = no fire yet, 1..3 = tiers by camp value (log scale). */
  tier: 0 | 1 | 2 | 3;
  /** Logs in the fire (bonds). */
  logs: number;
  /** Wood pile (fuel waiting), 0..9. */
  wood: number;
  /** A sack at the path when money waits in the entry wallet. */
  sack: boolean;
  /** The keeper stands by the fire when a pass is in force. */
  keeper: boolean;
  /** LMS shield cracks from leaf 900. */
  cracked: boolean;
  /** Kindling sparks while the keys are made (first run). */
  lighting?: boolean;
}

/** Where things are, in CSS pixels relative to the scene box. */
export interface SceneLayout {
  /** The bottom of the fire, the shields and the stone ring. */
  campBottom: number;
  /** The sack (entry wallet), when shown. */
  sack: { x: number; y: number; w: number; h: number } | null;
}

export interface SceneElements {
  box: HTMLElement;
  scene: HTMLCanvasElement;
  frame: HTMLCanvasElement;
  sign: HTMLCanvasElement;
  bg: HTMLCanvasElement;
}

/** "landing": the first-run screens; "camp": the home scene. */
export type SceneMode = "landing" | "camp";

export const DESKTOP = "(min-width: 1024px) and (min-height: 640px)";

interface Layout {
  W: number;
  H: number;
  fx: number;
  fy: number;
  hz: number;
  s: number;
  dpr: number;
  inset: number;
  desk: boolean;
  sackX: number;
  sackY: number;
}

interface Star {
  x: number;
  y: number;
  big: boolean;
  ph: number;
  sp: number;
}
interface Flake {
  x: number;
  y: number;
  v: number;
  ph: number;
  big: boolean;
}
interface Spark {
  x: number;
  y: number;
  v: number;
  life: number;
  seed: number;
}

const RING: readonly (readonly [number, number])[] = [
  [-11, 0],
  [-8, -2],
  [-4, -3],
  [0, -3],
  [4, -3],
  [8, -2],
  [11, 0],
  [8, 2],
  [4, 3],
  [0, 3],
  [-4, 3],
  [-8, 2],
];
/** Teepee logs, in the order they are added: [x, y, direction]. */
const LOGS: readonly (readonly [number, number, number])[] = [
  [-9, 1, 1],
  [9, 1, -1],
  [-7, -1, 1],
  [7, -1, -1],
  [-4, -2, 1],
  [4, -2, -1],
  [-2, -3, 1],
  [2, -3, -1],
];
/** The wood pile, bottom row first. */
const PILE: readonly (readonly [number, number])[] = [
  [0, 0],
  [5, 0],
  [10, 0],
  [15, 0],
  [2, -5],
  [7, -5],
  [12, -5],
  [5, -10],
  [10, -10],
];
const FLAME_H = [0, 22, 30, 38] as const;
const LAYERS: readonly (readonly [string, number])[] = [
  [P.f3, 1],
  [P.f2, 0.78],
  [P.f1, 0.55],
  [P.f0, 0.3],
];
const LICKS: readonly (readonly [number, number])[] = [
  [-6, 1],
  [5, 2],
  [1, 0],
  [-2, 3],
];
const MOMENT_LENGTH: Record<Moment, number> = {
  buy: 3.2,
  light: 2.4,
  sign: 2.6,
  gift: 1.6,
  deflect: 3,
};

export class Scene {
  private readonly g: Ctx;
  private readonly far = document.createElement("canvas");
  private readonly near = document.createElement("canvas");
  private readonly signs = [document.createElement("canvas"), document.createElement("canvas")];
  private L: Layout | null = null;
  private stars: Star[] = [];
  private flakes: Flake[] = [];
  private bgFlakes: Flake[] = [];
  private readonly sparks: Spark[] = [];
  private state: SceneState = {
    tier: 0,
    logs: 0,
    wood: 0,
    sack: false,
    keeper: false,
    cracked: false,
  };
  private mode: SceneMode;
  private bottom = 200;
  /** CSS px from the top of the box that the numbers (and their notice slot) reach. */
  private top = 0;
  /** CSS rect of the number block: no stars are drawn behind it. */
  private clear: { x: number; y: number; w: number; h: number } | null = null;
  /** The hold-to-sign fill, 0..1: the shields glow with it. */
  private holdLevel = 0;
  private moment: { kind: Moment; start: number } | null = null;
  private glow = 0;
  private raf = 0;
  private last = 0;
  private lastStep = -1;
  private signRope = 4;
  private signScale = 1;
  private bgW = 0;
  private bgH = 0;
  private readonly reduced: MediaQueryList;
  private readonly desk: MediaQueryList;
  private readonly resize: ResizeObserver;
  private stillTimer = 0;
  /** Called on each moment, for the text announcement of the live region. */
  onMoment: ((kind: Moment) => void) | null = null;

  constructor(
    private readonly el: SceneElements,
    mode: SceneMode,
    private readonly onLayout?: (layout: SceneLayout) => void,
  ) {
    const g = el.scene.getContext("2d");
    if (!g) throw new Error("canvas unavailable");
    this.g = g;
    this.mode = mode;
    for (let i = 0; i < 10; i++) this.sparks.push({ x: 0, y: -99, v: 0, life: 0, seed: i / 10 });
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.desk = window.matchMedia(DESKTOP);
    this.resize = new ResizeObserver(() => {
      this.layout();
    });
    this.resize.observe(el.box);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.reduced.addEventListener("change", this.restart);
    this.desk.addEventListener("change", this.restart);
    this.restart();
  }

  set(state: SceneState): void {
    const near =
      state.logs !== this.state.logs ||
      state.wood !== this.state.wood ||
      state.sack !== this.state.sack ||
      state.cracked !== this.state.cracked;
    this.state = state;
    if (near) this.drawNear();
    if (near && this.L) this.report();
    this.still();
  }

  setMode(mode: SceneMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.layout();
  }

  /** CSS pixels kept clear at the bottom of the phone camp (the action bar). */
  setBottom(px: number): void {
    if (Math.abs(px - this.bottom) < 2) return;
    this.bottom = px;
    if (this.mode === "camp") this.layout();
  }

  /**
   * The numbers reach `top` CSS px down the box; the horizon and the ridge
   * stay below them (smaller art pixels when the screen is short). `clear`
   * is the number block, kept free of stars.
   */
  setTop(top: number, clear: { x: number; y: number; w: number; h: number } | null): void {
    const same =
      Math.abs(top - this.top) < 2 &&
      ((clear === null && this.clear === null) ||
        (clear !== null &&
          this.clear !== null &&
          Math.abs(clear.x - this.clear.x) < 2 &&
          Math.abs(clear.y - this.clear.y) < 2 &&
          Math.abs(clear.w - this.clear.w) < 2 &&
          Math.abs(clear.h - this.clear.h) < 2));
    if (same) return;
    this.top = top;
    this.clear = clear;
    this.layout();
  }

  /** The hold-to-sign fill (0..1); both shields glow with it. */
  hold(level: number): void {
    this.holdLevel = level;
    if (this.reduced.matches) this.render(1.3, 0);
  }

  /** Plays a one-off moment (buy, light, sign, gift, deflect). */
  play(kind: Moment): void {
    this.moment = { kind, start: performance.now() / 1000 };
    this.onMoment?.(kind);
    if (kind === "sign" || kind === "deflect") this.glow = 1;
    if (this.reduced.matches) {
      // A still frame of the moment, then the camp at rest.
      this.render(1.3, 0);
      clearTimeout(this.stillTimer);
      this.stillTimer = window.setTimeout(() => {
        this.moment = null;
        this.glow = 0;
        this.render(1.3, 0);
      }, 1600);
    }
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.stillTimer);
    this.resize.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.reduced.removeEventListener("change", this.restart);
    this.desk.removeEventListener("change", this.restart);
  }

  // ---------------------------------------------------------------- loop

  private readonly onVisibility = () => {
    if (document.hidden) cancelAnimationFrame(this.raf);
    else this.restart();
  };

  private readonly restart = () => {
    cancelAnimationFrame(this.raf);
    this.layout();
    if (this.reduced.matches) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.tick);
  };

  private readonly tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick);
    if (now - this.last < 1000 / 30 - 1) return;
    const dt = this.last === 0 ? 0 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const t = now / 1000;
    this.render(t, dt);
  };

  private still() {
    if (this.reduced.matches) this.render(1.3, 0);
  }

  // ---------------------------------------------------------------- layout

  private layout() {
    const { box, scene, frame, sign, bg } = this.el;
    const r = box.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return;
    const dpr = window.devicePixelRatio || 1;
    const desk = this.desk.matches;
    const target = desk ? 264 : 150;
    const FB = desk ? 10 : 0;
    const camp = this.mode === "camp";
    // The largest art pixel that keeps the ridge below the numbers and room for the camp.
    let s = Math.max(1, Math.round((r.width * dpr) / target));
    let inset: number;
    let W: number;
    let H: number;
    let fy: number;
    let hz: number;
    for (;;) {
      inset = (FB * s) / dpr;
      W = Math.max(40, Math.ceil(((r.width - 2 * inset) * dpr) / s));
      H = Math.max(60, Math.ceil(((r.height - 2 * inset) * dpr) / s));
      const toArt = (css: number) => Math.round((css * dpr) / s);
      const clearTop = camp && this.top > 0 ? toArt(this.top - inset) + 34 : 0;
      let ok: boolean;
      if (desk) {
        fy = H - 30;
        hz = Math.max(fy - 36, clearTop);
        ok = fy - hz >= 36;
      } else if (!camp) {
        fy = H - toArt(84);
        hz = fy - 40;
        ok = true;
      } else if (this.top > 0) {
        // The full-screen phone camp: sky with the numbers, the ridge, then the camp above the bar.
        fy = H - Math.max(30, toArt(this.bottom) + 22);
        hz = Math.max(clearTop, Math.min(fy - 64, Math.round(H * 0.6)));
        ok = fy - hz >= 40;
      } else {
        // The compact camp under the numbers: a band of sky, the ridge and the camp.
        fy = H - Math.max(16, toArt(this.bottom) + 22);
        hz = fy - 48;
        ok = hz >= 12;
      }
      if (ok || s <= 1) break;
      s -= 1;
    }
    hz = Math.min(hz, fy - 30);
    scene.width = W;
    scene.height = H;
    scene.style.width = `${String((W * s) / dpr)}px`;
    scene.style.height = `${String((H * s) / dpr)}px`;
    scene.style.left = `${String(inset)}px`;
    scene.style.top = `${String(inset)}px`;
    this.g.imageSmoothingEnabled = false;
    const fx = Math.floor(W / 2);
    const sackX = fx + Math.round((W - fx) * 0.3);
    const sackY = fy + Math.max(10, Math.min(18, Math.round((H - fy) * 0.22) + 6));
    this.L = { W, H, fx, fy, hz, s, dpr, inset, desk, sackX, sackY };

    if (desk) {
      frame.style.display = "block";
      const fw = Math.ceil((r.width * dpr) / s);
      const fh = Math.ceil((r.height * dpr) / s);
      frame.width = fw;
      frame.height = fh;
      frame.style.width = `${String((fw * s) / dpr)}px`;
      frame.style.height = `${String((fh * s) / dpr)}px`;
      const fg = frame.getContext("2d");
      if (fg) drawFrame(fg, fw, fh, FB);
    } else frame.style.display = "none";

    const showSign = desk || this.mode === "landing";
    sign.style.display = showSign ? "block" : "none";
    if (showSign) {
      this.signScale = desk
        ? Math.max(1, Math.round(6 * dpr))
        : Math.max(1, Math.round((Math.min(r.width * 0.72, 300) * dpr) / SIGN_W));
      const css = this.signScale / dpr;
      if (desk) {
        const boardCss = (SIGN_BOARD + 5) * css;
        this.signRope = Math.max(4, Math.ceil((box.offsetTop + 18 - boardCss) / css));
        sign.style.left = `${String(box.offsetLeft + box.offsetWidth / 2)}px`;
      } else {
        this.signRope = 4;
        sign.style.left = "50%";
      }
      const sh = this.signRope + SIGN_BOARD + 5;
      for (let k = 0; k < 2; k++) {
        const c = this.signs[k];
        if (!c) continue;
        c.width = SIGN_W;
        c.height = sh;
        const sg = c.getContext("2d");
        if (sg) drawSign(sg, this.signRope, k);
      }
      sign.width = SIGN_W;
      sign.height = sh;
      sign.style.width = `${String(SIGN_W * css)}px`;
      sign.style.height = `${String(sh * css)}px`;
      sign.style.top = "0px";
    }

    bg.style.display = desk ? "block" : "none";
    if (desk) {
      const bs = Math.max(2, Math.round(3 * dpr));
      this.bgW = Math.ceil((window.innerWidth * dpr) / bs);
      this.bgH = Math.ceil((window.innerHeight * dpr) / bs);
      bg.width = this.bgW;
      bg.height = this.bgH;
      bg.style.width = `${String((this.bgW * bs) / dpr)}px`;
      bg.style.height = `${String((this.bgH * bs) / dpr)}px`;
      const R = rng(1234);
      this.bgFlakes = [];
      for (let i = 0; i < (this.bgW * this.bgH) / 260; i++)
        this.bgFlakes.push({
          x: R() * this.bgW,
          y: R() * this.bgH,
          v: 3 + R() * 7,
          ph: R() * 6,
          big: R() < 0.15,
        });
    }

    this.far.width = this.near.width = W;
    this.far.height = this.near.height = H;
    this.drawFar();
    this.drawNear();
    const R = rng(77);
    this.flakes = [];
    for (let i = 0; i < Math.floor((W * H) / 160); i++)
      this.flakes.push({ x: R() * W, y: R() * H, v: 4 + R() * 8, ph: R() * 6.28, big: R() < 0.12 });
    this.report();
    this.render(this.reduced.matches ? 1.3 : performance.now() / 1000, 0);
  }

  private report() {
    const L = this.L;
    if (!L || !this.onLayout) return;
    const css = L.s / L.dpr;
    this.onLayout({
      campBottom: L.inset + (L.fy + 8) * css,
      sack: this.state.sack
        ? {
            x: L.inset + (L.sackX - 3) * css,
            y: L.inset + (L.sackY - 14) * css,
            w: 16 * css,
            h: 16 * css,
          }
        : null,
    });
  }

  // ---------------------------------------------------------------- static layers

  private px(c: string, x: number, y: number, w = 1, h = 1, ctx: Ctx = this.g) {
    ctx.fillStyle = c;
    ctx.fillRect(x | 0, y | 0, w, h);
  }

  private dither(ctx: Ctx, y0: number, y1: number, a: string, b: string, W: number) {
    const BY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    for (let y = y0; y < y1; y++) {
      const t = (y - y0 + 0.5) / (y1 - y0);
      for (let x = 0; x < W; x++) {
        ctx.fillStyle = t * 16 > (BY[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5 ? b : a;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  private pine(ctx: Ctx, cx: number, base: number, h: number, lit: boolean) {
    const px = (c: string, x: number, y: number, w = 1, hh = 1) => {
      this.px(c, x, y, w, hh, ctx);
    };
    px(P.wd1, cx - 1, base - 3, 3, 4);
    px(P.wd0, cx + 1, base - 3, 1, 4);
    const tiers = Math.max(3, Math.round(h / 9));
    const top = base - h;
    for (let i = 0; i < tiers; i++) {
      const ty = top + Math.floor((i * (h - 4)) / tiers);
      const th = Math.floor((h - 4) / tiers) + 4;
      const wBot = Math.round(3 + ((i + 1) * (h * 0.32)) / tiers);
      for (let y = 0; y < th; y++) {
        const w = Math.max(1, Math.round((y / th) * wBot) + (i ? 2 : 0));
        const yy = ty + y;
        px(P.pn0, cx - w, yy, w * 2 + 1, 1);
        if (lit) px(P.pn1, cx - w, yy, Math.max(1, Math.floor(w * 0.6)), 1);
        if (y < 2 || (y < th - 1 && hash(cx + y, i) < 0.15)) {
          px(P.sn0, cx - w, yy, Math.max(1, w - (y ? 1 : 0)), 1);
          px(P.sn1, cx + 1, yy, Math.max(0, w - 2), 1);
        }
        if (y === th - 1) {
          px(P.sn1, cx - w, yy, 2, 1);
          px(P.sn2, cx + w - 1, yy, 2, 1);
        }
      }
      px(P.sn0, cx - 1, ty, 3, 1);
    }
    px(P.sn0, cx, top - 1, 1, 1);
  }

  /** Whether an art pixel lies behind the number block (no stars there). */
  private behindNumbers(x: number, y: number): boolean {
    const L = this.L;
    const c = this.clear;
    if (!L || !c || this.mode !== "camp") return false;
    const k = L.dpr / L.s;
    const x0 = (c.x - L.inset) * k - 2;
    const y0 = (c.y - L.inset) * k - 2;
    return x >= x0 && x <= x0 + c.w * k + 4 && y >= y0 && y <= y0 + c.h * k + 4;
  }

  private drawFar() {
    const L = this.L;
    const ctx = this.far.getContext("2d");
    if (!L || !ctx) return;
    const { W, H, fx, fy, hz } = L;
    const px = (c: string, x: number, y: number, w = 1, h = 1) => {
      this.px(c, x, y, w, h, ctx);
    };
    // Sky bands with dithered seams.
    const b1 = Math.floor(hz * 0.34);
    const b2 = Math.floor(hz * 0.62);
    const b3 = Math.floor(hz * 0.86);
    const dz = Math.max(6, Math.floor(hz * 0.08));
    px(P.sky0, 0, 0, W, hz);
    this.dither(ctx, b1 - dz, b1 + dz, P.sky0, P.sky1, W);
    px(P.sky1, 0, b1 + dz, W, b2 - b1 - 2 * dz);
    this.dither(ctx, b2 - dz, b2 + dz, P.sky1, P.sky2, W);
    px(P.sky2, 0, b2 + dz, W, b3 - b2 - 2 * dz);
    this.dither(ctx, b3 - dz, b3 + dz, P.sky2, P.sky3, W);
    px(P.sky3, 0, b3 + dz, W, hz - b3 - dz);

    const R = rng(42);
    this.stars = [];
    const n = Math.floor((W * hz) / 70);
    for (let i = 0; i < n; i++) {
      const x = Math.floor(R() * W);
      const y = Math.floor(R() * (hz - 14));
      const big = R() < 0.07;
      if (this.behindNumbers(x, y)) continue;
      this.stars.push({ x, y, big, ph: R() * 6.28, sp: 1 + R() * 2 });
      px(y < b2 ? P.sn2 : P.sn3, x, y);
    }

    // The aurora: a curtain of light high in the sky.
    const ay = Math.max(14, Math.floor(hz * 0.16));
    for (let x = 0; x < W; x++) {
      const yc = ay + Math.round(6 * Math.sin(x / 23) + 4 * Math.sin(x / 9.7 + 2));
      const len = Math.round(12 + 7 * Math.sin(x / 5.3) + 5 * Math.sin(x / 13 + 1));
      const fade = Math.min(1, Math.min(x, W - x) / 30);
      for (let y = yc - 1; y < yc + len; y++) {
        const t = (y - yc) / len;
        let on: boolean;
        if (t < 0.12) on = ((x + y) & 1) === 0 || hash(x, y) < 0.5;
        else if (t < 0.45) on = ((x + y) & 1) === 0 && hash(x, y) < 0.8;
        else on = (x & 1) === 0 && y % 3 === 0 && hash(x, y) < 0.7;
        if (on && hash(y, x) < fade) px(t < 0.12 ? P.aur : P.pn1, x, y);
      }
    }

    // The moon.
    const mx = L.desk ? W - 40 : W - 18;
    const my = L.desk ? Math.max(12, Math.floor(hz * 0.14)) : Math.floor(hz * 0.5);
    for (let y = -10; y <= 10; y++)
      for (let x = -10; x <= 10; x++) {
        const d = x * x + y * y;
        if (d <= 100 && d > 64 && ((x + y) & 1) === 0) px(P.sky1, mx + x, my + y);
      }
    for (let y = -6; y <= 6; y++)
      for (let x = -6; x <= 6; x++) {
        if (x * x + y * y <= 36 && (x + 3) * (x + 3) + (y + 2) * (y + 2) > 26)
          px(x + y > 4 ? P.sn1 : P.sn0, mx + x, my + y);
      }

    // Far mountains with moonlit caps.
    const peaks: [number, number][] = [];
    const PR = rng(9);
    for (let x = -20; x < W + 20; x += 26 + Math.floor(PR() * 22))
      peaks.push([x, 14 + Math.floor(PR() * 14)]);
    for (let x = 0; x < W; x++) {
      let top = 0;
      let cap = 0;
      for (const [pk, ph] of peaks) {
        const v = ph - Math.abs(x - pk) * 0.9;
        if (v > top) {
          top = v;
          cap = ph;
        }
      }
      const ry = hz - Math.round(top);
      px(P.sky1, x, ry, 1, hz - ry);
      const capDepth = Math.round(top - cap * 0.55);
      for (let y = 0; y < capDepth; y++)
        if (y < 2 || hash(x, y) < 0.55 - y * 0.06) px(y === 0 ? P.sn1 : P.sn3, x, ry + y);
    }
    for (let x = 0; x < W; x++) {
      const h = 6 + Math.round(4 * Math.sin(x / 17 + 1) + 3 * Math.sin(x / 7.3));
      px(P.sky0, x, hz - h, 1, h);
      if (hash(x, 77) < 0.4) px(P.sky2, x, hz - h);
    }
    for (let x = -2; x < W + 2; x += 2 + Math.floor(hash(x, 5) * 3)) {
      const h = 5 + Math.floor(hash(x, 6) * 7);
      for (let y = 0; y < h; y++) {
        const w = Math.floor(y / 2.4);
        px(P.pn0, x - w, hz - h + y, w * 2 + 1, 1);
        if (y % 3 === 0) px(P.sn3, x - w, hz - h + y, w + 1, 1);
      }
    }

    // Snow, with a few quiet drifts.
    px(P.sn1, 0, hz, W, H - hz);
    this.dither(ctx, hz, hz + 3, P.sn2, P.sn1, W);
    const DR = rng(21);
    for (let y = hz + 10; y < H; y += 14 + Math.floor(DR() * 10)) {
      const ph = DR() * 6;
      const amp = 1 + DR() * 2;
      for (let x = 0; x < W; x++) {
        const yy = y + Math.round(amp * Math.sin(x / 14 + ph) + Math.sin(x / 5 + ph));
        if (hash(x, y) < 0.8) {
          px(P.sn0, x, yy);
          if (hash(x, y + 7) < 0.6) px(P.sn2, x, yy + 2);
        }
      }
    }
    // The path into camp, from the lower right edge to the fire.
    const x0 = W + 4;
    const y0 = H + 4;
    const x1 = fx + 6;
    const y1 = fy + 4;
    const cx1 = fx + (W - fx) * 0.75;
    const cy1 = fy + (H - fy) * 0.25;
    for (let i = 0; i <= 160; i++) {
      const t = i / 160;
      const x = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx1 + t * t * x1;
      const y = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy1 + t * t * y1;
      const w = Math.round(4 + (1 - t) * 9);
      px(P.sn2, x - w, y, w * 2, 2);
      if (i % 9 === 0) {
        px(P.sn3, x - 3, y, 2, 1);
        px(P.sn3, x + 2, y + 2, 2, 1);
      }
    }
    for (let i = 0; i < W * 0.5; i++) {
      const x = Math.floor(hash(i, 11) * W);
      const y = hz + 4 + Math.floor(hash(i, 12) * (H - hz - 4));
      px(P.sn0, x, y);
    }
  }

  private drawNear() {
    const L = this.L;
    const ctx = this.near.getContext("2d");
    if (!L || !ctx) return;
    const { W, fx, fy, hz } = L;
    const px = (c: string, x: number, y: number, w = 1, h = 1) => {
      this.px(c, x, y, w, h, ctx);
    };
    ctx.clearRect(0, 0, W, L.H);
    const MR = rng(17);
    for (let x = 6; x < W; x += 14 + Math.floor(MR() * 18)) {
      const base = hz + 4 + Math.floor(MR() * 6);
      const h = 14 + Math.floor(MR() * 10);
      if (Math.abs(x - fx) < 70) continue;
      this.pine(ctx, x, base, h, false);
    }

    // The tent, glowing from inside.
    const tx = fx - 52;
    const ty = fy - 22;
    const tw = 18;
    const th = 22;
    for (let y = 0; y < 10; y++)
      for (let x = -10 - y; x <= 10 + y; x++)
        if (((x + y) & 1) === 0 && hash(x, y) < 0.9 - y * 0.08) px(P.pa0, tx + x, ty + 1 + y);
    for (let y = 0; y < th; y++) {
      const w = Math.round((y / th) * tw);
      px(P.wd0, tx - w - 1, ty - th + y);
      px(P.wd0, tx + w + 1, ty - th + y);
      px(P.pa1, tx - w, ty - th + y, w, 1);
      px(P.wd3, tx, ty - th + y, w + 1, 1);
      if (y % 5 === 4) {
        px(P.wd3, tx - w, ty - th + y, w, 1);
        px(P.wd2, tx, ty - th + y, w + 1, 1);
      }
      if (y < 7 || hash(w, y) < 0.2) {
        px(P.sn0, tx - w, ty - th + y, 2, 1);
        px(P.sn1, tx + w - 1, ty - th + y, 2, 1);
      }
    }
    for (let y = 0; y < 13; y++) {
      const w = Math.round(y * 0.55);
      px(P.f1, tx - w, ty - 13 + y, w * 2 + 1, 1);
      if (y > 4) px(P.f0, tx - w + 2, ty - 13 + y, Math.max(1, w * 2 - 3), 1);
    }
    px(P.wd2, tx - 8, ty - 1, 3, 1);
    px(P.f2, tx - 1, ty - 4, 3, 4);
    px(P.wd0, tx, ty - th - 3, 1, 4);
    px(P.wd0, tx - tw - 4, ty, 2, 1);
    px(P.wd0, tx + tw + 3, ty, 2, 1);
    for (let i = 0; i < 6; i++) {
      px(P.wd1, tx - tw - 3 + i, ty - Math.floor(i * 1.4) - 1);
      px(P.wd1, tx + tw + 3 - i, ty - Math.floor(i * 1.4) - 1);
    }
    for (let x = -tw - 2; x <= tw + 2; x++)
      if (Math.abs(x) > 5) px(hash(x, 4) < 0.5 ? P.sn0 : P.sn1, tx + x, ty);

    // The lantern post between the tent and the fire.
    const lx = fx - 38;
    const ly = fy - 4;
    px(P.wd1, lx, ly - 22, 2, 23);
    px(P.wd0, lx + 1, ly - 22, 1, 23);
    px(P.wd1, lx, ly - 22, 7, 2);
    px(P.sn0, lx - 1, ly - 23, 9, 1);
    px(P.sn1, lx - 1, ly - 1, 4, 2);
    px(P.sn0, lx - 1, ly - 1, 3, 1);

    // Stone ring, charcoal bed and the logs (bonds).
    for (const [sx, sy] of RING) {
      px(P.sn3, fx + sx - 1, fy + sy - 1, 4, 3);
      px(P.sn2, fx + sx - 1, fy + sy - 1, 3, 1);
      px(P.sn0, fx + sx, fy + sy - 2, 2, 1);
      px(P.sky1, fx + sx - 1, fy + sy + 1, 4, 1);
    }
    px(P.wd0, fx - 8, fy - 1, 17, 3);
    px(P.f4, fx - 6, fy, 13, 1);
    const logs = Math.min(LOGS.length, this.state.logs);
    for (let k = 0; k < logs; k++) {
      const [lx2, ly2, dir] = LOGS[k] ?? [0, 0, 1];
      for (let i = 0; i < 8; i++) {
        px(P.wd1, fx + lx2 + i * dir, fy + ly2 - Math.floor(i * 0.9), 2, 2);
        px(P.wd2, fx + lx2 + i * dir, fy + ly2 - Math.floor(i * 0.9));
      }
      px(P.wd3, fx + lx2, fy + ly2, 2, 2);
      px(P.wd1, fx + lx2 + (dir > 0 ? 0 : 1), fy + ly2 + 1);
    }

    // The wood pile: USDC fuel waiting in the camp.
    const wx = fx + 20;
    const wy = fy - 1;
    const wood = Math.min(PILE.length, this.state.wood);
    for (let k = 0; k < wood; k++) {
      const [ox, oy] = PILE[k] ?? [0, 0];
      const x = wx + ox;
      const y = wy + oy;
      px(P.wd0, x, y - 4, 6, 6);
      px(P.wd0, x - 1, y - 3, 8, 4);
      px(P.wd3, x, y - 3, 5, 4);
      px(P.wd3, x + 1, y - 4, 3, 6);
      px(P.wd2, x + 1, y - 2, 3, 2);
      px(P.wd1, x + 2, y - 2);
    }
    if (wood > 0) {
      const top = wood > 7 ? wy - 15 : wood > 4 ? wy - 10 : wy - 5;
      const span =
        wood > 7 ? [wx + 4, wx + 15] : wood > 4 ? [wx + 2, wx + 18] : [wx, wx + 6 * wood];
      for (let x = span[0] ?? wx; x < (span[1] ?? wx); x++)
        px(P.sn0, x, top + (hash(x, 8) < 0.3 ? 1 : 0));
      px(P.sn1, wx - 2, wy + 2, 25, 1);
    }

    // The sack at the path into camp: the entry wallet.
    if (this.state.sack) {
      const kx = L.sackX;
      const ky = L.sackY;
      spr(ctx, SACK, SACK_MAP, kx, ky - 11);
      px(P.sn0, kx + 2, ky - 8, 4, 1);
      px(P.sn0, kx + 1, ky - 7, 2, 1);
      px(P.sn2, kx, ky, 11, 1);
    }

    // Foreground pines frame the camp.
    const big = Math.max(56, fy - hz + 44);
    this.pine(ctx, 2, fy + 18, big, true);
    this.pine(ctx, W - 4, fy + 22, big + 8, true);
    if (L.desk) {
      this.pine(ctx, 24, fy + 30, big - 14, true);
      this.pine(ctx, W - 28, fy + 34, big - 20, true);
    }
  }

  // ---------------------------------------------------------------- the frame

  private render(t: number, dt: number) {
    const L = this.L;
    if (!L) return;
    const g = this.g;
    const k = Math.floor(t * 10);
    const still = this.reduced.matches;
    let kind: Moment | null = null;
    let age = 99;
    const m = this.moment;
    if (m) {
      age = still ? MOMENT_LENGTH[m.kind] * 0.45 : t - m.start;
      if (!still && age > MOMENT_LENGTH[m.kind]) this.moment = null;
      else kind = m.kind;
    }

    g.drawImage(this.far, 0, 0);
    this.twinkle(t, still);
    const tier = this.fireTier(kind, age);
    if (tier > 0) this.firelight(k, tier);
    g.drawImage(this.near, 0, 0);
    if (tier > 0) {
      if (!still) this.embers(t, dt, tier);
      this.flame(k, tier, kind === "buy" && age > 1.2 && age < 2 ? 6 : 0);
    } else if (this.state.lighting || kind === "light") this.kindling(t);
    this.lantern(k);
    this.keeper(t, kind === "buy" ? age : -1);
    this.shields(t, kind === "deflect" ? age : -1, dt, still);
    if (kind === "gift") this.giftLog(age);
    if (!still) {
      this.groundSparkle(k >> 2);
      this.snow(t, dt);
    }
    if (L.desk) this.backdrop(t, dt, still);
    if (this.el.sign.style.display !== "none") {
      const sg = this.el.sign.getContext("2d");
      const c = this.signs[still ? 0 : Math.floor(t * 8) & 1];
      if (sg && c) {
        sg.clearRect(0, 0, this.el.sign.width, this.el.sign.height);
        sg.drawImage(c, 0, 0);
      }
    }
  }

  private fireTier(kind: Moment | null, age: number): number {
    const tier = this.state.tier;
    if (kind === "light") {
      // The fire lights in 8 steps.
      const step = Math.min(8, Math.floor(age * 5));
      return step < 3 ? 0 : Math.max(1, Math.min(tier || 1, Math.ceil((step - 2) / 2)));
    }
    return tier;
  }

  private twinkle(t: number, still: boolean) {
    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      if (!s) continue;
      const v = still ? 0.9 : Math.sin(t * s.sp + s.ph);
      if (s.big) {
        this.px(P.sn0, s.x, s.y);
        if (v > 0.2) {
          this.px(P.sn2, s.x - 1, s.y);
          this.px(P.sn2, s.x + 1, s.y);
          this.px(P.sn2, s.x, s.y - 1);
          this.px(P.sn2, s.x, s.y + 1);
        }
      } else if (v > 0.75) this.px(i % 5 === 0 ? P.f0 : P.sn0, s.x, s.y);
    }
  }

  private firelight(k: number, tier: number) {
    const L = this.L;
    if (!L) return;
    const { fx, fy, hz } = L;
    const rx = 26 + tier * 7 + ((k & 3) === 1 ? 1 : (k & 3) === 3 ? -1 : 0);
    const ry = 9 + tier * 2;
    for (let y = -ry; y <= ry; y++)
      for (let x = -rx; x <= rx; x++) {
        const d = (x * x) / (rx * rx) + (y * y) / (ry * ry);
        if (d > 1) continue;
        const X = fx + x;
        const Y = fy + 2 + y;
        if (Y <= hz) continue;
        if (
          d < 0.3 ||
          (d < 0.6 && ((X + Y) & 1) === 0) ||
          (d < 0.85 && (X & 1) === 0 && (Y & 1) === 0)
        )
          this.px(P.pa0, X, Y);
      }
  }

  private flame(k: number, tier: number, surge: number) {
    const L = this.L;
    if (!L) return;
    const { fx, fy } = L;
    const f = k & 3;
    const Hf = FLAME_H[tier as 1 | 2 | 3] + surge;
    const hw = 5 + tier * 2;
    for (const [col, sc] of LAYERS) {
      const w = Math.max(1, Math.round(hw * sc));
      for (let x = -w; x <= w; x++) {
        const u = x / (w + 0.5);
        let h = Hf * sc * (1 - u * u);
        h += Math.sin(x * 1.7 + f * 1.9) * 3 * sc + (hash(x + 9, f) - 0.5) * 4 * sc;
        if (sc === 1 && (x === -4 || x === 3)) h += f % 2 ? 6 : 2;
        if (sc === 1 && x === 0) h += f === 0 ? 3 : f === 1 ? 6 : f === 2 ? 4 : 8;
        const top = Math.round(fy - 1 - h);
        this.px(col, fx + x, top, 1, fy - top - (sc < 0.5 ? 1 : 0));
      }
    }
    const lick = LICKS[f] ?? [0, 0];
    this.px(P.f2, fx + lick[0], fy - Hf - 2 - lick[1], 1, 2);
    this.px(P.f1, fx - 1 + (f & 1), fy - Hf * 0.7);
  }

  private kindling(t: number) {
    const L = this.L;
    if (!L) return;
    const { fx, fy } = L;
    for (let i = 0; i < 7; i++) {
      const p = (t * 0.9 + i / 7) % 1;
      this.px(
        p < 0.5 ? P.f1 : P.f3,
        fx - 6 + ((i * 5) % 13) + Math.sin(t * 4 + i) * 2,
        fy - 3 - p * 18,
      );
    }
    const flick = Math.floor(t * 10) & 1;
    this.px(P.f3, fx - 2, fy - 3, 5, 2);
    this.px(P.f2, fx - 1, fy - 4 - flick, 3, 2);
    this.px(P.f1, fx, fy - 5 - flick);
  }

  private embers(t: number, dt: number, tier: number) {
    const L = this.L;
    if (!L) return;
    const { fx, fy } = L;
    const Hf = FLAME_H[tier as 1 | 2 | 3];
    for (let i = 0; i < 6; i++) {
      const p = (t * 0.25 + i / 6) % 1;
      const y = fy - Hf - 4 - p * 40;
      const x = fx + Math.round(Math.sin(p * 4 + i) * 3 + p * 10);
      if (((Math.floor(y) + x) & 1) === 0 || p < 0.4)
        this.px(p < 0.5 ? P.sn3 : P.sky3, x, y, p < 0.5 ? 2 : 1, 1);
    }
    for (let i = 0; i < tier * 3 && i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.x = fx + (Math.random() - 0.5) * 10;
        s.y = fy - 8;
        s.v = 10 + Math.random() * 16;
        s.life = 0.8 + Math.random() * 1.6;
      }
      s.y -= s.v * dt;
      s.x += Math.sin(t * 3 + s.seed * 9) * 0.25;
      this.px(s.life > 0.6 ? P.f1 : P.f3, s.x, s.y);
    }
  }

  private lantern(k: number) {
    const L = this.L;
    if (!L) return;
    const lx = L.fx - 33;
    const ly = L.fy - 20;
    const fl = k % 3;
    for (let y = -6; y <= 6; y++)
      for (let x = -6; x <= 6; x++) {
        const d = x * x + y * y;
        if (d < 36 && d > 9 && ((lx + x + ly + y) & 1) === 0 && hash(x + fl, y) < 0.45)
          this.px(P.f2, lx + x + 1, ly + y + 4);
      }
    this.lanternMap.c = fl ? P.f0 : P.f1;
    spr(this.g, LANTERN, this.lanternMap, lx, ly);
  }
  private readonly lanternMap: Record<string, string> = { o: P.wd0, a: P.f2, b: P.f1, c: P.f1 };

  /** The keeper by the fire; on a buy he walks a log into it (age in seconds). */
  private keeper(t: number, age: number) {
    const L = this.L;
    if (!L || !this.state.keeper) return;
    const { fx, fy } = L;
    const home = fx - 26;
    let x = home;
    let carrying = false;
    let walking = false;
    if (age >= 0) {
      // 0-1.2 s walk in, 1.2-2 s add the log, 2-3.2 s walk back.
      const p = age < 1.2 ? age / 1.2 : age < 2 ? 1 : Math.max(0, 1 - (age - 2) / 1.2);
      x = Math.round(home + p * 10);
      carrying = age < 1.4;
      walking = age < 1.2 || (age > 2 && age < 3.2);
    }
    const blink = t % 4.2 < 0.15;
    const step = walking && (Math.floor(t * 10) & 1) === 1;
    const rows = step ? KEEPER_STEP : blink ? KEEPER_BLINK : KEEPER;
    const y = fy - KEEPER.length + 3;
    this.px(P.sn2, x + 1, y + KEEPER.length - 1, 10, 1);
    spr(this.g, rows, KMAP, x, y, age > 2);
    this.px(P.f1, x + (age > 2 ? 1 : 9), y + 9, 1, 3);
    if (carrying) {
      this.px(P.wd0, x + 7, y + 8, 9, 4);
      this.px(P.wd2, x + 8, y + 9, 7, 2);
      this.px(P.wd3, x + 14, y + 9, 1, 2);
    }
  }

  private shields(t: number, deflect: number, dt: number, still: boolean) {
    const L = this.L;
    if (!L) return;
    const { fx, fy, W } = L;
    if (!still && this.glow > 0) this.glow = Math.max(0, this.glow - dt * 0.4);
    const gl = Math.max(
      this.holdLevel,
      still && this.moment && (this.moment.kind === "sign" || this.moment.kind === "deflect")
        ? 1
        : this.glow,
    );
    const x1 = Math.min(W - 28, fx + 44);
    const y1 = fy - 15;
    const map = gl > 0.05 ? SH_GLOW : SH_MAP;
    const tick = Math.floor(t * 12);
    for (let i = 0; i < 2; i++) {
      const sx = x1 + i * 13;
      const sy = y1 + i * 2;
      const rows = i === 0 ? SHIELD_L : SHIELD_C;
      if (gl > 0.05)
        for (let y = -2; y < rows.length + 2; y++)
          for (let x = -2; x < 13; x++)
            if (((x + y + tick) & 1) === 0 && hash(x, y) < gl) this.px(P.f1, sx + x, sy + y);
      spr(this.g, rows, map, sx, sy);
      this.px(P.sn1, sx + 2, sy + rows.length - 1, 7, 1);
      this.px(P.sn0, sx + 3, sy + rows.length - 2, 5, 1);
    }
    if (this.state.cracked) {
      // The chain shield's links crack from leaf 900.
      const cx = x1 + 13;
      const cy = y1 + 2;
      for (let j = 0; j < 6; j++) this.px(P.sky0, cx + 3 + (j & 1) + (j >> 1), cy + 2 + j);
    }
    if (deflect >= 0) {
      // Bolts from the left edge strike the shields and bounce away.
      for (let b = 0; b < 5; b++) {
        const a = deflect - b * 0.4;
        if (a < 0 || a > 1.2) continue;
        const hitX = x1 - 2;
        const hitY = y1 + 4 + b;
        if (a < 0.6) {
          const p = a / 0.6;
          const bx = p * hitX;
          const by = hitY - 30 + p * 30;
          this.px(P.f3, bx, by, 4, 1);
          this.px(P.f1, bx + 3, by, 1, 1);
        } else {
          const p = (a - 0.6) / 0.6;
          this.px(P.f0, hitX - 2, hitY - 2, 3, 3);
          this.px(P.sn1, hitX - 4 - p * 30, hitY - p * 26, 2, 1);
        }
      }
    }
  }

  private giftLog(age: number) {
    const L = this.L;
    if (!L) return;
    const p = Math.min(1, age / 1.2);
    const x0 = L.W + 4;
    const y0 = L.hz - 10;
    const x1 = L.fx + 26;
    const y1 = L.fy - 14;
    const x = x0 + (x1 - x0) * p;
    const y = y0 + (y1 - y0) * p - Math.sin(p * Math.PI) * 24;
    this.px(P.wd0, x - 1, y - 1, 9, 5);
    this.px(P.wd2, x, y, 7, 3);
    this.px(P.wd3, x + 6, y, 1, 3);
    if (p < 1) this.px(P.f1, x + 9, y + 1, 2, 1);
  }

  private groundSparkle(k: number) {
    const L = this.L;
    if (!L) return;
    const { W, H, hz } = L;
    for (let i = 0; i < 4; i++) {
      const x = Math.floor(hash(i, k) * W);
      const y = hz + 6 + Math.floor(hash(k, i) * (H - hz - 8));
      this.px(P.sn0, x - 1, y);
      this.px(P.sn0, x + 1, y);
      this.px(P.sn0, x, y - 1);
      this.px(P.sn0, x, y + 1);
      this.px("#ffffff", x, y);
    }
  }

  private snow(t: number, dt: number) {
    const L = this.L;
    if (!L) return;
    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      if (!f) continue;
      f.y += f.v * dt;
      f.x += Math.sin(t * 0.8 + f.ph) * 0.12;
      if (f.y > L.H) {
        f.y = -2;
        f.x = Math.random() * L.W;
      }
      if (f.x < 0) f.x += L.W;
      if (f.x > L.W) f.x -= L.W;
      if (this.behindNumbers(f.x, f.y)) continue;
      this.px(f.big ? P.sn0 : P.sn1, f.x, f.y, f.big ? 2 : 1, f.big ? 2 : 1);
    }
  }

  /** The page behind the framed scene on desktop: night, a snowbank, pines, snow. */
  private backdrop(t: number, dt: number, still: boolean) {
    const g = this.el.bg.getContext("2d");
    if (!g) return;
    const W = this.bgW;
    const H = this.bgH;
    this.px(P.sky0, 0, 0, W, H, g);
    for (let i = 0; i < (W * H) / 500; i++) {
      const x = Math.floor(hash(i, 1) * W);
      const y = Math.floor(hash(i, 2) * H * 0.8);
      const lit = !still && Math.sin(t * (1 + hash(i, 3) * 2) + i) > 0.8;
      this.px(lit ? P.sn2 : P.sky3, x, y, 1, 1, g);
    }
    for (let x = 0; x < W; x++) {
      const h = 10 + Math.round(4 * Math.sin(x / 19) + 2 * Math.sin(x / 7));
      this.px(P.sky2, x, H - h, 1, h, g);
      this.px(P.sky3, x, H - h, 1, 1, g);
    }
    this.bgPine(g, 8, 70, H);
    this.bgPine(g, 26, 48, H);
    this.bgPine(g, W - 10, 76, H);
    this.bgPine(g, W - 30, 52, H);
    this.bgPine(g, W - 46, 36, H);
    for (let i = 0; i < this.bgFlakes.length; i++) {
      const f = this.bgFlakes[i];
      if (!f) continue;
      if (!still) {
        f.y += f.v * dt;
        f.x += Math.sin(t * 0.7 + f.ph) * 0.1;
        if (f.y > H) {
          f.y = -2;
          f.x = Math.random() * W;
        }
      }
      this.px(f.big ? P.sn1 : P.sn3, Math.floor(f.x), Math.floor(f.y), 1, 1, g);
    }
  }

  private bgPine(g: Ctx, cx: number, hh: number, H: number) {
    for (let y = 0; y < hh; y++) {
      const w = Math.floor((y % 12) * 0.9 + y * 0.18);
      this.px(P.sky1, cx - w, H - 8 - hh + y, w * 2 + 1, 1, g);
      if (y % 12 === 0) this.px(P.sky3, cx - w, H - 8 - hh + y, w + 1, 1, g);
    }
  }
}
