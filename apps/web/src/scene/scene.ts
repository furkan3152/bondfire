/**
 * The night campsite (SPEC 5.1, 5.3): a 180 x 320 canvas drawn in code with
 * a 16-colour palette. Sprites step at 10 fps inside a 30 fps loop that
 * stops while the page is hidden; nothing is allocated per frame.
 * `prefers-reduced-motion` shows still frames only.
 */
export const W = 180;
export const H = 320;

// 16 colours: deep blues for sky and ground, pale stars, orange/yellow fire.
export const PAL = [
  "#070b1d", // 0 sky top
  "#0b1026", // 1 sky
  "#111a3a", // 2 sky low
  "#18244d", // 3 horizon
  "#1d2b5c", // 4 hills
  "#14213f", // 5 ground
  "#0e1830", // 6 ground dark
  "#dfe7ff", // 7 star / text
  "#8fa3d9", // 8 star dim / steel
  "#5a3a22", // 9 wood dark
  "#8a5a32", // 10 wood
  "#ff7a1a", // 11 fire orange
  "#ffc23a", // 12 fire yellow
  "#fff1b8", // 13 fire core
  "#c2402a", // 14 ember red
  "#3fa36b", // 15 keeper green
] as const;

export type Moment = "buy" | "light" | "sign" | "gift" | "deflect";

export interface SceneState {
  /** 0 = no fire yet, 1..3 = tiers by camp value (log scale). */
  tier: 0 | 1 | 2 | 3;
  /** Logs in the fire (bonds), capped for drawing. */
  logs: number;
  /** Wood pile (fuel waiting), 0..6. */
  wood: number;
  /** A sack at the path when money waits in the entry wallet. */
  sack: boolean;
  /** The keeper stands by the fire when a pass is in force. */
  keeper: boolean;
  /** LMS shield cracks from leaf 900. */
  cracked: boolean;
}

/** Deterministic star field (no random per frame). */
const STARS: [number, number, number][] = [];
for (let i = 0, s = 7; i < 46; i++) {
  s = (s * 1103515245 + 12345) & 0x7fffffff;
  STARS.push([s % W, (s >> 8) % 150, (s >> 16) % 4]);
}

/** Palette indexes of the sky gradient, top to horizon. */
const SKY = [0, 1, 2, 3] as const;

/** Pine silhouettes on the hills: [x, height]. */
const PINES: [number, number][] = [
  [8, 22],
  [22, 30],
  [34, 18],
  [148, 26],
  [162, 34],
  [174, 20],
];

export class Scene {
  private readonly ctx: CanvasRenderingContext2D;
  private state: SceneState = {
    tier: 0,
    logs: 0,
    wood: 0,
    sack: false,
    keeper: false,
    cracked: false,
  };
  private frame = 0;
  private moment: { kind: Moment; start: number } | null = null;
  private raf = 0;
  private last = 0;
  private readonly still: boolean;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("canvas unavailable");
    this.ctx = ctx;
    canvas.width = W;
    canvas.height = H;
    this.ctx.imageSmoothingEnabled = false;
    this.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.addEventListener("visibilitychange", this.onVisibility);
    this.draw();
    if (!this.still) this.start();
  }

  set(state: SceneState): void {
    this.state = state;
    if (this.still) this.draw();
  }

  /** Plays a one-off moment (buy, light, sign, gift, deflect). */
  play(kind: Moment): void {
    this.moment = { kind, start: this.frame };
    if (this.still) this.draw();
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  private readonly onVisibility = () => {
    if (document.hidden) cancelAnimationFrame(this.raf);
    else if (!this.still) this.start();
  };

  private start() {
    cancelAnimationFrame(this.raf);
    const tick = (t: number) => {
      this.raf = requestAnimationFrame(tick);
      if (t - this.last < 1000 / 30) return;
      // Sprites step at 10 fps.
      if (Math.floor(t / 100) !== Math.floor(this.last / 100)) this.frame++;
      this.last = t;
      this.draw();
    };
    this.raf = requestAnimationFrame(tick);
  }

  private px(c: number, x: number, y: number, w = 1, h = 1) {
    this.ctx.fillStyle = PAL[c] ?? PAL[0];
    this.ctx.fillRect(x | 0, y | 0, w, h);
  }

  private draw() {
    const f = this.still ? 0 : this.frame;
    // Sky: an ordered-dither gradient over four blues (no smooth colours in the palette).
    for (let y = 0; y < 236; y++) {
      const pos = (y / 236) * (SKY.length - 1);
      const lo = Math.floor(pos);
      const frac = pos - lo;
      const a = SKY[lo] ?? 0;
      const b = SKY[Math.min(SKY.length - 1, lo + 1)] ?? a;
      this.px(a, 0, y, W, 1);
      // Bayer 2x2 threshold: every other pixel switches colour as the fraction grows.
      for (let x = (y & 1) * 2; x < W; x += 4) {
        const th = ((x >> 1) & 1) * 0.5 + (y & 1) * 0.25 + 0.125;
        if (frac > th) this.px(b, x, y, 2, 1);
      }
    }
    for (const [sx, sy, phase] of STARS) {
      const on = (f + phase * 3) % 12 < 9;
      this.px(on ? 7 : 8, sx, sy);
    }
    // Crescent moon: a disc with a darker disc cut out, row by row.
    for (let dy = -7; dy <= 7; dy++) {
      const half = Math.round(Math.sqrt(49 - dy * dy));
      const cut = Math.round(Math.sqrt(Math.max(0, 36 - (dy + 1) * (dy + 1))));
      this.px(7, 144 - half, 40 + dy, half * 2, 1);
      if (cut > 0) this.px(0, 147 - cut, 40 + dy, cut * 2, 1);
    }
    // Hills, pines and ground.
    for (let x = 0; x < W; x++) {
      const hy = 196 + Math.round(8 * Math.sin(x / 19) + 5 * Math.sin(x / 7));
      this.px(4, x, hy, 1, 240 - hy);
    }
    for (const [tx, th] of PINES) this.drawPine(tx, 204, th);
    this.px(5, 0, 224, W, 96);
    this.px(6, 0, 292, W, 28);
    // Path into camp.
    for (let i = 0; i < 46; i++) this.px(6, 6 + i, 318 - i, 12, 2);

    const cx = 90;
    const base = 262;
    this.drawGlow(cx, base);
    this.drawFire(cx, base, f);
    this.drawWood(cx + 34, base + 2);
    if (this.state.sack) this.drawSack(18, 286);
    this.drawShields(cx, base, f);
    this.drawKeeper(cx, base, f);
    this.drawMoment(cx, base, f);
  }

  private drawPine(x: number, base: number, h: number) {
    for (let r = 0; r < h; r++) {
      const half = Math.max(0, Math.round((r / h) * (h / 3)));
      this.px(6, x - half, base - h + r, half * 2 + 1, 1);
    }
    this.px(6, x, base, 1, 4);
  }

  private drawGlow(cx: number, base: number) {
    if (this.state.tier === 0) return;
    const r = [0, 30, 42, 56][this.state.tier] ?? 30;
    // Three soft ellipses of firelight on the ground, drawn row by row.
    this.ctx.globalAlpha = 0.08;
    for (let k = 1; k <= 3; k++) {
      const rx = (r * k) / 3;
      const ry = rx / 3;
      for (let dy = -ry; dy <= ry; dy++) {
        const half = rx * Math.sqrt(1 - (dy * dy) / (ry * ry));
        this.px(11, cx - half, base + dy, half * 2, 1);
      }
    }
    this.ctx.globalAlpha = 1;
  }

  private drawFire(cx: number, base: number, f: number) {
    const { tier, logs } = this.state;
    // Stone ring.
    for (let i = -22; i <= 18; i += 6) {
      this.px(8, cx + i, base + 3, 5, 3);
      this.px(2, cx + i, base + 5, 5, 1);
    }
    // Logs (bonds): up to 12 drawn as a crossed stack.
    const shown = Math.min(12, logs);
    for (let i = 0; i < shown; i++) {
      const lx = cx - 18 + (i % 3) * 11;
      const ly = base - Math.floor(i / 3) * 4;
      this.px(9, lx, ly, 14, 3);
      this.px(10, lx + 1, ly, 12, 1);
      this.px(10, lx + 12, ly, 2, 3);
    }
    if (tier === 0) return;
    const height = [0, 30, 44, 60][tier] ?? 30;
    const width = [0, 12, 17, 23][tier] ?? 12;
    const flick = f % 4;
    const top = base - 4 - Math.floor(shown / 3) * 4;
    for (let row = 0; row < height; row++) {
      const t = row / height;
      const wave = Math.sin((row + flick * 3) / 2.5);
      const half = Math.max(1, Math.round(width * (1 - t) ** 0.8 * (0.82 + 0.18 * wave)));
      const shift = Math.round(Math.sin((row + flick * 5) / 5) * 3 * t);
      const yy = top - row;
      this.px(14, cx - half + shift, yy, half * 2, 1);
      if (half > 2) this.px(11, cx - half + 2 + shift, yy, half * 2 - 4, 1);
      if (half > 5) this.px(12, cx - half + 5 + shift, yy, half * 2 - 10, 1);
      if (half > 8 && t < 0.55) this.px(13, cx - half + 8 + shift, yy, half * 2 - 16, 1);
    }
    // Sparks.
    for (let i = 0; i < tier * 2; i++) {
      const sy = top - height - ((f * 2 + i * 11) % 24);
      this.px(i % 2 ? 12 : 11, cx - 6 + ((i * 7 + f) % 13), sy);
    }
  }

  private drawWood(x: number, y: number) {
    for (let i = 0; i < this.state.wood; i++) {
      const wx = x + (i % 3) * 7;
      const wy = y - Math.floor(i / 3) * 4;
      this.px(9, wx, wy, 8, 3);
      this.px(10, wx, wy, 2, 3);
    }
  }

  private drawSack(x: number, y: number) {
    this.px(10, x, y, 14, 12);
    this.px(9, x + 1, y + 1, 12, 10);
    this.px(10, x + 4, y - 3, 6, 3);
    this.px(12, x + 5, y + 4, 4, 3);
  }

  private drawShields(cx: number, base: number, f: number) {
    const glow =
      this.moment &&
      (this.moment.kind === "sign" || this.moment.kind === "deflect") &&
      f - this.moment.start < 12;
    const c = glow ? 13 : 8;
    const ly = base - 40;
    // Lattice shield (ML-DSA), left.
    const lx = cx - 70;
    this.shield(lx, ly, c);
    for (let i = 2; i < 18; i += 4)
      for (let j = 2; j < 20; j += 4) this.px(c, lx + i, ly + j, 2, 2);
    // Chain shield (LMS), right; links crack from leaf 900.
    const rx = cx + 50;
    this.shield(rx, ly, c);
    for (let j = 3; j < 20; j += 5) {
      this.px(c, rx + 6, ly + j, 8, 1);
      this.px(c, rx + 6, ly + j + 3, 8, 1);
      this.px(c, rx + 6, ly + j, 1, 4);
      this.px(c, rx + 13, ly + j, 1, 4);
    }
    if (this.state.cracked) for (let k = 0; k < 8; k++) this.px(0, rx + 3 + k * 2, ly + 2 + k * 3);
  }

  private shield(x: number, y: number, c: number) {
    this.px(c, x, y, 20, 18);
    this.px(c, x + 2, y + 18, 16, 3);
    this.px(c, x + 5, y + 21, 10, 3);
    this.px(2, x + 1, y + 1, 18, 17);
    this.px(2, x + 3, y + 18, 14, 2);
    this.px(2, x + 6, y + 20, 8, 2);
  }

  private drawKeeper(cx: number, base: number, f: number) {
    if (!this.state.keeper) return;
    let kx = cx + 30;
    const buying = this.moment?.kind === "buy" ? f - this.moment.start : -1;
    if (buying >= 0 && buying < 18) {
      // Walk to the fire and back (6 frames each way, 6 holding the log).
      const step = buying < 6 ? buying : buying < 12 ? 6 : 18 - buying;
      kx = cx + 30 - step * 3;
    }
    const ky = base - 22;
    const leg = (f >> 1) % 2;
    this.px(15, kx, ky, 9, 12); // coat
    this.px(5, kx, ky + 5, 9, 1); // belt
    this.px(12, kx + 6, ky + 6, 3, 4); // pass card on the belt
    this.px(7, kx + 1, ky - 7, 7, 7); // head
    this.px(14, kx, ky - 9, 9, 3); // cap
    this.px(0, kx + 5, ky - 4, 1, 1); // eye
    this.px(5, kx + (leg ? 1 : 2), ky + 12, 3, 6);
    this.px(5, kx + (leg ? 6 : 5), ky + 12, 3, 6);
    if (buying >= 0 && buying < 12) {
      this.px(9, kx - 9, ky + 3, 10, 3); // the log it carries
      this.px(10, kx - 9, ky + 3, 10, 1);
    }
  }

  private drawMoment(cx: number, base: number, f: number) {
    const m = this.moment;
    if (!m) return;
    const t = f - m.start;
    if (m.kind === "gift" && t < 12) {
      // A log flies in from the edge of the scene.
      const x = W - (t * (W - cx)) / 12;
      const y = 120 + (t * (base - 130)) / 12 - Math.sin((t / 12) * Math.PI) * 30;
      this.px(9, x, y, 9, 3);
      this.px(10, x + 1, y, 7, 1);
    }
    if (m.kind === "light" && t < 16) {
      // Sparks rising while the keys are made.
      for (let i = 0; i < 6; i++) this.px(12, cx - 8 + i * 3, base - 8 - ((t * 3 + i * 7) % 30));
    }
    if (m.kind === "deflect" && t < 10) {
      // A bolt hits the shields and bounces away.
      const x = 10 + t * 6;
      this.px(14, x, base - 60 + t * 3, 5, 2);
    }
    if (t > 24) this.moment = null;
  }
}
