/** Small shared pieces: sheet, hold-to-sign, notices, errors, grouped address, copy. */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import type { SignRequest } from "../chain/decode.ts";
import { DESKTOP } from "../scene/scene.ts";
import { EXPLORER } from "../env.ts";
import { Icon } from "./icons.tsx";
import type { Lang, Strings } from "./strings.ts";

/**
 * Sheets report their top edge (CSS px from the top of the viewport) on the
 * phone, where they sit over the scene, so the camp can rise above them;
 * `null` when closed or on the desktop, where sheets live in the side panel.
 */
export const SheetTop = createContext<(top: number | null) => void>(() => undefined);

/**
 * Opens the sign sheet for an owner signature and runs `task` under it.
 * Resolves false when the request could not be read (nothing was signed);
 * rejects with the task's error.
 */
export type Signer = (
  request: SignRequest,
  signatures: number,
  task: () => Promise<void>,
) => Promise<boolean>;

/** The hold-to-sign fill (0..1): both shields in the scene glow with it. */
export const HoldGlow = createContext<(level: number) => void>(() => undefined);

/**
 * One line for the owner, rendered from the current language each time (a
 * language switch re-renders it). Info notices fade after a few seconds;
 * errors stay until closed.
 */
export interface Notice {
  say: (t: Strings) => string;
  link?: string;
  kind?: "info" | "error";
}

const tx = (hash: string) => `${EXPLORER}/tx/${hash}`;

/**
 * Maps an error to one line of SPEC 5.2 that says whether money moved; a
 * transaction hash goes behind a `See on stellar.expert` link.
 */
export function friendlyError(error: unknown): Notice {
  const raw = error instanceof Error ? error.message : String(error);
  const first = raw.split("\n")[0] ?? raw;
  const hash = /\b([0-9a-f]{64})\b/i.exec(first)?.[1];
  const link = hash === undefined ? undefined : tx(hash);
  const out = (say: (t: Strings) => string): Notice => ({
    say,
    kind: "error",
    ...(link === undefined ? {} : { link }),
  });
  if (/^practice [\w-]+: \d+/.test(first)) return out((t) => t.practiceDown);
  if (/ended (FAILED|NOT_FOUND)/i.test(first)) return out((t) => t.failedFee);
  if (/op_under_dest_min|op_too_few_offers|op_over_source_max/.test(first))
    return out((t) => t.priceMoved);
  if (/^send failed|Stellar refused/i.test(first)) return out((t) => t.refused);
  if (/rejected in simulation/i.test(first)) return out((t) => t.refusedSim);
  if (
    /failed to fetch|networkerror|network request|load failed|timed? ?out|ECONN|\b50[234]\b/i.test(
      first,
    )
  )
    return out((t) => t.cantReach);
  // Core errors are already one line written for the owner; keep them without a hash.
  const plain = first
    .replace(/\b[0-9a-f]{64}\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return out(() => (plain.length > 140 ? `${plain.slice(0, 139)}…` : plain));
}

/** One line under a sheet or in the camp's notice slot. */
export function NoticeLine(props: { notice: Notice; t: Strings; onClose?: () => void }) {
  const { notice, t } = props;
  return (
    <p className={notice.kind === "error" ? "notice error" : "notice"}>
      <span className="notice-text">{notice.say(t)}</span>
      {notice.link && (
        <a href={notice.link} target="_blank" rel="noreferrer">
          {t.seeOnExplorer}
        </a>
      )}
      {props.onClose && (
        <button type="button" className="link" onClick={props.onClose}>
          {t.close}
        </button>
      )}
    </p>
  );
}

export function Sheet(props: {
  title: string;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const report = useContext(SheetTop);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // Phone: a modal sheet over the scene. Desktop: a panel beside it.
    const desk = window.matchMedia(DESKTOP).matches;
    if (!d.open) {
      if (desk) d.show();
      else d.showModal();
    }
    if (desk) {
      report(null);
      return;
    }
    const watch = new ResizeObserver(() => {
      report(d.getBoundingClientRect().top);
    });
    watch.observe(d);
    return () => {
      watch.disconnect();
      report(null);
    };
  }, [report]);
  return (
    <dialog
      ref={ref}
      className="sheet parch"
      aria-label={props.title}
      onClose={props.onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !ref.current?.matches(":modal")) props.onClose();
      }}
    >
      <div className="sheet-inner">
        <header className="sheet-head">
          <h2>{props.title}</h2>
          <button type="button" className="x" aria-label={props.closeLabel} onClick={props.onClose}>
            <Icon name="close" px={3} />
          </button>
        </header>
        <div className="sheet-body">{props.children}</div>
      </div>
    </dialog>
  );
}

/** Hold for 0.8 s to sign (SPEC 5.2); a plain progress bar fills while held. */
export function HoldButton(props: { label: string; disabled?: boolean; onHold: () => void }) {
  const [progress, setProgress] = useState(0);
  const glow = useContext(HoldGlow);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const stop = () => {
    if (timer.current !== null) cancelAnimationFrame(timer.current);
    timer.current = null;
    setProgress(0);
    glow(0);
  };
  const tick = () => {
    const p = Math.min(1, (performance.now() - started.current) / 800);
    setProgress(p);
    glow(p);
    if (p >= 1) {
      if (timer.current !== null) cancelAnimationFrame(timer.current);
      timer.current = null;
      setProgress(0);
      props.onHold();
      glow(0);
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
      onPointerDown={begin}
      onPointerUp={stop}
      onPointerLeave={() => {
        if (timer.current !== null) stop();
      }}
      onKeyDown={(e) => {
        // Keyboard users confirm with Enter or Space (no hold needed).
        if ((e.key === "Enter" || e.key === " ") && !props.disabled) {
          e.preventDefault();
          props.onHold();
        }
      }}
    >
      <span
        className="fill"
        style={{ transform: `scaleX(${String(progress)})` }}
        aria-hidden="true"
      />
      <Icon name="shieldL" px={2} className="pix sh" />
      <span className="lbl">{props.label}</span>
      <Icon name="shieldC" px={2} className="pix sh" />
    </button>
  );
}

export const groups = (s: string) => s.match(/.{1,4}/g)?.join(" ") ?? s;

/** An address in groups of four, laid out on a grid so it never wraps one group a line. */
export function Address(props: { value: string; className?: string }) {
  const parts = props.value.match(/.{1,4}/g) ?? [props.value];
  return (
    <p className={`address ${props.className ?? ""}`.trim()}>
      {parts.map((g, i) => (
        <span key={`${String(i)}-${g}`}>{g}</span>
      ))}
    </p>
  );
}

export function CopyButton(props: { text: string; label: string; done: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="wb small"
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

/** Whole units, rounded up (the `Send at least 9 XLM` of SPEC 5.2). */
export const wholeUp = (units: bigint): string => ((units + 9_999_999n) / 10_000_000n).toString();

const LOCALE: Record<Lang, string> = { en: "en-GB", tr: "tr-TR" };

/** `13 Jan 2027` (English) or `13 Oca 2027` (Turkish), whatever the browser's locale. */
export const dayMonthYear = (when: Date, lang: Lang) =>
  when.toLocaleDateString(LOCALE[lang], { day: "numeric", month: "short", year: "numeric" });

/** The pass's end, from its expiry ledger at about 6 s a ledger. */
export const untilDate = (validUntil: number, ledger: number, lang: Lang) =>
  dayMonthYear(new Date(Date.now() + (validUntil - ledger) * 6000), lang);

/** The short weekday a week from now (`Mon`). */
export const weekdayIn7 = (lang: Lang) =>
  new Date(Date.now() + 7 * 864e5).toLocaleDateString(LOCALE[lang], { weekday: "short" });

/** `16 Dec 2026, 01:10 UTC`. */
export const utcStamp = (seconds: number) => {
  const d = new Date(seconds * 1000);
  const date = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${date}, ${time} UTC`;
};
