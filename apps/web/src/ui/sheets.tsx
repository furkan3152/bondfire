/** The sheets: Add wood, Keeper's pass, Take out, and the menu (SPEC 5.2). */
import type { SaleOffer, TakeOutPlan } from "@bondfire/core/entry";
import { useEffect, useRef, useState, type ReactNode } from "react";

import wallets from "../../../../config/wallets.json";
import type { CampChain } from "../chain/camp.ts";
import { FUNDING_MIN, UNIT, type CampView } from "../chain/constants.ts";
import { BOND, DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK, REPOSITORY } from "../env.ts";
import type { Scene } from "../scene/scene.ts";
import {
  CopyButton,
  HoldButton,
  Sheet,
  groups,
  oneLine,
  short,
  usd,
  type Toast,
} from "./common.tsx";
import {
  PracticeFailure,
  PracticeRefusal,
  modelChoseToWait,
  offersBuyByRule,
  practiceErrorText,
  describeRogue,
  fetchHealth,
  readCommit,
  readKeeperMode,
  readOutcomes,
  readLastLoop,
  readRogue,
  type KeeperMode,
  type KeeperRoute,
  type PracticeOutcome,
  type RogueControl,
} from "./practice.ts";
import { Qr } from "./qr.tsx";
import { useSigner } from "./sign.tsx";
import type { T } from "./strings.ts";

interface Common {
  t: T;
  chain: CampChain;
  camp: string;
  view: CampView;
  onClose: () => void;
  onToast: (t: Toast) => void;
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

/**
 * Runs an action with the pending line of SPEC 5.2 and a one-line error. The
 * line names what is going on (`label`); the task moves it on with `step`,
 * so a wait after the receipt (re-reading the camp) is not shown as a send.
 */
function useAction(t: T, onBusy: (busy: boolean) => void) {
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
        setPending((p) => p && { ...p, label: next });
      });
    } catch (e) {
      setError(
        e instanceof PracticeRefusal || e instanceof PracticeFailure
          ? practiceErrorText(e, t)
          : oneLine(e, t.cantReach),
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
  return (
    <div className="pending" role="status" aria-live="polite">
      {props.pending && (props.pending.slow ? props.t.stillWorking : props.pending.label)}
      {props.error && (
        <span className="warn" role="alert">
          {props.error}
        </span>
      )}
    </div>
  );
}

/** Result lines; `follow` brings new lines into view (an action's receipt, not the proof board's list). */
function Results(props: { lines: Line[]; follow?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  // New result lines come into view: a judge sees the receipt, not only the animation.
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
              {l.text}
            </a>
          ) : (
            l.text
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

export function AddWoodSheet(p: Common) {
  const { t, view } = p;
  const [tab, setTab] = useState<"exchange" | "wallets">("exchange");
  const act = useAction(t, p.onBusy);
  const entry = p.chain.owner.entry;
  const xlm = view.entry.xlm;
  return (
    <Sheet title={t.addWood} onClose={p.onClose} closeLabel={t.close}>
      <div role="tablist" className="tabs" aria-label={t.addWood}>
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
          {/* Testnet: friendbot is the exchange, so its button comes before the address. */}
          {IS_TESTNET && (
            <section className="practice first" aria-label={t.practiceLabel}>
              <h3>{t.practiceLabel}</h3>
              <button
                type="button"
                className="wb"
                disabled={act.busy}
                onClick={() =>
                  void act.run(t.askingFriendbot, async (step) => {
                    await p.chain.friendbot();
                    p.onToast({ text: t.friendbot });
                    step(t.readingCamp);
                    await p.onRefresh();
                  })
                }
              >
                {t.testFuel}
              </button>
              <p className="muted">{t.friendbot}</p>
            </section>
          )}
          <p className="address">{groups(entry)}</p>
          <div className="qr-row">
            <Qr text={entry} label={entry} />
            <CopyButton text={entry} label={t.copy} done={t.copied} />
          </div>
          <p>{t.sendAtLeast(usd(FUNDING_MIN))}</p>
          <p className="muted">{t.entryNotPq}</p>
          <p className="strong" role="status">
            {!view.entry.exists || xlm === 0n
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
                disabled={act.busy}
                onClick={() =>
                  void act.run(t.sending, async (step) => {
                    // The user's explicit confirmation ends the exit hold (decision 27).
                    const r = await p.chain.convertAndSweep(p.camp, view.entry.usdc ?? 0n);
                    if (r.sweep) p.onToast({ text: t.swept, link: tx(r.sweep) });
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
          <p>{t.checkEnds(p.camp.slice(0, 4), p.camp.slice(-4))}</p>
          <p className="muted">{t.varial}</p>
          <a className="wb" href={`/gift.html?c=${p.camp}`} target="_blank" rel="noreferrer">
            {t.connect}
          </a>
        </>
      )}
      <Pending t={t} pending={act.pending} error={act.error} />
    </Sheet>
  );
}

function describeOutcome(o: PracticeOutcome, t: T, modelId: string | null): Line[] {
  if (o.result === "skipped") {
    // Rule skips carry the rule's cause after `grace_`; one sentence covers them.
    const key = o.reason?.startsWith("grace_") ? "grace" : (o.reason ?? "");
    const why = t.skipReasons[key];
    return [{ text: why === undefined ? t.waiting : t.noBuy(why) }];
  }
  const r = o.record?.record;
  const who =
    r?.decider === "model" ? t.decidedModel(modelId) : t.decidedRule(t.causes[r?.cause ?? ""]);
  const out: Line[] = [];
  if (o.result === "bought") {
    const bought: Line = { text: t.bought(usd(BigInt(r?.amount ?? "0"))) };
    if (o.hash) bought.link = tx(o.hash);
    out.push(bought);
  } else out.push({ text: t.waiting });
  out.push({ text: who });
  if (r?.note) out.push({ text: r.note });
  return out;
}

export function PassSheet(
  p: Common & {
    scene: Scene | null;
    /** Testnet: the app is carrying the first wood into camp; the keeper would find no fuel yet. */
    woodComing: boolean;
  },
) {
  const { t, view } = p;
  const pass = view.keeper;
  const [weekly, setWeekly] = useState(pass ? pass.weeklyLimit / UNIT : 10n);
  const [ceiling, setCeiling] = useState<bigint | null>(null);
  const [results, setResults] = useState<Line[]>([]);
  // Testnet: read from the service's health route. Mainnet: nothing is published, so nothing is claimed.
  const [mode, setMode] = useState<KeeperMode | null>(null);
  const modelId = mode?.model ? mode.id : null;
  // `Buy by rule now`: offered when the service has that route and the model just chose to wait.
  const [ruleRoute, setRuleRoute] = useState(false);
  const [modelWaited, setModelWaited] = useState(false);
  const act = useAction(t, p.onBusy);
  const signer = useSigner(t, p.chain.worker, view.ledger);
  const published = pass?.agentKeyHash === DEPLOYMENT.agent.keyHash;

  useEffect(() => {
    void p.chain.defaultCeiling().then(setCeiling, () => undefined);
  }, [p.chain]);
  useEffect(() => {
    if (!IS_TESTNET) return;
    // Whether the testnet keeper has a model to call (the service's health route).
    // Without the service (a static build), nothing is claimed either way.
    void fetchHealth().then((h) => {
      setMode(readKeeperMode(h));
      setRuleRoute(offersBuyByRule(h));
    });
  }, []);

  // A pass runs 28 days (under MAX_GRANT, about 31 days).
  const days = 28;
  const until = new Date(Date.now() + days * 864e5);
  const validUntil = view.ledger + Math.floor((days * 86_400) / 6);
  // A pass in force shows its own terms; the new terms appear in the sign sheet.
  const shownUntil = pass ? new Date(Date.now() + (pass.validUntil - view.ledger) * 6000) : until;
  const renewing = pass !== null && weekly === pass.weeklyLimit / UNIT;

  const sign = (renew: boolean) =>
    act.run(t.signing, async (step) => {
      if (ceiling === null) throw new Error("Price not read yet.");
      const call = p.chain.passCall(p.camp, weekly * UNIT, ceiling, validUntil, renew);
      let hash = "";
      await signer.sign({ kind: "pass", camp: p.camp, call }, 1, async () => {
        p.scene?.play("sign");
        hash = (await p.chain.ownerCall(p.camp, call)).hash;
      });
      p.onToast({ text: t.granted, link: tx(hash) });
      step(t.readingCamp);
      await p.onRefresh();
    });

  const practice = async (path: KeeperRoute, step: (label: string) => void) => {
    const body = await p.chain.practice<unknown>(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ camp: p.camp }),
    });
    const outcomes = readOutcomes(path, body);
    setResults(outcomes.flatMap((o) => describeOutcome(o, t, modelId)));
    setModelWaited(modelChoseToWait(path, outcomes));
    const bought = outcomes.find((o) => o.result === "bought");
    if (bought) {
      p.scene?.play("buy");
      const line = describeOutcome(bought, t, modelId)[0];
      if (line) p.onToast(line);
    }
    step(t.readingCamp);
    await p.onRefresh();
  };

  return (
    <Sheet title={t.pass} onClose={p.onClose} closeLabel={t.close}>
      <div className="card pass-card">
        <strong>{t.keeperMayBuy}</strong>
        <div className="row">
          <span>{t.upTo(String(weekly))}</span>
          <div className="chips" role="radiogroup" aria-label={t.upTo(String(weekly))}>
            {[5n, 10n, 25n].map((w) => (
              <button
                key={String(w)}
                type="button"
                role="radio"
                aria-checked={weekly === w}
                aria-label={`$${String(w)}`}
                onClick={() => {
                  setWeekly(w);
                }}
              >
                {String(w)}
              </button>
            ))}
          </div>
        </div>
        <span>
          {ceiling === null && !pass ? (
            <span className="bar" role="img" aria-label={t.loading} />
          ) : (
            t.paysAtMost(usd(pass?.maxPrice ?? ceiling ?? 0n))
          )}
        </span>
        <span>
          {t.until(
            shownUntil.toLocaleDateString("en-US", {
              day: "numeric",
              month: "short",
              year: "numeric",
            }),
          )}
        </span>
        <span>{t.cantWithdraw}</span>
        {IS_TESTNET && (
          // The line's room is kept while the health route answers, so the hold button stays put.
          <span
            className={mode === null ? "muted unknown" : "muted"}
            aria-hidden={mode === null ? true : undefined}
          >
            {t.keeperMode(mode ?? { model: false, keySet: false })}
          </span>
        )}
      </div>
      {!pass ? (
        <HoldButton
          label={t.holdToSign}
          // Signing waits until a read shows the camp: right after the deploy the RPC can lag behind it.
          disabled={act.busy || ceiling === null || !view.campExists}
          onHold={() => void sign(false)}
        />
      ) : (
        <div className="row two">
          <HoldButton
            label={renewing ? t.renew : t.change}
            disabled={act.busy || ceiling === null}
            onHold={() => void sign(true)}
          />
          <button
            type="button"
            className="wb"
            disabled={act.busy}
            onClick={() =>
              void act.run(t.signing, async (step) => {
                const call = p.chain.revokeCall(p.camp);
                let hash = "";
                await signer.sign({ kind: "pass", camp: p.camp, call }, 1, async () => {
                  p.scene?.play("sign");
                  hash = (await p.chain.ownerCall(p.camp, call)).hash;
                });
                p.onToast({ text: t.sendHome, link: tx(hash) });
                step(t.readingCamp);
                await p.onRefresh();
              })
            }
          >
            {t.sendHome}
          </button>
        </div>
      )}
      {IS_TESTNET && pass && published && (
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
            {t.rogue}
          </button>
          <Results lines={results} follow />
        </section>
      )}
      <Pending t={t} pending={act.pending} error={act.error} />
      {signer.element}
    </Sheet>
  );
}

export function TakeOutSheet(
  p: Common & {
    scene: Scene | null;
    sendOnly?: boolean;
    /** Called before money leaves: the app sweeps nothing more this session. */
    onTakeOut: () => void;
  },
) {
  const { t, view } = p;
  const [toExchange, setToExchange] = useState(IS_TESTNET || p.sendOnly === true);
  const [dest, setDest] = useState(IS_TESTNET ? (DEPLOYMENT.exchange?.address ?? "") : "");
  const [memo, setMemo] = useState("");
  const [noMemo, setNoMemo] = useState(false);
  const [asXlm, setAsXlm] = useState(true);
  const [asUsdc, setAsUsdc] = useState(true);
  // The plan the sheet shows is the plan that is signed (decision 28).
  const [plan, setPlan] = useState<TakeOutPlan | null>(null);
  const [offer, setOffer] = useState<SaleOffer | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const act = useAction(t, p.onBusy);
  const signer = useSigner(t, p.chain.worker, view.ledger);
  const inCamp = view.campExists && (view.bonds > 0n || view.fuel > 0n);
  const { chain, camp } = p;
  const form = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (p.sendOnly) form.current?.scrollIntoView({ block: "start" });
  }, [p.sendOnly]);

  useEffect(() => {
    setPlan(null);
    if (!inCamp) return;
    let live = true;
    chain.quoteTakeOut(camp, asUsdc).then(
      (next) => {
        if (live) setPlan(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [chain, camp, inCamp, asUsdc, view.bonds, view.fuel]);

  const send = async (done: Line[]) => {
    try {
      const r = await chain.sendToExchange(dest, memo, noMemo, asXlm);
      done.push({
        text: `${t.sendToExchange} · ${short(dest)}${noMemo ? "" : `, memo ${memo}`}`,
        link: tx(r.hash),
      });
    } catch (error) {
      // Whatever moved before stays in the entry wallet. Say where the money is.
      done.push({ text: t.inEntry });
      setLines([...done]);
      await p.onRefresh();
      throw new Error(`${oneLine(error, t.cantReach)} ${t.sendFailedKept}`, { cause: error });
    }
  };

  const go = () =>
    act.run(t.signing, async (step) => {
      if (plan === null) return;
      p.onTakeOut();
      // The address and memo are checked before anything leaves the camp.
      if (toExchange) await chain.checkExchangeSend(dest, memo, noMemo);
      const box: { out?: Awaited<ReturnType<CampChain["takeOut"]>> } = {};
      await signer.sign(
        {
          kind: "takeout",
          camp,
          entry: chain.owner.entry,
          plan,
          exchange: toExchange ? { destination: dest, memo: noMemo ? null : memo } : null,
        },
        plan.signatures,
        async () => {
          p.scene?.play("sign");
          box.out = await chain.takeOut(camp, plan);
        },
      );
      const result = box.out;
      if (result === undefined) return;
      step(t.sending);
      p.scene?.play("sled");
      const done: Line[] = [];
      if (result.bondsOut)
        done.push({ text: t.leavesCamp(usd(plan.bonds)), link: tx(result.bondsOut) });
      if (result.sale?.sold) {
        done.push({ text: t.soldAtLeast(usd(result.sale.minimum)), link: tx(result.sale.hash) });
      } else if (result.sale) {
        setOffer(result.sale.offer);
        done.push({ text: t.belowMinimum(BOND) });
      }
      if (result.fuelOut)
        done.push({ text: t.fuelLeaves(usd(plan.fuel)), link: tx(result.fuelOut) });
      setLines([...done]);
      if (toExchange) await send(done);
      else done.push({ text: t.inEntry });
      // An unsold sale leaves "Sell now" open, so the take-out is not done yet.
      if (result.sale?.sold === false) {
        setLines([...done]);
        step(t.readingCamp);
      } else finish(done, step);
      await p.onRefresh();
    });

  /** Ends a take-out: one line counts the linked transactions, also shown over the camp. */
  const finish = (done: Line[], step: (label: string) => void) => {
    const linked = done.filter((l) => l.link !== undefined).length;
    setLines([...done, { text: t.doneLinked(linked), note: true }]);
    p.onToast({ text: t.doneCount(linked) });
    step(t.readingCamp);
  };

  const sendOnly = () =>
    act.run(t.sending, async (step) => {
      p.onTakeOut();
      await chain.checkExchangeSend(dest, memo, noMemo);
      const done: Line[] = [];
      await send(done);
      finish(done, step);
      await p.onRefresh();
    });

  const sellNow = (at: SaleOffer) =>
    act.run(t.sending, async (step) => {
      const r = await chain.sellNow(at);
      if (r.sold) {
        setOffer(null);
        setLines([{ text: t.soldAtLeast(usd(r.minimum)), link: tx(r.hash) }]);
      } else {
        setOffer(r.offer);
        setLines([{ text: t.belowMinimum(BOND) }]);
      }
      step(t.readingCamp);
      await p.onRefresh();
    });

  return (
    <Sheet title={t.takeOut} onClose={p.onClose} closeLabel={t.close}>
      {inCamp && (
        <div className="card">
          <h3 id="leaves-as">{t.leavesAs}</h3>
          <div className="chips" role="radiogroup" aria-labelledby="leaves-as">
            <button
              type="button"
              role="radio"
              aria-checked={asUsdc}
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
              onClick={() => {
                setAsUsdc(false);
              }}
            >
              {t.asBond(BOND)}
            </button>
          </div>
          {plan === null && <span className="bar" role="img" aria-label={t.loading} />}
          {plan !== null && plan.bonds > 0n && <span>{t.leavesCamp(usd(plan.bonds))}</span>}
          {plan?.sell && plan.atLeast !== null && <span>{t.soldAtLeast(usd(plan.atLeast))}</span>}
          {plan?.sell && plan.atLeast === null && (
            <span className="muted">{t.noSaleWithoutTap}</span>
          )}
          {plan !== null && plan.fuel > 0n && <span>{t.fuelLeaves(usd(plan.fuel))}</span>}
          {plan !== null && plan.signatures > 1 && <span className="muted">{t.twoSignatures}</span>}
        </div>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={toExchange}
          onChange={(e) => {
            setToExchange(e.target.checked);
          }}
        />
        {t.toExchange}
      </label>
      {toExchange && (
        <div className="form" ref={form}>
          <label>
            {t.exchangeAddress}
            <input
              value={dest}
              onChange={(e) => {
                setDest(e.target.value);
              }}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          {IS_TESTNET && DEPLOYMENT.exchange && (
            <p className="muted">{DEPLOYMENT.exchange.label}</p>
          )}
          <label>
            {t.memo}
            <input
              value={memo}
              disabled={noMemo}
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
              onChange={(e) => {
                setNoMemo(e.target.checked);
              }}
            />
            {t.noMemo}
          </label>
          <p className="muted">{t.memoWarn}</p>
          <h3 id="reaches-as">{t.reachesAs}</h3>
          <div className="chips" role="radiogroup" aria-labelledby="reaches-as">
            <button
              type="button"
              role="radio"
              aria-checked={asXlm}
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
              onClick={() => {
                setAsXlm(false);
              }}
            >
              {t.asUsdc}
            </button>
          </div>
          {!asXlm && <p className="muted">{t.usdcOnly}</p>}
        </div>
      )}
      <p className="muted">{t.viaEntry}</p>
      {inCamp && (
        <HoldButton
          label={t.holdToSign}
          disabled={act.busy || plan === null || (toExchange && dest.trim() === "")}
          onHold={() => void go()}
        />
      )}
      {toExchange && (
        <button
          type="button"
          className="wb"
          disabled={act.busy || dest.trim() === ""}
          onClick={() => void sendOnly()}
        >
          {t.sendToExchange}
        </button>
      )}
      {offer !== null && (
        <button
          type="button"
          className="wb"
          disabled={act.busy}
          onClick={() => void sellNow(offer)}
        >
          {t.sellNowAt(usd(offer.atLeast))}
        </button>
      )}
      <Results lines={lines} follow />
      <Pending t={t} pending={act.pending} error={act.error} />
      {signer.element}
    </Sheet>
  );
}

type Section = "proof" | "risk" | "restore" | "network";

export function MenuSheet(p: {
  t: T;
  view: CampView | null;
  chain: CampChain | null;
  receipts: Line[];
  onClose: () => void;
  onRestore: (file: File) => void;
}) {
  const { t } = p;
  const [section, setSection] = useState<Section | null>(null);
  const item = (s: Section, label: string) => (
    <button
      type="button"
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
      </nav>
      {section === "proof" && <Proof t={t} view={p.view} chain={p.chain} receipts={p.receipts} />}
      {section === "risk" && <RiskList t={t} />}
      {section === "restore" && (
        <div className="card">
          <p>{t.restoreHint}</p>
          <label className="wb file">
            {t.openWithKey}
            <input
              type="file"
              accept="application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) p.onRestore(f);
              }}
            />
          </label>
        </div>
      )}
      {section === "network" && (
        <div className="card">
          <strong>{IS_TESTNET ? "TEST · play money" : "MAIN"}</strong>
          <p>{IS_TESTNET ? t.networkTest : t.networkMain}</p>
          <a href={EXPLORER} target="_blank" rel="noreferrer">
            stellar.expert · {NETWORK}
          </a>
        </div>
      )}
    </Sheet>
  );
}

export function RiskList(props: { t: T }) {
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
    if (IS_TESTNET) void fetchHealth().then(setHealth);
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
        {t.checkAll}{" "}
        <a href={REPOSITORY} target="_blank" rel="noreferrer">
          npm run proof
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
        <p className="muted">{t.ownerCheck}</p>
      </section>
      <section className="card" aria-label={t.keeperGroup}>
        <h3>{t.keeperGroup}</h3>
        <dl>
          <Row k={t.swapGuard}>{link(contracts.swapGuard)}</Row>
          <Row k={t.spendingLimit}>{link(contracts.spendingLimit)}</Row>
          <Row k={t.poolLabel}>{link(DEPLOYMENT.pool.address)}</Row>
          {view?.keeper && (
            <Row k={t.passInForce}>
              {t.upTo(String(view.keeper.weeklyLimit / UNIT))} ·{" "}
              {t.paysAtMost(usd(view.keeper.maxPrice))}
            </Row>
          )}
          {view?.campExists && (
            <>
              <Row k={t.buysLabel}>{stats === null ? wait : String(stats.buys)}</Row>
              <Row k={t.spentLabel}>{stats === null ? wait : `$${usd(stats.usdcIn)}`}</Row>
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
          {mode !== null && <Row k={t.hostedKeeper}>{t.keeperMode(mode)}</Row>}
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
        {IS_TESTNET && <p>{t.standInsLine(BOND)}</p>}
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
          {IS_TESTNET && <li>{t.noMainnetIds}</li>}
          <li>{t.noRegistryNames}</li>
          {!wallets.wallets.some((w) => w.tested) && <li>{t.noWalletTested}</li>}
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
