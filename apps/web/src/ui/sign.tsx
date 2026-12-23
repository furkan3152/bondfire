/**
 * The sign sheet: an overlay on every owner signature, built
 * from the decoded request (chain/decode.ts: a pass from the call that is
 * signed, a take-out from its plan, and it says so). It shows the two
 * lanterns (the ML-DSA lattice and the LMS chain) and ticks them as the
 * post-quantum signatures are made. The fee line is an upper bound: the
 * sum of the maximum fees of the transactions the entry wallet signs.
 * An unreadable request is never signed.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ledgerDate } from "@bondfire/core/entry";

import { decodeRequest, feeOf, type Decoded, type SignRequest } from "../chain/decode.ts";
import { P } from "../scene/art.ts";
import type { KeyWorker } from "../worker/client.ts";
import { isOneColumn } from "./columns.ts";
import { useOverDesk } from "./over-desk.ts";
import { PixelIcon, WithAddresses, fullDate, priceCap, short, usd } from "./common.tsx";
import { planText } from "./plan.ts";
import type { T } from "./strings.ts";

/** A fee in stroops as XLM with four decimals, in integers. */
const xlm = (stroops: bigint) => {
  const s = stroops.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7, -3)}`;
};

const LATTICE = [".ddd.", "dabad", "dbabd", "dabad", "dbabd", ".ddd."] as const;
const CHAIN = [".ddd.", "dbabd", "dabad", "dbabd", "dabad", ".ddd."] as const;
const OFF = { d: P.wdD, a: P.snS, b: P.mtn };
const ON = { d: P.wdD, a: P.snH, b: P.ice };

/** The ledger the sign sheet dates from, and the network's time when it was read (Unix ms). */
export interface LedgerClock {
  ledger: number;
  ledgerAt: number;
  /** Seconds per ledger, measured. */
  pace: number;
}

export function lines(d: Decoded, t: T, clock: LedgerClock): string[] {
  if (d.kind === "revoke") return [t.sendHomeTitle, t.keeperStops];
  if (d.kind === "takeout") {
    const out: string[] = [];
    if (d.bonds !== null) out.push(t.leavesCamp(usd(d.bonds)));
    if (d.sale !== null) out.push(t.soldAtLeast(usd(d.sale)));
    if (d.fuel !== null) out.push(t.fuelLeaves(usd(d.fuel)));
    out.push(t.toEntryWallet(short(d.to)));
    if (d.exchange) out.push(t.goesTo(short(d.exchange.destination), d.exchange.memo));
    return out;
  }
  // The ledger the chain enforces, dated from the network's time at the measured pace.
  const until = ledgerDate(d.validUntil, clock.ledger, clock.ledgerAt, clock.pace);
  return [
    t.keeperMayBuy,
    planText(d.plan, t),
    t.paysAtMost(priceCap(d.maxPrice)),
    t.until(fullDate(until)),
    t.cantWithdraw,
  ];
}

function SignSheet(props: {
  t: T;
  request: SignRequest;
  signatures: number;
  clock: LedgerClock;
  worker: KeyWorker;
  task: () => Promise<void>;
  onDone: (error: unknown) => void;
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
    // On a phone the lanterns show above the signing sheet, so the page goes up to the camp.
    if (isOneColumn()) window.scrollTo(0, 0);
  }, []);
  useOverDesk(ref);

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
          finish.current(null);
        }, 1200);
      },
      (error: unknown) => {
        worker.observer = null;
        finish.current(error ?? new Error("failed"));
      },
    );
    return () => {
      clearTimeout(closer);
    };
    // The request is signed once, when the sheet opens.
  }, []);

  const both = done || signed >= props.signatures;
  return (
    <dialog
      ref={ref}
      className="sheet parch signsheet"
      aria-label={t.signLines}
      onKeyDown={(e) => {
        // A browser lets a dialog's cancel be prevented only once: Escape is stopped here.
        if (e.key === "Escape" && decoded !== null) e.preventDefault();
      }}
      onCancel={(e) => {
        e.preventDefault();
        // A signature in flight cannot be stopped; a refused request just closes.
        if (decoded === null) finish.current(new Error(t.cantRead));
      }}
    >
      <header className="sheet-head">
        <h2>{t.signLines}</h2>
      </header>
      {/* Nothing inside takes focus while signing: the keyboard scrolls the lines through the body. */}
      <div className="sheet-body" tabIndex={0}>
        {decoded === null ? (
          <>
            <p className="warn" role="alert">
              {t.cantRead}
            </p>
            <button
              type="button"
              className="wb"
              onClick={() => {
                finish.current(new Error(t.cantRead));
              }}
            >
              {t.close}
            </button>
          </>
        ) : (
          <>
            <ul className="card lines">
              {[...lines(decoded, t, props.clock), ...(props.request.notes ?? [])].map((l) => (
                <li key={l}>
                  <WithAddresses text={l} />
                </li>
              ))}
            </ul>
            {decoded.kind === "takeout" && <p className="muted">{t.planLines}</p>}
            {/* The status line says the same in words; the lanterns name their scheme. */}
            <div className="shields" aria-hidden="true">
              {(
                [
                  ["ML-DSA-65", LATTICE],
                  ["LMS", CHAIN],
                ] as const
              ).map(([scheme, rows]) => (
                <span key={scheme} className={both ? "on" : ""}>
                  <PixelIcon rows={rows} map={both ? ON : OFF} />
                  <small>
                    {scheme}
                    {both && " ✓"}
                  </small>
                </span>
              ))}
            </div>
            <p className="muted">{fee === null ? t.fee : t.feeXlm(xlm(fee))}</p>
            <p className="status-line" role="status" aria-live="polite">
              {both ? t.signedBoth : t.signing}
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}

/**
 * Wraps an owner signature in the sign sheet: `sign()` resolves when the
 * task has landed and rejects with its error (or when the request cannot be
 * read, without signing anything).
 */
export function useSigner(t: T, worker: KeyWorker, clock: LedgerClock) {
  const [job, setJob] = useState<{
    request: SignRequest;
    signatures: number;
    task: () => Promise<void>;
    resolve: () => void;
    reject: (e: unknown) => void;
  } | null>(null);
  const sign = useCallback(
    (request: SignRequest, signatures: number, task: () => Promise<void>) =>
      new Promise<void>((resolve, reject) => {
        setJob({ request, signatures, task, resolve, reject });
      }),
    [],
  );
  const element: ReactNode = job && (
    <SignSheet
      t={t}
      request={job.request}
      signatures={job.signatures}
      clock={clock}
      worker={worker}
      task={job.task}
      onDone={(error) => {
        setJob(null);
        if (error === null) job.resolve();
        else job.reject(error);
      }}
    />
  );
  return { sign, element };
}
