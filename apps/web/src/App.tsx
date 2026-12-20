/**
 * The owner app (SPEC 5): one scene, three numbers, three actions. First
 * run is the only sequence of screens, each a parchment over the fire;
 * everything else is a sheet.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fundingProgress, sweepWorthTrying, type SweepAttempt } from "@bondfire/core/entry";

import type { CampChain } from "./chain/camp.ts";
import { FUNDING_MIN, type CampView } from "./chain/constants.ts";
import { BOND, BOND_NAME, DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "./env.ts";
import { ICONS, P, SACK, SACK_MAP, type IconName } from "./scene/art.ts";
import type { Scene, SceneState } from "./scene/scene.ts";
import { loadCamp, saveCamp, unlock, isPin } from "./store/secure.ts";
import {
  NetworkBadge,
  PixelIcon,
  Sheet,
  ToastContext,
  ToastLine,
  oneLine,
  usd,
  type Toast,
} from "./ui/common.tsx";
import { Stage } from "./ui/Stage.tsx";
import { fetchHealth, readKeeperMode, type KeeperMode } from "./ui/practice.ts";
import { STRINGS, type T } from "./ui/strings.ts";
import { KeyWorker } from "./worker/client.ts";
import type { OwnerPublicInfo } from "./worker/protocol.ts";

type Phase = "loading" | "welcome" | "risk" | "save" | "open" | "pin" | "locked" | "home";
type SheetName = "wood" | "pass" | "takeout" | "send" | "menu" | null;

/** The recovery file (SPEC 3.8): the words, the network and the factory. */
interface RecoveryFile {
  app: "bondfire";
  v: 1;
  network: string;
  factory: string;
  words: string[];
}

// The sheets and the Stellar SDK load after the first paint (SPEC 5.3 budget).
const sheets = () => import("./ui/sheets.tsx");
const AddWoodSheet = lazy(() => sheets().then((m) => ({ default: m.AddWoodSheet })));
const PassSheet = lazy(() => sheets().then((m) => ({ default: m.PassSheet })));
const TakeOutSheet = lazy(() => sheets().then((m) => ({ default: m.TakeOutSheet })));
const MenuSheet = lazy(() => sheets().then((m) => ({ default: m.MenuSheet })));
const RiskList = lazy(() => sheets().then((m) => ({ default: m.RiskList })));

const IN_APP = /FBAN|FBAV|Instagram|Line\/|Twitter|TelegramBot|; wv\)/i;
const CAMP_ICONS: IconName[] = ["wood", "pass", "sled"];
const LANDING_ICONS: IconName[] = ["fire", "key"];
const NO_ICONS: IconName[] = [];
const IDLE: SceneState = {
  tier: 2,
  logs: 3,
  wood: 0,
  sack: false,
  keeper: true,
  presents: 0,
  cracked: false,
};
const UNLIT: SceneState = { ...IDLE, tier: 0, logs: 2, keeper: false };

/** Per-viewer conveniences only; storage may be unavailable. */
function stored(key: string): number {
  try {
    return Number(localStorage.getItem(key) ?? "0") || 0;
  } catch {
    return 0;
  }
}
function store(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Private window or blocked storage: the scene simply forgets.
  }
}

export function App() {
  const t = STRINGS;
  const [phase, setPhase] = useState<Phase>("loading");
  const [owner, setOwner] = useState<OwnerPublicInfo | null>(null);
  const [view, setView] = useState<CampView | null>(null);
  const [stale, setStale] = useState<number | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [receipts, setReceipts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  // A sheet action (take-out, sale, send, move) is running; the automatic sweep waits.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sackOpen, setSackOpen] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [presents, setPresents] = useState(0);
  const worker = useMemo(() => new KeyWorker(), []);
  const [chain, setChain] = useState<CampChain | null>(null);
  const scene = useRef<Scene | null>(null);
  const [camp, setCamp] = useState<string | null>(null);
  const prev = useRef<{ bonds: bigint; fuel: bigint } | null>(null);
  const lastOwnMove = useRef(0);
  /** The key came from a recovery file on this device: the first leaf uses the restore gap. */
  const restored = useRef(false);
  /** Testnet: when the practice service's keeper loop runs next (Unix ms), if it says. */
  const [nextRun, setNextRun] = useState<number | null>(null);
  /** A take-out or exchange send ran in this session: nothing is swept back. */
  const tookOut = useRef(false);
  /** The camp whose sweep attempt has ended in this session, however it ended. */
  const [sweepEnded, setSweepEnded] = useState<string | null>(null);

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

  useEffect(() => {
    void loadCamp(NETWORK).then((s) => {
      setPhase(s ? "locked" : "welcome");
    });
  }, []);

  // A toast stays a few seconds; receipts stay in the menu's proof board.
  const toastTimer = useRef(0);
  const say = useCallback((next: Toast) => {
    setToast(next);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
    }, 9000);
    if (next.link) setReceipts((r) => [next, ...r].slice(0, 12));
  }, []);

  // One poll every 10 s while visible (SPEC 5.3 budget).
  const refresh = useCallback(async () => {
    if (!chain) return;
    try {
      const address = camp ?? (await chain.campAddress());
      if (!camp) {
        setCamp(address);
        setPresents(stored(`bondfire:gifts:${address}`));
      }
      const v = await chain.read(address);
      setView(v);
      setStale(null);
      const before = prev.current;
      if (before !== null) {
        if (v.bonds > before.bonds && v.keeper) scene.current?.play("buy");
        // USDC that arrived while this device moved nothing is a gift.
        if (v.fuel > before.fuel && Date.now() - lastOwnMove.current > 60_000) {
          scene.current?.play("gift");
          setPresents((n) => {
            const next = Math.min(5, n + 1);
            store(`bondfire:gifts:${address}`, next);
            return next;
          });
          say({ text: t.giftToast(usd(v.fuel - before.fuel)) });
        }
      } else {
        const seen = stored(`bondfire:buys:${address}`);
        if (v.campExists && v.buys > seen && seen > 0) say({ text: t.away(v.buys - seen) });
      }
      if (v.campExists) store(`bondfire:buys:${address}`, v.buys);
      prev.current = { bonds: v.bonds, fuel: v.fuel };
    } catch {
      setStale((s) => s ?? Date.now());
    }
  }, [chain, camp, say, t]);

  // The keeper loop's next run, from the service's health route; without it no minutes are shown.
  const readNextRun = useCallback(() => {
    fetch("/healthz")
      .then(async (r) => {
        const h = (await r.json()) as { nextRunAt?: unknown };
        if (typeof h.nextRunAt !== "number") return null;
        // The service's time is absolute; it is moved onto this device's clock by the reply's
        // Date header (whole seconds), so a device clock that is off does not change the minutes.
        const served = Date.parse(r.headers.get("date") ?? "");
        return Number.isNaN(served) ? h.nextRunAt : h.nextRunAt - served + Date.now();
      })
      .then(setNextRun, () => {
        setNextRun(null);
      });
  }, []);
  useEffect(() => {
    if (phase !== "home" || !IS_TESTNET) return;
    readNextRun();
    const id = setInterval(readNextRun, 60_000);
    return () => {
      clearInterval(id);
    };
  }, [phase, readNextRun]);
  useEffect(() => {
    if (phase !== "home" || !IS_TESTNET || nextRun === null || nextRun <= Date.now()) return;
    // Read again just after the announced run starts, so the minutes never sit at zero.
    const soon = setTimeout(readNextRun, nextRun - Date.now() + 2_000);
    return () => {
      clearTimeout(soon);
    };
  }, [phase, nextRun, readNextRun]);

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

  // Automatic steps (SPEC 5.2, first run 6-7): deploy at N XLM, then convert and
  // sweep top-ups under the camp cap, never while money is held for a take-out.
  const auto = useRef(false);
  const lastNoop = useRef<SweepAttempt | null>(null);
  // An interrupted take-out sale runs once per unlock, before any sweep (decision 27).
  const resumed = useRef(false);
  // Each camp is deployed once: an RPC read that lags behind the deploy never offers it again.
  // Keyed by address, so a camp restored later in the same session is still deployed.
  const deployedCamp = useRef<string | null>(null);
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
        setError(oneLine(e, t.cantReach));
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
        else if (r) say({ text: t.belowMinimum(BOND) });
      });
    } else if (
      deployedCamp.current !== camp &&
      !view.campExists &&
      fundingProgress(view.entry.xlm, FUNDING_MIN).state === "ready"
    ) {
      void run(t.deploying, async () => {
        scene.current?.play("light");
        await chain.addTrustlines();
        const r = await chain.deploy(camp);
        deployedCamp.current = camp;
        say({ text: t.campMade, link: `${EXPLORER}/tx/${r.hash}` });
        setSheet("pass");
      });
    } else if (
      !tookOut.current &&
      // Testnet converts once per friendbot funding (SPEC 5.4 step 3: at most 25 USDC; the
      // rest of friendbot's XLM stays in the entry wallet): never once the camp holds anything
      // or has been swept on this device.
      !(
        IS_TESTNET &&
        (view.bonds > 0n || view.fuel > 0n || stored(`bondfire:swept:${camp}`) > 0)
      ) &&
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
      void run(t.sweeping, async () => {
        lastOwnMove.current = Date.now();
        try {
          const r = await chain.convertAndSweep(camp);
          lastNoop.current = r.sweep === null && r.convert === null ? attempt : null;
          if (r.sweep) {
            store(`bondfire:swept:${camp}`, 1);
            say({ text: t.swept, link: `${EXPLORER}/tx/${r.sweep}` });
          } else if (r.skipped === "overCap") say({ text: t.overCap });
          else if (r.skipped === "feeFloat") say({ text: t.addXlm });
        } finally {
          lastOwnMove.current = Date.now();
          setSweepEnded(camp);
        }
      });
    }
  }, [view, chain, camp, busy, sheetBusy, refresh, say, t]);

  async function create() {
    setBusy("…");
    try {
      setOwner(await worker.open({ op: "create" }));
      setPhase("save");
      scene.current?.play("light");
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
    setSheet(null);
    setOwner(reopened);
    setCamp(null);
    setView(null);
    prev.current = null;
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

  // The sack's tip closes on Escape and on a tap outside it (or on the sack again).
  useEffect(() => {
    if (!sackOpen) return;
    const outside = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest(".sack-tip, .sack-hit")) setSackOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSackOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [sackOpen]);

  // The scene follows the chain.
  const sceneState = useMemo<SceneState>(() => {
    if (phase === "welcome") return IDLE;
    // First run: the fire is lit while the keys are made; before that, an unlit pit.
    if (phase !== "home") return phase === "risk" ? UNLIT : { ...UNLIT, tier: 1 };
    if (!view) return UNLIT;
    const value = campValue(view);
    const dollars = (v: bigint) => Number(v / 10_000_000n);
    return {
      tier: !view.campExists
        ? 0
        : value === null || value < 10n * 10_000_000n
          ? 1
          : value < 1000n * 10_000_000n
            ? 2
            : 3,
      logs: view.bonds === 0n ? 0 : Math.min(5, 1 + Math.floor(dollars(view.bonds) / 5)),
      wood: view.fuel === 0n ? 0 : Math.min(5, 1 + Math.floor(dollars(view.fuel) / 5)),
      sack: view.entry.xlm > 0n || (view.entry.usdc ?? 0n) > 0n,
      keeper: view.keeper !== null,
      presents,
      cracked: view.nextLeaf >= 900,
    };
  }, [phase, view, presents]);

  // A rejected rogue keeper: the lanterns flare and the word shows by them for a moment.
  const onToast = useCallback(
    (next: Toast) => {
      say(next);
      if (next.text.endsWith(t.rejectedShort)) {
        setRejected(true);
        setTimeout(() => {
          setRejected(false);
        }, 3500);
      }
    },
    [say, t],
  );

  if (IN_APP.test(navigator.userAgent)) {
    const url = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
    return (
      <main className="inapp">
        <h1>Bondfire</h1>
        <a className="wb" href={url}>
          {t.openInChrome}
        </a>
        <p>{t.openInBrowser}</p>
      </main>
    );
  }

  const home = phase === "home";
  const firstRun =
    phase === "risk" ||
    phase === "save" ||
    phase === "open" ||
    phase === "pin" ||
    phase === "locked";
  const sheetOpen = firstRun || (home && sheet !== null);
  // Testnet, first pass: the keeper would find no fuel until the first sweep has carried the
  // friendbot USDC into camp (it starts once the pass lands and takes about 15 s), so the
  // pass sheet says so instead of offering a run that can only answer "no buy". A held
  // take-out stops the sweep, so it cannot be on its way then.
  const woodComing =
    IS_TESTNET &&
    view !== null &&
    camp !== null &&
    view.campExists &&
    !view.held &&
    view.fuel === 0n &&
    view.bonds === 0n &&
    (view.entry.xlm > FUNDING_MIN || (view.entry.usdc ?? 0n) > 0n) &&
    sweepEnded !== camp &&
    !tookOut.current &&
    stored(`bondfire:swept:${camp}`) === 0;
  const icons = phase === "welcome" ? LANDING_ICONS : home ? CAMP_ICONS : NO_ICONS;
  const common =
    chain && camp && view
      ? {
          t,
          chain,
          camp,
          view,
          onClose: () => {
            setSheet(null);
          },
          onToast,
          onRefresh: refresh,
          onBusy: (b: boolean) => {
            setSheetBusy(b);
            // Money this device moves is never read as a gift.
            lastOwnMove.current = Date.now();
          },
        }
      : null;

  return (
    <ToastContext.Provider value={sheetOpen ? toast : null}>
      <main>
        <Stage
          mode={phase === "welcome" || phase === "loading" ? "landing" : "camp"}
          state={sceneState}
          icons={icons}
          sheetOpen={sheetOpen}
          onScene={(s) => {
            scene.current = s;
          }}
        >
          {phase !== "welcome" && <NetworkBadge className="top" />}
          {/* Every screen after the landing has the same page heading for screen readers. */}
          {phase !== "welcome" && <h1 className="sr-only">Bondfire</h1>}
          {phase === "welcome" && (
            <Landing
              t={t}
              busy={busy !== null}
              error={error}
              onStart={() => {
                if (IS_TESTNET) void create();
                else setPhase("risk");
              }}
              onOpen={(f) => void openFile(f, true)}
            />
          )}
          {home && (
            <>
              <Numbers
                view={view}
                t={t}
                stale={stale}
                nextRun={nextRun}
                onRetry={() => void refresh()}
              />
              <nav className="plank" aria-label={t.menu}>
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
              </nav>
              <button
                type="button"
                className="menu-button"
                aria-label={t.menu}
                onClick={() => {
                  setSheet("menu");
                }}
              >
                <span />
                <span />
                <span />
              </button>
              {sceneState.sack && view && (
                <>
                  <button
                    type="button"
                    className="sack-hit"
                    aria-label={t.entryWallet}
                    aria-expanded={sackOpen}
                    onClick={() => {
                      setSackOpen(!sackOpen);
                    }}
                  />
                  {sackOpen && (
                    <div className="tip sack-tip">
                      <p>
                        <strong>{t.entryWallet}</strong> · {t.notPq}
                      </p>
                      <p className="amount">
                        {t.inEntryAmount(usd(view.entry.xlm), usd(view.entry.usdc ?? 0n))}
                      </p>
                      <button
                        type="button"
                        className="wb"
                        onClick={() => {
                          setSackOpen(false);
                          setSheet("send");
                        }}
                      >
                        {t.sendToExchange}
                      </button>
                    </div>
                  )}
                </>
              )}
              {rejected && (
                <p className="rejected" aria-hidden="true">
                  {t.rejectedShort}
                </p>
              )}
              {!sheetOpen && !sackOpen && (
                <ToastLine
                  toast={toast ?? (busy !== null ? { text: busy } : null)}
                  className="over"
                />
              )}
              {error && (
                <p className="error-line" role="alert">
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
            </>
          )}
        </Stage>
        {phase === "welcome" && <Steps t={t} />}
        {phase === "risk" && (
          <Sheet title={t.realMoney}>
            <Suspense fallback={<span className="bar" role="img" aria-label={t.loading} />}>
              <RiskList t={t} />
            </Suspense>
            <button type="button" className="wb primary" onClick={() => void create()}>
              {t.understand}
            </button>
          </Sheet>
        )}
        {phase === "save" && (
          <Sheet title={t.saveKey}>
            <p>{t.saveKey1}</p>
            <p className="strong">{t.saveKey2}</p>
            <button type="button" className="wb primary" onClick={() => void saveFile()}>
              {t.saveFile}
            </button>
          </Sheet>
        )}
        {phase === "open" && (
          <Sheet title={t.openKey}>
            <p>{t.openKeyHint}</p>
            <label className="wb primary file">
              {t.openKey}
              <input
                type="file"
                accept="application/json"
                onChange={(e) => e.target.files?.[0] && void openFile(e.target.files[0], false)}
              />
            </label>
            {error && (
              <p className="warn" role="alert">
                {error}
              </p>
            )}
          </Sheet>
        )}
        {(phase === "pin" || phase === "locked") && (
          <PinSheet
            t={t}
            title={phase === "pin" ? t.setPin : t.enterPin}
            error={error}
            onPin={(pin) => void (phase === "pin" ? setPin(pin) : tryUnlock(pin))}
            onFile={phase === "locked" ? (f) => void openFile(f, true) : null}
          />
        )}
        {home && (
          <Suspense fallback={null}>
            {sheet === "wood" && common && <AddWoodSheet {...common} />}
            {sheet === "pass" && common && (
              <PassSheet {...common} scene={scene.current} woodComing={woodComing} />
            )}
            {(sheet === "takeout" || sheet === "send") && common && (
              <TakeOutSheet
                {...common}
                scene={scene.current}
                sendOnly={sheet === "send"}
                onTakeOut={() => {
                  tookOut.current = true;
                }}
              />
            )}
            {sheet === "menu" && (
              <MenuSheet
                t={t}
                view={view}
                chain={chain}
                receipts={receipts}
                onClose={() => {
                  setSheet(null);
                }}
                onRestore={(f) => void openFile(f, true)}
              />
            )}
          </Suspense>
        )}
      </main>
    </ToastContext.Provider>
  );
}

const toHexStr = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Camp value: USTRY at the RedStone NAV plus USDC fuel; null when NAV is unavailable. */
export function campValue(v: CampView): bigint | null {
  if (!v.nav) return null;
  return (v.bonds * v.nav.nav7) / 10_000_000n + v.fuel;
}

/**
 * The line under the bonds, from values the chain or the service report:
 * `next buy` with the day the spending window reopens when the week's limit
 * is spent; otherwise the minutes to the service's next keeper run when it
 * says (a run, not a promised buy: the run may still skip the camp), else
 * no number.
 */
function nextBuy(v: CampView, t: T, nextRun: number | null): string {
  if (!v.keeper) return `${t.nextBuy} · ${t.noPass}`;
  if (v.fuel < 10_000_000n) return `${t.nextBuy} · ${t.needWood}`;
  if (v.remaining !== null && v.remaining < 10_000_000n) {
    return `${t.nextBuy} · ${
      v.reopensAt === null
        ? t.onNextRun
        : t.limitReopens(new Date(v.reopensAt).toLocaleDateString("en-US", { weekday: "short" }))
    }`;
  }
  if (nextRun !== null && nextRun > Date.now()) {
    return `${t.nextRun} · ${String(Math.ceil((nextRun - Date.now()) / 60_000))} min`;
  }
  return `${t.nextBuy} · ${t.onNextRun}`;
}

function Numbers(props: {
  view: CampView | null;
  t: T;
  stale: number | null;
  nextRun: number | null;
  onRetry: () => void;
}) {
  const { view, t } = props;
  if (!view) {
    // Loading shows grey bars, never 0.
    return (
      <div className="numbers" aria-busy="true" role="img" aria-label={t.loading}>
        <span className="bar big" />
        <span className="bar mid" />
        <span className="bar" />
      </div>
    );
  }
  const value = campValue(view);
  return (
    <div className="numbers">
      <a
        className={value === null ? "big na" : "big"}
        href={`${EXPLORER}/contract/${view.camp}`}
        target="_blank"
        rel="noreferrer"
      >
        {value === null ? t.navUnavailable : `$${usd(value)}`}
      </a>
      <span className="mid">
        {usd(view.bonds)} {t.bonds}
      </span>
      <span className="small">{nextBuy(view, t, props.nextRun)}</span>
      {props.stale !== null && (
        <button type="button" className="link small" onClick={props.onRetry}>
          {t.updated(Math.max(1, Math.round((Date.now() - props.stale) / 60_000)))}
        </button>
      )}
    </div>
  );
}

function Landing(props: {
  t: T;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onOpen: (file: File) => void;
}) {
  const { t } = props;
  return (
    <>
      {IS_TESTNET && <NetworkBadge className="top" />}
      <div className="hero">
        <h1>Bondfire</h1>
        <p>{t.tagline}</p>
        <p className="story">{t.story}</p>
      </div>
      {/* The three steps start below the first screen; this says so. */}
      <a className="more" href="#how-title">
        {t.howTitle} <span aria-hidden="true">↓</span>
      </a>
      <nav className="plank" aria-label="Bondfire">
        <button type="button" className="primary" disabled={props.busy} onClick={props.onStart}>
          {IS_TESTNET ? (
            <span>
              {t.practice}
              <small>{t.practiceHint}</small>
            </span>
          ) : (
            t.light
          )}
        </button>
        <label className="file">
          {t.openWithKey}
          <input
            type="file"
            accept="application/json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) props.onOpen(f);
            }}
          />
        </label>
      </nav>
      {props.error && (
        <p className="error-line" role="alert">
          {props.error}
        </p>
      )}
    </>
  );
}

const LANTERNS = [
  "d....d..",
  "ddd..ddd",
  "dad..dbd",
  "dbd..dad",
  "dad..dbd",
  "ddd..ddd",
  ".d....d.",
  ".d....d.",
  ".d....d.",
] as const;
const LANTERN_MAP = { d: P.wdD, a: P.snH, b: P.ice };

/**
 * The three steps of the landing; the words only restate SPEC 5.2 facts. On
 * testnet the fine print names the stand-in and, from /healthz, who decides
 * on the hosted keeper's runs.
 */
function Steps(props: { t: T }) {
  const { t } = props;
  const [mode, setMode] = useState<KeeperMode | null>(null);
  useEffect(() => {
    if (IS_TESTNET)
      void fetchHealth().then((h) => {
        setMode(readKeeperMode(h));
      });
  }, []);
  const steps: [string, string, { rows: readonly string[]; map: Record<string, string> }][] = [
    [t.step1Title, t.step1, { rows: SACK, map: SACK_MAP }],
    [t.step2Title, t.step2(BOND_NAME), { rows: LANTERNS, map: LANTERN_MAP }],
    [t.step3Title, t.step3(BOND_NAME), ICONS.sled],
  ];
  return (
    <section className="steps" aria-labelledby="how-title">
      <h2 id="how-title">{t.howTitle}</h2>
      <ol>
        {steps.map(([title, text, ic], i) => (
          <li key={title}>
            <span className="num" aria-hidden="true">
              {String(i + 1)}
            </span>
            <PixelIcon rows={ic.rows} map={ic.map} />
            <div>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="fine">
        {t.fine}
        {IS_TESTNET && ` ${t.fineTestnet}`}
        {mode !== null && ` ${t.keeperHere(mode)}`}
      </p>
    </section>
  );
}

function PinSheet(props: {
  t: T;
  title: string;
  error: string | null;
  onPin: (pin: string) => void;
  onFile: ((file: File) => void) | null;
}) {
  const [pin, setPin] = useState("");
  const { t } = props;
  return (
    <Sheet title={props.title}>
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
        <button type="submit" className="wb primary" disabled={!isPin(pin)}>
          OK
        </button>
      </form>
      <p className="muted">{t.pinHint}</p>
      {props.error && (
        <p className="warn" role="alert">
          {props.error}
        </p>
      )}
      {props.onFile && (
        <label className="wb file">
          {t.openWithKey}
          <input
            type="file"
            accept="application/json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && props.onFile) props.onFile(f);
            }}
          />
        </label>
      )}
      {props.onFile && <p className="muted">{t.restoreHint}</p>}
    </Sheet>
  );
}
