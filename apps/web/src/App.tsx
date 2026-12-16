/**
 * The owner app (SPEC 5): one scene, three numbers, three actions. First
 * run is the only sequence of screens; everything else is a sheet.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fundingProgress, sweepWorthTrying, type SweepAttempt } from "@bondfire/core/entry";

import type { CampChain } from "./chain/camp.ts";
import { FUNDING_MIN, KEEPER_PERIOD, type CampView } from "./chain/constants.ts";
import { DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "./env.ts";
import { Scene } from "./scene/scene.ts";
import { loadCamp, saveCamp, unlock, isPin } from "./store/secure.ts";
import { usd } from "./ui/common.tsx";
import { strings, type Lang } from "./ui/strings.ts";
import { KeyWorker } from "./worker/client.ts";
import type { OwnerPublicInfo } from "./worker/protocol.ts";

type Phase = "loading" | "welcome" | "risk" | "save" | "open" | "pin" | "locked" | "home";
type SheetName = "wood" | "pass" | "takeout" | "menu" | null;

export interface Toast {
  text: string;
  link?: string;
}

/** The recovery file (SPEC 3.8): the words, the network and the factory. */
interface RecoveryFile {
  app: "bondfire";
  v: 1;
  network: string;
  factory: string;
  words: string[];
}

// The sheets and the Stellar SDK load after the first paint (SPEC 5.3 budget).
const AddWoodSheet = lazy(() =>
  import("./ui/sheets.tsx").then((m) => ({ default: m.AddWoodSheet })),
);
const PassSheet = lazy(() => import("./ui/sheets.tsx").then((m) => ({ default: m.PassSheet })));
const TakeOutSheet = lazy(() =>
  import("./ui/sheets.tsx").then((m) => ({ default: m.TakeOutSheet })),
);
const MenuSheet = lazy(() => import("./ui/sheets.tsx").then((m) => ({ default: m.MenuSheet })));

const IN_APP = /FBAN|FBAV|Instagram|Line\/|Twitter|TelegramBot|; wv\)/i;

export function App() {
  const [lang, setLang] = useState<Lang>(() => (navigator.language.startsWith("tr") ? "tr" : "en"));
  const t = useMemo(() => strings(lang), [lang]);
  const [phase, setPhase] = useState<Phase>("loading");
  const [owner, setOwner] = useState<OwnerPublicInfo | null>(null);
  const [view, setView] = useState<CampView | null>(null);
  const [stale, setStale] = useState<number | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A sheet action (take-out, sale, send, move) is running; the automatic sweep waits.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const worker = useMemo(() => new KeyWorker(), []);
  const [chain, setChain] = useState<CampChain | null>(null);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    void import("./chain/camp.ts").then((m) => {
      if (live) setChain(new m.CampChain(worker, owner));
    });
    return () => {
      live = false;
    };
  }, [worker, owner]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const [camp, setCamp] = useState<string | null>(null);
  const prevBonds = useRef<bigint | null>(null);
  /** The key came from a recovery file on this device: the first leaf uses the restore gap. */
  const restored = useRef(false);

  useEffect(() => {
    void loadCamp(NETWORK).then((stored) => {
      setPhase(stored ? "locked" : "welcome");
    });
  }, []);

  useEffect(() => {
    if (phase !== "home" || !canvas.current || scene.current) return;
    scene.current = new Scene(canvas.current);
    return () => {
      scene.current?.destroy();
      scene.current = null;
    };
  }, [phase]);

  const say = useCallback((next: Toast) => {
    setToast(next);
  }, []);

  // One poll every 10 s while visible (SPEC 5.3 budget).
  const refresh = useCallback(async () => {
    if (!chain) return;
    try {
      const address = camp ?? (await chain.campAddress());
      if (!camp) setCamp(address);
      const v = await chain.read(address);
      setView(v);
      setStale(null);
      if (prevBonds.current !== null && v.bonds > prevBonds.current && v.keeper) {
        scene.current?.play("buy");
      }
      prevBonds.current = v.bonds;
    } catch {
      setStale((s) => s ?? Date.now());
    }
  }, [chain, camp]);

  useEffect(() => {
    if (phase !== "home") return;
    void refresh();
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10_000);
    return () => {
      clearInterval(id);
    };
  }, [phase, refresh]);

  // The scene follows the chain.
  useEffect(() => {
    if (!view || !scene.current) return;
    const value = campValue(view);
    const tier = !view.campExists
      ? 0
      : value === null || value < 10n * 10_000_000n
        ? 1
        : value < 1000n * 10_000_000n
          ? 2
          : 3;
    scene.current.set({
      tier: tier,
      logs: Number(view.bonds / 10_000_000n),
      wood: Math.min(6, Math.ceil(Number(view.fuel) / 5e7)),
      sack: view.entry.xlm > 0n || (view.entry.usdc ?? 0n) > 0n,
      keeper: view.keeper !== null,
      cracked: view.nextLeaf >= 900,
    });
  }, [view]);

  // Automatic steps (SPEC 5.2, first run 6-7): deploy at N XLM, then convert and
  // sweep top-ups under the camp cap, never while money is held for a take-out.
  const auto = useRef(false);
  const lastNoop = useRef<SweepAttempt | null>(null);
  // An interrupted take-out sale runs once per unlock, before any sweep (decision 27).
  const resumed = useRef(false);
  useEffect(() => {
    if (!view || !chain || !camp || auto.current || busy || sheetBusy) return;
    const run = async (label: string, task: () => Promise<void>) => {
      auto.current = true;
      setBusy(label);
      try {
        await task();
        await refresh();
        // The RPC can lag a ledger behind the transaction; read again shortly.
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
        auto.current = false;
      }
    };
    const entryUsdc = view.entry.usdc ?? 0n;
    if (view.held && !resumed.current) {
      resumed.current = true;
      void run(t.sending, async () => {
        const r = await chain.resumePendingSale(camp);
        if (r?.sold) say({ text: t.soldAtLeast(usd(r.minimum)), link: `${EXPLORER}/tx/${r.hash}` });
        else if (r) say({ text: t.belowMinimum });
      });
    } else if (!view.campExists && fundingProgress(view.entry.xlm, FUNDING_MIN).state === "ready") {
      void run(t.deploying, async () => {
        scene.current?.play("light");
        await chain.addTrustlines();
        const r = await chain.deploy(camp);
        say({ text: t.deploying, link: `${EXPLORER}/tx/${r.hash}` });
        setSheet("pass");
      });
    } else if (
      sweepWorthTrying(
        {
          campExists: view.campExists,
          nextLeaf: view.nextLeaf,
          held: view.held,
          entryXlm: view.entry.xlm,
          entryUsdc,
          fundingMinimum: FUNDING_MIN,
        },
        lastNoop.current,
      )
    ) {
      // Sweeps start once the first pass, signed with the re-opened file's keys, has landed.
      const attempt = { xlm: view.entry.xlm, usdc: entryUsdc };
      void run(t.swept, async () => {
        const r = await chain.convertAndSweep(camp);
        lastNoop.current = r.sweep === null && r.convert === null ? attempt : null;
        if (r.sweep) say({ text: t.swept, link: `${EXPLORER}/tx/${r.sweep}` });
        else if (r.skipped === "overCap") say({ text: t.overCap });
        else if (r.skipped === "feeFloat") say({ text: t.addXlm });
      });
    }
  }, [view, chain, camp, busy, sheetBusy, refresh, say, t]);

  async function create() {
    setBusy("…");
    try {
      setOwner(await worker.open({ op: "create" }));
      setPhase("save");
    } finally {
      setBusy(null);
    }
  }

  async function saveFile() {
    const words = await worker.words();
    const file: RecoveryFile = {
      app: "bondfire",
      v: 1,
      network: NETWORK,
      factory: DEPLOYMENT.contracts.factory,
      words,
    };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `bondfire-camp-${NETWORK}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setPhase("open");
  }

  /** Re-derives both addresses from the file and compares (SPEC 5.2, step 4). */
  async function openFile(file: File, restore: boolean) {
    setError(null);
    let parsed: RecoveryFile;
    try {
      const raw = JSON.parse(await file.text()) as Partial<Record<keyof RecoveryFile, unknown>>;
      if (raw.app !== "bondfire" || !Array.isArray(raw.words) || raw.network !== NETWORK)
        throw new Error();
      parsed = raw as RecoveryFile;
    } catch {
      setError(t.notAKey);
      return;
    }
    const before = owner;
    const reopened = await worker.open({ op: "fromWords", words: parsed.words });
    if (
      !restore &&
      before &&
      (reopened.entry !== before.entry ||
        toHexStr(reopened.lmsPublicKey) !== toHexStr(before.lmsPublicKey))
    ) {
      setError(t.otherCamp);
      return;
    }
    restored.current = restore;
    setOwner(reopened);
    setPhase("pin");
    if (restore) say({ text: t.keyRestored });
  }

  async function setPin(pin: string) {
    await saveCamp(NETWORK, await worker.seed(), pin, restored.current);
    setPhase("home");
    setSheet("wood");
  }

  async function tryUnlock(pin: string) {
    setError(null);
    try {
      const seed = await unlock(NETWORK, pin);
      setOwner(await worker.open({ op: "load", seed }));
      setPhase("home");
    } catch {
      setError(t.wrongPin);
    }
  }

  if (IN_APP.test(navigator.userAgent)) {
    const url = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
    return (
      <main className="screen center">
        <a className="primary" href={url}>
          Open in Chrome
        </a>
        <p>Open in your browser to keep your keys safe.</p>
      </main>
    );
  }

  return (
    <div className="app">
      <header className="badge">{IS_TESTNET ? "TEST · play money" : "MAIN"}</header>
      {phase === "loading" && <main className="screen center" aria-busy="true" />}
      {phase === "welcome" && (
        <main className="screen center">
          <h1>Bondfire</h1>
          <p className="lead">{t.tagline}</p>
          <button
            type="button"
            className="primary"
            disabled={busy !== null}
            onClick={() => {
              if (IS_TESTNET) void create();
              else setPhase("risk");
            }}
          >
            {IS_TESTNET ? t.practice : t.light}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setLang(lang === "en" ? "tr" : "en");
            }}
          >
            {t.language}
          </button>
          <label className="link file">
            {t.openWithKey}
            <input
              type="file"
              accept="application/json"
              onChange={(e) => e.target.files?.[0] && void openFile(e.target.files[0], true)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </main>
      )}
      {phase === "risk" && (
        <main className="screen">
          <h1>{t.realMoney}</h1>
          <ul className="risk">
            <li>{t.risk1}</li>
            <li>{t.risk2}</li>
            <li>{t.risk3}</li>
            <li>{t.risk4}</li>
          </ul>
          <button type="button" className="primary" onClick={() => void create()}>
            {t.understand}
          </button>
        </main>
      )}
      {phase === "save" && (
        <main className="screen center">
          <h1>{t.saveKey}</h1>
          <p>{t.saveKey1}</p>
          <p>{t.saveKey2}</p>
          <button type="button" className="primary" onClick={() => void saveFile()}>
            {t.saveFile}
          </button>
        </main>
      )}
      {phase === "open" && (
        <main className="screen center">
          <h1>{t.openKey}</h1>
          <p>{t.openKeyHint}</p>
          <label className="primary file">
            {t.openKey}
            <input
              type="file"
              accept="application/json"
              onChange={(e) => e.target.files?.[0] && void openFile(e.target.files[0], false)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </main>
      )}
      {(phase === "pin" || phase === "locked") && (
        <PinScreen
          title={phase === "pin" ? t.setPin : t.enterPin}
          hint={t.pinHint}
          error={error}
          onPin={(pin) => void (phase === "pin" ? setPin(pin) : tryUnlock(pin))}
        />
      )}
      {phase === "home" && (
        <main className="home">
          <h1 className="sr-only">Bondfire</h1>
          <canvas ref={canvas} className="scene" aria-hidden="true" />
          <Numbers view={view} t={t} stale={stale} onRetry={() => void refresh()} />
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setSheet("wood");
              }}
            >
              {t.addWood}
            </button>
            <button
              type="button"
              onClick={() => {
                setSheet("pass");
              }}
              disabled={!view?.campExists}
            >
              {t.pass}
            </button>
            <button
              type="button"
              onClick={() => {
                setSheet("takeout");
              }}
              disabled={!view}
            >
              {t.takeOut}
            </button>
          </div>
          <button
            type="button"
            className="menu-button"
            aria-label={t.menu}
            onClick={() => {
              setSheet("menu");
            }}
          >
            ≡
          </button>
          <div className="live" role="status" aria-live="polite">
            {busy ??
              (toast &&
                (toast.link ? (
                  <a href={toast.link} target="_blank" rel="noreferrer">
                    {toast.text}
                  </a>
                ) : (
                  toast.text
                )))}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}{" "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setError(null);
                }}
              >
                {t.close}
              </button>
            </p>
          )}
          <Suspense fallback={null}>
            {sheet === "wood" && chain && camp && view && (
              <AddWoodSheet
                t={t}
                chain={chain}
                camp={camp}
                view={view}
                onClose={() => {
                  setSheet(null);
                }}
                onToast={say}
                onRefresh={refresh}
                onBusy={setSheetBusy}
              />
            )}
            {sheet === "pass" && chain && camp && view && (
              <PassSheet
                t={t}
                chain={chain}
                camp={camp}
                view={view}
                scene={scene.current}
                onClose={() => {
                  setSheet(null);
                }}
                onToast={say}
                onRefresh={refresh}
                onBusy={setSheetBusy}
              />
            )}
            {sheet === "takeout" && chain && camp && view && (
              <TakeOutSheet
                t={t}
                chain={chain}
                camp={camp}
                view={view}
                scene={scene.current}
                onClose={() => {
                  setSheet(null);
                }}
                onToast={say}
                onRefresh={refresh}
                onBusy={setSheetBusy}
              />
            )}
            {sheet === "menu" && (
              <MenuSheet
                t={t}
                view={view}
                onClose={() => {
                  setSheet(null);
                }}
                onLang={() => {
                  setLang(lang === "en" ? "tr" : "en");
                }}
              />
            )}
          </Suspense>
        </main>
      )}
    </div>
  );
}

const toHexStr = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Camp value: USTRY at the RedStone NAV plus USDC fuel; null when NAV is unavailable. */
export function campValue(v: CampView): bigint | null {
  if (!v.nav) return null;
  return (v.bonds * v.nav.nav7) / 10_000_000n + v.fuel;
}

function nextBuy(v: CampView, t: ReturnType<typeof strings>): string {
  if (!v.keeper) return t.noPass;
  if (v.fuel < 10_000_000n) return t.needWood;
  if (v.remaining !== null && v.remaining < 10_000_000n) {
    return new Date(Date.now() + 7 * 864e5).toLocaleDateString(undefined, { weekday: "short" });
  }
  const now = Math.floor(Date.now() / 1000);
  const mins = Math.ceil((KEEPER_PERIOD - (now % KEEPER_PERIOD)) / 60);
  return `${String(mins)} min`;
}

function Numbers(props: {
  view: CampView | null;
  t: ReturnType<typeof strings>;
  stale: number | null;
  onRetry: () => void;
}) {
  const { view, t } = props;
  if (!view) {
    // Loading shows grey bars, never 0.
    return (
      <div className="numbers" aria-busy="true">
        <span className="bar wide" />
        <span className="bar" />
        <span className="bar" />
      </div>
    );
  }
  const value = campValue(view);
  return (
    <div className="numbers">
      <a
        className="big"
        href={`${EXPLORER}/contract/${view.camp}`}
        target="_blank"
        rel="noreferrer"
      >
        {value === null ? t.navUnavailable : `$${usd(value)}`}
      </a>
      <span>
        {usd(view.bonds)} {t.bonds}
      </span>
      <span>
        {t.nextBuy} · {nextBuy(view, t)}
      </span>
      {props.stale !== null && (
        <button type="button" className="link" onClick={props.onRetry}>
          {t.updated(Math.max(1, Math.round((Date.now() - props.stale) / 60_000)))}
        </button>
      )}
    </div>
  );
}

function PinScreen(props: {
  title: string;
  hint: string;
  error: string | null;
  onPin: (pin: string) => void;
}) {
  const [pin, setPin] = useState("");
  return (
    <main className="screen center">
      <h1>{props.title}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (isPin(pin)) props.onPin(pin);
        }}
      >
        <input
          className="pin"
          inputMode="numeric"
          autoComplete="off"
          pattern="\d{6}"
          maxLength={6}
          aria-label={props.title}
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, "").slice(0, 6));
          }}
        />
        <button type="submit" className="primary" disabled={!isPin(pin)}>
          OK
        </button>
      </form>
      <p className="hint">{props.hint}</p>
      {props.error && <p role="alert">{props.error}</p>}
    </main>
  );
}
