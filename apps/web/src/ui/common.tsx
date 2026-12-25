/** Small shared pieces: sheet, hold-to-sign, pixel icon, copy, toasts and amounts. */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";

import { sprite } from "../scene/art.ts";
import { IS_TESTNET, NETWORK_LABEL } from "../env.ts";
import { isNetworkFailure } from "./errors.ts";
import { useOverDesk } from "./over-desk.ts";

export interface Toast {
  text: string;
  link?: string;
}

/** The current toast; shown in the open sheet, or under the plan when none is open. */
export const ToastContext = createContext<Toast | null>(null);

export function ToastLine(props: {
  toast: Toast | null;
  className?: string;
  /** The line was there before the sheet opened: it does not move the sheet from its top. */
  still?: boolean;
}) {
  const { toast, still = false } = props;
  const line = useRef<HTMLDivElement>(null);
  // In a sheet the line sits under everything else: a new one is scrolled into view, and
  // again when the lines above it grow (a balance line that wraps pushes it down).
  const inSheet = props.className?.includes("in-sheet") === true;
  const shown = toast !== null;
  useEffect(() => {
    const el = line.current;
    if (!inSheet || !shown || still || el === null) return;
    el.scrollIntoView({ block: "nearest" });
    const body = el.parentElement;
    if (body === null || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      el.scrollIntoView({ block: "nearest" });
    });
    watch.observe(body);
    return () => {
      watch.disconnect();
    };
  }, [inSheet, shown, still, toast?.text, toast?.link]);
  return (
    <div ref={line} className={`toast ${props.className ?? ""}`} role="status" aria-live="polite">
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
    <span className={`badge ${IS_TESTNET ? "" : "real"} ${props.className ?? ""}`}>
      <i aria-hidden="true" />
      {NETWORK_LABEL}
    </span>
  );
}

/**
 * True inside the page's desk: a sheet then takes its place on the desk's
 * parchment instead of floating over the page.
 */
export const DeskContext = createContext(false);

/**
 * A parchment sheet. On the owner app's desk it is part of the page, in the
 * place of the overview; elsewhere it is the side panel on desktop and rises
 * from below on a phone. A floating one is modal, so focus stays inside;
 * without `onClose` a sheet cannot be dismissed (the first-run steps). When
 * it goes, focus returns to what had it before (the button that opened it).
 */
export function Sheet(props: {
  title: string;
  /** The first run's steps are numbered: this one's number, and its name for a screen reader. */
  step?: { number: number; label: string };
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
  /** An action runs: the sheet cannot be closed (X disabled, Escape ignored) until it ends. */
  busy?: boolean;
  /**
   * False: shown without making the rest of the page inert, so a window
   * another library opens above it (the gift page's wallet picker) can be used.
   */
  modal?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useContext(ToastContext);
  // The line shown when the sheet opened, until another one (or none) takes its place.
  const [openedWith, setOpenedWith] = useState(toast);
  const still = toast !== null && openedWith?.text === toast.text && openedWith.link === toast.link;
  if (openedWith !== null && !still) setOpenedWith(null);
  // The fee question floats above the desk, like the signing sheet.
  const over = props.className?.includes("signsheet") === true;
  const docked = useContext(DeskContext) && !over;
  useOverDesk(ref, over);
  const modal = props.modal !== false && !docked;
  // On the desk Escape closes the sheet from anywhere on the page, as in a modal one, unless a
  // question or a signature is open above it.
  const { onClose, busy } = props;
  useEffect(() => {
    if (!docked || onClose === undefined || busy === true) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("dialog:modal") === null) onClose();
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
    };
  }, [docked, onClose, busy]);
  useEffect(() => {
    const d = ref.current;
    const opener = document.activeElement;
    if (d && !d.open) {
      if (modal) d.showModal();
      else d.show();
      // A sheet whose code loaded late opens under a question that is already asked, not over it.
      const asked = document.querySelector<HTMLDialogElement>("dialog.signsheet[open]");
      if (asked !== null && asked !== d) {
        asked.close();
        asked.showModal();
      }
    }
    return () => {
      // The dialog is removed without close(), so the browser does not restore focus itself.
      // The opener can be disabled for a moment (an action still ends): it is tried again for
      // about two seconds.
      if (!(opener instanceof HTMLElement) || opener === document.body) return;
      let tries = 0;
      const give = () => {
        if (!opener.isConnected || tries++ > 20) return;
        if (document.activeElement !== null && document.activeElement !== document.body) return;
        opener.focus();
        if (document.activeElement !== opener) window.setTimeout(give, 100);
      };
      give();
    };
  }, [modal]);
  return (
    <dialog
      ref={ref}
      className={`sheet parch ${docked ? "docked " : ""}${props.className ?? ""}`}
      aria-label={props.title}
      onKeyDown={(e) => {
        // A browser lets a dialog's cancel be prevented only once; Escape is stopped here first.
        if (e.key === "Escape" && props.busy === true) e.preventDefault();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (props.busy !== true) props.onClose?.();
      }}
    >
      <header className="sheet-head">
        <h2>
          {props.step && (
            <span className="step-no" role="img" aria-label={props.step.label}>
              {String(props.step.number)}
            </span>
          )}
          {props.title}
        </h2>
        <NetworkBadge className="in-sheet" />
        {props.onClose && (
          <button
            type="button"
            className="x"
            aria-label={props.closeLabel ?? "Close"}
            disabled={props.busy === true}
            onClick={props.onClose}
          >
            ×
          </button>
        )}
      </header>
      <div className="sheet-body">
        {props.children}
        <ToastLine toast={toast} className="in-sheet" still={still} />
      </div>
    </dialog>
  );
}

/**
 * Hold for 0.8 s to sign. A bright bar grows from left to right
 * along the bottom while it is held; Enter or Space confirms without a hold.
 */
export function HoldButton(props: {
  label: string;
  disabled?: boolean;
  onHold: () => void;
  /** Hears a press begin (true) and end (false), so what it confirms can stay as shown meanwhile. */
  onPress?: (down: boolean) => void;
  /** Shown for a moment after a press that ended too soon. */
  hint?: string;
  /** It ends something: drawn in red. */
  stop?: boolean;
  /**
   * The sheet's main action: it stays in view at the bottom while the rest scrolls, with this
   * above it (what it signs, in one line; null for nothing).
   */
  pinned?: ReactNode;
}) {
  const [progress, setProgress] = useState(0);
  const [hint, setHint] = useState(false);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const hintTimer = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(hintTimer.current);
      // A sheet closed during the hold takes its action back.
      if (timer.current !== null) cancelAnimationFrame(timer.current);
      timer.current = null;
    },
    [],
  );
  const stop = () => {
    if (timer.current !== null) {
      // Released before the bar was full: say that it needs a hold.
      setHint(true);
      clearTimeout(hintTimer.current);
      hintTimer.current = window.setTimeout(() => {
        setHint(false);
      }, 1800);
    }
    if (timer.current !== null) cancelAnimationFrame(timer.current);
    timer.current = null;
    setProgress(0);
    props.onPress?.(false);
  };
  const tick = () => {
    const p = Math.min(1, (performance.now() - started.current) / 800);
    // Whole sixteenths, so the bar steps like a pixel bar.
    setProgress(Math.floor(p * 16) / 16);
    if (p >= 1) {
      if (timer.current !== null) cancelAnimationFrame(timer.current);
      timer.current = null;
      setProgress(0);
      props.onHold();
      props.onPress?.(false);
      return;
    }
    timer.current = requestAnimationFrame(tick);
  };
  /** Where the button was when the press began: only a pointer that leaves that place ends it. */
  const place = useRef<DOMRect | null>(null);
  const begin = (e: PointerEvent<HTMLButtonElement>) => {
    if (props.disabled) return;
    // The page can move under a still finger (a line above comes or goes): the press goes on.
    e.currentTarget.setPointerCapture(e.pointerId);
    place.current = e.currentTarget.getBoundingClientRect();
    props.onPress?.(true);
    started.current = performance.now();
    timer.current = requestAnimationFrame(tick);
  };
  const button = (
    <button
      type="button"
      className={props.stop === true ? "hold stop" : "hold"}
      disabled={props.disabled}
      style={{ "--p": String(progress) } as CSSProperties}
      onPointerDown={begin}
      onPointerMove={(e) => {
        const at = place.current;
        if (timer.current === null || at === null) return;
        const { clientX: x, clientY: y } = e;
        if (x < at.left || x > at.right || y < at.top || y > at.bottom) stop();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !props.disabled) {
          e.preventDefault();
          props.onHold();
        }
      }}
    >
      <span>{hint && props.hint !== undefined ? props.hint : props.label}</span>
    </button>
  );
  if (props.pinned === undefined) return button;
  return (
    <div className="pinned">
      {props.pinned}
      {button}
    </div>
  );
}

/**
 * Arrow keys inside a radio group or tab list: move to the next (or
 * previous) enabled item, wrapping, and choose it, as those roles promise.
 */
export function arrowChoose(e: {
  key: string;
  currentTarget: HTMLElement;
  target: EventTarget;
  preventDefault: () => void;
}): void {
  const step =
    e.key === "ArrowRight" || e.key === "ArrowDown"
      ? 1
      : e.key === "ArrowLeft" || e.key === "ArrowUp"
        ? -1
        : 0;
  if (step === 0) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => !b.disabled,
  );
  const next = nextIndex(
    items.findIndex((b) => b === e.target),
    step,
    items.length,
  );
  if (next === null) return;
  e.preventDefault();
  items[next]?.focus();
  items[next]?.click();
}

/** The index an arrow key moves to among `count` items, wrapping; null when there is none. */
export function nextIndex(current: number, step: 1 | -1, count: number): number | null {
  if (count === 0 || current < 0) return null;
  return (current + step + count) % count;
}

/** A sprite drawn on the page's grid: one canvas pixel is one page pixel (--u). */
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

/** An address or its shortened form in a sentence: `GABC…XYZ`, `CABC … WXYZ`, `CABC DEFG…`. */
const ADDRESS = /([CGM][A-Z2-7]{3}(?: [A-Z2-7]{4})*(?: … [A-Z2-7]{4}|…(?:[A-Z2-7]{3})?))/;

/** A sentence cut at its addresses ({@link ADDRESS}): text at even places, addresses at odd ones. */
export const addressParts = (text: string): string[] => text.split(ADDRESS);

/** A sentence with its addresses in the plain face: in the pixel face Z reads as 2 and B as G. */
export function WithAddresses(props: { text: string }) {
  return addressParts(props.text).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <span key={i} className="addr">
        {part}
      </span>
    ),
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

/**
 * {@link usd} of what keeper buys spent. A dip buy spends one base unit under
 * its amount (packages/keeper/src/due.ts); up to 999 of them still read as
 * the whole dollars they stand for: $10.00, not $9.99.
 */
export const usdSpent = (units: bigint): string => usd(units + 999n);

/**
 * A price cap with four decimals, rounded up: an "at most" figure on a
 * signing sheet is never below the limit the chain enforces.
 */
export const priceCap = (units: bigint): string => {
  const up = (units + 999n) / 1000n;
  const s = up.toString().padStart(5, "0");
  return `${s.slice(0, -4)}.${s.slice(-4)}`;
};

/** A day with its date, e.g. "Mon, Dec 28" (never a weekday alone, which reads as today). */
export const dayDate = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" });

/** A date without its year, e.g. "Jan 18", for a chip. */
export const dayOfMonth = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-US", { day: "numeric", month: "short" });

/** A full date, e.g. "Jan 18, 2027". */
export const fullDate = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });

/** The one-line error the app shows for a failure; a network failure reads `Can't reach Stellar.` */
export function oneLine(e: unknown, cantReach: string): string {
  if (isNetworkFailure(e)) return cantReach;
  // The RPC client throws a JSON-RPC error as a plain `{ code, message }` object.
  const text =
    e instanceof Error
      ? e.message
      : typeof e === "object" && e !== null && "message" in e && typeof e.message === "string"
        ? e.message
        : String(e);
  return text.split("\n")[0] ?? text;
}
