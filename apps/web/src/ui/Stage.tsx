/**
 * The scene canvas and the overlay that sits on its grid. The canvas is
 * hidden from assistive technology; everything it shows that matters is
 * also text in the overlay or a live region.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import type { IconName } from "../scene/art.ts";
import { Frame } from "../scene/frame.ts";
import { Scene, type Mode, type SceneState } from "../scene/scene.ts";

export function Stage(props: {
  mode: Mode;
  state: SceneState;
  icons: IconName[];
  sheetOpen: boolean;
  onScene?: (scene: Scene | null) => void;
  children: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const around = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const ov = useRef<HTMLDivElement>(null);
  const watched = useRef<{ el: Element; ro: ResizeObserver } | null>(null);
  const { mode, state, icons, sheetOpen, onScene } = props;

  useEffect(() => {
    if (!canvas.current) return;
    const s = new Scene(canvas.current, mode);
    scene.current = s;
    onScene?.(s);
    return () => {
      s.destroy();
      scene.current = null;
      onScene?.(null);
    };
    // The scene lives as long as the stage; mode changes go through setMode.
  }, []);
  useEffect(() => {
    scene.current?.setMode(mode);
  }, [mode]);
  useEffect(() => {
    if (!around.current) return;
    const f = new Frame(around.current, mode);
    return () => {
      f.destroy();
    };
  }, [mode]);
  useEffect(() => {
    scene.current?.set(state);
  }, [state]);
  useEffect(() => {
    scene.current?.plank(icons);
  }, [icons]);
  useEffect(() => {
    scene.current?.sheet(sheetOpen);
  }, [sheetOpen]);
  // The scene keeps stars, snow, embers, the moon and the peaks clear of the
  // numbers or the title, measured here whenever they render or resize.
  useLayoutEffect(() => {
    const el = ov.current?.querySelector(".numbers, .hero") ?? null;
    if (watched.current?.el === el) return;
    watched.current?.ro.disconnect();
    watched.current = null;
    if (!(el instanceof HTMLElement)) {
      scene.current?.setText(null);
      return;
    }
    const measure = () => {
      scene.current?.setText({ w: el.offsetWidth, h: el.offsetHeight });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    watched.current = { el, ro };
    measure();
  });
  useEffect(
    () => () => {
      watched.current?.ro.disconnect();
    },
    [],
  );

  return (
    <div className={`stage ${mode}${sheetOpen ? " sheet-open" : ""}`}>
      <canvas ref={canvas} className="scene" aria-hidden="true" />
      <canvas ref={around} className="frame" aria-hidden="true" />
      <div className="ov" ref={ov}>
        {props.children}
      </div>
    </div>
  );
}
