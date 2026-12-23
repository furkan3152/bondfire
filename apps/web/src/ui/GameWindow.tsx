/**
 * The camp as the page's game screen: a carved picture window with the
 * Bondfire sign hanging over it and a plaque that says which money this is.
 * The drawings are hidden from assistive technology; everything they show
 * that matters is also text on the page.
 */
import { useEffect, useRef, type ReactNode } from "react";

import { Scene, type Mode, type SceneState } from "../scene/scene.ts";
import { Sign, WindowFrame } from "../scene/window.ts";
import { NetworkBadge } from "./common.tsx";

export function GameWindow(props: {
  mode: Mode;
  state: SceneState;
  onScene: (scene: Scene | null) => void;
  /** Laid over the picture, on its pixel grid. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const around = useRef<HTMLCanvasElement>(null);
  const sign = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const { mode, state, onScene } = props;

  useEffect(() => {
    if (!box.current || !canvas.current || !around.current || !sign.current) return;
    const s = new Scene(canvas.current, mode, box.current);
    const drawings = [new WindowFrame(around.current, box.current), new Sign(sign.current)];
    scene.current = s;
    onScene(s);
    return () => {
      s.destroy();
      for (const d of drawings) d.destroy();
      scene.current = null;
      onScene(null);
    };
    // The scene lives as long as the window; mode changes go through setMode.
  }, []);
  useEffect(() => {
    scene.current?.setMode(mode);
  }, [mode]);
  useEffect(() => {
    scene.current?.set(state);
  }, [state]);

  return (
    <div className="window" ref={box}>
      <div className="view">
        <canvas ref={canvas} className="scene" aria-hidden="true" />
        <div className="over-view">{props.children}</div>
      </div>
      <canvas ref={around} className="window-frame" aria-hidden="true" />
      <canvas ref={sign} className="sign" aria-hidden="true" />
      {mode === "landing" && <NetworkBadge className="plaque" />}
    </div>
  );
}
