/**
 * The gift page (SPEC 5.2, decision 26): `gift.<domain>/c/<camp>`, a
 * separate origin with no keys. A friend adds USDC to a camp from their own
 * wallet through Stellar Wallets Kit, loaded only when they tap `Connect a
 * wallet`. A gift is a plain USDC transfer to the camp address; it cannot be
 * undone and is not attributed to an invite link (decision 22).
 */
import { useState } from "react";

import wallets from "../../../../config/wallets.json";
import { DEPLOYMENT, EXPLORER, IS_TESTNET } from "../env.ts";
import { CopyButton, groups } from "../ui/common.tsx";
import { Qr } from "../ui/qr.tsx";

const UNIT = 10_000_000n;

function campFromUrl(): string | null {
  const fromPath = /\/c\/(C[A-Z2-7]{55})\/?$/.exec(location.pathname)?.[1];
  const fromQuery = new URLSearchParams(location.search).get("c");
  const camp = fromPath ?? fromQuery;
  return camp && /^C[A-Z2-7]{55}$/.test(camp) ? camp : null;
}

/** A colour band derived from the address, so two camps look different. */
function banner(camp: string): string {
  let h = 0;
  for (const ch of camp) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `linear-gradient(90deg, hsl(${String(h % 360)} 60% 45%), hsl(${String((h >> 9) % 360)} 70% 55%))`;
}

export function Gift() {
  const camp = campFromUrl();
  const [amount, setAmount] = useState(10n);
  const [state, setState] = useState<"idle" | "connecting" | "sending">("idle");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!camp) {
    return (
      <main className="screen center">
        <h1>Bondfire</h1>
        <p>This gift link has no camp address.</p>
      </main>
    );
  }

  async function give(campId: string) {
    setError(null);
    setState("connecting");
    try {
      const { sendGift } = await import("./wallet.ts");
      setState("sending");
      setDone(await sendGift(campId, amount * UNIT));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setState("idle");
    }
  }

  return (
    <main className="screen">
      <header className="badge">{IS_TESTNET ? "TEST · play money" : "MAIN"}</header>
      <div className="gift-banner" style={{ background: banner(camp) }} aria-hidden="true" />
      <h1>Add a log to this fire</h1>
      <p className="address">
        {camp.slice(0, 4)} … {camp.slice(-4)}
      </p>
      <div className="chips" role="radiogroup" aria-label="Amount in USDC">
        {[5n, 10n, 25n].map((v) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={amount === v}
            onClick={() => {
              setAmount(v);
            }}
          >
            ${String(v)}
          </button>
        ))}
      </div>
      <p>Gifts can't be undone.</p>
      <button
        type="button"
        className="primary"
        disabled={state !== "idle"}
        onClick={() => void give(camp)}
      >
        {state === "idle"
          ? "Connect a wallet"
          : state === "connecting"
            ? "Opening wallets…"
            : "Sending…"}
      </button>
      {done && (
        <p role="status">
          A log is on its way.{" "}
          <a href={`${EXPLORER}/tx/${done}`} target="_blank" rel="noreferrer">
            See the transaction
          </a>
        </p>
      )}
      {error && <p role="alert">{error} Nothing was sent.</p>}
      <section aria-label="Wallets">
        <h2>Wallets</h2>
        <ul className="results">
          {wallets.wallets.map((w) => (
            <li key={w.id}>
              {w.name} · {w.kind} · {w.tested ? "Tested in CI (testnet)" : "Not tested by us"}
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Camp address">
        <h2>Or send from a wallet app</h2>
        <p className="address">{groups(camp)}</p>
        <Qr text={camp} label={camp} />
        <CopyButton text={camp} label="Copy" done="Copied" />
        <p className="hint">
          Varial (formerly Freighter) can send to a camp address (read in its source).
        </p>
        <p className="hint">Exchanges can't send to a camp. Use a wallet app.</p>
        <p className="hint">
          The camp receives USDC ({groups(DEPLOYMENT.assets.usdc).slice(0, 9)}…).
        </p>
      </section>
    </main>
  );
}
