/**
 * The sign sheet (SPEC 5.2): an overlay on every owner signature, built from
 * the decoded request. It lists what is signed, shows the two shields and
 * ticks them when the post-quantum signatures are made, and reads the fee
 * from the transaction the entry wallet signs. An unreadable request is
 * never signed.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { decodeRequest, feeOf, type Decoded, type SignRequest } from "../chain/decode.ts";
import type { KeyWorker } from "../worker/client.ts";
import { dayMonthYear, groups, usd } from "./common.tsx";
import { Icon } from "./icons.tsx";
import type { Lang, Strings } from "./strings.ts";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-3)}`;
/** A fee in stroops as XLM with four decimals (`0.0123`). */
const xlm = (stroops: bigint) => (Number(stroops) / 1e7).toFixed(4);

function lines(d: Decoded, t: Strings, lang: Lang, ledger: number): string[] {
  if (d.kind === "revoke") return [t.sendHome, t.keeperGoesHome];
  if (d.kind === "takeout") {
    const out: string[] = [];
    if (d.bonds !== null) out.push(t.leavesCamp(usd(d.bonds)));
    if (d.sale !== null) out.push(t.soldAtLeast(usd(d.sale)));
    if (d.fuel !== null) out.push(t.fuelLeaves(usd(d.fuel)));
    out.push(t.toEntryWallet(short(d.to)));
    if (d.exchange) out.push(t.goesTo(short(d.exchange.destination), d.exchange.memo));
    return out;
  }
  const out = [
    t.keeperMayBuy,
    t.upTo(String(d.weekly / 10_000_000n)),
    t.paysAtMost(usd(d.maxPrice)),
    t.until(dayMonthYear(new Date(Date.now() + (d.validUntil - ledger) * 6000), lang)),
    t.cantWithdraw,
  ];
  if (d.agentKey) out.push(`${t.keeperRule} · ${groups(d.agentKey.slice(0, 8))}…`);
  return out;
}

export function SignSheet(props: {
  t: Strings;
  lang: Lang;
  request: SignRequest;
  /** Two-key signatures the request needs (one LMS leaf each). */
  signatures: number;
  ledger: number;
  worker: KeyWorker;
  /** Where the sheet sits on the desktop (the side panel); null on the phone. */
  at: { left: number; top: number; width: number; height: number } | null;
  task: () => Promise<void>;
  onDone: (result: { ok: true } | { ok: false; error: unknown }) => void;
}) {
  const { t } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const [decoded] = useState(() => decodeRequest(props.request));
  const [signed, setSigned] = useState(0);
  const [fee, setFee] = useState<bigint | null>(null);
  const [done, setDone] = useState(false);
  const started = useRef(false);
  const finish = useRef(props.onDone);
  finish.current = props.onDone;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    if (decoded === null || started.current) return;
    started.current = true;
    const worker = props.worker;
    worker.observer = (e) => {
      if (e.kind === "digest") setSigned((n) => n + 1);
      else {
        const f = feeOf(e.xdr, e.passphrase);
        if (f !== null) setFee((prev) => (prev ?? 0n) + f);
      }
    };
    let closer = 0;
    props.task().then(
      () => {
        worker.observer = null;
        setDone(true);
        closer = window.setTimeout(() => {
          finish.current({ ok: true });
        }, 1600);
      },
      (error: unknown) => {
        worker.observer = null;
        finish.current({ ok: false, error });
      },
    );
    return () => {
      clearTimeout(closer);
    };
    // The request is signed once, when the sheet opens.
  }, []);

  const both = done || signed >= props.signatures;
  const style: CSSProperties | undefined = props.at
    ? {
        left: `${String(props.at.left)}px`,
        top: `${String(props.at.top)}px`,
        width: `${String(props.at.width)}px`,
        maxHeight: `${String(props.at.height)}px`,
      }
    : undefined;
  return (
    <dialog
      ref={ref}
      className={`sheet signsheet parch${props.at ? " docked" : ""}`}
      aria-label={t.signLines}
      style={style}
      onCancel={(e) => {
        // Escape cannot stop a signature in flight; it only closes a refused request.
        if (decoded !== null && !done) e.preventDefault();
      }}
      onClose={() => {
        if (decoded === null) finish.current({ ok: false, error: null });
      }}
    >
      <div className="sheet-inner">
        <header className="sheet-head">
          <h2>{t.signLines}</h2>
        </header>
        <div className="sheet-body">
          {decoded === null ? (
            <>
              <p className="line warn" role="alert">
                {t.cantRead}
              </p>
              <button
                type="button"
                className="wb wide"
                onClick={() => {
                  finish.current({ ok: false, error: null });
                }}
              >
                {t.close}
              </button>
            </>
          ) : (
            <>
              <ul className="ticket sign-lines">
                {lines(decoded, t, props.lang, props.ledger).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              <div className="sign-shields" aria-hidden="true">
                {(["L", "C"] as const).map((k) => (
                  <span key={k} className={both ? "sh-cell on" : "sh-cell"}>
                    <Icon
                      name={
                        both
                          ? k === "L"
                            ? "shieldLGlow"
                            : "shieldCGlow"
                          : k === "L"
                            ? "shieldL"
                            : "shieldC"
                      }
                      px={4}
                    />
                    {both && <Icon name="tick" px={3} className="pix tick" />}
                  </span>
                ))}
              </div>
              <p className="line">{fee === null ? t.fee : t.feeXlm(xlm(fee))}</p>
              <p className="line status" role="status" aria-live="polite">
                {both ? t.signedBoth : t.sending}
              </p>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
