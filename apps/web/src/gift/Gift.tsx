/**
 * The gift page (SPEC 5.2, decision 26): `gift.<domain>/c/<camp>`, a
 * separate origin with no keys. A friend adds USDC to a camp from their own
 * wallet through Stellar Wallets Kit, loaded only when they tap `Connect a
 * wallet`. A gift is a plain USDC transfer to the camp address; it cannot be
 * undone and is not attributed to an invite link (decision 22).
 */
import { useMemo, useRef, useState } from "react";

import wallets from "../../../../config/wallets.json";
import { DEPLOYMENT, EXPLORER } from "../env.ts";
import type { Scene, SceneState } from "../scene/scene.ts";
import { CopyButton, Sheet, groups, oneLine } from "../ui/common.tsx";
import { Qr } from "../ui/qr.tsx";
import { Stage } from "../ui/Stage.tsx";
import { strings } from "../ui/strings.ts";

const UNIT = 10_000_000n;
const t = strings(navigator.language.startsWith("tr") ? "tr" : "en");

function campFromUrl(): string | null {
  const fromPath = /\/c\/(C[A-Z2-7]{55})\/?$/.exec(location.pathname)?.[1];
  const fromQuery = new URLSearchParams(location.search).get("c");
  const camp = fromPath ?? fromQuery;
  return camp && /^C[A-Z2-7]{55}$/.test(camp) ? camp : null;
}

/** Twelve colour blocks derived from the address, so two camps look different. */
function banner(camp: string): string[] {
  let h = 0;
  const out: string[] = [];
  for (const ch of camp) {
    h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    if (out.length < 12 && ch.charCodeAt(0) % 3 === 0) out.push(`hsl(${String(h % 360)} 55% 50%)`);
  }
  while (out.length < 12) out.push(`hsl(${String((h >> out.length) % 360)} 55% 50%)`);
  return out;
}

const NO_ICONS: never[] = [];

export function Gift() {
  const camp = campFromUrl();
  const [amount, setAmount] = useState(10n);
  const [state, setState] = useState<"idle" | "connecting" | "sending">("idle");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [presents, setPresents] = useState(0);
  const scene = useRef<Scene | null>(null);
  const sceneState = useMemo<SceneState>(
    () => ({ tier: 2, logs: 3, wood: 2, sack: false, keeper: false, presents, cracked: false }),
    [presents],
  );

  async function give(campId: string) {
    setError(null);
    setState("connecting");
    try {
      const { sendGift } = await import("./wallet.ts");
      setState("sending");
      setDone(await sendGift(campId, amount * UNIT));
      scene.current?.play("gift");
      setPresents((n) => Math.min(5, n + 1));
    } catch (e) {
      setError(oneLine(e, t.cantReach));
    } finally {
      setState("idle");
    }
  }

  return (
    <main>
      <Stage
        mode="gift"
        state={sceneState}
        icons={NO_ICONS}
        sheetOpen
        onScene={(s) => {
          scene.current = s;
        }}
      >
        <h1 className="sr-only">Bondfire</h1>
      </Stage>
      {!camp ? (
        <Sheet title="Bondfire" className="gift-panel">
          <p>{t.noCampLink}</p>
        </Sheet>
      ) : (
        <Sheet title={t.giftTitle} className="gift-panel">
          <div className="gift-banner" aria-hidden="true">
            {banner(camp).map((c, i) => (
              <i key={String(i)} style={{ background: c }} />
            ))}
          </div>
          <p className="address">
            {camp.slice(0, 4)} … {camp.slice(-4)}
          </p>
          <div className="chips" role="radiogroup" aria-label={t.amountUsdc}>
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
          <p className="strong">{t.giftsFinal}</p>
          <button
            type="button"
            className="wb primary"
            disabled={state !== "idle"}
            onClick={() => void give(camp)}
          >
            {state === "idle" ? t.connect : state === "connecting" ? t.opening : t.sending}
          </button>
          {done && (
            <p role="status">
              {t.onItsWay}{" "}
              <a href={`${EXPLORER}/tx/${done}`} target="_blank" rel="noreferrer">
                {t.seeTx}
              </a>
            </p>
          )}
          {error && (
            <p className="warn" role="alert">
              {error} {t.nothingSent}
            </p>
          )}
          <section className="card" aria-label={t.wallets}>
            <h3>{t.wallets}</h3>
            <ul className="results">
              {wallets.wallets.map((w) => (
                <li key={w.id}>
                  {w.name} · {w.kind} · {w.tested ? t.testedCi : t.notTested}
                </li>
              ))}
            </ul>
          </section>
          <section className="card" aria-label={t.fromWalletApp}>
            <h3>{t.fromWalletApp}</h3>
            <p className="address">{groups(camp)}</p>
            <div className="qr-row">
              <Qr text={camp} label={camp} />
              <CopyButton text={camp} label={t.copy} done={t.copied} />
            </div>
            <p className="muted">{t.varial}</p>
            <p className="muted">{t.noExchange}</p>
            <p className="muted">{t.campReceives(groups(DEPLOYMENT.assets.usdc).slice(0, 9))}</p>
          </section>
        </Sheet>
      )}
    </main>
  );
}
