/** The sheets: Add wood, Keeper's pass, Take out, and the menu (SPEC 5.2). */
import type { SaleOffer, TakeOutPlan } from "@bondfire/core/entry";
import { useEffect, useState } from "react";

import type { CampChain } from "../chain/camp.ts";
import { FUNDING_MIN, UNIT, campValue, toUnits, type CampView } from "../chain/constants.ts";
import { DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "../env.ts";
import type { Scene } from "../scene/scene.ts";
import {
  Address,
  CopyButton,
  HoldButton,
  NoticeLine,
  Sheet,
  dayMonthYear,
  friendlyError,
  groups,
  untilDate,
  usd,
  utcStamp,
  weekdayIn7,
  wholeUp,
  type Notice,
  type Signer,
} from "./common.tsx";
import { Icon } from "./icons.tsx";
import { Qr } from "./qr.tsx";
import type { Lang, Strings } from "./strings.ts";

type T = Strings;
interface Common {
  t: T;
  lang: Lang;
  chain: CampChain;
  camp: string;
  view: CampView;
  onClose: () => void;
  onToast: (n: Notice) => void;
  onRefresh: () => Promise<void>;
  /** Pauses the app's automatic sweep while a sheet action runs. */
  onBusy: (busy: boolean) => void;
}

const tx = (hash: string) => `${EXPLORER}/tx/${hash}`;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-3)}`;

/** Runs an action with the pending lines of SPEC 5.2 and a one-line error. */
function useAction(onBusy: (busy: boolean) => void) {
  const [state, setState] = useState<"idle" | "sending" | "slow">("idle");
  const [error, setError] = useState<Notice | null>(null);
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
      setError(friendlyError(e));
    } finally {
      clearTimeout(slow);
      setState("idle");
      onBusy(false);
    }
  };
  return { state, error, run };
}

function Pending(props: { t: T; state: "idle" | "sending" | "slow"; error: Notice | null }) {
  return (
    <div role="status" aria-live="polite" className="pending">
      {props.state === "sending" && <p className="sending">{props.t.sending}</p>}
      {props.state === "slow" && <p className="sending">{props.t.stillWorking}</p>}
      {props.error && <NoticeLine notice={props.error} t={props.t} />}
    </div>
  );
}

export function AddWoodSheet(p: Common) {
  const { t, view } = p;
  const [tab, setTab] = useState<"exchange" | "wallets">("exchange");
  const act = useAction(p.onBusy);
  const entry = p.chain.owner.entry;
  const xlm = view.entry.xlm;
  return (
    <Sheet title={t.addWood} onClose={p.onClose} closeLabel={t.close}>
      <div role="tablist" className="tabs" aria-label={t.addWood}>
        <button
          type="button"
          role="tab"
          className="tab"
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
          className="tab"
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
          <div className="ticket address-card">
            <Qr text={entry} label={entry} />
            <div>
              <Address value={entry} />
              <CopyButton text={entry} label={t.copy} done={t.copied} />
            </div>
          </div>
          <p className="line">{t.sendAtLeast(wholeUp(FUNDING_MIN))}</p>
          <p className="line hint">{t.entryNotPq}</p>
          <p className="status" role="status">
            {!view.entry.exists || xlm === 0n
              ? t.waitingXlm
              : xlm < FUNDING_MIN && !view.campExists
                ? t.received(usd(xlm), wholeUp(FUNDING_MIN - xlm))
                : `${t.inEntry}: ${usd(xlm)} XLM`}
          </p>
          {view.held && (view.entry.usdc ?? 0n) > 0n && (
            <>
              <p className="line">{t.heldFor(usd(view.entry.usdc ?? 0n))}</p>
              <button
                type="button"
                className="wb wide"
                disabled={act.state !== "idle"}
                onClick={() =>
                  void act.run(async () => {
                    // The user's explicit confirmation ends the exit hold (decision 27).
                    const r = await p.chain.convertAndSweep(p.camp, view.entry.usdc ?? 0n);
                    if (r.sweep) p.onToast({ say: (x) => x.swept, link: tx(r.sweep) });
                    else if (r.skipped === "overCap") p.onToast({ say: (x) => x.overCap });
                    await p.onRefresh();
                  })
                }
              >
                {t.moveIntoCamp(usd(view.entry.usdc ?? 0n))}
              </button>
            </>
          )}
          {IS_TESTNET && (
            <button
              type="button"
              className="wb ember wide"
              disabled={act.state !== "idle"}
              onClick={() =>
                void act.run(async () => {
                  await p.chain.friendbot();
                  p.onToast({ say: (x) => x.friendbot });
                  await p.onRefresh();
                })
              }
            >
              <Icon name="flame" px={2} />
              <span>
                {t.testFuel} · <span className="sub">{t.friendbot}</span>
              </span>
            </button>
          )}
        </>
      ) : (
        <>
          <div className="ticket address-card">
            <Qr text={p.camp} label={p.camp} />
            <div>
              <Address value={p.camp} />
              <CopyButton text={p.camp} label={t.copy} done={t.copied} />
            </div>
          </div>
          <p className="line">{t.checkEnds(p.camp.slice(0, 4), p.camp.slice(-4))}</p>
          <p className="line hint">{t.varial}</p>
        </>
      )}
      <Pending t={t} state={act.state} error={act.error} />
    </Sheet>
  );
}

/** A keeper run or the rogue keeper, as the lines the sheet and the Proof board show. */
export interface Decision {
  text: string;
  link?: string;
}

export function PassSheet(
  p: Common & {
    scene: Scene | null;
    sign: Signer;
    onDecisions: (lines: Decision[]) => void;
  },
) {
  const { t, view, lang } = p;
  const pass = view.keeper;
  const current = pass ? pass.weeklyLimit / UNIT : null;
  const [weekly, setWeekly] = useState(current ?? 10n);
  const [ceiling, setCeiling] = useState<bigint | null>(null);
  const [results, setResults] = useState<Decision[]>([]);
  const [waited, setWaited] = useState(false);
  const act = useAction(p.onBusy);
  const published = pass?.agentKeyHash === DEPLOYMENT.agent.keyHash;

  useEffect(() => {
    void p.chain.defaultCeiling().then(setCeiling);
  }, [p.chain]);

  // A pass runs 28 days (under MAX_GRANT, about 31 days).
  const days = 28;
  const until = new Date(Date.now() + days * 864e5);
  const validUntil = view.ledger + Math.floor((days * 86_400) / 6);

  const sign = (kind: "grant" | "update", amount: bigint) =>
    act.run(async () => {
      if (ceiling === null) throw new Error("Price not read yet.");
      let link: string | undefined;
      const ok = await p.sign(
        { kind, camp: p.camp, weekly: amount * UNIT, maxPrice: ceiling, validUntil },
        1,
        async () => {
          const r = await p.chain.grant(
            p.camp,
            amount * UNIT,
            ceiling,
            validUntil,
            kind === "update",
          );
          link = tx(r.hash);
        },
      );
      if (!ok) return;
      p.onToast({ say: (x) => x.granted, ...(link ? { link } : {}) });
      await p.onRefresh();
    });

  const sendHome = () =>
    act.run(async () => {
      let link: string | undefined;
      const ok = await p.sign({ kind: "revoke", camp: p.camp }, 1, async () => {
        const r = await p.chain.revoke(p.camp);
        link = tx(r.hash);
      });
      if (!ok) return;
      p.onToast({ say: (x) => x.sendHome, ...(link ? { link } : {}) });
      await p.onRefresh();
    });

  const keeperRun = (path: "run-keeper" | "buy-by-rule") =>
    act.run(async () => {
      const r = await p.chain.practice<{ outcomes: PracticeOutcome[] }>(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ camp: p.camp }),
      });
      const lines = r.outcomes.map((o) => describeOutcome(o, t));
      setResults(lines);
      p.onDecisions(lines);
      setWaited(r.outcomes.some((o) => o.result === "waited"));
      if (r.outcomes.some((o) => o.result === "bought")) p.scene?.play("buy");
      await p.onRefresh();
    });

  return (
    <Sheet title={t.pass} onClose={p.onClose} closeLabel={t.close}>
      <div className="ticket pass-card">
        <p className="t-title">{t.keeperMayBuy}</p>
        <p className="t-amt">{t.upTo(String(current ?? weekly))}</p>
        <div className="chips" role="radiogroup" aria-label={t.upTo(String(weekly))}>
          {[5n, 10n, 25n].map((w) => (
            <button
              key={String(w)}
              type="button"
              role="radio"
              className="chip"
              aria-checked={weekly === w}
              onClick={() => {
                setWeekly(w);
              }}
            >
              ${String(w)}
            </button>
          ))}
        </div>
        <ul className="lines">
          <li>
            <Icon name="tag" px={3} />
            {ceiling === null && !pass ? (
              <span className="bar" />
            ) : (
              <span>{t.paysAtMost(usd(pass?.maxPrice ?? ceiling ?? 0n))}</span>
            )}
          </li>
          <li>
            <Icon name="cal" px={3} />
            <span>
              {t.until(
                pass ? untilDate(pass.validUntil, view.ledger, lang) : dayMonthYear(until, lang),
              )}
            </span>
          </li>
          <li>
            <Icon name="lock" px={3} />
            <span>{t.cantWithdraw}</span>
          </li>
          <li>
            <Icon name="keeper" px={3} />
            <span>{t.keeperRule}</span>
          </li>
          {pass && view.remaining !== null && view.remaining < UNIT && (
            <li className="state">{t.startsAgain(weekdayIn7(lang))}</li>
          )}
          {pass && view.poolPrice !== null && view.poolPrice > pass.maxPrice && (
            <li className="state">{t.priceAboveCap}</li>
          )}
        </ul>
      </div>
      {!pass ? (
        <HoldButton
          label={t.holdToSign}
          disabled={act.state !== "idle" || ceiling === null}
          onHold={() => void sign("grant", weekly)}
        />
      ) : (
        <div className="pass-row">
          <HoldButton
            label={t.renew}
            disabled={act.state !== "idle" || ceiling === null}
            onHold={() => void sign("update", current ?? weekly)}
          />
          <HoldButton
            label={t.change}
            disabled={act.state !== "idle" || ceiling === null || weekly === current}
            onHold={() => void sign("update", weekly)}
          />
          <button
            type="button"
            className="wb wide"
            disabled={act.state !== "idle"}
            onClick={() => void sendHome()}
          >
            {t.sendHome}
          </button>
        </div>
      )}
      {IS_TESTNET && pass && published && (
        <section className="practice" aria-label={t.practiceLabel}>
          <h3 className="practice-label">{t.practiceLabel}</h3>
          <button
            type="button"
            className="wb wide"
            disabled={act.state !== "idle"}
            onClick={() => void keeperRun("run-keeper")}
          >
            {t.runKeeper}
          </button>
          {waited && (
            <button
              type="button"
              className="wb wide"
              disabled={act.state !== "idle"}
              onClick={() => void keeperRun("buy-by-rule")}
            >
              {t.buyByRule}
            </button>
          )}
          <button
            type="button"
            className="wb wide rogue"
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                const r = await p.chain.practice<{ results: RogueLine[] }>("rogue", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ camp: p.camp }),
                });
                p.scene?.play("deflect");
                const lines = r.results.map((x) => ({
                  text:
                    x.outcome === "not_run"
                      ? `${x.name}: ${t.notRun}`
                      : x.outcome === "not_refused"
                        ? `${x.name}: NOT refused`
                        : `${x.name}: ${t.rejectedSim} · Error(Contract, #${String(x.code)})`,
                }));
                setResults(lines);
                p.onDecisions(lines);
              })
            }
          >
            {t.rogue}
          </button>
          <ul className="results">
            {results.map((r) => (
              <li key={r.text}>
                {r.link ? (
                  <a href={r.link} target="_blank" rel="noreferrer">
                    {r.text}
                  </a>
                ) : (
                  r.text
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Pending t={t} state={act.state} error={act.error} />
    </Sheet>
  );
}

interface PracticeOutcome {
  camp: string;
  result: "skipped" | "waited" | "bought";
  reason?: string;
  hash?: string;
  record?: {
    record: { amount: string; decider: string; cause: string | null; note: string | null };
  };
}
interface RogueLine {
  name: string;
  code: number | null;
  outcome: "refused" | "refused_other" | "not_refused" | "not_run";
}

function describeOutcome(o: PracticeOutcome, t: T): Decision {
  if (o.result === "skipped") return { text: `${t.waiting} (${o.reason ?? ""})` };
  const r = o.record?.record;
  const who = r?.decider === "model" ? t.decidedModel : t.decidedRule(r?.cause ?? "");
  if (o.result === "bought")
    return {
      text: `${t.bought(usd(BigInt(r?.amount ?? "0")))} ${who}`,
      ...(o.hash ? { link: tx(o.hash) } : {}),
    };
  return { text: `${t.waiting} ${who}${r?.note ? ` · ${r.note}` : ""}` };
}

export function TakeOutSheet(p: Common & { scene: Scene | null; sign: Signer }) {
  const { t, view } = p;
  const [toExchange, setToExchange] = useState(IS_TESTNET);
  const [dest, setDest] = useState(IS_TESTNET ? (DEPLOYMENT.exchange?.address ?? "") : "");
  const [memo, setMemo] = useState("");
  const [noMemo, setNoMemo] = useState(false);
  const [asXlm, setAsXlm] = useState(true);
  const [asUsdc, setAsUsdc] = useState(true);
  // The plan the sheet shows is the plan that is signed (decision 28).
  const [plan, setPlan] = useState<TakeOutPlan | null>(null);
  const [offer, setOffer] = useState<SaleOffer | null>(null);
  const [lines, setLines] = useState<{ text: string; link?: string }[]>([]);
  const act = useAction(p.onBusy);
  const inCamp = view.campExists && (view.bonds > 0n || view.fuel > 0n);
  const value = campValue(view);
  const { chain, camp } = p;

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

  const send = async (done: { text: string; link?: string }[]) => {
    try {
      const r = await chain.sendToExchange(dest, memo, noMemo, asXlm);
      done.push({
        text: `${t.sendToExchange} · ${dest.slice(0, 4)}…${dest.slice(-3)}${noMemo ? "" : `, memo ${memo}`}`,
        link: tx(r.hash),
      });
    } catch (error) {
      // Whatever moved before stays in the entry wallet. Say where the money is.
      done.push({ text: t.inEntry });
      setLines(done);
      await p.onRefresh();
      throw new Error(`${friendlyError(error).say(t)} ${t.sendFailedKept}`, { cause: error });
    }
  };

  const go = () =>
    act.run(async () => {
      if (plan === null) return;
      // The address and memo are checked before anything leaves the camp.
      if (toExchange) await chain.checkExchangeSend(dest, memo, noMemo);
      const done: { text: string; link?: string }[] = [];
      const ok = await p.sign(
        {
          kind: "takeout",
          camp,
          entry: chain.owner.entry,
          plan,
          exchange: toExchange ? { destination: dest, memo: noMemo ? null : memo } : null,
        },
        Math.max(1, plan.signatures),
        async () => {
          const out = await chain.takeOut(camp, plan);
          if (out.bondsOut)
            done.push({ text: t.leavesCamp(usd(plan.bonds)), link: tx(out.bondsOut) });
          if (out.sale?.sold) {
            done.push({ text: t.soldAtLeast(usd(out.sale.minimum)), link: tx(out.sale.hash) });
          } else if (out.sale) {
            setOffer(out.sale.offer);
            done.push({ text: t.belowMinimum });
          }
          if (out.fuelOut) done.push({ text: t.fuelLeaves(usd(plan.fuel)), link: tx(out.fuelOut) });
          setLines([...done]);
        },
      );
      if (!ok) return;
      if (toExchange) await send(done);
      else done.push({ text: t.inEntry });
      setLines([...done]);
      await p.onRefresh();
    });

  const sendOnly = () =>
    act.run(async () => {
      await chain.checkExchangeSend(dest, memo, noMemo);
      const done: { text: string; link?: string }[] = [];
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
        <>
          <p className="amount-line">
            <span>{t.amountUsd}</span>
            <strong>{value === null ? t.navUnavailable : `$${usd(value)}`}</strong>
          </p>
          <p className="line hint">{t.wholeCamp}</p>
          <div className="chips" role="radiogroup" aria-label={t.takeOut}>
            <button
              type="button"
              role="radio"
              className="chip word"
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
              className="chip word"
              aria-checked={!asUsdc}
              onClick={() => {
                setAsUsdc(false);
              }}
            >
              {t.asUstry}
            </button>
          </div>
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={toExchange}
          onChange={(e) => {
            setToExchange(e.target.checked);
          }}
        />
        <span>{t.toExchange}</span>
      </label>
      {toExchange && (
        <div className="form">
          <label>
            {t.exchangeAddress}
            <input
              className="addr-input"
              value={dest}
              onChange={(e) => {
                setDest(e.target.value.trim());
              }}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          {dest !== "" && <Address value={dest} className="small" />}
          {IS_TESTNET && DEPLOYMENT.exchange && (
            <p className="line hint">{DEPLOYMENT.exchange.label}</p>
          )}
          <label>
            {t.memo}
            <input
              className="addr-input"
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
            <span>{t.noMemo}</span>
          </label>
          <p className="line warn">{t.memoWarn}</p>
          <div className="chips" role="radiogroup" aria-label={t.toExchange}>
            <button
              type="button"
              role="radio"
              className="chip word"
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
              className="chip word"
              aria-checked={!asXlm}
              onClick={() => {
                setAsXlm(false);
              }}
            >
              {t.asUsdc}
            </button>
          </div>
          {!asXlm && <p className="line hint">{t.usdcOnly}</p>}
        </div>
      )}
      {inCamp && (
        <div className="ticket plan">
          {plan === null ? (
            <div aria-busy="true">
              <span className="bar wide" />
              <span className="bar" />
            </div>
          ) : (
            <ol className="steps">
              {plan.bonds > 0n && <li>{t.leavesCamp(usd(plan.bonds))}</li>}
              {plan.sell && plan.atLeast !== null && <li>{t.soldAtLeast(usd(plan.atLeast))}</li>}
              {plan.sell && plan.atLeast === null && <li className="hint">{t.noSaleWithoutTap}</li>}
              {plan.fuel > 0n && <li>{t.fuelLeaves(usd(plan.fuel))}</li>}
              {toExchange && dest !== "" && (
                <li>{t.goesTo(short(dest), noMemo ? null : memo === "" ? "…" : memo)}</li>
              )}
              {plan.signatures > 1 && <li className="hint">{t.twoSignatures}</li>}
            </ol>
          )}
        </div>
      )}
      <p className="line hint">{t.viaEntry}</p>
      <p className="line hint">{t.fee}</p>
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
          className="wb wide"
          disabled={act.state !== "idle" || dest.trim() === ""}
          onClick={() => void sendOnly()}
        >
          {t.sendToExchange} · {t.inEntry}
        </button>
      )}
      {offer !== null && (
        <button
          type="button"
          className="wb wide"
          disabled={act.state !== "idle"}
          onClick={() => void sellNow(offer)}
        >
          {t.sellNowAt(usd(offer.atLeast))}
        </button>
      )}
      <ul className="results">
        {lines.map((l) => (
          <li key={l.text}>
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
      <Pending t={t} state={act.state} error={act.error} />
    </Sheet>
  );
}

export function MenuSheet(p: {
  t: T;
  view: CampView | null;
  receipts: Notice[];
  decisions: Decision[];
  onClose: () => void;
  onLang: () => void;
  /** Opens a saved key file (the restore of SPEC 3.8). */
  onRestore: (file: File) => void;
}) {
  const { t, view } = p;
  const [section, setSection] = useState<"proof" | "risk" | "network" | null>(null);
  const toggle = (s: "proof" | "risk" | "network") => {
    setSection(section === s ? null : s);
  };
  const list = (items: Decision[], empty: string) =>
    items.length === 0 ? (
      <p className="line hint">{empty}</p>
    ) : (
      <ul className="proof-list">
        {items.map((r, i) => (
          <li key={`${String(i)}-${r.text}`}>
            {r.link ? (
              <a href={r.link} target="_blank" rel="noreferrer">
                {r.text}
              </a>
            ) : (
              r.text
            )}
          </li>
        ))}
      </ul>
    );
  // The last buy's time from its ledger, at about 6 s a ledger.
  const lastBuyTime =
    view && view.lastBuyLedger > 0
      ? utcStamp(Math.floor((view.readAt - (view.ledger - view.lastBuyLedger) * 6000) / 1000))
      : null;
  return (
    <Sheet title={t.menu} onClose={p.onClose} closeLabel={t.close}>
      <nav className="menu">
        <button
          type="button"
          className="wb menu-item"
          aria-pressed={section === "proof"}
          onClick={() => {
            toggle("proof");
          }}
        >
          {t.proof}
        </button>
        <button
          type="button"
          className="wb menu-item"
          aria-pressed={section === "risk"}
          onClick={() => {
            toggle("risk");
          }}
        >
          {t.riskMenu}
        </button>
        <label className="wb menu-item file">
          {t.restore}
          <input
            type="file"
            accept="application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) p.onRestore(file);
            }}
          />
        </label>
        <button
          type="button"
          className="wb menu-item"
          aria-pressed={section === "network"}
          onClick={() => {
            toggle("network");
          }}
        >
          {t.networkMenu}
        </button>
        <button type="button" className="wb menu-item" onClick={p.onLang}>
          {t.language}
        </button>
      </nav>
      {section === "proof" && (
        <div className="proof-board">
          <section className="ticket">
            <h3 className="t-title">{t.liveCounters}</h3>
            {view === null ? (
              <div aria-busy="true">
                <span className="bar wide" />
                <span className="bar" />
              </div>
            ) : (
              <ul className="proof-list">
                <li>
                  {lastBuyTime === null
                    ? t.noBuyYet
                    : t.lastBuy(String(view.lastBuyLedger), `≈ ${lastBuyTime}`)}
                </li>
                <li>{t.buysCount(String(view.buys))}</li>
                <li>{t.usdcIn(usd(view.usdcIn))}</li>
                <li>{t.leavesUsed(String(view.nextLeaf))}</li>
                <li>{t.ledgerNow(String(view.ledger))}</li>
                <li>
                  {view.nav
                    ? `${IS_TESTNET ? t.navOnMainnet : t.navRedstone}: ${(Number(view.nav.nav7) / 1e7).toFixed(5)} · ${utcStamp(view.nav.timestamp)}`
                    : t.navUnavailable}
                </li>
              </ul>
            )}
          </section>
          <section className="ticket">
            <h3 className="t-title">{t.receipts}</h3>
            {list(
              p.receipts.map((r) => ({ text: r.say(t), ...(r.link ? { link: r.link } : {}) })),
              t.noReceipts,
            )}
          </section>
          <section className="ticket">
            <h3 className="t-title">{t.decisions}</h3>
            {list(p.decisions, t.noDecisions)}
          </section>
          <section className="ticket">
            <h3 className="t-title">{t.contracts}</h3>
            <dl className="proof">
              {Object.entries(DEPLOYMENT.contracts).map(([name, id]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    <a href={`${EXPLORER}/contract/${id}`} target="_blank" rel="noreferrer">
                      {groups(id)}
                    </a>
                  </dd>
                </div>
              ))}
              <div>
                <dt>pool</dt>
                <dd>
                  <a
                    href={`${EXPLORER}/contract/${DEPLOYMENT.pool.address}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {groups(DEPLOYMENT.pool.address)}
                  </a>
                </dd>
              </div>
              <div>
                <dt>keeper key (sha256)</dt>
                <dd className="mono">{DEPLOYMENT.agent.keyHash}</dd>
              </div>
              <div>
                <dt>wasm (sha256)</dt>
                <dd className="mono">
                  {Object.entries(DEPLOYMENT.wasm)
                    .map(([k, v]) => `${k} ${v.slice(0, 12)}…`)
                    .join(" · ")}
                </dd>
              </div>
            </dl>
          </section>
          {IS_TESTNET && (
            <section className="ticket">
              <h3 className="t-title">{t.standIns}</h3>
              <p className="line">
                {DEPLOYMENT.assets.ustryLabel ?? "pUSTRY"}; a labelled testnet Aquarius pool
              </p>
            </section>
          )}
          <section className="ticket">
            <h3 className="t-title">{t.unfinished}</h3>
            <ul className="proof-list">
              {t.unfinishedRows.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
      {section === "risk" && (
        <ul className="risk ticket">
          <li>{t.risk1}</li>
          <li>{t.risk2}</li>
          <li>{t.risk3}</li>
          <li>{t.risk4}</li>
        </ul>
      )}
      {section === "network" && (
        <p className="line">{NETWORK === "testnet" ? "TEST · play money" : "MAIN"}</p>
      )}
    </Sheet>
  );
}

export { toUnits };
