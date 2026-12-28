/** The sheets: Add wood, Keeper's pass, Take out, and the menu. */
import type { ContractCall, ExchangeSendPreview } from "@bondfire/core";
import {
  AlreadyLandedError,
  MaybeLandedError,
  NothingToSendError,
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  firstPossibleBuy,
  ledgerDate,
  offerAtNav,
  passValidUntil,
  samePassEnd,
  samePlan,
  type EntryBondOffer,
  type PassCeiling,
  type Plan,
  type SaleOffer,
  type TakeOutPlan,
} from "@bondfire/core/entry";
import { useEffect, useRef, useState, type ReactNode } from "react";

import wallets from "../../../../config/wallets.json";
import type { CampChain } from "../chain/camp.ts";
import { CARRY_MAX, ENTRY_KEEPS, FUNDING_MIN, whole, type CampView } from "../chain/constants.ts";
import { samePassAction } from "../chain/decode.ts";
import {
  BOND,
  BOND_NAME,
  DEPLOYMENT,
  EXPLORER,
  FEEDBACK,
  NETWORK,
  NETWORK_LABEL,
  OTHER_SITE,
  PRACTICE,
  REPOSITORY,
} from "../env.ts";
import type { Scene } from "../scene/scene.ts";
import {
  CopyButton,
  HoldButton,
  Sheet,
  WithAddresses,
  arrowChoose,
  dayOfMonth,
  fullDate,
  groups,
  priceCap,
  short,
  usd,
  usdSpent,
  type Toast,
} from "./common.tsx";
import { errorText, quoteFailure, sendNotLanded, type QuoteFailure } from "./errors.ts";
import { DUST, takenOut, woodLines } from "./home.ts";
import { PinForm } from "./pin.tsx";
import {
  capToSign,
  changed,
  endChoices,
  endOf,
  datesHold,
  firstBuyOf,
  formOf,
  maxDollars,
  minDollars,
  mostlyWaits,
  planOfForm,
  planText,
  presets,
  type PlanForm,
} from "./plan.ts";
import { memoLabel } from "./receipts.ts";
import {
  PoolOffTarget,
  PoolPriceUnknown,
  PracticeFailure,
  PracticeRefusal,
  modelChoseToWait,
  offersBuyByRule,
  paidOverNav,
  practiceErrorText,
  describeRogue,
  fetchHealth,
  readCommit,
  readKeeperMode,
  readOutcomes,
  readLastLoop,
  readPaused,
  readRogue,
  type KeeperMode,
  type KeeperRoute,
  type PracticeOutcome,
  type RogueControl,
} from "./practice.ts";
import { Qr } from "./qr.tsx";
import { RealMoney } from "./realmoney.tsx";
import { useSigner } from "./sign.tsx";
import type { T } from "./strings.ts";

interface Common {
  t: T;
  chain: CampChain;
  camp: string;
  view: CampView;
  onClose: () => void;
  onToast: (t: Toast) => void;
  /** A landed transaction for the proof board's receipts (kept per camp across reloads). */
  onReceipt: (line: Toast) => void;
  onRefresh: () => Promise<void>;
  /** Pauses the app's automatic sweep while a sheet action runs. */
  onBusy: (busy: boolean) => void;
}
interface Line {
  text: string;
  /** The whole line links here (a transaction or a contract). */
  link?: string;
  /** Shown after `text`; only this part links (a contract error to its definition). */
  error?: { label: string; link?: string };
  /** An explanation under the results, not a result. */
  note?: boolean;
}

const tx = (hash: string) => `${EXPLORER}/tx/${hash}`;
const contract = (id: string) => `${EXPLORER}/contract/${id}`;

/** The contract whose check refused a rogue request: the policy, the guard or the camp itself. */
const controlLink =
  (camp: string) =>
  (c: RogueControl): string | undefined =>
    c === "spending limit"
      ? contract(DEPLOYMENT.contracts.spendingLimit)
      : c === "swap guard"
        ? contract(DEPLOYMENT.contracts.swapGuard)
        : c === "camp rules"
          ? contract(camp)
          : undefined;

/** A failure whose message is already the sentence to show. */
class SheetError extends Error {}

/** Turns a ledger into a short time or date, from the view's network time. */
const whenOf =
  (view: Pick<CampView, "ledger" | "ledgerAt" | "pace">) =>
  (ledger: number): string => {
    const ms = ledgerDate(ledger, view.ledger, view.ledgerAt, view.pace);
    return ms - view.ledgerAt < 86_400_000
      ? new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : fullDate(ms);
  };

/**
 * Runs an action with a pending line and a one-line error. The
 * line names what is going on (`label`); the task moves it on with `step`,
 * so a wait after the receipt (re-reading the camp) is not shown as a send.
 */
function useAction(t: T, onBusy: (busy: boolean) => void, when?: (ledger: number) => string) {
  const [pending, setPending] = useState<{ label: string; slow: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (label: string, task: (step: (label: string) => void) => Promise<void>) => {
    setError(null);
    setPending({ label, slow: false });
    onBusy(true);
    const slow = setTimeout(() => {
      setPending((p) => p && { ...p, slow: true });
    }, 20_000);
    try {
      await task((next) => {
        setPending((p) => p && { label: next, slow: false });
      });
    } catch (e) {
      setError(
        e instanceof SheetError
          ? e.message
          : e instanceof PracticeRefusal || e instanceof PracticeFailure
            ? practiceErrorText(e, t)
            : e instanceof PoolOffTarget
              ? t.poolOffTarget
              : e instanceof PoolPriceUnknown
                ? t.poolPriceUnknown
                : errorText(e, t.errors, when),
      );
    } finally {
      clearTimeout(slow);
      setPending(null);
      onBusy(false);
    }
  };
  return { busy: pending !== null, pending, error, run };
}

function Pending(props: {
  t: T;
  pending: { label: string; slow: boolean } | null;
  error: string | null;
}) {
  const line = useRef<HTMLDivElement>(null);
  const label = props.pending === null ? null : props.pending.slow ? "slow" : props.pending.label;
  // A sheet taller than the screen keeps its status in view: a tap shows something at once.
  useEffect(() => {
    if (label !== null || props.error !== null) line.current?.scrollIntoView({ block: "nearest" });
  }, [label, props.error]);
  return (
    <div ref={line} className="pending" role="status" aria-live="polite">
      {props.pending && (props.pending.slow ? props.t.stillWorking : props.pending.label)}
      {props.error && (
        <span className="warn" role="alert">
          {props.error}
        </span>
      )}
    </div>
  );
}

/** Asked where a practice run has just shown its point: after the keeper's runs and a take-out. */
function TellUs({ t }: { t: T }) {
  return (
    <a href={FEEDBACK} target="_blank" rel="noreferrer">
      {t.tellUs}
    </a>
  );
}

/** Result lines; `follow` brings new lines into view (an action's receipt, not the proof board's list). */
function Results(props: { lines: Line[]; follow?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  // New result lines come into view: the receipt is seen, not only the animation.
  useEffect(() => {
    if (props.follow) list.current?.scrollIntoView({ block: "nearest" });
  }, [props.lines, props.follow]);
  if (props.lines.length === 0) return null;
  return (
    <ul className="results" ref={list} aria-live="polite">
      {props.lines.map((l) => (
        <li key={l.text + (l.error?.label ?? "")} className={l.note ? "muted note" : undefined}>
          {l.link ? (
            <a href={l.link} target="_blank" rel="noreferrer">
              <WithAddresses text={l.text} />
            </a>
          ) : (
            <WithAddresses text={l.text} />
          )}
          {l.error &&
            (l.error.link ? (
              <a href={l.error.link} target="_blank" rel="noreferrer">
                {l.error.label}
              </a>
            ) : (
              l.error.label
            ))}
        </li>
      ))}
    </ul>
  );
}

/** The children, folded behind `label` when `when` is set. */
function Fold(p: { when: boolean; label: string; open?: boolean; children: ReactNode }) {
  if (!p.when) return p.children;
  return (
    <details className="fold" open={p.open === true}>
      <summary className="wb">{p.label}</summary>
      <div className="fold-body">{p.children}</div>
    </details>
  );
}

export function AddWoodSheet(p: Common) {
  const { t, view } = p;
  const [tab, setTab] = useState<"exchange" | "wallets">("exchange");
  // Two actions, so each one's progress and error show next to its own button.
  const fuel = useAction(t, p.onBusy);
  const act = useAction(t, p.onBusy);
  const busy = fuel.busy || act.busy;
  const entry = p.chain.owner.entry;
  const xlm = view.entry.xlm;
  const wood = woodLines(t, {
    testnet: PRACTICE,
    campExists: view.campExists,
    minimum: whole(FUNDING_MIN),
    keeps: usd(ENTRY_KEEPS),
    carry: whole(CARRY_MAX),
  });
  return (
    <Sheet
      title={t.addWood}
      {...(view.campExists ? {} : { step: { number: 2, label: t.stepOf(2) } })}
      onClose={p.onClose}
      closeLabel={t.close}
      busy={busy}
    >
      {/* Practice: friendbot is the exchange, so its button comes first. */}
      {PRACTICE && (
        <section className="practice first" aria-label={t.practiceLabel}>
          <button
            type="button"
            className="wb primary"
            disabled={busy}
            onClick={() =>
              void fuel.run(t.askingFriendbot, async (step) => {
                await p.chain.friendbot();
                step(t.readingCamp);
                await p.onRefresh();
              })
            }
          >
            {t.testFuel}
          </button>
          <p className="muted">{t.friendbot}</p>
          <Pending t={t} pending={fuel.pending} error={fuel.error} />
        </section>
      )}
      <Fold when={PRACTICE && !view.campExists} label={t.otherWays}>
        <div role="tablist" className="tabs" aria-label={t.addWood} onKeyDown={arrowChoose}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "exchange"}
            onClick={() => {
              setTab("exchange");
            }}
          >
            XLM
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "wallets"}
            onClick={() => {
              setTab("wallets");
            }}
          >
            {t.otherWallets}
          </button>
        </div>
        {tab === "exchange" ? (
          <>
            <p className="address">{groups(entry)}</p>
            <div className="qr-row">
              <Qr text={entry} label={entry} />
              <CopyButton text={entry} label={t.copy} done={t.copied} />
            </div>
            {PRACTICE && !view.campExists ? (
              <details className="more-info">
                <summary>{t.woodDetails}</summary>
                {wood.map((line) => (
                  <p key={line} className="muted">
                    {line}
                  </p>
                ))}
              </details>
            ) : (
              wood.map((line, i) => (
                <p key={line} className={i === 0 && !view.campExists ? undefined : "muted"}>
                  {line}
                </p>
              ))
            )}
            <p className="muted">{t.entryNotPq}</p>
            <p className="strong" role="status">
              {!view.entry.read
                ? t.cantReach
                : !view.entry.exists || xlm === 0n
                  ? t.waitingXlm
                  : xlm < FUNDING_MIN && !view.campExists
                    ? t.received(usd(xlm), usd(FUNDING_MIN - xlm))
                    : `${t.inEntry}: ${usd(xlm)} XLM`}
            </p>
            {view.held && (view.entry.usdc ?? 0n) > 0n && (
              <>
                <p>{t.heldFor(usd(view.entry.usdc ?? 0n))}</p>
                <button
                  type="button"
                  className="wb"
                  disabled={busy}
                  onClick={() =>
                    void act.run(t.sending, async (step) => {
                      // The user's explicit confirmation ends the exit hold.
                      const r = await p.chain.convertAndSweep(p.camp, view.entry.usdc ?? 0n);
                      if (r.sweep) p.onToast({ text: t.swept, link: tx(r.sweep) });
                      else if (r.skipped === "feeFloat") p.onToast({ text: t.addXlm });
                      else if (r.skipped === "overCap") p.onToast({ text: t.overCap });
                      step(t.readingCamp);
                      await p.onRefresh();
                    })
                  }
                >
                  {t.moveIntoCamp(usd(view.entry.usdc ?? 0n))}
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <p className="address">{groups(p.camp)}</p>
            <div className="qr-row">
              <Qr text={p.camp} label={p.camp} />
              <CopyButton text={p.camp} label={t.copy} done={t.copied} />
            </div>
            <p>
              <WithAddresses text={t.checkEnds(p.camp.slice(0, 4), p.camp.slice(-4))} />
            </p>
            <p className="warn">{t.usdcOnlyHere}</p>
            <p className="muted">{t.varial}</p>
            {PRACTICE && (
              <a className="wb" href={`/gift.html?c=${p.camp}`} target="_blank" rel="noreferrer">
                {t.connect}
              </a>
            )}
          </>
        )}
      </Fold>
      <Pending t={t} pending={act.pending} error={act.error} />
    </Sheet>
  );
}

function describeOutcome(
  o: PracticeOutcome,
  t: T,
  modelId: string | null,
  /** When the pass starts, for a run that found it not in force yet. */
  startDate: string | null,
  /** The NAV the camp's total counts bonds at; null when it cannot be read. */
  nav7: bigint | null,
): Line[] {
  if (o.result === "skipped") {
    // Rule skips carry the rule's cause after `grace_`; one sentence covers them.
    const key = o.reason?.startsWith("grace_") ? "grace" : (o.reason ?? "");
    const why =
      key === "not_yet_valid" && startDate !== null ? t.notYetUntil(startDate) : t.skipReasons[key];
    return [{ text: why === undefined ? t.waiting : t.noBuy(why) }];
  }
  const r = o.record?.record;
  const who =
    r?.decider === "model" ? t.decidedModel(modelId) : t.decidedRule(t.causes[r?.cause ?? ""]);
  const out: Line[] = [];
  if (o.result === "bought") {
    const amount = usdSpent(BigInt(r?.amount ?? "0"));
    const text = r?.kind === "dip" ? t.boughtDip(amount) : t.bought(amount);
    const bought: Line = { text };
    if (o.hash) bought.link = tx(o.hash);
    out.push(bought);
  } else out.push({ text: t.waiting });
  out.push({ text: who });
  if (r?.note) out.push({ text: r.note });
  if (o.result === "bought" && paidOverNav(o, nav7)) out.push({ text: t.overNavNote, note: true });
  return out;
}

/** One question of the pass sheet: its label and a row of chips, one of which is chosen. */
function Choice<V extends string | number>(p: {
  label: string;
  options: readonly (readonly [V, string])[];
  chosen: V;
  disabled: boolean;
  onChoose: (value: V) => void;
}) {
  return (
    <div className="choice">
      <span className="strong">{p.label}</span>
      <div className="chips" role="radiogroup" aria-label={p.label} onKeyDown={arrowChoose}>
        {p.options.map(([value, text]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={p.chosen === value}
            disabled={p.disabled}
            onClick={() => {
              p.onChoose(value);
            }}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What the owner holds for: the keeper sent home, or the pass as the sheet shows it. */
type Wanted =
  | { revoke: true }
  | { revoke: false; plan: Plan; validUntil: number; maxPrice: bigint; renew: boolean };

export function PassSheet(
  p: Common & {
    scene: Scene | null;
    /** Testnet: the app is carrying the first wood into camp; the keeper would find no fuel yet. */
    woodComing: boolean;
  },
) {
  const { t, view } = p;
  const pass = view.keeper;
  const [form, setForm] = useState<PlanForm>(() => formOf(pass));
  // Renewing is what an ended plan, or one in its last week, is opened for.
  const [changing] = useState(
    pass !== null && (pass.state === "ended" || pass.validUntil - view.ledger < PERIOD_WEEK),
  );
  // The dip and the end date are folded for a first plan: no dip and four weeks suit most.
  const [moreOpen] = useState(pass !== null && pass.buys > 1);
  /** The end the owner chose, in days from now; null until one is chosen. */
  const [days, setDays] = useState<number | null>(null);
  const [ceiling, setCeiling] = useState<PassCeiling | null>(null);
  const [ceilingFailed, setCeilingFailed] = useState(false);
  const [ceilingTry, setCeilingTry] = useState(0);
  const [results, setResults] = useState<Line[]>([]);
  // Read from the service's health route.
  const [mode, setMode] = useState<KeeperMode | null>(null);
  const [paused, setPaused] = useState(false);
  const modelId = mode?.model ? mode.id : null;
  // `Buy by rule now`: offered when the service has that route and the model just chose to wait.
  const [ruleRoute, setRuleRoute] = useState(false);
  const [modelWaited, setModelWaited] = useState(false);
  const act = useAction(t, p.onBusy, whenOf(view));
  const signer = useSigner(t, p.chain.worker, view);
  const published = pass?.agentKeyHash === DEPLOYMENT.agent.keyHash;

  // The figure shown before signing; `sign` reads it again at the moment of the hold.
  useEffect(() => {
    let live = true;
    p.chain.defaultCeiling().then(
      (c) => {
        if (!live) return;
        setCeiling(c);
        setCeilingFailed(false);
      },
      () => {
        if (live) setCeilingFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [p.chain, ceilingTry]);
  // A failed read is tried again on the app's next successful poll.
  useEffect(() => {
    if (ceilingFailed) setCeilingTry((n) => n + 1);
    // Only a new poll retries; the flag itself does not.
  }, [view.readAt]);
  useEffect(() => {
    // Whether the hosted keeper has a model to call (the service's health route).
    // Without the service (a static build), nothing is claimed either way.
    void fetchHealth().then((h) => {
      setMode(readKeeperMode(h));
      setPaused(readPaused(h));
      setRuleRoute(offersBuyByRule(h));
    });
  }, []);

  const date = (ledger: number) =>
    fullDate(ledgerDate(ledger, view.ledger, view.ledgerAt, view.pace));
  const ceilingWarning = (warn: "poolOff" | "noNav") =>
    warn === "poolOff" ? t.poolOff : t.poolNoNav;
  const plan = planOfForm(form);
  // When the chain lets this pass buy first; an end date before it is never offered.
  const first = plan === null ? null : firstBuyOf(view, plan, view.ledger);
  // A camp made seconds ago is still being read: that is not a failure until it takes long.
  const reading = plan !== null && first === null;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!reading) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, 15_000);
    return () => {
      clearTimeout(timer);
    };
  }, [reading]);
  const choices = first === null ? [] : endChoices(view.ledger, first.ledger);
  const end = endOf(days, choices, form.period, view.ledger, pass?.validUntil ?? 0);
  const validUntil = end === null ? null : passValidUntil(view.ledger, end);
  const waits = first !== null && first.ledger > view.ledger ? date(first.ledger) : null;
  const renewing = pass !== null && plan !== null && samePlan(plan, pass);
  // What sending the keeper home costs: the earliest a new pass (a daily one) could buy.
  const after =
    pass !== null && view.history !== null
      ? firstPossibleBuy({ ...view.history, current: null }, PERIOD_DAY, view.ledger)
      : 0;
  const newPassFrom = after > view.ledger ? date(after) : null;

  /**
   * A pass, a change or a revoke. A request signed earlier that may still land
   * is finished instead of signing a new one when it is the same action (for a
   * pass: the same plan, end date and price limit as on the sheet); otherwise nothing is signed until it expires. After a failure the camp is
   * read again: when the pass landed after all, that is what is shown.
   */
  const ownerPass = (wanted: Wanted, done: string) =>
    act.run(t.signing, async (step) => {
      const pending = await p.chain.pendingOwnerCall(p.camp);
      if (pending !== null) {
        if (!samePassAction(pending.call, p.camp, wanted)) {
          throw new SheetError(t.errors.waiting(whenOf(view)(pending.expiration)));
        }
        step(t.sending);
        const r = await p.chain.finishPendingOwnerCall(p.camp);
        if (r !== null) p.onToast({ text: done, link: tx(r.hash) });
        step(t.readingCamp);
        await p.onRefresh();
        return;
      }
      let call: ContractCall;
      const notes: string[] = [];
      if (wanted.revoke) {
        call = p.chain.revokeCall(p.camp);
        if (newPassFrom !== null) notes.push(t.newPassWaits(newPassFrom));
      } else {
        step(t.readingPrice);
        // The ceiling of this moment (testnet: after the practice pool is moved back to its target).
        const fresh = await p.chain.signingCeiling();
        setCeiling(fresh);
        const { warn } = fresh;
        const cap = capToSign(wanted.maxPrice, fresh.ceiling);
        if (cap === null) throw new SheetError(t.capChanged(priceCap(fresh.ceiling)));
        // The keeper may have bought since the dates were shown: they are read again, and a pass
        // whose first buy moved, or that would end before it, is not signed.
        const now = await p.chain.signingHistory(p.camp);
        if (first === null || !datesHold(now, wanted, { buys: view.buys, first: first.ledger })) {
          await p.onRefresh();
          throw new SheetError(t.firstBuyMoved);
        }
        call = p.chain.passCall(p.camp, wanted.plan, cap, wanted.validUntil, wanted.renew);
        if (warn !== null) notes.push(ceilingWarning(warn));
        notes.push(firstBuyLine(first));
        step(t.signing);
      }
      let hash = "";
      try {
        await signer.sign({ kind: "pass", camp: p.camp, call, notes }, 1, async () => {
          p.scene?.play("sign");
          hash = (await p.chain.ownerCall(p.camp, call)).hash;
        });
      } catch (error) {
        if (error instanceof AlreadyLandedError || (await passLanded(wanted))) {
          p.onToast({ text: done });
          step(t.readingCamp);
          await p.onRefresh();
          return;
        }
        // The card shows what the chain holds now (another window may have changed the pass).
        await p.onRefresh().catch(() => undefined);
        throw error;
      }
      p.onToast({ text: done, link: tx(hash) });
      step(t.readingCamp);
      await p.onRefresh();
    });

  /** Whether the chain now shows what was asked (a retried or resubmitted request that landed). */
  const passLanded = async (wanted: Wanted): Promise<boolean> => {
    const now = await p.chain.passNow(p.camp).catch(() => undefined);
    if (now === undefined) return false;
    if (wanted.revoke) return pass !== null && now === null;
    if (now === null || !samePlan(now, wanted.plan)) return false;
    if (!samePassEnd(now.validUntil, wanted.validUntil)) return false;
    return (
      pass === null ||
      !samePlan(now, pass) ||
      now.validUntil !== pass.validUntil ||
      now.maxPrice !== pass.maxPrice
    );
  };

  const practice = async (path: KeeperRoute, step: (label: string) => void) => {
    const body = await p.chain.practice<unknown>(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ camp: p.camp }),
    });
    const outcomes = readOutcomes(path, body);
    const starts = pass?.notBefore ?? null;
    const startDate = starts !== null && starts > view.ledger ? date(starts) : null;
    const lines = outcomes.flatMap((o) =>
      describeOutcome(o, t, modelId, startDate, view.nav?.nav7 ?? null),
    );
    setResults(lines.length > 0 ? lines : [{ text: t.ranNothing }]);
    setModelWaited(modelChoseToWait(path, outcomes));
    const bought = outcomes.find((o) => o.result === "bought");
    if (bought) {
      p.scene?.play("buy");
      const line = describeOutcome(bought, t, modelId, null, null)[0];
      if (line) p.onToast(line);
    }
    step(t.readingCamp);
    await p.onRefresh();
  };

  const firstBuyLine = (buy: { ledger: number; dip: boolean }): string =>
    buy.ledger <= view.ledger
      ? t.buyNow(view.buys === 0)
      : buy.dip
        ? t.nextBuyOrDip(date(buy.ledger))
        : t.buyFrom(view.buys === 0, date(buy.ledger));
  const shortDate = (ledger: number) =>
    dayOfMonth(ledgerDate(ledger, view.ledger, view.ledgerAt, view.pace));
  // Without a price, a readable first buy and an end after it, there is nothing to sign.
  const signable = plan !== null && validUntil !== null && ceiling !== null;
  const signPass = (renew: boolean) => {
    if (plan === null || validUntil === null || ceiling === null) return;
    const maxPrice = ceiling.ceiling;
    void ownerPass({ revoke: false, plan, validUntil, maxPrice, renew }, t.granted);
  };

  return (
    <Sheet
      title={pass === null ? t.step2Title : t.pass}
      {...(pass === null && view.buys === 0 ? { step: { number: 3, label: t.stepOf(3) } } : {})}
      onClose={p.onClose}
      closeLabel={t.close}
      busy={act.busy}
    >
      {pass !== null && (
        <div className="card pass-card">
          <h3>{t.passNow}</h3>
          <strong>{planText(pass, t)}</strong>
          <span>{t.paysAtMost(priceCap(pass.maxPrice))}</span>
          {pass.state === "ended" ? (
            <span className="strong">{t.passEnded(date(pass.validUntil))}</span>
          ) : (
            <span>{t.until(date(pass.validUntil))}</span>
          )}
          {pass.state === "notYet" && pass.notBefore !== null && (
            <span className="strong">{t.passStarts(date(pass.notBefore))}</span>
          )}
          {/* The line's room is kept while the health route answers, so nothing below it moves. */}
          <span
            className={mode === null ? "muted unknown" : "muted"}
            aria-hidden={mode === null ? true : undefined}
          >
            {t.keeperMode(mode ?? { model: false, keySet: false })}
          </span>
          {paused && <span className="strong">{t.keeperPaused}</span>}
        </div>
      )}
      <Fold when={pass !== null} label={t.passNext} open={changing}>
        <div className="card pass-card">
          <Choice
            label={t.howOften}
            options={[
              [PERIOD_DAY, t.everyDay],
              [PERIOD_WEEK, t.everyWeek],
              [PERIOD_MONTH, t.everyMonth],
            ]}
            chosen={form.period}
            disabled={act.busy}
            onChoose={(period) => {
              setForm((f) => changed(f, { period }));
            }}
          />
          {form.period === PERIOD_MONTH && <span className="muted">{t.monthly}</span>}
          <Choice
            label={t.howMuch}
            options={[
              ...presets(form.period, form.dip).map((n) => [String(n), `$${String(n)}`] as const),
              ["other", t.otherAmount],
            ]}
            chosen={form.custom === null ? String(form.dollars) : "other"}
            disabled={act.busy}
            onChoose={(n) => {
              setForm((f) =>
                n === "other"
                  ? { ...f, custom: f.custom ?? String(f.dollars) }
                  : { ...f, custom: null, dollars: BigInt(n) },
              );
            }}
          />
          {form.custom !== null && (
            <label className="amount-field">
              <span>{t.otherAmountLabel}</span>
              <span className="dollar">
                $
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={form.custom}
                  disabled={act.busy}
                  aria-invalid={plan === null}
                  aria-describedby="amount-bounds"
                  onChange={(e) => {
                    const custom = e.target.value;
                    setForm((f) => ({ ...f, custom }));
                  }}
                />
              </span>
            </label>
          )}
          {(form.custom !== null || plan === null) && (
            <span id="amount-bounds" className={plan === null ? "warn" : "muted"} role="status">
              {t.amountBounds(
                String(minDollars(form.dip)),
                String(maxDollars(form.period, form.dip)),
              )}
            </span>
          )}
          <details className="more-info" open={moreOpen}>
            <summary>{t.moreOptions}</summary>
            <label className="check switch">
              <input
                type="checkbox"
                role="switch"
                checked={form.dip}
                disabled={act.busy}
                aria-describedby="dip-how"
                onChange={(e) => {
                  const dip = e.target.checked;
                  setForm((f) => changed(f, { dip }));
                }}
              />
              {t.dip}
            </label>
            <span id="dip-how" className="muted">
              {t.dipHow}
              {form.dip && ` ${PRACTICE ? `${t.dipPractice} ` : ""}${t.dipChain}`}
            </span>
            {choices.length > 0 && end !== null && (
              <Choice
                label={t.endsOn}
                options={choices.map(
                  (d) => [d, shortDate(passValidUntil(view.ledger, d))] as const,
                )}
                chosen={end}
                disabled={act.busy}
                onChoose={setDays}
              />
            )}
          </details>
        </div>
        <div className="card pass-card" aria-live="polite">
          <span>
            {ceiling !== null ? (
              view.poolPrice === null ? (
                t.paysAtMost(priceCap(ceiling.ceiling))
              ) : (
                t.paysAtMostNow(priceCap(ceiling.ceiling), usd(view.poolPrice))
              )
            ) : ceilingFailed ? (
              <>
                {t.cantReach}{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setCeilingTry((n) => n + 1);
                  }}
                >
                  {t.retry}
                </button>
              </>
            ) : (
              <span className="bar" role="img" aria-label={t.loading} />
            )}
          </span>
          {ceiling !== null && ceiling.warn !== null && (
            <span className="strong">{ceilingWarning(ceiling.warn)}</span>
          )}
          <span>{t.cantWithdraw}</span>
          {plan !== null &&
            (first === null ? (
              <span className={slow ? "warn" : "muted"} role="status">
                {slow ? t.firstBuyUnknown : t.firstBuyReading}
              </span>
            ) : (
              <>
                {/* Always a line here, as while the date is read: nothing below it moves. */}
                <span className={waits === null ? "muted" : "strong"}>{firstBuyLine(first)}</span>
                {waits !== null && pass?.period !== plan.period && (
                  <span className="muted">{t.firstBuyWhy}</span>
                )}
                {pass?.period !== plan.period &&
                  validUntil !== null &&
                  mostlyWaits(view.ledger, first.ledger, validUntil) && (
                    <span className="strong">
                      {t.mostlyWaits(date(first.ledger), date(validUntil))}
                    </span>
                  )}
                {end === null && <span className="warn">{t.noEndLeft}</span>}
              </>
            ))}
          {pass === null && (
            <>
              {/* The fixed rule needs no line here: the plan is what it follows. */}
              {mode?.model === true && <span className="muted">{t.keeperMode(mode)}</span>}
              {paused && <span className="strong">{t.keeperPaused}</span>}
            </>
          )}
        </div>
        <HoldButton
          label={pass === null ? t.holdToSign : renewing ? t.renew : t.change}
          hint={t.keepHolding}
          pinned={
            <strong aria-live="polite">
              {plan !== null && planText(plan, t)}
              {plan !== null && validUntil !== null && t.untilToo(date(validUntil))}
            </strong>
          }
          // Signing waits until a read shows the camp: right after the deploy the RPC can lag behind it.
          disabled={act.busy || !view.campExists || !signable}
          onHold={() => {
            signPass(pass !== null);
          }}
        />
      </Fold>
      {pass !== null && (
        <>
          <HoldButton
            label={t.sendHome}
            hint={t.keepHolding}
            stop
            disabled={act.busy}
            onHold={() => void ownerPass({ revoke: true }, t.sentHome)}
          />
          {newPassFrom !== null && <p className="muted">{t.newPassWaits(newPassFrom)}</p>}
        </>
      )}
      {PRACTICE && pass && published && (
        <section className="practice" aria-label={t.practiceLabel}>
          <h3>{t.practiceLabel}</h3>
          <button
            type="button"
            className="wb"
            disabled={act.busy || p.woodComing}
            onClick={() => void act.run(t.keeperRunning, (step) => practice("run-keeper", step))}
          >
            {t.runKeeper}
          </button>
          {p.woodComing && <p className="muted">{t.woodComing}</p>}
          {ruleRoute && modelWaited && (
            <button
              type="button"
              className="wb"
              disabled={act.busy}
              onClick={() =>
                void act.run(t.keeperRunning, async (step) => {
                  try {
                    await practice("buy-by-rule", step);
                  } catch (e) {
                    // A refusal ends this offer: the button and the earlier run's lines go.
                    setModelWaited(false);
                    setResults([]);
                    throw e;
                  }
                })
              }
            >
              {t.buyByRule}
            </button>
          )}
          <button
            type="button"
            className="wb"
            disabled={act.busy}
            onClick={() =>
              void act.run(t.simulating, async () => {
                const rogue = describeRogue(
                  readRogue(
                    await p.chain.practice<unknown>("rogue", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ camp: p.camp }),
                    }),
                  ),
                  t,
                  controlLink(p.camp),
                );
                setResults(rogue.lines);
                // The lanterns flare and `Rejected` shows only when every request was refused.
                if (rogue.allRefused) {
                  p.scene?.play("deflect");
                  p.onToast({ text: `${t.rogue}: ${t.rejectedShort}` });
                } else p.onToast({ text: rogue.summary });
              })
            }
          >
            {t.rogueTry}
          </button>
          <Results lines={results} follow />
          {results.length > 0 && !act.busy && <TellUs t={t} />}
        </section>
      )}
      <Pending t={t} pending={act.pending} error={act.error} />
      {signer.element}
    </Sheet>
  );
}

/** Shows XLM amounts (7 decimals) like dollars: two decimals, rounded down. */
const xlm = usd;

export function TakeOutSheet(
  p: Common & {
    scene: Scene | null;
    sendOnly?: boolean;
    /** Called before money leaves: the app sweeps nothing more this session. */
    onTakeOut: () => void;
  },
) {
  const { t, view } = p;
  // Money of an earlier take-out: the only thing left to do with it is to send it on.
  const waiting = takenOut(view);
  const [toExchange, setToExchange] = useState(PRACTICE || p.sendOnly === true || waiting !== null);
  const [dest, setDest] = useState(PRACTICE ? (DEPLOYMENT.exchange?.address ?? "") : "");
  const [memo, setMemo] = useState("");
  const [noMemo, setNoMemo] = useState(false);
  const [asXlm, setAsXlm] = useState(true);
  const [asUsdc, setAsUsdc] = useState(true);
  // The plan the sheet shows is the plan that is signed.
  const [plan, setPlan] = useState<TakeOutPlan | null>(null);
  // Why there is no plan; a refusal (`final`) is the camp's state, not the network's.
  const [noPlan, setNoPlan] = useState<QuoteFailure | null>(null);
  const [planTry, setPlanTry] = useState(0);
  // Bonds in the entry wallet, from its live balance, in any session (also after a reload).
  const [read, setRead] = useState<EntryBondOffer | null>(null);
  // The offer as a hold began on it: a price read meanwhile does not change what is held for.
  const [held, setHeld] = useState<EntryBondOffer | null>(null);
  const [preview, setPreview] = useState<ExchangeSendPreview | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const act = useAction(t, p.onBusy, whenOf(view));
  const signer = useSigner(t, p.chain.worker, view);
  // Less than a cent of each is not worth an owner signature (one of 1,024).
  const inCamp = view.campExists && (view.bonds >= DUST || view.fuel >= DUST);
  const entryBonds = view.entry.ustry ?? 0n;
  const { chain, camp } = p;
  const form = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (p.sendOnly) form.current?.scrollIntoView({ block: "start" });
  }, [p.sendOnly]);

  useEffect(() => {
    setPlan(null);
    // A refusal stays on the sheet while the camp is asked again.
    setNoPlan((last) => (last?.final === true ? last : null));
    if (!inCamp) return;
    let live = true;
    chain.quoteTakeOut(camp, asUsdc).then(
      (next) => {
        if (!live) return;
        setPlan(next);
        setNoPlan(null);
      },
      (error: unknown) => {
        if (live) setNoPlan(quoteFailure(error, t.errors));
      },
    );
    return () => {
      live = false;
    };
  }, [chain, camp, inCamp, asUsdc, view.bonds, view.fuel, planTry, t]);
  // A failed quote is tried again on the app's next successful poll.
  useEffect(() => {
    if (noPlan !== null) setPlanTry((n) => n + 1);
    // Only a new poll retries; the flag itself does not.
  }, [view.readAt]);

  useEffect(() => {
    if (entryBonds === 0n) {
      setRead(null);
      return;
    }
    let live = true;
    chain.entryBondOffer().then(
      (o) => {
        if (live) setRead(o);
      },
      () => {
        if (live) setRead((last) => last && { ...last, unread: true });
      },
    );
    return () => {
      live = false;
    };
  }, [chain, entryBonds, view.readAt]);

  // What a send to the exchange moves and leaves, from the entry wallet's balances now.
  useEffect(() => {
    if (!toExchange || !view.entry.read) {
      setPreview(null);
      return;
    }
    let live = true;
    chain.previewExchangeSend(asXlm).then(
      (next) => {
        if (live) setPreview(next);
      },
      () => {
        if (live) setPreview(null);
      },
    );
    return () => {
      live = false;
    };
  }, [chain, toExchange, asXlm, view.entry.read, view.entry.xlm, view.entry.usdc]);

  const memoShown = noMemo ? null : memoLabel(memo, t);
  const sendLines = (forTakeOut: boolean): string[] => {
    if (preview === null) return [];
    const out: string[] = [];
    let margin: string | null = null;
    if (forTakeOut) {
      if (preview.anything)
        out.push(t.alsoFromEntry(xlm(preview.sent.xlm), usd(preview.sent.usdc)));
      out.push(t.plusTakeOut);
      const usdcComing = plan !== null && (plan.fuel > 0n || plan.sell);
      if (asXlm && (usdcComing || preview.sent.usdc > 0n)) {
        out.push(t.convertedOnTheWay);
        margin = t.staysMarginLater;
      }
    } else if (!preview.anything) {
      return [t.nothingToSend];
    } else if (asXlm) {
      out.push(t.reachesXlm(xlm(preview.reaches.xlm)));
      if (preview.stays.surplus >= DUST) margin = t.staysMargin(xlm(preview.stays.surplus));
    } else {
      out.push(t.reachesBoth(xlm(preview.reaches.xlm), usd(preview.reaches.usdc)));
    }
    out.push(t.staysXlm(xlm(preview.stays.xlm)));
    if (margin !== null) out.push(margin);
    return out;
  };

  /** A landed transaction: on the sheet now and in the proof board's receipts. */
  const landed = (done: Line[], line: Line) => {
    done.push(line);
    setLines([...done]);
    if (line.link !== undefined) p.onReceipt({ text: line.text, link: line.link });
  };

  const send = async (done: Line[]) => {
    const to = short(dest.trim());
    let r: Awaited<ReturnType<CampChain["sendToExchange"]>>;
    try {
      r = await chain.sendToExchange(dest, memo, noMemo, asXlm);
    } catch (error) {
      if (error instanceof NothingToSendError) throw error;
      if (sendNotLanded(error)) {
        // Stellar refused it or it was stopped before sending: the money is in the entry wallet.
        done.push({ text: t.inEntry });
        setLines([...done]);
        await p.onRefresh();
        throw new SheetError(`${errorText(error, t.errors)} ${t.sendFailedKept}`, {
          cause: error,
        });
      }
      // No answer: the send may have landed. The ledger says which, once Horizon has it.
      const hash = error instanceof MaybeLandedError ? error.hash : null;
      const found = hash === null ? null : await chain.landedAfterAll(hash);
      await p.onRefresh().catch(() => undefined);
      if (hash !== null && found === true) {
        landed(done, { text: t.sentNoReply(to, memoShown), link: tx(hash) });
        return;
      }
      setLines([...done]);
      throw new SheetError(found === false ? t.sendFailedKept : t.sendMaybe, { cause: error });
    }
    const usdcSent = usd(r.sent.usdc);
    const text =
      asXlm && r.sent.usdc > 0n
        ? t.sentAsXlm(xlm(r.paid.xlm), usdcSent, to, memoShown)
        : t.sentToExchange(xlm(r.paid.xlm), usdcSent, to, memoShown);
    landed(done, { text, link: tx(r.hash) });
  };

  const go = () =>
    act.run(t.signing, async (step) => {
      if (plan === null) return;
      // The address and memo, and that the address exists and can take the send, are
      // checked before anything leaves the camp.
      if (toExchange) await chain.checkExchangeSend(dest, memo, noMemo, asXlm);
      // The sale minimum of this moment: when the price fell since the sheet was read, the
      // new figure is shown and nothing is signed until the owner holds again.
      if (plan.sell && plan.atLeast !== null) {
        const fresh = await chain.quoteTakeOut(camp, true);
        if (fresh.atLeast !== null && fresh.atLeast < plan.atLeast) {
          setPlan(fresh);
          throw new SheetError(t.priceChanged(usd(fresh.atLeast)));
        }
      }
      p.onTakeOut();
      const notes = toExchange ? sendLines(true) : [];
      const done: Line[] = [];
      let finished = false;
      try {
        await signer.sign(
          {
            kind: "takeout",
            camp,
            entry: chain.owner.entry,
            plan,
            exchange: toExchange ? { destination: dest, memo: memoShown } : null,
            notes,
          },
          plan.signatures,
          async () => {
            p.scene?.play("sign");
            await chain.takeOut(camp, plan, (s) => {
              if (s.step !== "sale") {
                landed(done, {
                  text:
                    s.step === "bonds"
                      ? t.leavesCamp(usd(plan.bonds))
                      : t.fuelLeaves(usd(plan.fuel)),
                  link: tx(s.hash),
                });
              } else if (s.sale.sold) {
                landed(done, { text: t.soldAtLeast(usd(s.sale.minimum)), link: tx(s.sale.hash) });
              } else {
                landed(done, {
                  text: s.sale.reason === "unknown" ? t.saleUnknown : t.keptWhere(BOND),
                });
              }
            });
          },
        );
        finished = true;
      } finally {
        // A step that failed after others landed: the lines above say what moved.
        if (!finished && done.length > 0) {
          setLines([...done, { text: t.partlyDone, note: true }]);
          await p.onRefresh();
        }
      }
      step(t.sending);
      p.scene?.play("sled");
      if (toExchange) await send(done);
      else done.push({ text: t.inEntryNext });
      await finish(done, step);
    });

  /**
   * Ends a take-out: one line counts the linked transactions, also shown over the camp. The
   * account is read first, so "Done" never stands beside the old balance.
   */
  const finish = async (done: Line[], step: (label: string) => void) => {
    step(t.readingCamp);
    await p.onRefresh();
    const linked = done.filter((l) => l.link !== undefined).length;
    setLines([...done, { text: t.doneLinked(linked), note: true }]);
    p.onToast({ text: t.doneCount(linked) });
  };

  const sendOnly = () =>
    act.run(t.sending, async (step) => {
      await chain.checkExchangeSend(dest, memo, noMemo, asXlm);
      p.onTakeOut();
      const done: Line[] = [];
      await send(done);
      await finish(done, step);
    });

  const sellNow = (at: SaleOffer) =>
    act.run(t.sending, async (step) => {
      const r = await chain.sellNow(at);
      const done: Line[] = [];
      if (r.sold) landed(done, { text: t.soldAtLeast(usd(r.minimum)), link: tx(r.hash) });
      else if (r.reason === "unknown") landed(done, { text: t.saleUnknown });
      else if (r.reason === "price") landed(done, { text: t.belowMinimum(BOND) });
      else throw new SheetError(errorText(new Error(r.error ?? "failed"), t.errors));
      step(t.readingCamp);
      await p.onRefresh();
    });

  const moveBack = () =>
    act.run(t.sending, async (step) => {
      const r = await chain.moveBondsToCamp(camp);
      landed([], { text: t.movedBack(usd(r.bonds)), link: tx(r.hash) });
      step(t.readingCamp);
      await p.onRefresh();
    });

  const showTakeOut = inCamp && p.sendOnly !== true;
  const sale = held ?? read;
  const offer = sale?.offer ?? null;
  const atNav = offer === null ? null : offerAtNav(offer, view.nav?.nav7 ?? null);
  return (
    <Sheet title={t.takeOut} onClose={p.onClose} closeLabel={t.close} busy={act.busy}>
      {entryBonds > 0n && (
        <div className="card">
          <strong>{t.entryBonds(usd(entryBonds), BOND_NAME)}</strong>
          <span className="muted">{t.entryNotPq}</span>
          {atNav !== null && <span>{t.bondsWorth(usd(atNav.worth))}</span>}
          {atNav?.below === true && <span className="warn">{t.offerBelowNav}</span>}
          {offer !== null && atNav === null && <span className="warn">{t.offerNoNav}</span>}
          {sale !== null && offer === null && <span>{t.noOffer}</span>}
          {offer !== null && sale?.unread === true && <span className="warn">{t.offerUnread}</span>}
          <div className="row two">
            <HoldButton
              label={t.holdToSell(offer === null ? "…" : usd(offer.atLeast))}
              hint={t.keepHolding}
              disabled={act.busy || offer === null}
              onPress={(down) => {
                setHeld(down ? read : null);
              }}
              onHold={() => offer && void sellNow(offer)}
            />
            {view.campExists && (
              <button
                type="button"
                className="wb"
                disabled={act.busy}
                onClick={() => void moveBack()}
              >
                {t.moveBack}
              </button>
            )}
          </div>
        </div>
      )}
      {showTakeOut && (
        <div className="card">
          <h3 id="leaves-as">{t.leavesAs}</h3>
          <div
            className="chips"
            role="radiogroup"
            aria-labelledby="leaves-as"
            onKeyDown={arrowChoose}
          >
            <button
              type="button"
              role="radio"
              aria-checked={asUsdc}
              disabled={act.busy}
              onClick={() => {
                setAsUsdc(true);
              }}
            >
              {t.asUsdc}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!asUsdc}
              disabled={act.busy}
              onClick={() => {
                setAsUsdc(false);
              }}
            >
              {t.asBond(BOND)}
            </button>
          </div>
          {plan === null &&
            (noPlan?.final === true ? (
              <span>{noPlan.text}</span>
            ) : noPlan !== null ? (
              <span>
                {noPlan.text}{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setPlanTry((n) => n + 1);
                  }}
                >
                  {t.retry}
                </button>
              </span>
            ) : (
              <span className="bar" role="img" aria-label={t.loading} />
            ))}
          {plan !== null && plan.bonds > 0n && <span>{t.leavesCamp(usd(plan.bonds))}</span>}
          {plan?.sell && plan.atLeast !== null && <span>{t.soldAtLeast(usd(plan.atLeast))}</span>}
          {plan?.sell && plan.atLeast === null && (
            <span className="muted">{t.noSaleWithoutTap}</span>
          )}
          {plan !== null && plan.bonds > 0n && !asUsdc && (
            <span className="muted">{t.bondsStay}</span>
          )}
          {plan !== null && plan.fuel > 0n && <span>{t.fuelLeaves(usd(plan.fuel))}</span>}
          {plan !== null && plan.frozen.bonds > 0n && (
            <span>{t.bondsFrozen(usd(plan.frozen.bonds))}</span>
          )}
          {plan !== null && plan.frozen.fuel > 0n && (
            <span>{t.usdcFrozen(usd(plan.frozen.fuel))}</span>
          )}
          {plan !== null && plan.signatures > 1 && <span className="muted">{t.twoSignatures}</span>}
        </div>
      )}
      {view.campExists && !inCamp && p.sendOnly !== true && entryBonds === 0n && (
        <p className="strong">
          {waiting === null ? t.nothingToTakeOut : t.inEntryNow(usd(waiting))}
        </p>
      )}
      {p.sendOnly !== true && (
        <label className="check">
          <input
            type="checkbox"
            checked={toExchange}
            disabled={act.busy}
            onChange={(e) => {
              setToExchange(e.target.checked);
            }}
          />
          {t.toExchange}
        </label>
      )}
      {toExchange && (
        <div className="form" ref={form}>
          <label>
            {t.exchangeAddress}
            <input
              className="addr"
              value={dest}
              disabled={act.busy}
              onChange={(e) => {
                setDest(e.target.value);
              }}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          {PRACTICE && DEPLOYMENT.exchange && <p className="muted">{DEPLOYMENT.exchange.label}</p>}
          <label>
            {t.memo}
            <input
              value={memo}
              disabled={noMemo || act.busy}
              onChange={(e) => {
                setMemo(e.target.value);
              }}
              inputMode="numeric"
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={noMemo}
              disabled={act.busy}
              onChange={(e) => {
                setNoMemo(e.target.checked);
              }}
            />
            {t.noMemo}
          </label>
          <p className="muted">{t.memoWarn}</p>
          <h3 id="reaches-as">{t.reachesAs}</h3>
          <div
            className="chips"
            role="radiogroup"
            aria-labelledby="reaches-as"
            onKeyDown={arrowChoose}
          >
            <button
              type="button"
              role="radio"
              aria-checked={asXlm}
              disabled={act.busy}
              onClick={() => {
                setAsXlm(true);
              }}
            >
              {t.asXlm}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!asXlm}
              disabled={act.busy}
              onClick={() => {
                setAsXlm(false);
              }}
            >
              {t.asUsdc}
            </button>
          </div>
          {!asXlm && <p className="muted">{t.usdcOnly}</p>}
          {showTakeOut ? (
            // Every one of these lines is on the signing sheet too, before anything moves.
            <details className="more-info">
              <summary>{t.whereItGoes}</summary>
              <ul className="card lines">
                {sendLines(true).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </details>
          ) : (
            <ul className="card lines">
              {sendLines(false).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="muted">{t.viaEntry}</p>
      {showTakeOut ? (
        <HoldButton
          label={t.holdToSign}
          hint={t.keepHolding}
          pinned={null}
          disabled={act.busy || plan === null || (toExchange && dest.trim() === "")}
          onHold={() => void go()}
        />
      ) : (
        toExchange && (
          // A send moves money away: a hold, like every other money movement, with its amounts above.
          <HoldButton
            label={t.holdToSend}
            hint={t.keepHolding}
            pinned={null}
            disabled={act.busy || dest.trim() === "" || preview === null || !preview.anything}
            onHold={() => void sendOnly()}
          />
        )
      )}
      <Results lines={lines} follow />
      {PRACTICE && lines.length > 0 && !act.busy && <TellUs t={t} />}
      <Pending t={t} pending={act.pending} error={act.error} />
      {signer.element}
    </Sheet>
  );
}

type Section = "proof" | "risk" | "restore" | "network" | "save";

export function MenuSheet(p: {
  t: T;
  view: CampView | null;
  chain: CampChain | null;
  receipts: Line[];
  /** The app deploys or carries wood in with the open key: no other key is opened now. */
  moving: boolean;
  onClose: () => void;
  onRestore: (file: File) => void;
  /** Downloads the key file again when the PIN is right; the error to show, or null. */
  onSaveKey: (pin: string) => Promise<string | null>;
}) {
  const { t } = p;
  const [section, setSection] = useState<Section | null>(null);
  const item = (s: Section, label: string, wide = false) => (
    <button
      type="button"
      className={wide ? "wide" : undefined}
      aria-pressed={section === s}
      onClick={() => {
        setSection(section === s ? null : s);
      }}
    >
      {label}
    </button>
  );
  return (
    <Sheet title={t.menu} onClose={p.onClose} closeLabel={t.close}>
      <nav className="menu" aria-label={t.menu}>
        {item("proof", t.proof)}
        {item("risk", t.riskMenu)}
        {item("restore", t.restore)}
        {item("network", t.networkMenu)}
        {item("save", t.saveAgain, true)}
        <a href={OTHER_SITE} aria-label={t.otherSiteHint}>
          {t.otherSite} <span aria-hidden="true">›</span>
        </a>
        <a href={FEEDBACK} target="_blank" rel="noreferrer">
          {t.feedback} <span aria-hidden="true">›</span>
        </a>
      </nav>
      {section === "proof" && <Proof t={t} view={p.view} chain={p.chain} receipts={p.receipts} />}
      {section === "risk" && (PRACTICE ? <RiskList t={t} /> : <RealMoney t={t} />)}
      {section === "restore" && (
        <div className="card">
          <p>{p.moving ? t.restoreWait : t.restoreHint}</p>
          <label className="wb file" aria-disabled={p.moving}>
            {t.openWithKey}
            <input
              type="file"
              disabled={p.moving}
              accept="application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) p.onRestore(f);
              }}
            />
          </label>
        </div>
      )}
      {section === "save" && <SaveKey t={t} onSaveKey={p.onSaveKey} />}
      {section === "network" && (
        <div className="card">
          <strong>{NETWORK_LABEL}</strong>
          <p>{PRACTICE ? t.networkTest : NETWORK === "mainnet" ? t.networkMain : NETWORK_LABEL}</p>
          <a href={EXPLORER} target="_blank" rel="noreferrer">
            stellar.expert · {NETWORK}
          </a>
        </div>
      )}
    </Sheet>
  );
}

/** The key file again, behind the PIN: the words go to the file, never to the screen. */
function SaveKey(p: { t: T; onSaveKey: (pin: string) => Promise<string | null> }) {
  const { t } = p;
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(0);
  const line = useRef<HTMLDivElement>(null);
  // On a phone the answer is under the fold.
  useEffect(() => {
    if (error !== null || saved > 0) line.current?.scrollIntoView({ block: "nearest" });
  }, [error, saved]);
  return (
    <div className="card">
      <p>
        {t.saveKey1} {t.deviceCopy}
      </p>
      <p className="strong">{t.saveKey2}</p>
      <h3>{t.enterPin}</h3>
      <PinForm
        // A saved file empties the field.
        key={saved}
        t={t}
        label={t.enterPin}
        action={t.saveFile}
        error={error}
        onPin={(pin) => {
          setError(null);
          void p.onSaveKey(pin).then((failure) => {
            setError(failure);
            if (failure === null) setSaved((n) => n + 1);
          });
        }}
      />
      <div ref={line} className="pending" role="status" aria-live="polite">
        {error === null && saved > 0 && t.savedAgain}
        {error !== null && (
          <span className="warn" role="alert">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * What an owner reads before making a camp with real money, and later under
 * `Risk`: the limits first, then how much XLM to send and what it pays for.
 */
function RiskList(props: { t: T }) {
  const { t } = props;
  return (
    <ul className="card risk">
      <li>{t.risk1}</li>
      <li>{t.risk2}</li>
      <li>{t.risk3}</li>
      <li>{t.risk4}</li>
      <li>{t.entryNotPq}</li>
    </ul>
  );
}

/**
 * The proof board, in the README's three claims: the owner key, the keeper's
 * bounds, the asset. Each row is a live read of this camp, a link to a
 * contract or transaction, or a value from the deployment record; the
 * hosted keeper's mode and last run and the deployed commit come from
 * /healthz and show only when it says.
 */
function Proof(p: { t: T; view: CampView | null; chain: CampChain | null; receipts: Line[] }) {
  const { t, view, chain } = p;
  const [stats, setStats] = useState<{
    buys: number;
    usdcIn: bigint;
    lastBuyLedger: number;
  } | null>(null);
  useEffect(() => {
    if (!chain || !view?.campExists) return;
    void chain.guardStats(view.camp).then(setStats, () => undefined);
  }, [chain, view?.campExists, view?.camp, view?.buys]);
  const [health, setHealth] = useState<unknown>(null);
  useEffect(() => {
    void fetchHealth().then(setHealth);
  }, []);
  const loop = readLastLoop(health);
  const mode = readKeeperMode(health);
  const commit = readCommit(health);
  const wait = <span className="bar" role="img" aria-label={t.loading} />;
  const link = (id: string) => (
    <a href={contract(id)} target="_blank" rel="noreferrer">
      {groups(id)}
    </a>
  );
  const { contracts, assets } = DEPLOYMENT;
  return (
    <div className="proof">
      <p>
        {PRACTICE ? t.checkAll : t.checkAllMain}{" "}
        <a href={REPOSITORY} target="_blank" rel="noreferrer">
          {PRACTICE ? "npm run proof" : `npx tsx scripts/check-deployment.ts ${NETWORK}`}
        </a>{" "}
        {t.inRepository}
        {commit !== null && (
          <>
            {" · "}
            {t.builtFrom}{" "}
            <a href={`${REPOSITORY}/commit/${commit}`} target="_blank" rel="noreferrer">
              {commit.slice(0, 7)}
            </a>
          </>
        )}
      </p>
      {view?.campExists && (
        <section className="card" aria-label={t.proofLive}>
          <h3>{t.proofLive}</h3>
          <dl>
            <Row k={t.campLabel}>{link(view.camp)}</Row>
          </dl>
          <p className="muted">{t.receipts}</p>
          {p.receipts.length === 0 ? <p>{t.noReceipts}</p> : <Results lines={p.receipts} />}
        </section>
      )}
      <section className="card" aria-label={t.ownerGroup}>
        <h3>{t.ownerGroup}</h3>
        <dl>
          <Row k={t.mldsaVerifier}>{link(contracts.mldsaVerifier)}</Row>
          <Row k={t.lmsVerifier}>{link(contracts.lmsVerifier)}</Row>
          {view?.campExists && <Row k="LMS">{t.leavesUsed(view.nextLeaf)}</Row>}
        </dl>
        {PRACTICE && <p className="muted">{t.ownerCheck}</p>}
      </section>
      <section className="card" aria-label={t.keeperGroup}>
        <h3>{t.keeperGroup}</h3>
        <dl>
          <Row k={t.swapGuard}>{link(contracts.swapGuard)}</Row>
          <Row k={t.spendingLimit}>{link(contracts.spendingLimit)}</Row>
          <Row k={t.poolLabel}>{link(DEPLOYMENT.pool.address)}</Row>
          {view?.keeper && (
            <Row k={t.passInForce}>
              {planText(view.keeper, t)} · {t.paysAtMost(priceCap(view.keeper.maxPrice))}
            </Row>
          )}
          {view?.campExists && (
            <>
              <Row k={t.buysLabel}>{stats === null ? wait : String(stats.buys)}</Row>
              <Row k={t.spentLabel}>{stats === null ? wait : `$${usdSpent(stats.usdcIn)}`}</Row>
              <Row k={t.lastBuyLabel}>
                {stats === null ? (
                  wait
                ) : stats.lastBuyLedger > 0 ? (
                  <a
                    href={`${EXPLORER}/ledger/${String(stats.lastBuyLedger)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.lastBuy(stats.lastBuyLedger)}
                  </a>
                ) : (
                  t.lastBuy(0)
                )}
              </Row>
            </>
          )}
          <Row k={t.keeperKey} hash>
            {DEPLOYMENT.agent.keyHash}
          </Row>
          {mode !== null && (
            <Row k={t.hostedKeeper}>
              {t.keeperMode(mode)}
              {readPaused(health) && ` · ${t.keeperPaused}`}
            </Row>
          )}
          {loop?.finished && (
            <>
              <Row k={t.loopFinished}>{t.loopUtc(loop.finished.finishedAt)}</Row>
              <Row k={t.loopBought}>{String(loop.finished.bought)}</Row>
              <Row k={t.loopWaited}>{String(loop.finished.waited)}</Row>
              {skippedInWords(loop.finished.skipped, t).map(([why, n]) => (
                <Row key={why} k={t.loopSkipped(why)}>
                  {String(n)}
                </Row>
              ))}
            </>
          )}
        </dl>
        {loop?.finished === null && <p>{t.loopNone}</p>}
        {loop?.finished?.failed === true && <p>{t.loopFailed}</p>}
        {loop?.running === true && <p>{t.loopRunning}</p>}
      </section>
      <section className="card" aria-label={t.assetGroup}>
        <h3>{t.assetGroup}</h3>
        {PRACTICE && <p>{t.standInsLine(BOND)}</p>}
        <dl>
          <Row k={BOND}>{link(assets.ustry)}</Row>
          <Row k="USDC">{link(assets.usdc)}</Row>
          <Row k={t.navLine}>
            {view?.nav
              ? `${nav5(view.nav.nav7)} · ${new Date(view.nav.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`
              : t.navUnavailable}
          </Row>
        </dl>
      </section>
      <section className="card" aria-label={t.buildGroup}>
        <h3>{t.buildGroup}</h3>
        <dl>
          <Row k={t.factory}>{link(contracts.factory)}</Row>
        </dl>
        <a href={`${REPOSITORY}/blob/main/wasm/SHA256SUMS`} target="_blank" rel="noreferrer">
          {t.wasmSums}
        </a>
        <dl>
          {Object.entries(DEPLOYMENT.wasm).map(([k, v]) => (
            <Row key={k} k={k} hash>
              {v}
            </Row>
          ))}
        </dl>
      </section>
      <section className="card" aria-label={t.unfinished}>
        <h3>{t.unfinished}</h3>
        <ul>
          <li>{t.notAudited}</li>
          <li>{t.noDecisionList}</li>
          {PRACTICE && <li>{t.noMainnetIds}</li>}
          <li>{t.noRegistryNames}</li>
          {PRACTICE && !wallets.wallets.some((w) => w.tested) && <li>{t.noWalletTested}</li>}
        </ul>
      </section>
    </div>
  );
}

/** Skip counts by reason in words; reasons this page has no words for are counted together. */
function skippedInWords(skipped: [string, number][], t: T): [string, number][] {
  const words = new Map<string, number>();
  for (const [reason, n] of skipped) {
    const why = t.skipReasons[reason] ?? t.loopOther;
    words.set(why, (words.get(why) ?? 0) + n);
  }
  return [...words].sort((a, b) => b[1] - a[1]);
}

function Row(props: { k: string; hash?: boolean; children: ReactNode }) {
  return (
    <div>
      <dt>{props.k}</dt>
      <dd className={props.hash ? "hash" : undefined}>{props.children}</dd>
    </div>
  );
}

/** A 7-decimal price with five decimals, in integers. */
function nav5(v: bigint): string {
  const s = v.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7, -2)}`;
}
