/**
 * The gift page (SPEC 5.2, decision 26): `gift.<domain>/c/<camp>`, a
 * separate origin with no keys. A friend adds USDC to a camp from their own
 * wallet through Stellar Wallets Kit, loaded only when they tap `Connect a
 * wallet`. A gift is a plain USDC transfer to the camp address; it cannot be
 * undone and is not attributed to an invite link (decision 22).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import wallets from "../../../../config/wallets.json";
import { DEPLOYMENT, EXPLORER, IS_TESTNET } from "../env.ts";
import { P } from "../scene/art.ts";
import { Scene } from "../scene/scene.ts";
import { Address, CopyButton, groups } from "../ui/common.tsx";
import { Icon } from "../ui/icons.tsx";
import { Qr } from "../ui/qr.tsx";

const UNIT = 10_000_000n;

function campFromUrl(): string | null {
  const fromPath = /\/c\/(C[A-Z2-7]{55})\/?$/.exec(location.pathname)?.[1];
  const fromQuery = new URLSearchParams(location.search).get("c");
  const camp = fromPath ?? fromQuery;
  return camp && /^C[A-Z2-7]{55}$/.test(camp) ? camp : null;
}

/** Ink colours of the camp crest, from the scene's palette. */
const CREST_INKS = [P.f3, P.f2, P.aur, P.sky3, P.wd2, P.f4] as const;

/**
 * A 5x5 mirrored pixel crest derived from the address, so two camps look
 * different at a glance. It identifies; it proves nothing (the address does).
 */
function Crest(props: { camp: string }) {
  let h = 2166136261;
  for (const ch of props.camp) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const ink = CREST_INKS[h % CREST_INKS.length] ?? P.f3;
  const cells: boolean[] = [];
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 5; x++) {
      const col = x < 3 ? x : 4 - x;
      cells.push(((h >>> (y * 3 + col)) & 1) === 1);
    }
  return (
    <div className="crest" aria-hidden="true">
      {cells.map((on, i) => (
        <span key={i} style={{ background: on ? ink : "transparent" }} />
      ))}
    </div>
  );
}

/** The campfire behind the gift card: the same scene as the owner app. */
function useScene() {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLCanvasElement>(null);
  const sign = useRef<HTMLCanvasElement>(null);
  const bg = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  useEffect(() => {
    if (!box.current || !canvas.current || !frame.current || !sign.current || !bg.current) return;
    const made = new Scene(
      {
        box: box.current,
        scene: canvas.current,
        frame: frame.current,
        sign: sign.current,
        bg: bg.current,
      },
      "landing",
    );
    // No chain read here: a plain fire, without logs, wood or keeper that would claim a balance.
    made.set({ tier: 2, logs: 0, wood: 0, sack: false, keeper: false, cracked: false });
    scene.current = made;
    return () => {
      made.destroy();
      scene.current = null;
    };
  }, []);
  return { box, canvas, frame, sign, bg, scene };
}

export function Gift() {
  const camp = campFromUrl();
  const view = useScene();
  const [amount, setAmount] = useState(10n);
  const [state, setState] = useState<"idle" | "connecting" | "sending">("idle");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const badge = (
    <p className="badge">
      <span className="dot" aria-hidden="true" />
      {IS_TESTNET ? "TEST · play money" : "MAIN"}
    </p>
  );
  const stage = (card: ReactNode) => (
    <div className="app" data-phase="gift">
      <canvas ref={view.bg} className="bg" aria-hidden="true" />
      <main className="stage">
        <div className="scene-box" ref={view.box}>
          <canvas ref={view.canvas} className="scene" aria-hidden="true" />
          <canvas ref={view.frame} className="frame" aria-hidden="true" />
        </div>
        <canvas ref={view.sign} className="sign" aria-hidden="true" />
        <section className="panel card gift parch">
          {badge}
          {card}
        </section>
      </main>
    </div>
  );

  if (!camp) {
    return stage(
      <>
        <h1 className="headline">Bondfire</h1>
        <p className="lede">This gift link has no camp address.</p>
      </>,
    );
  }

  async function give(campId: string) {
    setError(null);
    setState("connecting");
    try {
      const { sendGift } = await import("./wallet.ts");
      setState("sending");
      setDone(await sendGift(campId, amount * UNIT));
      view.scene.current?.play("gift");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setState("idle");
    }
  }

  return stage(
    <>
      <Crest camp={camp} />
      <h1 className="headline">Add a log to this fire</h1>
      <p className="address short">
        {camp.slice(0, 4)} … {camp.slice(-4)}
      </p>
      <div className="chips" role="radiogroup" aria-label="Amount in USDC">
        {[5n, 10n, 25n].map((v) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            className="chip"
            aria-checked={amount === v}
            onClick={() => {
              setAmount(v);
            }}
          >
            ${String(v)}
          </button>
        ))}
      </div>
      <p className="note">Gifts can't be undone.</p>
      <div className="cta">
        <button
          type="button"
          className="wb ember big"
          disabled={state !== "idle"}
          onClick={() => void give(camp)}
        >
          <Icon name="wood" px={2} />
          <span>
            {state === "idle"
              ? "Connect a wallet"
              : state === "connecting"
                ? "Opening wallets…"
                : "Sending…"}
          </span>
        </button>
      </div>
      {done && (
        <p className="note" role="status">
          A log is on its way.{" "}
          <a href={`${EXPLORER}/tx/${done}`} target="_blank" rel="noreferrer">
            See the transaction
          </a>
        </p>
      )}
      {error && (
        <p className="note alert" role="alert">
          {error} Nothing was sent.
        </p>
      )}
      <section className="gift-part" aria-label="Wallets">
        <h2 className="t-title">Wallets</h2>
        <ul className="results">
          {wallets.wallets.map((w) => (
            <li key={w.id}>
              {w.name} · {w.kind} · {w.tested ? "Tested in CI (testnet)" : "Not tested by us"}
            </li>
          ))}
        </ul>
      </section>
      <section className="gift-part" aria-label="Camp address">
        <h2 className="t-title">Or send from a wallet app</h2>
        <div className="ticket address-card">
          <Qr text={camp} label={camp} />
          <div>
            <Address value={camp} />
            <CopyButton text={camp} label="Copy" done="Copied" />
          </div>
        </div>
        <p className="line hint">
          Varial (formerly Freighter) can send to a camp address (read in its source).
        </p>
        <p className="line hint">Exchanges can't send to a camp. Use a wallet app.</p>
        <p className="line hint">
          The camp receives USDC ({groups(DEPLOYMENT.assets.usdc).slice(0, 9)}…).
        </p>
      </section>
    </>,
  );
}
