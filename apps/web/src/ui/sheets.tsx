/** The sheets: Add wood, Keeper's pass, Take out, and the menu (SPEC 5.2). */
import type { SaleOffer, TakeOutPlan } from "@bondfire/core/entry";
import { useEffect, useRef, useState, type ReactNode } from "react";

import wallets from "../../../../config/wallets.json";
import type { CampChain } from "../chain/camp.ts";
import { FUNDING_MIN, UNIT, type CampView } from "../chain/constants.ts";
import { DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "../env.ts";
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
  readOutcomes,
  readLastLoop,
  readRogue,
  type KeeperRoute,
  type PracticeOutcome,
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
  link?: string;
  /** An explanation under the results, not a result. */
  note?: boolean;
}

const tx = (hash: string) => `${EXPLORER}/tx/${hash}`;

/** Runs an action with the pending lines of SPEC 5.2 and a one-line error. */
function useAction(t: T, onBusy: (busy: boolean) => void) {
  const [state, setState] = useState<"idle" | "sending" | "slow">("idle");
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>) => {
    setError(null);
    setState("sending");
    onBusy(true);
    const slow = setTimeout(() => {
      setState("slow");
    }, 20_000);
    try {
      await task();
    } catch (e) {
      setError(
        e instanceof PracticeRefusal || e instanceof PracticeFailure
          ? practiceErrorText(e, t)
          : oneLine(e, t.cantReach),
      );
    } finally {
      clearTimeout(slow);
      setState("idle");
      onBusy(false);
    }
  };
  return { state, error, run };
}

function Pending(props: { t: T; state: "idle" | "sending" | "slow"; error: string | null }) {
  return (
    <div className="pending" role="status" aria-live="polite">
      {props.state === "sending" && props.t.sending}
      {props.state === "slow" && props.t.stillWorking}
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
        <li key={l.text} className={l.note ? "muted note" : undefined}>
          {l.link ? (
            <a href={l.link} target="_blank" rel="noreferrer">
              {l.text}
            </a>
          ) : (
            l.text
          )}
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
                disabled={act.state !== "idle"}
                onClick={() =>
                  void act.run(async () => {
                    // The user's explicit confirmation ends the exit hold (decision 27).
                    const r = await p.chain.convertAndSweep(p.camp, view.entry.usdc ?? 0n);
                    if (r.sweep) p.onToast({ text: t.swept, link: tx(r.sweep) });
                    else if (r.skipped === "overCap") p.onToast({ text: t.overCap });
                    await p.onRefresh();
                  })
                }
              >
                {t.moveIntoCamp(usd(view.entry.usdc ?? 0n))}
              </button>
            </>
          )}
          {IS_TESTNET && (
            <section className="practice" aria-label={t.practiceLabel}>
              <h3>{t.practiceLabel}</h3>
              <button
                type="button"
                className="wb"
                disabled={act.state !== "idle"}
                onClick={() =>
                  void act.run(async () => {
                    await p.chain.friendbot();
                    p.onToast({ text: t.friendbot });
                    await p.onRefresh();
                  })
                }
              >
                {t.testFuel}
              </button>
              <p className="muted">{t.friendbot}</p>
            </section>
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
      <Pending t={t} state={act.state} error={act.error} />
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

export function PassSheet(p: Common & { scene: Scene | null }) {
  const { t, view } = p;
  const pass = view.keeper;
  const [weekly, setWeekly] = useState(pass ? pass.weeklyLimit / UNIT : 10n);
  const [ceiling, setCeiling] = useState<bigint | null>(null);
  const [results, setResults] = useState<Line[]>([]);
  // Testnet: read from the service's health route. Mainnet: nothing is published, so nothing is claimed.
  const [model, setModel] = useState<boolean | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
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
    fetch("/healthz")
      .then(
        (r) =>
          r.json() as Promise<{
            model?: boolean;
            modelId?: unknown;
            modelCallsLeft?: number;
            buyByRule?: boolean;
          }>,
      )
      .then(
        (h) => {
          if (typeof h.model === "boolean") setModel(h.model && (h.modelCallsLeft ?? 0) > 0);
          if (typeof h.modelId === "string") setModelId(h.modelId);
          setRuleRoute(offersBuyByRule(h));
        },
        () => undefined,
      );
  }, []);

  // A pass runs 28 days (under MAX_GRANT, about 31 days).
  const days = 28;
  const until = new Date(Date.now() + days * 864e5);
  const validUntil = view.ledger + Math.floor((days * 86_400) / 6);
  // A pass in force shows its own terms; the new terms appear in the sign sheet.
  const shownUntil = pass ? new Date(Date.now() + (pass.validUntil - view.ledger) * 6000) : until;
  const renewing = pass !== null && weekly === pass.weeklyLimit / UNIT;

  const sign = (renew: boolean) =>
    act.run(async () => {
      if (ceiling === null) throw new Error("Price not read yet.");
      const call = p.chain.passCall(p.camp, weekly * UNIT, ceiling, validUntil, renew);
      let hash = "";
      await signer.sign({ kind: "pass", camp: p.camp, call }, 1, async () => {
        p.scene?.play("sign");
        hash = (await p.chain.ownerCall(p.camp, call)).hash;
      });
      p.onToast({ text: t.granted, link: tx(hash) });
      await p.onRefresh();
    });

  const practice = async (path: KeeperRoute) => {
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
            className={model === null ? "muted unknown" : "muted"}
            aria-hidden={model === null ? true : undefined}
          >
            {model ? t.keeperAi : t.keeperRule}
          </span>
        )}
      </div>
      {!pass ? (
        <HoldButton
          label={t.holdToSign}
          // Signing waits until a read shows the camp: right after the deploy the RPC can lag behind it.
          disabled={act.state !== "idle" || ceiling === null || !view.campExists}
          onHold={() => void sign(false)}
        />
      ) : (
        <div className="row two">
          <HoldButton
            label={renewing ? t.renew : t.change}
            disabled={act.state !== "idle" || ceiling === null}
            onHold={() => void sign(true)}
          />
          <button
            type="button"
            className="wb"
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                const call = p.chain.revokeCall(p.camp);
                let hash = "";
                await signer.sign({ kind: "pass", camp: p.camp, call }, 1, async () => {
                  p.scene?.play("sign");
                  hash = (await p.chain.ownerCall(p.camp, call)).hash;
                });
                p.onToast({ text: t.sendHome, link: tx(hash) });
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
            disabled={act.state !== "idle"}
            onClick={() => void act.run(() => practice("run-keeper"))}
          >
            {t.runKeeper}
          </button>
          {ruleRoute && modelWaited && (
            <button
              type="button"
              className="wb"
              disabled={act.state !== "idle"}
              onClick={() =>
                void act.run(async () => {
                  try {
                    await practice("buy-by-rule");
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
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                const { results, note } = readRogue(
                  await p.chain.practice<unknown>("rogue", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ camp: p.camp }),
                  }),
                );
                // Each refusal names the control that refused it; the note says the order of the checks.
                setResults([
                  ...results.map((x) => ({
                    text:
                      x.outcome === "not_run"
                        ? `${x.name}: ${t.notRun}`
                        : x.outcome === "not_refused"
                          ? `${x.name}: ${t.notRefused}`
                          : `${x.name}: ${t.rejectedSim}${x.control === null ? "" : ` ${t.refusedBy[x.control]}`}${x.code === null ? "" : ` · Error(Contract, #${String(x.code)})`}`,
                  })),
                  // The service's note, in one short line: the order of the checks, shown
                  // only when a control refused something it can explain.
                  ...(note === null || !results.some((x) => x.control !== null)
                    ? []
                    : [{ text: t.checkOrder, note: true }]),
                ]);
                // The lanterns flare and `Rejected` shows only when every request was refused.
                const refused = results.filter(
                  (x) => x.outcome === "refused" || x.outcome === "refused_other",
                ).length;
                if (results.length > 0 && refused === results.length) {
                  p.scene?.play("deflect");
                  p.onToast({ text: `${t.rogue}: ${t.rejectedShort}` });
                } else p.onToast({ text: t.rogueSummary(refused, results.length) });
              })
            }
          >
            {t.rogue}
          </button>
          <Results lines={results} follow />
        </section>
      )}
      <Pending t={t} state={act.state} error={act.error} />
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
    act.run(async () => {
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
      p.scene?.play("sled");
      const done: Line[] = [];
      if (result.bondsOut)
        done.push({ text: t.leavesCamp(usd(plan.bonds)), link: tx(result.bondsOut) });
      if (result.sale?.sold) {
        done.push({ text: t.soldAtLeast(usd(result.sale.minimum)), link: tx(result.sale.hash) });
      } else if (result.sale) {
        setOffer(result.sale.offer);
        done.push({ text: t.belowMinimum });
      }
      if (result.fuelOut)
        done.push({ text: t.fuelLeaves(usd(plan.fuel)), link: tx(result.fuelOut) });
      setLines([...done]);
      if (toExchange) await send(done);
      else done.push({ text: t.inEntry });
      setLines([...done]);
      await p.onRefresh();
    });

  const sendOnly = () =>
    act.run(async () => {
      p.onTakeOut();
      await chain.checkExchangeSend(dest, memo, noMemo);
      const done: Line[] = [];
      await send(done);
      setLines(done);
      await p.onRefresh();
    });

  const sellNow = (at: SaleOffer) =>
    act.run(async () => {
      const r = await chain.sellNow(at);
      if (r.sold) {
        setOffer(null);
        setLines([{ text: t.soldAtLeast(usd(r.minimum)), link: tx(r.hash) }]);
      } else {
        setOffer(r.offer);
        setLines([{ text: t.belowMinimum }]);
      }
      await p.onRefresh();
    });

  return (
    <Sheet title={t.takeOut} onClose={p.onClose} closeLabel={t.close}>
      {inCamp && (
        <div className="card">
          <div className="chips" role="radiogroup" aria-label={t.takeOut}>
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
              {t.asUstry}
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
          <div className="chips" role="radiogroup" aria-label={t.toExchange}>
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
          disabled={act.state !== "idle" || plan === null || (toExchange && dest.trim() === "")}
          onHold={() => void go()}
        />
      )}
      {toExchange && (
        <button
          type="button"
          className="wb"
          disabled={act.state !== "idle" || dest.trim() === ""}
          onClick={() => void sendOnly()}
        >
          {t.sendToExchange}
        </button>
      )}
      {offer !== null && (
        <button
          type="button"
          className="wb"
          disabled={act.state !== "idle"}
          onClick={() => void sellNow(offer)}
        >
          {t.sellNowAt(usd(offer.atLeast))}
        </button>
      )}
      <Results lines={lines} follow />
      <Pending t={t} state={act.state} error={act.error} />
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

/** The proof board: live reads of this camp, contract IDs, wasm hashes, the NAV feed. */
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
  // Testnet: the hosted keeper loop's last run, as the service's health route reports it.
  const [loop, setLoop] = useState<ReturnType<typeof readLastLoop>>(null);
  useEffect(() => {
    if (!IS_TESTNET) return;
    fetch("/healthz")
      .then((r) => r.json() as Promise<unknown>)
      .then(
        (h) => {
          setLoop(readLastLoop(h));
        },
        () => undefined,
      );
  }, []);
  const wait = <span className="bar" role="img" aria-label={t.loading} />;
  const link = (id: string) => (
    <a href={`${EXPLORER}/contract/${id}`} target="_blank" rel="noreferrer">
      {groups(id)}
    </a>
  );
  return (
    <div className="proof">
      {view?.campExists && (
        <section className="card" aria-label={t.proofLive}>
          <h3>{t.proofLive}</h3>
          <dl>
            <Row k="camp">{link(view.camp)}</Row>
            <Row k={t.buysLabel}>{stats === null ? wait : String(stats.buys)}</Row>
            <Row k={t.spentLabel}>{stats === null ? wait : `$${usd(stats.usdcIn)}`}</Row>
            <Row k={t.lastBuyLabel}>{stats === null ? wait : t.lastBuy(stats.lastBuyLedger)}</Row>
            <Row k="LMS">{t.leavesUsed(view.nextLeaf)}</Row>
          </dl>
        </section>
      )}
      {loop && (
        <section className="card" aria-label={t.hostedLoop}>
          <h3>{t.hostedLoop}</h3>
          {loop.finished === null ? (
            <p>{t.loopNone}</p>
          ) : (
            <dl>
              <Row k={t.loopFinished}>{t.loopUtc(loop.finished.finishedAt)}</Row>
              <Row k={t.loopBought}>{String(loop.finished.bought)}</Row>
              <Row k={t.loopWaited}>{String(loop.finished.waited)}</Row>
              {skippedInWords(loop.finished.skipped, t).map(([why, n]) => (
                <Row key={why} k={t.loopSkipped(why)}>
                  {String(n)}
                </Row>
              ))}
            </dl>
          )}
          {loop.finished?.failed === true && <p>{t.loopFailed}</p>}
          {loop.running && <p>{t.loopRunning}</p>}
        </section>
      )}
      <section className="card" aria-label={t.contracts}>
        <h3>{t.contracts}</h3>
        <dl>
          {Object.entries(DEPLOYMENT.contracts).map(([name, id]) => (
            <Row key={name} k={name}>
              {link(id)}
            </Row>
          ))}
          <Row k="pool">{link(DEPLOYMENT.pool.address)}</Row>
          <Row k="keeper key (sha256)" hash>
            {DEPLOYMENT.agent.keyHash}
          </Row>
          {Object.entries(DEPLOYMENT.wasm).map(([k, v]) => (
            <Row key={k} k={`${k} (wasm sha256)`} hash>
              {v}
            </Row>
          ))}
        </dl>
      </section>
      <section className="card" aria-label={t.navLine}>
        <h3>{t.navLine}</h3>
        <p>
          {view?.nav
            ? `${nav5(view.nav.nav7)} · ${new Date(view.nav.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`
            : t.navUnavailable}
        </p>
      </section>
      {IS_TESTNET && (
        <section className="card" aria-label={t.standIns}>
          <h3>{t.standIns}</h3>
          <p>{t.standInsLine(DEPLOYMENT.assets.ustryLabel ?? "pUSTRY")}</p>
        </section>
      )}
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
      <section className="card" aria-label={t.receipts}>
        <h3>{t.receipts}</h3>
        {p.receipts.length === 0 ? <p>{t.noReceipts}</p> : <Results lines={p.receipts} />}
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
