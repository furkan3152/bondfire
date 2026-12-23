/**
 * The owner app: one scene, three numbers, three actions. First
 * run is the only sequence of screens, each a parchment over the fire;
 * everything else is a sheet.
 */
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  CampAddressError,
  FeeHighError,
  LMS_LOW_LEAF_WARNING,
  fundingProgress,
  sweepWorthTrying,
  type SweepAttempt,
} from "@bondfire/core/entry";

import type { CampChain } from "./chain/camp.ts";
import { CARRY_MAX, ENTRY_KEEPS, FUNDING_MIN, UNIT, type CampView } from "./chain/constants.ts";
import {
  BOND,
  BOND_NAME,
  DEPLOYMENT,
  EXPLORER,
  NETWORK,
  FEEDBACK,
  OTHER_SITE,
  PRACTICE,
  REPOSITORY,
} from "./env.ts";
import { ICONS, P, SACK, SACK_MAP, type IconName } from "./scene/art.ts";
import type { Scene, SceneState } from "./scene/scene.ts";
import { CampExistsError, loadCamp, saveCamp, storedSeedIs, unlock } from "./store/secure.ts";
import {
  CopyButton,
  NetworkBadge,
  PixelIcon,
  Sheet,
  ToastContext,
  ToastLine,
  short,
  usd,
  type Toast,
} from "./ui/common.tsx";
import { errorText } from "./ui/errors.ts";
import { FeeSheet } from "./ui/fee.tsx";
import {
  alone,
  autoBackoff,
  campValue,
  entryHasSpare,
  giftArrived,
  nextBuy,
  recoveryFileProblem,
  type RecoveryFile,
} from "./ui/home.ts";
import { PinForm } from "./ui/pin.tsx";
import { planText, renewLine, woodLasts } from "./ui/plan.ts";
import {
  addReceipt,
  browserStorage,
  loadReceipts,
  receiptsForCamp,
  saveReceipts,
} from "./ui/receipts.ts";
import { RealMoneySheet } from "./ui/realmoney.tsx";
import { Stage } from "./ui/Stage.tsx";
import {
  fetchHealth,
  readKeeperMode,
  readLastLoop,
  readPaused,
  type KeeperMode,
} from "./ui/practice.ts";
import { STRINGS, type T } from "./ui/strings.ts";
import { KeyWorker } from "./worker/client.ts";
import type { OwnerPublicInfo } from "./worker/protocol.ts";

type Phase = "loading" | "welcome" | "risk" | "save" | "open" | "pin" | "locked" | "home";
type SheetName = "wood" | "pass" | "takeout" | "send" | "menu" | null;

// The sheets and the Stellar SDK load after the first paint. A failed
// chunk load is not cached: the next attempt fetches it again.
let sheetsLoad: Promise<typeof import("./ui/sheets.tsx")> | null = null;
const sheets = () =>
  (sheetsLoad ??= import("./ui/sheets.tsx").catch((e: unknown) => {
    sheetsLoad = null;
    throw e;
  }));
/** React keeps a lazy component's failure, so a retry makes new ones. */
const lazySheets = () => ({
  AddWoodSheet: lazy(() => sheets().then((m) => ({ default: m.AddWoodSheet }))),
  PassSheet: lazy(() => sheets().then((m) => ({ default: m.PassSheet }))),
  TakeOutSheet: lazy(() => sheets().then((m) => ({ default: m.TakeOutSheet }))),
  MenuSheet: lazy(() => sheets().then((m) => ({ default: m.MenuSheet }))),
});

/** A sheet whose code could not load: the scene stays, and the app says so (`onFail`). */
class LoadBoundary extends Component<
  { onFail: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

const IN_APP = /FBAN|FBAV|Instagram|Line\/|Twitter|TelegramBot|; wv\)/i;
/** iOS opens no Chrome intent link: the in-app page there offers the address to copy. */
const IOS = /iPhone|iPad|iPod/;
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
  const [sheetsSet, setSheetsSet] = useState(lazySheets);
  const [boundaryKey, setBoundaryKey] = useState(0);
  const [chainTry, setChainTry] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  // A sheet action (take-out, sale, send, move) is running; the automatic sweep waits.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sackOpen, setSackOpen] = useState(false);
  const sackButton = useRef<HTMLButtonElement>(null);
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
  /** When the service's keeper loop runs next (Unix ms), if it says. */
  const [nextRun, setNextRun] = useState<number | null>(null);
  /** The service's keeper loop is going through the camps now (`lastLoop.running`). */
  const [loopRunning, setLoopRunning] = useState(false);
  /** The service says its keeper buys nothing now. */
  const [paused, setPaused] = useState(false);
  /** A take-out or exchange send ran in this session: nothing is swept back. */
  const tookOut = useRef(false);
  /** The camp whose sweep attempt has ended in this session, however it ended. */
  const [sweepEnded, setSweepEnded] = useState<string | null>(null);

  /** A step whose network fee is high waits here for the owner's answer. */
  const [feeAsk, setFeeAsk] = useState<{ fee: bigint; answer: (pay: boolean) => void } | null>(
    null,
  );
  const askFee = useCallback(
    (fee: bigint) =>
      new Promise<boolean>((resolve) => {
        // One question at a time: an older one that nobody answered counts as `Not now`.
        setFeeAsk((old) => {
          old?.answer(false);
          return { fee, answer: resolve };
        });
      }),
    [],
  );

  useEffect(() => {
    if (!owner) return;
    let live = true;
    let again = 0;
    import("./chain/camp.ts").then(
      (m) => {
        if (live) setChain(new m.CampChain(worker, owner, askFee));
      },
      () => {
        // The chunk did not load (offline, or a redeploy): say so and try again shortly.
        if (!live) return;
        setStale((s) => s ?? Date.now());
        again = window.setTimeout(() => {
          setChainTry((n) => n + 1);
        }, 5_000);
      },
    );
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [worker, owner, askFee, chainTry]);

  useEffect(() => {
    void loadCamp(NETWORK).then((s) => {
      setPhase(s ? "locked" : "welcome");
    });
  }, []);

  // A toast stays a few seconds; receipts stay in the menu's proof board, and in this
  // browser's storage per camp (the last 12), so they survive a reload.
  const toastTimer = useRef(0);
  const receiptsFor = useRef<string | null>(null);
  const addLine = useCallback((line: Toast) => {
    if (line.link) setReceipts((r) => addReceipt(r, line));
  }, []);
  const say = useCallback(
    (next: Toast) => {
      setToast(next);
      clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => {
        setToast(null);
      }, 9000);
      addLine(next);
    },
    [addLine],
  );
  useEffect(() => {
    if (camp === null) return;
    const stored = loadReceipts(browserStorage(), camp);
    const before = receiptsFor.current;
    receiptsFor.current = camp;
    setReceipts((r) => receiptsForCamp(r, before, camp, stored));
  }, [camp]);
  useEffect(() => {
    if (camp !== null && receiptsFor.current === camp) {
      saveReceipts(browserStorage(), camp, receipts);
    }
  }, [camp, receipts]);

  // One poll every 10 s while visible.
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
      setError((e) => (e === t.errors.wrongCamp ? null : e));
      const before = prev.current;
      if (before !== null) {
        if (v.bonds > before.bonds && v.keeper) scene.current?.play("buy");
        // USDC that arrived while this device moved nothing is a gift; less than a cent is not.
        if (giftArrived(before.fuel, v.fuel, Date.now() - lastOwnMove.current)) {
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
    } catch (e) {
      // No address is shown to send to; the next poll asks again.
      if (e instanceof CampAddressError) setError(errorText(e, t.errors));
      setStale((s) => s ?? Date.now());
    }
  }, [chain, camp, say, t]);

  // The keeper loop's next run, from the service's health route; without it no minutes are shown.
  const readNextRun = useCallback(() => {
    fetch("/healthz")
      .then(async (r) => {
        const h = (await r.json()) as unknown;
        setLoopRunning(readLastLoop(h)?.running === true);
        setPaused(readPaused(h));
        const at =
          typeof h === "object" && h !== null && "nextRunAt" in h ? h.nextRunAt : undefined;
        if (typeof at !== "number") return null;
        // The service's time is absolute; it is moved onto this device's clock by the reply's
        // Date header (whole seconds), so a device clock that is off does not change the minutes.
        const served = Date.parse(r.headers.get("date") ?? "");
        return Number.isNaN(served) ? at : at - served + Date.now();
      })
      .then(setNextRun, () => {
        setNextRun(null);
        setLoopRunning(false);
      });
  }, []);
  useEffect(() => {
    if (phase !== "home") return;
    readNextRun();
    // While a run is going, read again sooner: its end is when the countdown means something.
    const id = setInterval(readNextRun, loopRunning ? 20_000 : 60_000);
    return () => {
      clearInterval(id);
    };
  }, [phase, readNextRun, loopRunning]);
  useEffect(() => {
    if (phase !== "home" || nextRun === null || nextRun <= Date.now()) return;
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

  // Automatic steps: deploy at N XLM, then convert and
  // sweep top-ups under the camp cap, never while money is held for a take-out.
  // After a failure the next attempt waits (autoBackoff), so a step that keeps failing
  // (a wrong device clock, an outage) never repeats in a tight loop.
  const autoFailures = useRef(0);
  /** When it runs again (Unix ms); 0 is now, Infinity only when the owner taps Retry. */
  const [autoRetryAt, setAutoRetryAt] = useState(0);
  const autoError = useRef<string | null>(null);
  /** Why the automatic steps wait for the owner's Retry; another error never hides it. */
  const stopped = autoRetryAt === Infinity ? autoError.current : null;
  useEffect(() => {
    if (autoRetryAt === 0 || autoRetryAt === Infinity) return;
    const id = setTimeout(
      () => {
        setAutoRetryAt(0);
      },
      Math.max(0, autoRetryAt - Date.now()),
    );
    return () => {
      clearTimeout(id);
    };
  }, [autoRetryAt]);
  const auto = useRef(false);
  const lastNoop = useRef<SweepAttempt | null>(null);
  // An interrupted take-out sale runs once per unlock, before any sweep.
  const resumed = useRef(false);
  // Each camp is deployed once: an RPC read that lags behind the deploy never offers it again.
  // Keyed by address, so a camp restored later in the same session is still deployed.
  const deployedCamp = useRef<string | null>(null);
  useEffect(() => {
    if (!view || !chain || !camp || auto.current || busy || sheetBusy) return;
    // Nothing automatic runs on amounts that could not be read, or while it waits after a failure.
    if (!view.entry.read || autoRetryAt !== 0) return;
    const run = async (label: string, task: () => Promise<void>) => {
      auto.current = true;
      setBusy(label);
      try {
        await task();
        // The step is done: its result (a toast) shows from here, not the step's label.
        setBusy(null);
        autoFailures.current = 0;
        // A step that went through clears the error an earlier attempt left.
        const stale = autoError.current;
        autoError.current = null;
        if (stale !== null) setError((e) => (e === stale ? null : e));
        await refresh();
        // The RPC can lag a ledger behind the transaction; read again shortly.
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        autoFailures.current += 1;
        const text = errorText(e, t.errors);
        autoError.current = text;
        setError(text);
        // A high fee the owner did not confirm is not asked about again until they want it.
        const declined = e instanceof FeeHighError && !e.late;
        setAutoRetryAt(declined ? Infinity : Date.now() + autoBackoff(autoFailures.current));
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
        else if (r) say({ text: t.keptWhere(BOND) });
      });
    } else if (
      deployedCamp.current !== camp &&
      !view.campExists &&
      fundingProgress(view.entry.xlm, FUNDING_MIN).state === "ready"
    ) {
      void run(t.deploying, async () => {
        scene.current?.play("light");
        await chain.addTrustlines();
        // A deploy sent before a reload may have landed since the last read: it is not
        // signed or sent again, and a deploy that fails because the camp now exists is done.
        let hash: string | null = null;
        if (!(await chain.isDeployed(camp))) {
          try {
            hash = (await chain.deploy(camp)).hash;
          } catch (e) {
            if (!(await chain.isDeployed(camp).catch(() => false))) throw e;
          }
        }
        deployedCamp.current = camp;
        say(
          hash === null
            ? { text: t.campMade }
            : { text: t.campMade, link: `${EXPLORER}/tx/${hash}` },
        );
        setSheet("pass");
      });
    } else if (
      !tookOut.current &&
      // Testnet converts once per friendbot funding (at most 25 USDC; the
      // rest of friendbot's XLM stays in the entry wallet): never once the camp holds anything
      // or has been swept on this device.
      !(PRACTICE && (view.bonds > 0n || view.fuel > 0n || stored(`bondfire:swept:${camp}`) > 0)) &&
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
      // Often there is nothing to carry (only the reserve and a margin are left): the wood is
      // announced once a transaction moves it.
      void run(t.readingCamp, async () => {
        lastOwnMove.current = Date.now();
        try {
          const r = await chain.convertAndSweep(camp, null, () => {
            setBusy(t.sweeping);
          });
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
  }, [view, chain, camp, busy, sheetBusy, refresh, say, t, autoRetryAt]);

  // A camp with no pass whose only owner signature so far is the deploy (leaf 0): the pass
  // sheet opens, as on the first run, also after a reload during or right after the deploy.
  const passOffered = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== "home" || !view?.campExists || camp === null || passOffered.current === camp) {
      return;
    }
    passOffered.current = camp;
    if (view.keeper === null && view.nextLeaf === 1 && sheet === null) setSheet("pass");
  }, [phase, view, camp, sheet]);

  // The sheets' code loads right after unlock, so the first tap never waits on the network.
  useEffect(() => {
    if (phase === "home") void sheets().catch(() => undefined);
  }, [phase]);

  /** Opens a sheet; a tap after a failed load tries again, so its error line goes. */
  function openSheet(name: SheetName) {
    setError((e) => (e === t.cantLoad ? null : e));
    setSheet(name);
  }

  async function create() {
    setBusy("…");
    setError(null);
    try {
      // A browser that already holds a camp (another tab made one) opens it instead.
      if (await loadCamp(NETWORK)) {
        setError(t.campExists);
        setPhase("locked");
        return;
      }
      setOwner(await worker.open({ op: "create" }));
      setPhase("save");
      scene.current?.play("light");
    } catch {
      // The key worker's code did not load: nothing was made; a reload loads it again.
      setError(t.cantLoad);
    } finally {
      setBusy(null);
    }
  }

  /** Downloads the key file of the open camp; its words are never shown. */
  async function downloadKey() {
    const words = await worker.words();
    const file: RecoveryFile = {
      app: "bondfire",
      v: 1,
      network: NETWORK,
      factory: DEPLOYMENT.contracts.factory,
      ...(owner ? { entry: owner.entry } : {}),
      words,
    };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    // Named after the camp's entry wallet, so two key files can be told apart.
    a.download = `bondfire-camp-${NETWORK}${owner ? `-${owner.entry.slice(0, 6)}` : ""}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function saveFile() {
    await downloadKey();
    setPhase("open");
  }

  /** `Save the key file again`, once the PIN is right; the error to show, or null. */
  async function saveAgain(pin: string): Promise<string | null> {
    try {
      await unlock(NETWORK, pin);
      await downloadKey();
      return null;
    } catch (e) {
      return e instanceof Error && e.message === "wrong PIN" ? t.wrongPin : errorText(e, t.errors);
    }
  }

  /**
   * Opens a key file. The key worker holds one key: while an automatic step
   * signs with it no other is opened, and no step starts while one is.
   */
  async function openFile(file: File, restore: boolean) {
    if (!(await alone(auto, () => readKeyFile(file, restore)))) setError(t.restoreWait);
  }

  /** Re-derives both addresses from the file and compares. */
  async function readKeyFile(file: File, restore: boolean) {
    setError(null);
    let parsed: RecoveryFile;
    try {
      const raw = JSON.parse(await file.text()) as Partial<Record<keyof RecoveryFile, unknown>>;
      const problem = recoveryFileProblem(raw);
      if (problem !== null) {
        setError(
          problem === "notAKey"
            ? t.notAKey
            : problem === "otherNetwork"
              ? t.otherNetwork
              : problem === "otherDeployment"
                ? t.otherDeployment
                : t.damagedKey,
        );
        return;
      }
      parsed = raw as RecoveryFile;
    } catch {
      setError(t.notAKey);
      return;
    }
    const before = owner;
    // The key in use now, to put back if the owner keeps the camp this browser holds.
    const previousSeed = before ? await worker.seed() : null;
    let reopened: OwnerPublicInfo;
    try {
      reopened = await worker.open({ op: "fromWords", words: parsed.words });
    } catch {
      setError(t.damagedKey);
      return;
    }
    const putBack = async () => {
      if (previousSeed) await worker.open({ op: "load", seed: previousSeed });
    };
    if (parsed.entry !== undefined && parsed.entry !== reopened.entry) {
      await putBack();
      setError(t.damagedKey);
      return;
    }
    if (
      !restore &&
      before &&
      (reopened.entry !== before.entry ||
        toHexStr(reopened.lmsPublicKey) !== toHexStr(before.lmsPublicKey))
    ) {
      setError(t.otherCamp);
      return;
    }
    replacing.current = false;
    if (restore && (await storedSeedIs(NETWORK, await worker.seed())) === false) {
      // Another camp is stored here: replace it only when the owner says so, naming both.
      const stored = (await loadCamp(NETWORK))?.entry;
      if (!window.confirm(t.replaceCamp(short(reopened.entry), stored ? short(stored) : null))) {
        await putBack();
        return;
      }
      replacing.current = true;
    }
    restored.current = restore;
    // What an automatic step did with the key before says nothing about this one.
    autoFailures.current = 0;
    autoError.current = null;
    setAutoRetryAt(0);
    setSheet(null);
    setOwner(reopened);
    setCamp(null);
    setView(null);
    // The receipts shown belong to the camp that was open; the next camp loads its own.
    setReceipts([]);
    receiptsFor.current = null;
    prev.current = null;
    setPhase("pin");
    if (restore) say({ text: t.keyRestored });
  }

  /** The owner agreed to replace the camp this browser holds with the one being restored. */
  const replacing = useRef(false);
  async function setPin(pin: string) {
    let kept: boolean;
    try {
      kept = await saveCamp(NETWORK, await worker.seed(), pin, {
        restored: restored.current,
        replace: replacing.current,
        ...(owner ? { entry: owner.entry } : {}),
      });
    } catch (e) {
      if (!(e instanceof CampExistsError)) throw e;
      // Another tab stored a camp meanwhile: nothing was replaced; open that one.
      setError(t.campExists);
      setPhase("locked");
      return;
    }
    replacing.current = false;
    if (!kept) say({ text: t.notKept });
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
      if (e.key !== "Escape") return;
      setSackOpen(false);
      sackButton.current?.focus();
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
      sack: view.entry.xlm > 0n || (view.entry.usdc ?? 0n) > 0n || (view.entry.ustry ?? 0n) > 0n,
      keeper: view.keeper !== null,
      presents,
      cracked: view.nextLeaf >= LMS_LOW_LEAF_WARNING,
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
    if (IOS.test(navigator.userAgent)) {
      const here = `${location.origin}${location.pathname}`;
      return (
        <main className="inapp">
          <h1>Bondfire</h1>
          <p>{t.openInSafari}</p>
          <p className="address">{here}</p>
          <CopyButton text={here} label={t.copy} done={t.copied} />
        </main>
      );
    }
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
  const common0 = chain && camp && view;
  // Open means on screen: a sheet waiting for its first read hides nothing (the buttons stay).
  const sheetOpen = firstRun || (home && sheet !== null && (sheet === "menu" || !!common0));
  // Testnet, first pass: the keeper would find no fuel until the first sweep has carried the
  // friendbot USDC into camp (it starts once the pass lands and takes about 15 s), so the
  // pass sheet says so instead of offering a run that can only answer "no buy". A held
  // take-out stops the sweep, so it cannot be on its way then.
  const woodComing =
    PRACTICE &&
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
          // A sheet whose action is running cannot be closed (its receipt would be lost).
          onClose: () => {
            if (!sheetBusy) setSheet(null);
          },
          onToast,
          onReceipt: addLine,
          onRefresh: refresh,
          onBusy: (b: boolean) => {
            setSheetBusy(b);
            // Money this device moves is never read as a gift.
            lastOwnMove.current = Date.now();
          },
        }
      : null;

  return (
    <ToastContext.Provider
      value={
        // In an open sheet the step that runs now comes before a toast from an earlier one.
        sheetOpen ? (home && busy !== null ? { text: busy } : toast) : null
      }
    >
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
                // A wrong key file tried before says nothing about a new camp.
                setError(null);
                if (PRACTICE) void create();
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
                loopRunning={loopRunning}
                paused={paused}
                onRenew={() => {
                  openSheet("pass");
                }}
                onRetry={() => {
                  setChainTry((n) => n + 1);
                  void refresh();
                }}
              />
              <nav className="plank" aria-label={t.menu}>
                <button
                  type="button"
                  onClick={() => {
                    openSheet("wood");
                  }}
                  disabled={!view || sheetBusy}
                >
                  {t.addWood}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openSheet("pass");
                  }}
                  disabled={!view?.campExists || sheetBusy}
                >
                  {t.pass}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openSheet("takeout");
                  }}
                  disabled={!view || sheetBusy}
                >
                  {t.takeOut}
                </button>
              </nav>
              <button
                type="button"
                className="menu-button"
                aria-label={t.menu}
                disabled={sheetBusy}
                onClick={() => {
                  openSheet("menu");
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
                    ref={sackButton}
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
                      {(view.entry.ustry ?? 0n) > 0n && (
                        <p className="amount">
                          {t.entryBonds(usd(view.entry.ustry ?? 0n), BOND_NAME)}
                        </p>
                      )}
                      {toast && <ToastLine toast={toast} className="in-sheet" />}
                      {/* Only the reserve and fee float left: no send is offered that cannot work. */}
                      {entryHasSpare(view.entry, ENTRY_KEEPS) ? (
                        <button
                          type="button"
                          className="wb"
                          disabled={sheetBusy}
                          onClick={() => {
                            setSackOpen(false);
                            setSheet("send");
                          }}
                        >
                          {(view.entry.ustry ?? 0n) > 0n ? t.sackActions : t.sendToExchange}
                        </button>
                      ) : (
                        <p>{t.nothingToSend}</p>
                      )}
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
              {(error ?? stopped) && (
                <p className="error-line" role="alert">
                  {error ?? stopped}{" "}
                  {(stopped !== null || (error === autoError.current && autoRetryAt !== 0)) && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setAutoRetryAt(0);
                      }}
                    >
                      {t.retry}
                    </button>
                  )}{" "}
                  {error === t.cantLoad && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        location.reload();
                      }}
                    >
                      {t.reload}
                    </button>
                  )}{" "}
                  {/* A stopped step has no other way on than Retry, so its line stays. */}
                  {error !== null && error !== stopped && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setError(null);
                      }}
                    >
                      {t.close}
                    </button>
                  )}
                </p>
              )}
            </>
          )}
        </Stage>
        {phase === "welcome" && <Steps t={t} />}
        {!PRACTICE && phase === "risk" && (
          <RealMoneySheet
            t={t}
            busy={busy !== null}
            error={error}
            onConfirm={() => void create()}
            onClose={() => {
              setError(null);
              setPhase("welcome");
            }}
          />
        )}
        {phase === "save" && (
          <Sheet title={t.saveKey} step={{ number: 1, label: t.stepOf(1) }}>
            <p>{t.saveKey1}</p>
            <p>{t.deviceCopy}</p>
            <p className="strong">{t.saveKey2}</p>
            <button type="button" className="wb primary" onClick={() => void saveFile()}>
              {t.saveFile}
            </button>
          </Sheet>
        )}
        {phase === "open" && (
          <Sheet title={t.openKey} step={{ number: 1, label: t.stepOf(1) }}>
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
            first={phase === "pin"}
            error={error}
            onPin={(pin) => void (phase === "pin" ? setPin(pin) : tryUnlock(pin))}
            onFile={phase === "locked" ? (f) => void openFile(f, true) : null}
          />
        )}
        {home && (
          <LoadBoundary
            key={boundaryKey}
            onFail={() => {
              // The sheet's code did not load: the scene and buttons stay, the error says so,
              // and the next tap loads it again.
              setSheet(null);
              setError(t.cantLoad);
              setSheetsSet(lazySheets());
              setBoundaryKey((k) => k + 1);
            }}
          >
            <Suspense fallback={null}>
              {sheet === "wood" && common && <sheetsSet.AddWoodSheet {...common} />}
              {sheet === "pass" && common && (
                <sheetsSet.PassSheet {...common} scene={scene.current} woodComing={woodComing} />
              )}
              {(sheet === "takeout" || sheet === "send") && common && (
                <sheetsSet.TakeOutSheet
                  {...common}
                  scene={scene.current}
                  sendOnly={sheet === "send"}
                  onTakeOut={() => {
                    tookOut.current = true;
                  }}
                />
              )}
              {sheet === "menu" && (
                <sheetsSet.MenuSheet
                  t={t}
                  view={view}
                  chain={chain}
                  receipts={receipts}
                  moving={busy !== null}
                  onClose={() => {
                    setSheet(null);
                  }}
                  onRestore={(f) => void openFile(f, true)}
                  onSaveKey={saveAgain}
                />
              )}
            </Suspense>
          </LoadBoundary>
        )}
        {feeAsk !== null && (
          <FeeSheet
            t={t}
            fee={feeAsk.fee}
            onAnswer={(pay) => {
              setFeeAsk(null);
              feeAsk.answer(pay);
            }}
          />
        )}
      </main>
    </ToastContext.Provider>
  );
}

const toHexStr = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

function Numbers(props: {
  view: CampView | null;
  t: T;
  stale: number | null;
  nextRun: number | null;
  loopRunning: boolean;
  paused: boolean;
  onRenew: () => void;
  onRetry: () => void;
}) {
  const { view, t } = props;
  // The toast and the entry wallet's tip sit under the last of these lines, however many there are.
  const box = useRef<HTMLDivElement>(null);
  const loading = view === null;
  useEffect(() => {
    const el = box.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      document.documentElement.style.setProperty("--nh", `${String(el.offsetHeight)}px`);
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [loading]);
  if (!view) {
    // Loading shows grey bars, never 0; a failed first read says so, with a retry.
    return (
      <div className="numbers" ref={box}>
        <div className="bars" aria-busy="true" role="img" aria-label={t.loading}>
          <span className="bar big" />
          <span className="bar mid" />
          <span className="bar" />
        </div>
        {props.stale === null && <p className="small">{t.readingCamp}</p>}
        {props.stale !== null && (
          <p className="small" role="alert">
            {t.cantReach}{" "}
            <button type="button" className="link small" onClick={props.onRetry}>
              {t.retry}
            </button>
          </p>
        )}
      </div>
    );
  }
  const value = campValue(view);
  const lasts = woodLasts(view, t);
  const remind = renewLine(view, t);
  return (
    <div className="numbers" ref={box}>
      <a
        className={value === null ? "big na" : "big"}
        href={`${EXPLORER}/contract/${view.camp}`}
        target="_blank"
        rel="noreferrer"
      >
        {value === null ? (
          t.navUnavailable
        ) : (
          <>
            ${usd(value)} <small>{t.inCamp}</small>
          </>
        )}
      </a>
      <span className="mid">
        {usd(view.bonds)} {t.bonds}
      </span>
      <span className="small">
        {nextBuy(view, t, props.nextRun, props.loopRunning, props.paused)}
      </span>
      {view.keeper !== null && view.keeper.state !== "ended" && (
        <span className="small">{planText(view.keeper, t)}</span>
      )}
      {lasts !== null && <span className="small">{lasts}</span>}
      {remind !== null && (
        <button type="button" className="link small" onClick={props.onRenew}>
          {remind}
        </button>
      )}
      {props.stale !== null && (
        <button type="button" className="link small" onClick={props.onRetry}>
          {t.updated(Math.floor((Date.now() - props.stale) / 60_000))}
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
      <NetworkBadge className="top" />
      <a className="badge top other" href={OTHER_SITE} aria-label={t.otherSiteHint}>
        {t.otherSite} <span aria-hidden="true">›</span>
      </a>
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
          {PRACTICE ? (
            <span>
              {t.practice}
              <small>{t.practiceHint}</small>
            </span>
          ) : (
            <span>
              {t.light}
              <small>{t.realMoney}</small>
            </span>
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
 * The three steps of the landing; the words only restate what the app does. On
 * testnet the fine print names the stand-in and, from /healthz, who decides
 * on the hosted keeper's runs.
 */
function Steps(props: { t: T }) {
  const { t } = props;
  const [mode, setMode] = useState<KeeperMode | null>(null);
  useEffect(() => {
    void fetchHealth().then((h) => {
      setMode(readKeeperMode(h));
    });
  }, []);
  const steps: [string, string, { rows: readonly string[]; map: Record<string, string> }][] = [
    [
      t.step1Title,
      PRACTICE ? t.step1Test(String(CARRY_MAX / UNIT)) : t.step1(String(CARRY_MAX / UNIT)),
      { rows: SACK, map: SACK_MAP },
    ],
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
        {t.fine} {t.earns}
        {PRACTICE && ` ${t.fineTestnet}`}
        {mode !== null && ` ${t.keeperHere(mode)}`} {t.source}{" "}
        <a href={REPOSITORY} target="_blank" rel="noreferrer">
          {REPOSITORY.replace("https://", "")}
        </a>
      </p>
      <p className="fine">
        <a href={FEEDBACK} target="_blank" rel="noreferrer">
          {t.tellUs}
        </a>
      </p>
    </section>
  );
}

function PinSheet(props: {
  t: T;
  title: string;
  /** The first run's PIN, still part of its first step. */
  first: boolean;
  error: string | null;
  onPin: (pin: string) => void;
  onFile: ((file: File) => void) | null;
}) {
  const { t } = props;
  return (
    <Sheet
      title={props.title}
      {...(props.first ? { step: { number: 1, label: t.stepOf(1) } } : {})}
    >
      <PinForm t={t} label={props.title} action="OK" error={props.error} onPin={props.onPin} />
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
      {props.onFile && <p className="muted">{t.forgotPin}</p>}
      {props.onFile && <a href={OTHER_SITE}>{t.otherSiteHint}</a>}
    </Sheet>
  );
}
