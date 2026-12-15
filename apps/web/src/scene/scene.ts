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
    // Sky in bands.
    const bands: [number, number][] = [
      [0, 70],
      [1, 70],
      [2, 60],
      [3, 30],
    ];
    let y = 0;
    for (const [c, h] of bands) {
      this.px(c, 0, y, W, h);
      y += h;
    }
    for (const [sx, sy, phase] of STARS) {
      const on = (f + phase * 3) % 12 < 9;
      this.px(on ? 7 : 8, sx, sy);
    }
    // Hills and ground.
    for (let x = 0; x < W; x++) {
      const hy = 220 + Math.round(6 * Math.sin(x / 17) + 4 * Math.sin(x / 7));
      this.px(4, x, hy, 1, 240 - hy);
    }
    this.px(5, 0, 236, W, 84);
    this.px(6, 0, 290, W, 30);
    // Path to the camp.
    for (let i = 0; i < 40; i++) this.px(6, 14 + i, 300 - i, 10, 2);

    const cx = 90;
    const base = 262;
    this.drawFire(cx, base, f);
    this.drawWood(cx + 30, base + 4);
    if (this.state.sack) this.drawSack(22, 284);
    this.drawShields(cx, base, f);
    this.drawKeeper(cx, base, f);
    this.drawMoment(cx, base, f);
  }

  private drawFire(cx: number, base: number, f: number) {
    const { tier, logs } = this.state;
    // Stone ring.
    for (let i = -14; i <= 14; i += 4) this.px(8, cx + i, base + 2, 3, 2);
    // Logs (bonds): up to 9 drawn crosswise.
    const shown = Math.min(9, logs);
    for (let i = 0; i < shown; i++) {
      const lx = cx - 12 + (i % 3) * 8;
      const ly = base - 2 - Math.floor(i / 3) * 3;
      this.px(9, lx, ly, 9, 2);
      this.px(10, lx + 1, ly, 7, 1);
    }
    if (tier === 0) return;
    const height = [0, 18, 28, 40][tier] ?? 18;
    const width = [0, 10, 14, 18][tier] ?? 10;
    const flick = f % 4;
    for (let row = 0; row < height; row++) {
      const t = row / height;
      const half = Math.max(
        1,
        Math.round(width * (1 - t) * (0.85 + 0.15 * Math.sin((row + flick * 3) / 2))),
      );
      const shift = Math.round(Math.sin((row + flick * 5) / 4) * 2 * t);
      const yy = base - 6 - row;
      this.px(14, cx - half + shift, yy, half * 2, 1);
      if (half > 2) this.px(11, cx - half + 2 + shift, yy, half * 2 - 4, 1);
      if (half > 4) this.px(12, cx - half + 4 + shift, yy, half * 2 - 8, 1);
      if (half > 6 && t < 0.5) this.px(13, cx - 2 + shift, yy, 4, 1);
    }
    // Glow on the ground.
    this.ctx.globalAlpha = 0.18;
    this.px(11, cx - width * 2, base + 4, width * 4, 4);
    this.ctx.globalAlpha = 1;
  }

  private drawWood(x: number, y: number) {
    for (let i = 0; i < this.state.wood; i++) {
      const wx = x + (i % 3) * 5;
      const wy = y - Math.floor(i / 3) * 3;
      this.px(9, wx, wy, 6, 2);
      this.px(10, wx, wy, 1, 2);
    }
  }

  private drawSack(x: number, y: number) {
    this.px(10, x, y, 10, 9);
    this.px(9, x + 1, y + 1, 8, 7);
    this.px(10, x + 3, y - 2, 4, 2);
  }

  private drawShields(cx: number, base: number, f: number) {
    const glow =
      this.moment &&
      (this.moment.kind === "sign" || this.moment.kind === "deflect") &&
      f - this.moment.start < 12;
    const c = glow ? 13 : 8;
    // Lattice shield (ML-DSA), left.
    const lx = cx - 46;
    const ly = base - 26;
    this.px(c, lx, ly, 14, 16);
    this.px(2, lx + 1, ly + 1, 12, 14);
    for (let i = 0; i < 12; i += 3)
      for (let j = 0; j < 14; j += 3) this.px(c, lx + 1 + i, ly + 1 + j);
    // Chain shield (LMS), right; links crack from leaf 900.
    const rx = cx + 32;
    this.px(c, rx, ly, 14, 16);
    this.px(2, rx + 1, ly + 1, 12, 14);
    for (let j = 2; j < 14; j += 4) {
      this.px(c, rx + 4, ly + j, 6, 1);
      this.px(c, rx + 4, ly + j + 2, 6, 1);
      this.px(c, rx + 4, ly + j, 1, 3);
      this.px(c, rx + 9, ly + j, 1, 3);
    }
    if (this.state.cracked) for (let k = 0; k < 6; k++) this.px(0, rx + 3 + k * 2, ly + 2 + k * 2);
  }

  private drawKeeper(cx: number, base: number, f: number) {
    if (!this.state.keeper) return;
    let kx = cx + 20;
    const buying = this.moment?.kind === "buy" ? f - this.moment.start : -1;
    if (buying >= 0 && buying < 18) {
      // Walk to the fire and back (6 frames each way, 6 holding the log).
      const step = buying < 6 ? buying : buying < 12 ? 6 : 18 - buying;
      kx = cx + 20 - step * 2;
    }
    const ky = base - 16;
    const leg = (f >> 1) % 2;
    this.px(15, kx, ky, 6, 8); // body
    this.px(7, kx + 1, ky - 5, 4, 4); // head
    this.px(12, kx + 4, ky + 3, 2, 3); // pass card on the belt
    this.px(5, kx + (leg ? 0 : 1), ky + 8, 2, 4);
    this.px(5, kx + (leg ? 4 : 3), ky + 8, 2, 4);
    if (buying >= 0 && buying < 12) this.px(10, kx - 6, ky + 2, 6, 2); // the log it carries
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
