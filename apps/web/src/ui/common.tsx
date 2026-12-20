/** Small shared pieces: sheet, hold-to-sign, pixel icon, copy, toasts and amounts. */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { sprite } from "../scene/art.ts";
import { IS_TESTNET } from "../env.ts";

export interface Toast {
  text: string;
  link?: string;
}

/** The current toast; shown in the open sheet, or over the scene when none is open. */
export const ToastContext = createContext<Toast | null>(null);

export function ToastLine(props: { toast: Toast | null; className?: string }) {
  const { toast } = props;
  return (
    <div className={`toast ${props.className ?? ""}`} role="status" aria-live="polite">
      {toast &&
        (toast.link ? (
          <a href={toast.link} target="_blank" rel="noreferrer">
            {toast.text}
          </a>
        ) : (
          toast.text
        ))}
    </div>
  );
}

export function NetworkBadge(props: { className?: string }) {
  return (
    <span className={`badge ${props.className ?? ""}`}>
      <i aria-hidden="true" />
      {IS_TESTNET ? "TEST · play money" : "MAIN"}
    </span>
  );
}

/**
 * A parchment sheet: the side panel on desktop, rising from below on a
 * phone. Modal, so focus stays inside; without `onClose` it cannot be
 * dismissed (the first-run steps).
 */
export function Sheet(props: {
  title: string;
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useContext(ToastContext);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`sheet parch ${props.className ?? ""}`}
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose?.();
      }}
    >
      <header className="sheet-head">
        <h2>{props.title}</h2>
        <NetworkBadge className="in-sheet" />
        {props.onClose && (
          <button
            type="button"
            className="x"
            aria-label={props.closeLabel ?? "Close"}
            onClick={props.onClose}
          >
            ×
          </button>
        )}
      </header>
      <div className="sheet-body">
        {props.children}
        <ToastLine toast={toast} className="in-sheet" />
      </div>
    </dialog>
  );
}

/**
 * Hold for 0.8 s to sign (SPEC 5.2). A bright bar grows from left to right
 * along the bottom while it is held; Enter or Space confirms without a hold.
 */
export function HoldButton(props: { label: string; disabled?: boolean; onHold: () => void }) {
  const [progress, setProgress] = useState(0);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const stop = () => {
    if (timer.current !== null) cancelAnimationFrame(timer.current);
    timer.current = null;
    setProgress(0);
  };
  const tick = () => {
    const p = Math.min(1, (performance.now() - started.current) / 800);
    // Whole sixteenths, so the bar steps like a pixel bar.
    setProgress(Math.floor(p * 16) / 16);
    if (p >= 1) {
      stop();
      props.onHold();
      return;
    }
    timer.current = requestAnimationFrame(tick);
  };
  const begin = () => {
    if (props.disabled) return;
    started.current = performance.now();
    timer.current = requestAnimationFrame(tick);
  };
  return (
    <button
      type="button"
      className="hold"
      disabled={props.disabled}
      style={{ "--p": String(progress) } as CSSProperties}
      onPointerDown={begin}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !props.disabled) {
          e.preventDefault();
          props.onHold();
        }
      }}
    >
      <span>{props.label}</span>
    </button>
  );
}

/** A sprite drawn on the scene grid: one canvas pixel is one scene pixel. */
export function PixelIcon(props: {
  rows: readonly string[];
  map: Readonly<Record<string, string>>;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = props.rows[0]?.length ?? 0;
  const h = props.rows.length;
  useEffect(() => {
    const c = ref.current?.getContext("2d");
    if (!c) return;
    c.clearRect(0, 0, w, h);
    sprite(c, props.rows, props.map, 0, 0);
  }, [props.rows, props.map, w, h]);
  return (
    <canvas
      ref={ref}
      width={w}
      height={h}
      aria-hidden="true"
      className={`pix ${props.className ?? ""}`}
      style={{ "--iw": String(w), "--ih": String(h) } as CSSProperties}
    />
  );
}

export const groups = (s: string) => s.match(/.{1,4}/g)?.join(" ") ?? s;
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-3)}`;

export function CopyButton(props: { text: string; label: string; done: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="wb"
      onClick={() => {
        void navigator.clipboard.writeText(props.text).then(() => {
          setOk(true);
          setTimeout(() => {
            setOk(false);
          }, 1500);
        });
      }}
    >
      {ok ? props.done : props.label}
    </button>
  );
}

/** Dollars with two decimals from 7-decimal base units, rounded down, in integers. */
export const usd = (units: bigint): string => {
  const s = (units < 0n ? -units : units).toString().padStart(8, "0");
  return `${units < 0n ? "-" : ""}${s.slice(0, -7)}.${s.slice(-7, -5)}`;
};

/** The one-line error of SPEC 5.2 for a failure; a network failure reads `Can't reach Stellar.` */
export function oneLine(e: unknown, cantReach: string): string {
  if (e instanceof TypeError && /fetch|network|load/i.test(e.message)) return cantReach;
  // The RPC client throws a JSON-RPC error as a plain `{ code, message }` object.
  const text =
    e instanceof Error
      ? e.message
      : typeof e === "object" && e !== null && "message" in e && typeof e.message === "string"
        ? e.message
        : String(e);
  return text.split("\n")[0] ?? text;
}
