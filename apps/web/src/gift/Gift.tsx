/**
 * The gift page (SPEC 5.2, decision 26): `/c/<camp>`. It is served from the
 * owner app's origin, whose storage holds owner keys, so a mainnet build
 * gives only the camp's address, its QR code and a copy button, and carries
 * no wallet code. On the practice site a friend can also add USDC from their
 * own wallet through Stellar Wallets Kit, loaded only when they tap `Connect
 * a wallet`. A gift is a plain USDC transfer to the camp address; it cannot
 * be undone and is not attributed to an invite link (decision 22).
 *
 * The form shows only for an address whose checksum is right and that this
 * network's factory confirms as a camp (`is_vault`); a link to anything
 * else offers nothing to send.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import wallets from "../../../../config/wallets.json";
import { DEPLOYMENT, EXPLORER } from "../env.ts";
import type { Scene, SceneState } from "../scene/scene.ts";
import { CopyButton, Sheet, WithAddresses, arrowChoose, groups } from "../ui/common.tsx";
import { Qr } from "../ui/qr.tsx";
import { Stage } from "../ui/Stage.tsx";
import { STRINGS as t } from "../ui/strings.ts";
import { campFromLink } from "./camp-id.ts";
import { giftFailure, type GiftFailure } from "./failure.ts";

const UNIT = 10_000_000n;

declare const __NETWORK__: "testnet" | "mainnet";
/** Whether this build carries the wallet kit; a constant, so a mainnet build drops the import too. */
const WALLET_KIT = __NETWORK__ === "testnet";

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

/** Where a gift is: idle, the wallet list is open, the wallet is signing, the transaction is sent. */
type GiftState = "idle" | "opening" | "signing" | "sending";

/** The wallet kit's answer when its list is closed without a choice (code -1). */
const closedByUser = (e: unknown) =>
  typeof e === "object" && e !== null && "code" in e && e.code === -1;

export function Gift() {
  const camp = campFromLink(location.pathname, location.search);
  const [checked, setChecked] = useState<"checking" | "camp" | "notCamp" | "unknown">("checking");
  const [checkTry, setCheckTry] = useState(0);
  const [amount, setAmount] = useState(10n);
  const [state, setState] = useState<GiftState>("idle");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<GiftFailure | null>(null);
  const [presents, setPresents] = useState(0);
  const scene = useRef<Scene | null>(null);
  // Each try has a number; Cancel moves it on, so a late answer of an abandoned try is ignored.
  const attempt = useRef(0);
  const sceneState = useMemo<SceneState>(
    () => ({ tier: 2, logs: 3, wood: 2, sack: false, keeper: false, presents, cracked: false }),
    [presents],
  );

  useEffect(() => {
    if (camp === null) return;
    let live = true;
    setChecked("checking");
    import("./check.ts")
      .then((m) => m.isBondfireCamp(camp))
      .then(
        (yes) => {
          if (live) setChecked(yes ? "camp" : "notCamp");
        },
        () => {
          if (live) setChecked("unknown");
        },
      );
    return () => {
      live = false;
    };
  }, [camp, checkTry]);

  async function give(campId: string) {
    if (!WALLET_KIT) return;
    const mine = ++attempt.current;
    const current = () => attempt.current === mine;
    setError(null);
    setDone(null);
    setState("opening");
    // Set once the signed transaction goes out: from then on nothing says "Nothing was sent".
    let sent: string | null = null;
    try {
      const { sendGift } = await import("./wallet.ts");
      const hash = await sendGift(campId, amount * UNIT, (step, signedHash) => {
        if (step === "sending") sent = signedHash ?? "";
        if (current()) setState(step);
      });
      if (!current()) return;
      setDone(hash);
      scene.current?.play("gift");
      setPresents((n) => Math.min(5, n + 1));
    } catch (e) {
      // Closing the wallet list is a choice, not a failure.
      if (current() && !closedByUser(e)) {
        setError(giftFailure(e, sent, t));
      }
    } finally {
      if (current()) setState("idle");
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
      {camp === null || checked === "notCamp" ? (
        // Not modal: nothing behind it must be inert, and the wallet list opens above it.
        <Sheet title="Bondfire" className="gift-panel" modal={false}>
          <p>{camp === null ? t.noCampLink : t.notACamp}</p>
        </Sheet>
      ) : (
        <Sheet title={t.giftTitle} className="gift-panel" modal={false}>
          <div className="gift-banner" aria-hidden="true">
            {banner(camp).map((c, i) => (
              <i key={String(i)} style={{ background: c }} />
            ))}
          </div>
          <p className="address">
            {camp.slice(0, 4)} … {camp.slice(-4)}
          </p>
          {checked === "checking" && <p role="status">{t.checkingCamp}</p>}
          {checked === "unknown" && (
            <p role="alert">
              {t.cantCheckCamp}{" "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setCheckTry((n) => n + 1);
                }}
              >
                {t.retry}
              </button>
            </p>
          )}
          {checked === "camp" && (
            <>
              {WALLET_KIT && (
                <div
                  className="chips"
                  role="radiogroup"
                  aria-label={t.amountUsdc}
                  onKeyDown={arrowChoose}
                >
                  {[5n, 10n, 25n].map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      role="radio"
                      aria-checked={amount === v}
                      disabled={state !== "idle"}
                      onClick={() => {
                        setAmount(v);
                      }}
                    >
                      ${String(v)}
                    </button>
                  ))}
                </div>
              )}
              <p className="strong">{t.giftsFinal}</p>
              {WALLET_KIT && (
                <>
                  <button
                    type="button"
                    className="wb primary"
                    disabled={state !== "idle"}
                    onClick={() => void give(camp)}
                  >
                    {state === "idle"
                      ? t.connect
                      : state === "opening"
                        ? t.opening
                        : state === "signing"
                          ? t.waitingWallet
                          : t.sending}
                  </button>
                  {/* A wallet window closed without an answer never reports back: Cancel ends the wait. */}
                  {(state === "opening" || state === "signing") && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        attempt.current++;
                        setState("idle");
                      }}
                    >
                      {t.cancel}
                    </button>
                  )}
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
                      {error.text}
                      {error.hash && (
                        <>
                          {" "}
                          <a href={`${EXPLORER}/tx/${error.hash}`} target="_blank" rel="noreferrer">
                            {t.seeTx}
                          </a>
                        </>
                      )}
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
                </>
              )}
              <section className="card" aria-label={t.fromWalletApp}>
                <h3>{t.fromWalletApp}</h3>
                <p className="address">{groups(camp)}</p>
                <div className="qr-row">
                  <Qr text={camp} label={camp} />
                  <CopyButton text={camp} label={t.copy} done={t.copied} />
                </div>
                <p className="warn">{t.usdcOnlyHere}</p>
                <p className="muted">{t.varial}</p>
                <p className="muted">{t.noExchange}</p>
                <p className="muted">
                  <WithAddresses
                    text={t.campReceives(groups(DEPLOYMENT.assets.usdc).slice(0, 9))}
                  />
                </p>
              </section>
            </>
          )}
        </Sheet>
      )}
    </main>
  );
}
