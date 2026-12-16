/** The sheets: Add wood, Keeper's pass, Take out, and the menu (SPEC 5.2). */
import type { SaleOffer, TakeOutPlan } from "@bondfire/core/entry";
import { useEffect, useState } from "react";

import type { CampChain } from "../chain/camp.ts";
import { FUNDING_MIN, UNIT, toUnits, type CampView } from "../chain/constants.ts";
import { DEPLOYMENT, EXPLORER, IS_TESTNET, NETWORK } from "../env.ts";
import type { Scene } from "../scene/scene.ts";
import type { Toast } from "../App.tsx";
import { CopyButton, HoldButton, Sheet, groups, usd } from "./common.tsx";
import { Qr } from "./qr.tsx";
import type { strings } from "./strings.ts";

type T = ReturnType<typeof strings>;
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

const tx = (hash: string) => `${EXPLORER}/tx/${hash}`;

/** Runs an action with the pending lines of SPEC 5.2 and a one-line error. */
function useAction(onBusy: (busy: boolean) => void) {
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
      setError(e instanceof Error ? (e.message.split("\n")[0] ?? "error") : String(e));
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
    <div role="status" aria-live="polite" className="pending">
      {props.state === "sending" && props.t.sending}
      {props.state === "slow" && props.t.stillWorking}
      {props.error && <span role="alert">{props.error}</span>}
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
      <div role="tablist" className="tabs">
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
          <Qr text={entry} label={entry} />
          <CopyButton text={entry} label={t.copy} done={t.copied} />
          <p>{t.sendAtLeast(usd(FUNDING_MIN))}</p>
          <p className="hint">{t.entryNotPq}</p>
          <p role="status">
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
            <button
              type="button"
              className="primary"
              disabled={act.state !== "idle"}
              onClick={() =>
                void act.run(async () => {
                  await p.chain.friendbot();
                  p.onToast({ text: t.friendbot });
                  await p.onRefresh();
                })
              }
            >
              {t.testFuel} · {t.friendbot}
            </button>
          )}
        </>
      ) : (
        <>
          <p className="address">{groups(p.camp)}</p>
          <Qr text={p.camp} label={p.camp} />
          <CopyButton text={p.camp} label={t.copy} done={t.copied} />
          <p>{t.checkEnds(p.camp.slice(0, 4), p.camp.slice(-4))}</p>
          <p className="hint">{t.varial}</p>
        </>
      )}
      <Pending t={t} state={act.state} error={act.error} />
    </Sheet>
  );
}

export function PassSheet(p: Common & { scene: Scene | null }) {
  const { t, view } = p;
  const [weekly, setWeekly] = useState(10n);
  const [ceiling, setCeiling] = useState<bigint | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const act = useAction(p.onBusy);
  const pass = view.keeper;
  const published = pass?.agentKeyHash === DEPLOYMENT.agent.keyHash;

  useEffect(() => {
    void p.chain.defaultCeiling().then(setCeiling);
  }, [p.chain]);

  // A pass runs 28 days (under MAX_GRANT, about 31 days).
  const days = 28;
  const until = new Date(Date.now() + days * 864e5);
  const validUntil = view.ledger + Math.floor((days * 86_400) / 6);

  const sign = (renew: boolean) =>
    act.run(async () => {
      if (ceiling === null) throw new Error("Price not read yet.");
      p.scene?.play("sign");
      const r = await p.chain.grant(p.camp, weekly * UNIT, ceiling, validUntil, renew);
      p.onToast({ text: t.granted, link: tx(r.hash) });
      await p.onRefresh();
    });

  return (
    <Sheet title={t.pass} onClose={p.onClose} closeLabel={t.close}>
      <div className="pass-card">
        <strong>{t.keeperMayBuy}</strong>
        <div className="chips" role="radiogroup" aria-label={t.upTo(String(weekly))}>
          {[5n, 10n, 25n].map((w) => (
            <button
              key={String(w)}
              type="button"
              role="radio"
              aria-checked={weekly === w}
              onClick={() => {
                setWeekly(w);
              }}
            >
              ${String(w)}
            </button>
          ))}
        </div>
        <span>{t.upTo(String(pass ? Number(pass.weeklyLimit / UNIT) : Number(weekly)))}</span>
        <span>
          {ceiling === null ? (
            <span className="bar" />
          ) : (
            t.paysAtMost(usd(pass?.maxPrice ?? ceiling))
          )}
        </span>
        <span>
          {t.until(
            until.toLocaleDateString(undefined, {
              day: "numeric",
              month: "short",
              year: "numeric",
            }),
          )}
        </span>
        <span>{t.cantWithdraw}</span>
        <span className="hint">{t.keeperRule}</span>
      </div>
      {!pass ? (
        <HoldButton
          label={t.holdToSign}
          disabled={act.state !== "idle" || ceiling === null}
          onHold={() => void sign(false)}
        />
      ) : (
        <div className="row">
          <HoldButton
            label={t.renew}
            disabled={act.state !== "idle"}
            onHold={() => void sign(true)}
          />
          <button
            type="button"
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                p.scene?.play("sign");
                const r = await p.chain.revoke(p.camp);
                p.onToast({ text: t.sendHome, link: tx(r.hash) });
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
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                const r = await p.chain.practice<{ outcomes: PracticeOutcome[] }>("run-keeper", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ camp: p.camp }),
                });
                setResults(r.outcomes.map((o) => describeOutcome(o, t)));
                if (r.outcomes.some((o) => o.result === "bought")) p.scene?.play("buy");
                await p.onRefresh();
              })
            }
          >
            {t.runKeeper}
          </button>
          <button
            type="button"
            disabled={act.state !== "idle"}
            onClick={() =>
              void act.run(async () => {
                const r = await p.chain.practice<{ results: RogueLine[] }>("rogue", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ camp: p.camp }),
                });
                p.scene?.play("deflect");
                setResults(
                  r.results.map((x) =>
                    x.outcome === "not_run"
                      ? `${x.name}: ${t.notRun}`
                      : x.outcome === "not_refused"
                        ? `${x.name}: NOT refused`
                        : `${x.name}: ${t.rejectedSim} · Error(Contract, #${String(x.code)})`,
                  ),
                );
              })
            }
          >
            {t.rogue}
          </button>
          <ul className="results">
            {results.map((r) => (
              <li key={r}>{r}</li>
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

function describeOutcome(o: PracticeOutcome, t: T): string {
  if (o.result === "skipped") return `${t.waiting} (${o.reason ?? ""})`;
  const r = o.record?.record;
  const who = r?.decider === "model" ? t.decidedModel : t.decidedRule(r?.cause ?? "");
  if (o.result === "bought") return `${t.bought(usd(BigInt(r?.amount ?? "0")))} ${who}`;
  return `${t.waiting} ${who}${r?.note ? ` · ${r.note}` : ""}`;
}

export function TakeOutSheet(p: Common & { scene: Scene | null }) {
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
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} ${t.sendFailedKept}`,
        { cause: error },
      );
    }
  };

  const go = () =>
    act.run(async () => {
      if (plan === null) return;
      // The address and memo are checked before anything leaves the camp.
      if (toExchange) await chain.checkExchangeSend(dest, memo, noMemo);
      p.scene?.play("sign");
      const out = await chain.takeOut(camp, plan);
      const done: { text: string; link?: string }[] = [];
      if (out.bondsOut) done.push({ text: t.leavesCamp(usd(plan.bonds)), link: tx(out.bondsOut) });
      if (out.sale?.sold) {
        done.push({ text: t.soldAtLeast(usd(out.sale.minimum)), link: tx(out.sale.hash) });
      } else if (out.sale) {
        setOffer(out.sale.offer);
        done.push({ text: t.belowMinimum });
      }
      if (out.fuelOut) done.push({ text: t.fuelLeaves(usd(plan.fuel)), link: tx(out.fuelOut) });
      setLines(done);
      if (toExchange) await send(done);
      else done.push({ text: t.inEntry });
      setLines(done);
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
          {plan !== null && plan.bonds > 0n && <p>{t.leavesCamp(usd(plan.bonds))}</p>}
          {plan?.sell && plan.atLeast !== null && <p>{t.soldAtLeast(usd(plan.atLeast))}</p>}
          {plan?.sell && plan.atLeast === null && <p className="hint">{t.noSaleWithoutTap}</p>}
          {plan !== null && plan.fuel > 0n && <p>{t.fuelLeaves(usd(plan.fuel))}</p>}
          {plan !== null && plan.signatures > 1 && <p className="hint">{t.twoSignatures}</p>}
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={toExchange}
          onChange={(e) => {
            setToExchange(e.target.checked);
          }}
        />{" "}
        {t.toExchange}
      </label>
      {toExchange && (
        <div className="form">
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
          {IS_TESTNET && DEPLOYMENT.exchange && <p className="hint">{DEPLOYMENT.exchange.label}</p>}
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
            />{" "}
            {t.noMemo}
          </label>
          <p className="hint">{t.memoWarn}</p>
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
          {!asXlm && <p className="hint">{t.usdcOnly}</p>}
        </div>
      )}
      <p className="hint">{t.viaEntry}</p>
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
          className="link"
          disabled={act.state !== "idle" || dest.trim() === ""}
          onClick={() => void sendOnly()}
        >
          {t.sendToExchange} · {t.inEntry}
        </button>
      )}
      {offer !== null && (
        <button type="button" disabled={act.state !== "idle"} onClick={() => void sellNow(offer)}>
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
  onClose: () => void;
  onLang: () => void;
}) {
  const { t } = p;
  const [section, setSection] = useState<"proof" | "risk" | "network" | null>(null);
  return (
    <Sheet title={t.menu} onClose={p.onClose} closeLabel={t.close}>
      <nav className="menu">
        <button
          type="button"
          onClick={() => {
            setSection("proof");
          }}
        >
          {t.proof}
        </button>
        <button
          type="button"
          onClick={() => {
            setSection("risk");
          }}
        >
          {t.riskMenu}
        </button>
        <button
          type="button"
          onClick={() => {
            setSection("network");
          }}
        >
          {t.networkMenu}
        </button>
        <button type="button" onClick={p.onLang}>
          {t.language}
        </button>
      </nav>
      {section === "proof" && (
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
          {p.view?.nav && (
            <div>
              <dt>USTRY NAV on mainnet (RedStone)</dt>
              <dd>
                {(Number(p.view.nav.nav7) / 1e7).toFixed(5)} ·{" "}
                {new Date(p.view.nav.timestamp * 1000).toISOString().slice(0, 16)} UTC
              </dd>
            </div>
          )}
          {IS_TESTNET && (
            <div>
              <dt>{t.standIns}</dt>
              <dd>{DEPLOYMENT.assets.ustryLabel ?? "pUSTRY"}; a labelled testnet Aquarius pool</dd>
            </div>
          )}
          <div>
            <dt>wasm (sha256)</dt>
            <dd className="mono">
              {Object.entries(DEPLOYMENT.wasm)
                .map(([k, v]) => `${k} ${v.slice(0, 12)}…`)
                .join(" · ")}
            </dd>
          </div>
        </dl>
      )}
      {section === "risk" && (
        <ul className="risk">
          <li>{t.risk1}</li>
          <li>{t.risk2}</li>
          <li>{t.risk3}</li>
          <li>{t.risk4}</li>
        </ul>
      )}
      {section === "network" && <p>{NETWORK === "testnet" ? "TEST · play money" : "MAIN"}</p>}
    </Sheet>
  );
}

export { toUnits };
