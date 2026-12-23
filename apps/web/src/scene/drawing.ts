/**
 * What the frame of the gift and feedback pages (frame.ts) and the camp's
 * window on the owner app (window.ts) share: a canvas that redraws itself when
 * its size changes and when its lights step, and the garland with those lights.
 */
import { P, R, hash, type Ctx } from "./art.ts";

/** Milliseconds between two steps of the lights. */
const TWINKLE = 900;
export const LIGHTS = [P.red, P.yel, P.ice, P.org] as const;

/** How far a garland hangs below its pins at `x`, 0 to 4 pixels. */
export const drop = (x: number, swag: number): number => {
  const f = (((x % swag) + swag) % swag) / swag;
  return Math.round(4 * 4 * f * (1 - f) * 0.95);
};

/** A pine garland `n` long hung in whole swags, its greenery `thick` pixels deep, with lights. */
export function garland(
  g: Ctx,
  n: number,
  top: number,
  swags: number,
  thick: number,
  step: number,
): void {
  const swag = n / swags;
  for (let x = 0; x < n; x++) {
    const y = top + drop(x, swag);
    const h = hash(x, 3);
    R(g, P.pnD, x, y - 1, 1, thick + 2);
    R(g, P.pnM, x, y, 1, thick);
    if (h < 0.5) R(g, P.grn, x, y + (h < 0.18 ? 0 : h < 0.36 ? 1 : thick - 1));
    // Needles stand out on both sides.
    if (h > 0.66) R(g, P.pnM, x, y + thick + 1);
    if (h < 0.2) R(g, P.pnM, x, y - 2);
    if (h > 0.9) R(g, P.snL, x, y - 1);
  }
  for (let i = 0, x = 7; x < n - 7; i++, x += 7) {
    const y = top + drop(x, swag) + thick;
    const col = LIGHTS[i % LIGHTS.length] ?? P.red;
    const on = (i + step) % 3 !== 0;
    R(g, P.pnD, x, y - 1, 2, 1);
    R(g, on ? col : P.redD, x, y, 2, 2);
    if (on) R(g, P.core, x, y);
  }
}

/**
 * Draws on a canvas: at once, again when `box` (or without one the browser
 * window) changes size, and once per step of the lights while the canvas is in
 * view, unless motion is reduced.
 */
export abstract class Drawing {
  protected step = 0;
  private readonly timer: number;
  private inView = true;
  private readonly watch: { disconnect(): void }[] = [];
  private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    protected readonly canvas: HTMLCanvasElement,
    box: HTMLElement | null,
  ) {
    if (box !== null) {
      // Its first report comes before the first picture is shown.
      const size = new ResizeObserver(this.redraw);
      size.observe(box);
      this.watch.push(size);
    } else {
      queueMicrotask(this.redraw);
      window.addEventListener("resize", this.redraw);
    }
    const view = new IntersectionObserver((seen) => {
      this.inView = seen.at(-1)?.isIntersecting ?? true;
    });
    view.observe(canvas);
    this.watch.push(view);
    this.timer = window.setInterval(() => {
      if (this.still.matches || document.hidden || !this.inView) return;
      this.step++;
      this.draw();
    }, TWINKLE);
  }

  destroy(): void {
    for (const w of this.watch) w.disconnect();
    window.removeEventListener("resize", this.redraw);
    window.clearInterval(this.timer);
  }

  private readonly redraw = (): void => {
    this.draw();
  };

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
    g.imageSmoothingEnabled = false;
    return g;
  }

  protected abstract draw(): void;
}
