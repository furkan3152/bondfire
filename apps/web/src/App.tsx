/**
 * The owner app (SPEC 5): one scene, three numbers, three actions. First
 * run is the only sequence of screens; everything else is a sheet.
 */
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { fundingProgress, sweepWorthTrying, type SweepAttempt } from "@bondfire/core/entry";

import type { CampChain } from "./chain/camp.ts";
import type { SignRequest } from "./chain/decode.ts";
import { FUNDING_MIN, KEEPER_PERIOD, campValue, type CampView } from "./chain/constants.ts";
import { DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "./env.ts";
import { DESKTOP, Scene, type Moment, type SceneLayout, type SceneState } from "./scene/scene.ts";
import { loadCamp, saveCamp, unlock, isPin } from "./store/secure.ts";
import {
  HoldGlow,
  NoticeLine,
  SheetTop,
  friendlyError,
  untilDate,
  usd,
  utcStamp,
  weekdayIn7,
  type Notice,
  type Signer,
} from "./ui/common.tsx";
import { Icon } from "./ui/icons.tsx";
import type { Decision } from "./ui/sheets.tsx";
import { strings, type Lang, type Strings } from "./ui/strings.ts";
import { KeyWorker } from "./worker/client.ts";
import type { OwnerPublicInfo } from "./worker/protocol.ts";

type Phase = "loading" | "welcome" | "risk" | "save" | "open" | "pin" | "locked" | "home";
type SheetName = "wood" | "pass" | "takeout" | "menu" | null;

/** The recovery file (SPEC 3.8): the words, the network and the factory. */
interface RecoveryFile {
  app: "bondfire";
  v: 1;
  network: string;
  factory: string;
  words: string[];
}

interface Signing {
  request: SignRequest;
  signatures: number;
  task: () => Promise<void>;
  at: { left: number; top: number; width: number; height: number } | null;
  resolve: (signed: boolean) => void;
  reject: (error: unknown) => void;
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
const SignSheet = lazy(() => import("./ui/sign.tsx").then((m) => ({ default: m.SignSheet })));

const IN_APP = /FBAN|FBAV|Instagram|Line\/|Twitter|TelegramBot|; wv\)/i;
/** Info notices fade after this long; errors stay until closed. */
const NOTICE_MS = 5000;
/** Below one cent of USDC the sack does not show it. */
const CENT = 100_000n;
const UNIT = 10_000_000n;

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", on);
      return () => {
        m.removeEventListener("change", on);
      };
    },
    () => window.matchMedia(query).matches,
  );
}

export function App() {
  const [lang, setLang] = useState<Lang>(() => (navigator.language.startsWith("tr") ? "tr" : "en"));
  const t = useMemo(() => strings(lang), [lang]);
  const desk = useMedia(DESKTOP);
  const [phase, setPhase] = useState<Phase>("loading");
  const [owner, setOwner] = useState<OwnerPublicInfo | null>(null);
  const [view, setView] = useState<CampView | null>(null);
  const [stale, setStale] = useState<number | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [toast, setToast] = useState<(Notice & { at: number }) | null>(null);
  const [busy, setBusy] = useState<((t: Strings) => string) | null>(null);
  // A sheet action (take-out, sale, send, move) is running; the automatic sweep waits.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  const [firstRunError, setFirstRunError] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Notice[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [signing, setSigning] = useState<Signing | null>(null);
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
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frameCanvas = useRef<HTMLCanvasElement>(null);
  const signCanvas = useRef<HTMLCanvasElement>(null);
  const bgCanvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLElement>(null);
  const side = useRef<HTMLElement>(null);
  const hudTop = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const [layout, setLayout] = useState<SceneLayout | null>(null);
  const [sheetTop, setSheetTop] = useState<number | null>(null);
  const [moment, setMoment] = useState<Moment | null>(null);
  const [camp, setCamp] = useState<string | null>(null);
  const prevBonds = useRef<bigint | null>(null);
  const prevFuel = useRef<bigint | null>(null);
  /** When the owner last moved money in or out (a gift is any other rise in fuel). */
  const ownMove = useRef(0);
  /** The key came from a recovery file on this device: the first leaf uses the restore gap. */
  const restored = useRef(false);

  useEffect(() => {
    void loadCamp(NETWORK).then((stored) => {
      setPhase(stored ? "locked" : "welcome");
    });
  }, []);

  // One scene for the whole app: the first-run screens and the camp.
  useEffect(() => {
    const els = {
      box: box.current,
      scene: canvas.current,
      frame: frameCanvas.current,
      sign: signCanvas.current,
      bg: bgCanvas.current,
    };
    if (!els.box || !els.scene || !els.frame || !els.sign || !els.bg) return;
    const made = new Scene(
      { box: els.box, scene: els.scene, frame: els.frame, sign: els.sign, bg: els.bg },
      "landing",
      setLayout,
    );
    made.onMoment = setMoment;
    scene.current = made;
    return () => {
      made.destroy();
      scene.current = null;
    };
  }, []);

  const home = phase === "home";
  useEffect(() => {
    scene.current?.setMode(home ? "camp" : "landing");
    // The compact (short or zoomed) layout starts at the top, with the numbers in view.
    if (home) window.scrollTo(0, 0);
  }, [home]);

  // The phone's action bar: the camp stands just above it.
  useEffect(() => {
    const el = bar.current;
    if (!home || !el) return;
    const watch = new ResizeObserver(() => {
      // A fixed full-screen scene sits behind the bar; a scene in the flow (tiny or zoomed screens) does not.
      const fixed = box.current !== null && getComputedStyle(box.current).position === "fixed";
      // Room under the fire for the sack and its tag (48 px), above the bar.
      scene.current?.setBottom(fixed ? el.getBoundingClientRect().height + 64 : 56);
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [home]);

  // The numbers (and the phone's notice slot) stay above the ridge; no stars behind them.
  useEffect(() => {
    const el = hudTop.current;
    const b = box.current;
    if (!home || !el || !b) return;
    const measure = () => {
      if (sheet !== null && !desk) return;
      // The box may still be lifted by a closing sheet: measure from where it rests.
      const br = b.getBoundingClientRect();
      const shift = getComputedStyle(b).transform;
      const boxTop = br.top - (shift === "none" ? 0 : new DOMMatrixReadOnly(shift).m42);
      const r = el.getBoundingClientRect();
      const nums = el.querySelector(".numbers")?.getBoundingClientRect() ?? null;
      const top = r.bottom - boxTop;
      scene.current?.setTop(
        top > 0 && r.top < br.bottom ? top : 0,
        nums && nums.height > 0
          ? { x: nums.left - br.left, y: nums.top - boxTop, w: nums.width, h: nums.height }
          : null,
      );
    };
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(b);
    measure();
    return () => {
      watch.disconnect();
    };
  }, [home, sheet, desk]);

  // First-run screens show the unlit camp, with kindling sparks while the key is made.
  useEffect(() => {
    if (home) return;
    scene.current?.set({
      tier: 0,
      logs: 0,
      wood: 0,
      sack: false,
      keeper: false,
      cracked: false,
      lighting: true,
    });
  }, [home, phase]);

  const say = useCallback((next: Notice) => {
    if (next.kind === "error") {
      setError(next);
      return;
    }
    setToast({ ...next, at: Date.now() });
    if (next.link) setReceipts((r) => [next, ...r].slice(0, 12));
  }, []);

  // Info notices fade; a receipt stays on the Proof board.
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => {
      setToast(null);
    }, NOTICE_MS);
    return () => {
      clearTimeout(id);
    };
  }, [toast]);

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
      } else if (
        prevFuel.current !== null &&
        v.fuel > prevFuel.current &&
        Date.now() - ownMove.current > 60_000
      ) {
        // Fuel rose without a sweep or a sheet action of the owner: a gift.
        scene.current?.play("gift");
        const added = usd(v.fuel - prevFuel.current);
        say({ say: (x) => x.giftArrived(added) });
      }
      prevBonds.current = v.bonds;
      prevFuel.current = v.fuel;
    } catch {
      setStale((s) => s ?? Date.now());
    }
  }, [chain, camp, say]);

  useEffect(() => {
    // Starts and ends of the owner's own moves (sweeps, take-outs, sheet actions).
    ownMove.current = Date.now();
  }, [sheetBusy, busy]);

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
    if (!home || !scene.current) return;
    scene.current.set(view ? sceneState(view) : EMPTY_CAMP);
  }, [view, home]);

  // Automatic steps (SPEC 5.2, first run 6-7): deploy at N XLM, then convert and
  // sweep top-ups under the camp cap, never while money is held for a take-out.
  const auto = useRef(false);
  const lastNoop = useRef<SweepAttempt | null>(null);
  // An interrupted take-out sale runs once per unlock, before any sweep (decision 27).
  const resumed = useRef(false);
  useEffect(() => {
    if (!view || !chain || !camp || auto.current || busy || sheetBusy || signing) return;
    const run = async (label: (x: Strings) => string, task: () => Promise<void>) => {
      auto.current = true;
      setBusy(() => label);
      try {
        await task();
        await refresh();
        // The RPC can lag a ledger behind the transaction; read again shortly.
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        setError(friendlyError(e));
      } finally {
        setBusy(null);
        auto.current = false;
      }
    };
    const entryUsdc = view.entry.usdc ?? 0n;
    if (view.held && !resumed.current) {
      resumed.current = true;
      void run(
        (x) => x.resuming,
        async () => {
          const r = await chain.resumePendingSale(camp);
          if (r?.sold) {
            const min = usd(r.minimum);
            say({ say: (x) => x.soldAtLeast(min), link: `${EXPLORER}/tx/${r.hash}` });
          } else if (r) say({ say: (x) => x.belowMinimum });
        },
      );
    } else if (!view.campExists && fundingProgress(view.entry.xlm, FUNDING_MIN).state === "ready") {
      void run(
        (x) => x.deploying,
        async () => {
          scene.current?.play("light");
          await chain.addTrustlines();
          const r = await chain.deploy(camp);
          say({ say: (x) => x.fireLit, link: `${EXPLORER}/tx/${r.hash}` });
          setSheet("pass");
        },
      );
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
      void run(
        (x) => x.carrying,
        async () => {
          const r = await chain.convertAndSweep(camp);
          lastNoop.current = r.sweep === null && r.convert === null ? attempt : null;
          if (r.sweep) say({ say: (x) => x.swept, link: `${EXPLORER}/tx/${r.sweep}` });
          else if (r.skipped === "overCap") say({ say: (x) => x.overCap });
          else if (r.skipped === "feeFloat") say({ say: (x) => x.addXlm });
        },
      );
    }
  }, [view, chain, camp, busy, sheetBusy, signing, refresh, say]);

  // The sign sheet: every owner signature runs under it.
  const sign: Signer = useCallback(
    (request, signatures, task) =>
      new Promise<boolean>((resolve, reject) => {
        const r = desk ? side.current?.getBoundingClientRect() : undefined;
        setSigning({
          request,
          signatures,
          task,
          at: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
          resolve,
          reject,
        });
      }),
    [desk],
  );
  // The shields glow with the hold and while the sign sheet is open.
  const glow = useCallback(
    (level: number) => {
      scene.current?.hold(signing ? 1 : level);
    },
    [signing],
  );
  useEffect(() => {
    scene.current?.hold(signing ? 1 : 0);
  }, [signing]);

  async function create() {
    setBusy(() => () => "…");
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
    setFirstRunError(null);
    let parsed: RecoveryFile;
    try {
      const raw = JSON.parse(await file.text()) as Partial<Record<keyof RecoveryFile, unknown>>;
      if (raw.app !== "bondfire" || !Array.isArray(raw.words) || raw.network !== NETWORK)
        throw new Error();
      parsed = raw as RecoveryFile;
    } catch {
      setFirstRunError(t.notAKey);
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
      setFirstRunError(t.otherCamp);
      return;
    }
    restored.current = restore;
    setOwner(reopened);
    setPhase("pin");
    if (restore) say({ say: (x) => x.keyRestored });
  }

  async function setPin(pin: string) {
    await saveCamp(NETWORK, await worker.seed(), pin, restored.current);
    setPhase("home");
    setSheet("wood");
  }

  async function tryUnlock(pin: string) {
    setFirstRunError(null);
    try {
      const seed = await unlock(NETWORK, pin);
      setOwner(await worker.open({ op: "load", seed }));
      setPhase("home");
    } catch {
      setFirstRunError(t.wrongPin);
    }
  }

  if (IN_APP.test(navigator.userAgent)) {
    const url = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
    return (
      <div className="app" data-phase="inapp">
        <main className="stage">
          <section className="panel card parch">
            <h1 className="headline">Bondfire</h1>
            <div className="cta">
              <a className="wb ember big" href={url}>
                Open in Chrome
              </a>
            </div>
            <p className="note">Open in your browser to keep your keys safe.</p>
          </section>
        </main>
      </div>
    );
  }

  const badge = (
    <p className="badge">
      <span className="dot" aria-hidden="true" />
      {IS_TESTNET ? "TEST · play money" : "MAIN"}
    </p>
  );
  // On the phone a sheet sits over the scene; the camp rises so the fire and
  // both shields stay in view above it.
  const lift = sheetTop !== null && layout ? Math.max(0, layout.campBottom - sheetTop + 16) : 0;

  const notices = (
    <div className="notices" role="status" aria-live="polite">
      {error && (
        <NoticeLine
          notice={error}
          t={t}
          onClose={() => {
            setError(null);
          }}
        />
      )}
      {busy && <p className="notice busy">{busy(t)}</p>}
      {toast && <NoticeLine notice={toast} t={t} />}
    </div>
  );

  const openPass = () => {
    setSheet("pass");
  };

  return (
    <SheetTop.Provider value={setSheetTop}>
      <HoldGlow.Provider value={glow}>
        <div
          className="app"
          data-phase={phase}
          data-sheet={sheet !== null ? "open" : undefined}
          style={{ "--lift": `${String(lift)}px` } as CSSProperties}
        >
          <canvas ref={bgCanvas} className="bg" aria-hidden="true" />
          <main className="stage">
            <div className="scene-box" ref={box}>
              <canvas ref={canvas} className="scene" aria-hidden="true" />
              <canvas ref={frameCanvas} className="frame" aria-hidden="true" />
              {home && view && layout?.sack && sackShown(view) && (
                <Sack
                  view={view}
                  t={t}
                  at={layout.sack}
                  onSend={() => {
                    setSheet("takeout");
                  }}
                />
              )}
            </div>
            <canvas ref={signCanvas} className="sign" aria-hidden="true" />
            <p className="sr-only">{t.sceneAlt}</p>
            {home ? (
              <>
                <div className="hud">
                  <h1 className="sr-only">Bondfire</h1>
                  <div className="hud-top">
                    {badge}
                    <button
                      type="button"
                      className="wb sq menu-button"
                      aria-label={t.menu}
                      onClick={() => {
                        setSheet("menu");
                      }}
                    >
                      <Icon name="menu" px={3} />
                    </button>
                  </div>
                  <div className="hud-measure" ref={hudTop}>
                    <Numbers
                      view={view}
                      t={t}
                      lang={lang}
                      stale={stale}
                      onRetry={() => void refresh()}
                    />
                    {!desk && <div className="notice-slot">{notices}</div>}
                  </div>
                </div>
                <aside className="panel side" ref={side} aria-label={t.campActions}>
                  {desk && notices}
                  <section className="campside parch" ref={bar}>
                    <PassSummary view={view} t={t} lang={lang} onOpen={openPass} />
                    <div className="actions">
                      <button
                        type="button"
                        className="wb act"
                        onClick={() => {
                          setSheet("wood");
                        }}
                      >
                        <Icon name="wood" px={2} />
                        <span>{t.addWood}</span>
                      </button>
                      <button
                        type="button"
                        className="wb act act-pass"
                        onClick={openPass}
                        disabled={!view?.campExists}
                      >
                        <Icon name="pass" px={2} />
                        <span>{t.pass}</span>
                      </button>
                      <button
                        type="button"
                        className="wb act"
                        onClick={() => {
                          setSheet("takeout");
                        }}
                        disabled={!view}
                      >
                        <Icon name="out" px={2} />
                        <span>{t.takeOut}</span>
                      </button>
                    </div>
                  </section>
                  <div className="sheet-col">
                    <Suspense fallback={null}>
                      {sheet === "wood" && chain && camp && view && (
                        <AddWoodSheet
                          t={t}
                          lang={lang}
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
                          lang={lang}
                          chain={chain}
                          camp={camp}
                          view={view}
                          scene={scene.current}
                          sign={sign}
                          onDecisions={(lines) => {
                            setDecisions((d) => [...lines, ...d].slice(0, 20));
                          }}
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
                          lang={lang}
                          chain={chain}
                          camp={camp}
                          view={view}
                          scene={scene.current}
                          sign={sign}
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
                          receipts={receipts}
                          decisions={decisions}
                          onClose={() => {
                            setSheet(null);
                          }}
                          onLang={() => {
                            setLang(lang === "en" ? "tr" : "en");
                          }}
                          onRestore={(file) => {
                            setSheet(null);
                            void openFile(file, true);
                          }}
                        />
                      )}
                    </Suspense>
                  </div>
                </aside>
                <Suspense fallback={null}>
                  {signing && view && (
                    <SignSheet
                      t={t}
                      lang={lang}
                      request={signing.request}
                      signatures={signing.signatures}
                      ledger={view.ledger}
                      worker={worker}
                      at={signing.at}
                      task={signing.task}
                      onDone={(result) => {
                        setSigning(null);
                        if (result.ok) {
                          scene.current?.play("sign");
                          signing.resolve(true);
                        } else if (result.error === null) signing.resolve(false);
                        else signing.reject(result.error);
                      }}
                    />
                  )}
                </Suspense>
              </>
            ) : (
              <section className="panel card parch">
                {badge}
                {phase === "loading" && (
                  <div className="loading" aria-busy="true">
                    <span className="bar wide" />
                    <span className="bar" />
                  </div>
                )}
                {phase === "welcome" && (
                  <>
                    <h1 className="sr-only">Bondfire</h1>
                    <p className="headline">{t.tagline}</p>
                    <div className="cta">
                      <button
                        type="button"
                        className="wb ember big"
                        disabled={busy !== null}
                        onClick={() => {
                          if (IS_TESTNET) void create();
                          else setPhase("risk");
                        }}
                      >
                        <Icon name="flame" px={3} />
                        <span>{IS_TESTNET ? t.practice : t.light}</span>
                      </button>
                    </div>
                    <div className="links">
                      <label className="link file">
                        {t.openWithKey}
                        <input
                          type="file"
                          accept="application/json"
                          onChange={(e) =>
                            e.target.files?.[0] && void openFile(e.target.files[0], true)
                          }
                        />
                      </label>
                      <button
                        type="button"
                        className="link"
                        lang={lang === "en" ? "tr" : "en"}
                        onClick={() => {
                          setLang(lang === "en" ? "tr" : "en");
                        }}
                      >
                        {t.language}
                      </button>
                    </div>
                    {firstRunError && (
                      <p className="note alert" role="alert">
                        {firstRunError}
                      </p>
                    )}
                  </>
                )}
                {phase === "risk" && (
                  <>
                    <h1 className="headline">{t.realMoney}</h1>
                    <ul className="risk">
                      <li>{t.risk1}</li>
                      <li>{t.risk2}</li>
                      <li>{t.risk3}</li>
                      <li>{t.risk4}</li>
                    </ul>
                    <div className="cta">
                      <button type="button" className="wb ember big" onClick={() => void create()}>
                        {t.understand}
                      </button>
                    </div>
                  </>
                )}
                {phase === "save" && (
                  <>
                    <h1 className="headline">{t.saveKey}</h1>
                    <p className="lede">{t.saveKey1}</p>
                    <p className="lede">{t.saveKey2}</p>
                    <div className="cta">
                      <button
                        type="button"
                        className="wb ember big"
                        onClick={() => void saveFile()}
                      >
                        <Icon name="key" px={3} />
                        <span>{t.saveFile}</span>
                      </button>
                    </div>
                  </>
                )}
                {phase === "open" && (
                  <>
                    <h1 className="headline">{t.openKey}</h1>
                    <p className="lede">{t.openKeyHint}</p>
                    <div className="cta">
                      <label className="wb ember big file">
                        <Icon name="key" px={3} />
                        <span>{t.openKey}</span>
                        <input
                          type="file"
                          accept="application/json"
                          onChange={(e) =>
                            e.target.files?.[0] && void openFile(e.target.files[0], false)
                          }
                        />
                      </label>
                    </div>
                    {firstRunError && (
                      <p className="note alert" role="alert">
                        {firstRunError}
                      </p>
                    )}
                  </>
                )}
                {(phase === "pin" || phase === "locked") && (
                  <PinScreen
                    title={phase === "pin" ? t.setPin : t.enterPin}
                    hint={t.pinHint}
                    error={firstRunError}
                    onPin={(pin) => void (phase === "pin" ? setPin(pin) : tryUnlock(pin))}
                  >
                    {phase === "locked" && (
                      <div className="links">
                        <label className="link file">
                          {t.openWithKey}
                          <input
                            type="file"
                            accept="application/json"
                            onChange={(e) =>
                              e.target.files?.[0] && void openFile(e.target.files[0], true)
                            }
                          />
                        </label>
                      </div>
                    )}
                  </PinScreen>
                )}
              </section>
            )}
          </main>
          <p className="sr-only" aria-live="polite">
            {moment && momentText(moment, t)}
          </p>
        </div>
      </HoldGlow.Provider>
    </SheetTop.Provider>
  );
}

type T = Strings;

const toHexStr = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

const EMPTY_CAMP: SceneState = {
  tier: 0,
  logs: 0,
  wood: 0,
  sack: false,
  keeper: false,
  cracked: false,
};

/** The entry wallet's amounts worth showing on the sack: USDC from a cent, XLM from one. */
function sackAmounts(view: CampView): { usdc: bigint | null; xlm: bigint | null } {
  const usdc = view.entry.usdc ?? 0n;
  return {
    usdc: usdc >= CENT ? usdc : null,
    xlm: view.entry.xlm >= UNIT ? view.entry.xlm : null,
  };
}
const sackShown = (view: CampView) => {
  const a = sackAmounts(view);
  return a.usdc !== null || a.xlm !== null;
};

/** What the scene draws, from the chain reads (SPEC 5.1). */
function sceneState(view: CampView): SceneState {
  const value = campValue(view);
  // Three tiers on a log scale of the camp's value: under $10, under $1,000, above.
  const tier = !view.campExists
    ? 0
    : value === null || value < 10n * UNIT
      ? 1
      : value < 1000n * UNIT
        ? 2
        : 3;
  return {
    tier: tier,
    // One teepee log per whole bond (the fire holds eight); a part bond shows one log.
    logs: view.bonds > 0n ? Math.max(1, Number(view.bonds / UNIT)) : 0,
    // One stick of the pile per $5 of fuel (the pile holds nine).
    wood: Math.min(9, Math.ceil(Number(view.fuel) / 5e7)),
    sack: sackShown(view),
    keeper: view.keeper !== null,
    cracked: view.nextLeaf >= 900,
  };
}

function momentText(m: Moment, t: T): string {
  if (m === "buy") return t.momentBuy;
  if (m === "light") return t.momentLight;
  if (m === "sign") return t.momentSign;
  if (m === "deflect") return t.momentDeflect;
  return t.momentGift;
}

function nextBuy(v: CampView, t: T, lang: Lang): string {
  if (!v.campExists) return t.needWood;
  if (!v.keeper) return t.noPass;
  if (v.fuel < UNIT) return t.needWood;
  if (v.remaining !== null && v.remaining < UNIT) return weekdayIn7(lang);
  const now = Math.floor(Date.now() / 1000);
  const mins = Math.ceil((KEEPER_PERIOD - (now % KEEPER_PERIOD)) / 60);
  return `${String(mins)} min`;
}

function Numbers(props: {
  view: CampView | null;
  t: T;
  lang: Lang;
  stale: number | null;
  onRetry: () => void;
}) {
  const { view, t } = props;
  const [source, setSource] = useState(false);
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
  const stale =
    props.stale !== null ? (
      <button type="button" className="stale" onClick={props.onRetry}>
        {t.updated(Math.max(1, Math.round((Date.now() - props.stale) / 60_000)))}
      </button>
    ) : null;
  if (!view.campExists) {
    // No camp yet: nothing to value, so no value line (never a 0 without a read).
    return (
      <div className="numbers">
        <span className="bar wide" aria-hidden="true" />
        <span className="n n3">
          {t.nextBuy} · {nextBuy(view, t, props.lang)}
        </span>
        {stale}
      </div>
    );
  }
  const value = campValue(view);
  const explorer = `${EXPLORER}/contract/${view.camp}`;
  return (
    <div className="numbers">
      <a
        className="n n1 big"
        href={explorer}
        aria-expanded={source}
        aria-controls="value-source"
        aria-label={`${t.campValue}: ${value === null ? t.navUnavailable : `$${usd(value)}`}`}
        onClick={(e) => {
          e.preventDefault();
          setSource(!source);
        }}
      >
        {value === null ? <span className="nav-off">{t.navUnavailable}</span> : `$${usd(value)}`}
      </a>
      <a className="n n2" href={explorer} target="_blank" rel="noreferrer">
        {usd(view.bonds)} <span>{t.bonds}</span>
      </a>
      <span className="n n3">
        {t.nextBuy} · {nextBuy(view, t, props.lang)}
      </span>
      {stale}
      {source && (
        <div className="pop parch" id="value-source">
          <p>
            {view.nav
              ? `${IS_TESTNET ? t.navOnMainnet : t.navRedstone}: ${(Number(view.nav.nav7) / 1e7).toFixed(4)}`
              : t.navUnavailable}
          </p>
          {view.nav && <p className="stamp">{utcStamp(view.nav.timestamp)}</p>}
          <p>
            <a href={explorer} target="_blank" rel="noreferrer">
              {t.seeOnExplorer}
            </a>
          </p>
        </div>
      )}
    </div>
  );
}

/** The live keeper's pass card of the desktop side panel, with its own actions. */
function PassSummary(props: { view: CampView | null; t: T; lang: Lang; onOpen: () => void }) {
  const { view, t } = props;
  const pass = view?.keeper ?? null;
  return (
    <div className="mini ticket">
      <p className="t-title">{t.keeperMayBuy}</p>
      {!view ? (
        <div aria-busy="true">
          <span className="bar wide" />
          <span className="bar" />
        </div>
      ) : !pass ? (
        <>
          <ul className="lines">
            <li>
              <Icon name="keeper" px={3} />
              <span>{t.noPass}</span>
            </li>
          </ul>
          <button
            type="button"
            className="wb wide"
            onClick={props.onOpen}
            disabled={!view.campExists}
          >
            <Icon name="pass" px={2} />
            <span>{t.pass}</span>
          </button>
        </>
      ) : (
        <>
          <p className="t-amt">{t.upTo(String(Number(pass.weeklyLimit / UNIT)))}</p>
          <ul className="lines">
            <li>
              <Icon name="tag" px={3} />
              <span>{t.paysAtMost(usd(pass.maxPrice))}</span>
            </li>
            <li>
              <Icon name="cal" px={3} />
              <span>{t.until(untilDate(pass.validUntil, view.ledger, props.lang))}</span>
            </li>
            <li>
              <Icon name="lock" px={3} />
              <span>{t.cantWithdraw}</span>
            </li>
            <li>
              <Icon name="keeper" px={3} />
              <span>{t.keeperRule}</span>
            </li>
            {view.remaining !== null && view.remaining < UNIT && (
              <li className="state">{t.startsAgain(weekdayIn7(props.lang))}</li>
            )}
            {view.poolPrice !== null && view.poolPrice > pass.maxPrice && (
              <li className="state">{t.priceAboveCap}</li>
            )}
          </ul>
          <div className="pass-actions">
            <button type="button" className="wb small" onClick={props.onOpen}>
              {t.renew}
            </button>
            <button type="button" className="wb small" onClick={props.onOpen}>
              {t.change}
            </button>
            <button type="button" className="wb small" onClick={props.onOpen}>
              {t.sendHome}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The entry wallet's sack: its amount, and a tap for what it is. */
function Sack(props: {
  view: CampView;
  t: T;
  at: { x: number; y: number; w: number; h: number };
  onSend: () => void;
}) {
  const { view, t, at } = props;
  const [open, setOpen] = useState(false);
  const a = sackAmounts(view);
  const parts: string[] = [];
  if (a.usdc !== null) parts.push(`$${usd(a.usdc)}`);
  if (a.xlm !== null) parts.push(`${(a.xlm / UNIT).toString()} XLM`);
  const exact: string[] = [];
  if (a.usdc !== null) exact.push(`$${usd(a.usdc)} USDC`);
  if (a.xlm !== null) exact.push(`${usd(a.xlm)} XLM`);
  const anchor = {
    "--sack-cx": `${String(at.x + at.w / 2)}px`,
    "--sack-bottom": `${String(at.y + at.h)}px`,
    "--sack-right": `${String(at.x + at.w)}px`,
    "--sack-mid": `${String(at.y + at.h / 2)}px`,
  } as CSSProperties;
  return (
    <div className="sack" style={anchor}>
      <button
        type="button"
        className="sack-tag"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="sr-only">{t.entryWallet}: </span>
        {parts.join(" · ")}
      </button>
      {open && (
        <div className="pop parch">
          <p>
            <strong>{t.entryNotPqShort}</strong>
          </p>
          {exact.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {view.held && a.usdc !== null && <p>{t.heldFor(usd(a.usdc))}</p>}
          <button type="button" className="wb small" onClick={props.onSend}>
            {t.sendToExchange}
          </button>
        </div>
      )}
    </div>
  );
}

function PinScreen(props: {
  title: string;
  hint: string;
  error: string | null;
  onPin: (pin: string) => void;
  children?: ReactNode;
}) {
  const [pin, setPin] = useState("");
  return (
    <>
      <h1 className="headline">{props.title}</h1>
      <form
        className="pin-form"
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
        <button type="submit" className="wb ember big" disabled={!isPin(pin)}>
          OK
        </button>
      </form>
      <p className="note">{props.hint}</p>
      {props.error && (
        <p className="note alert" role="alert">
          {props.error}
        </p>
      )}
      {props.children}
    </>
  );
}
