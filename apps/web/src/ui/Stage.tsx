/**
 * The camp behind the gift page and the feedback page: it fills the screen
 * inside the frame, beside the page's sheet. The canvas is hidden from
 * assistive technology; everything it shows that matters is also text.
 */
import { useEffect, useRef, type ReactNode } from "react";

import { Frame } from "../scene/frame.ts";
import { Scene, type SceneState } from "../scene/scene.ts";

export function Stage(props: {
  state: SceneState;
  onScene?: (scene: Scene | null) => void;
  children: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const around = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const { state, onScene } = props;

  useEffect(() => {
    if (!canvas.current || !around.current) return;
    const s = new Scene(canvas.current, "gift");
    const f = new Frame(around.current);
    scene.current = s;
    onScene?.(s);
    return () => {
      s.destroy();
      f.destroy();
      scene.current = null;
      onScene?.(null);
    };
    // The scene lives as long as the stage.
  }, []);
  useEffect(() => {
    scene.current?.set(state);
  }, [state]);

  return (
    <div className="stage">
      <canvas ref={canvas} className="scene" aria-hidden="true" />
      <canvas ref={around} className="frame" aria-hidden="true" />
      {props.children}
    </div>
  );
}
