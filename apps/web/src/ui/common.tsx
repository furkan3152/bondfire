/** Small shared pieces: sheet, hold-to-sign, QR, grouped address, copy. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import qrcode from "qrcode-generator";

export function Sheet(props: {
  title: string;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={props.title} onClose={props.onClose}>
      <header>
        <h2>{props.title}</h2>
        <button
          type="button"
          className="icon"
          aria-label={props.closeLabel}
          onClick={props.onClose}
        >
          ×
        </button>
      </header>
      {props.children}
    </dialog>
  );
}

/** Hold for 0.8 s to sign (SPEC 5.2); a plain progress bar fills while held. */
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
    setProgress(p);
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
      className="primary hold"
      disabled={props.disabled}
      onPointerDown={begin}
      onPointerUp={stop}
      onPointerLeave={stop}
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
      <span>{props.label}</span>
    </button>
  );
}

export function Qr(props: { text: string; label: string }) {
  const qr = qrcode(0, "M");
  qr.addData(props.text);
  qr.make();
  const n = qr.getModuleCount();
  const cells: string[] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) cells.push(`M${String(c)} ${String(r)}h1v1h-1z`);
  return (
    <svg
      className="qr"
      viewBox={`-2 -2 ${String(n + 4)} ${String(n + 4)}`}
      role="img"
      aria-label={props.label}
    >
      <rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" />
      <path d={cells.join("")} fill="#000" />
    </svg>
  );
}

export const groups = (s: string) => s.match(/.{1,4}/g)?.join(" ") ?? s;

export function CopyButton(props: { text: string; label: string; done: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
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

export const usd = (units: bigint) => (Number(units) / 1e7).toFixed(2);
