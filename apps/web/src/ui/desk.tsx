/**
 * The page around the game screen: the three number plates under it, the
 * desk beside it (its head, the plan and the log, the three actions), and the
 * first screen's card, steps and terms. Loaded with the first paint; the actions themselves are sheets.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import { MIN_AMOUNT, ledgerDate } from "@bondfire/core/entry";

import { CAMP_LIMIT, CARRY_MAX, ENTRY_KEEPS, UNIT, type CampView } from "../chain/constants.ts";
import { BOND_NAME, EXPLORER, FEEDBACK, OTHER_SITE, PRACTICE, REPOSITORY } from "../env.ts";
import type { Ctx } from "../scene/art.ts";
import { DESK_ICONS, type Sprite } from "../scene/icons.ts";
import { drawSnowCap } from "../scene/window.ts";
import { NetworkBadge, PixelIcon, dayDate, fullDate, priceCap, usd, usdSpent } from "./common.tsx";
import { accountFull, campValue, entryHasSpare, nextBuy, takenOut } from "./home.ts";
import { planText, renewLine, woodLasts } from "./plan.ts";
import { fetchHealth, readKeeperMode, type KeeperMode } from "./practice.ts";
import type { T } from "./strings.ts";

/** A canvas as large as its place on the page, one canvas pixel per page pixel (--u). */
function Pixels(props: {
  className: string;
  draw: (g: Ctx, w: number, h: number, seed: number) => void;
  seed?: number;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { draw, seed = 0 } = props;
  useEffect(() => {
    const el = place.current;
    const c = canvas.current;
    if (el === null || c === null) return;
    const paint = () => {
      const u = parseFloat(getComputedStyle(el).getPropertyValue("--u")) || 3;
      c.width = Math.ceil(el.clientWidth / u);
      c.height = Math.round(el.clientHeight / u);
      c.style.width = `${String(c.width * u)}px`;
      c.style.height = `${String(c.height * u)}px`;
      const g = c.getContext("2d");
      if (g) draw(g, c.width, c.height, seed);
    };
    paint();
    const watch = new ResizeObserver(paint);
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [draw, seed]);
  return (
    <span ref={place} className={`pixels ${props.className}`} aria-hidden="true">
      <canvas ref={canvas} />
    </span>
  );
}

const SnowCap = (props: { seed: number }) => (
  <Pixels className="snowcap" draw={drawSnowCap} seed={props.seed} />
);

/** Sparse snow in front of the dark wall. */
export function Night() {
  return (
    <div className="night" aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}

const Icon = (props: { of: Sprite; className?: string }) => (
  <PixelIcon
    rows={props.of.rows}
    map={props.of.map}
    {...(props.className === undefined ? {} : { className: props.className })}
  />
);

// ---------- the number plates under the game screen ----------

function Plate(props: { icon: Sprite; seed: number; children: ReactNode }) {
  return (
    <div className="plate">
      <SnowCap seed={props.seed} />
      <Icon of={props.icon} />
      <p>{props.children}</p>
    </div>
  );
}

/** What the hosted bot says about its own runs. */
interface BotRuns {
  t: T;
  nextRun: number | null;
  loopRunning: boolean;
  paused: boolean;
  /** The app is moving money in, or is about to. */
  moneyComing: boolean;
}

/** The day of the next buy, or what the bot waits for, after the line's own first words. */
function upNext(view: CampView, b: BotRuns): { label: string; when: string } {
  const full = accountFull(view, CAMP_LIMIT);
  const next = nextBuy(view, b.t, b.nextRun, b.loopRunning, b.paused, b.moneyComing, full);
  const cut = next.indexOf(" · ");
  return cut < 0
    ? { label: b.t.nextBuy, when: next }
    : { label: next.slice(0, cut), when: next.slice(cut + 3) };
}

export function Plates(props: BotRuns & { view: CampView | null }) {
  const { t, view } = props;
  const wait = <span className="bar" />;
  const value = view === null ? null : campValue(view);
  const { label, when } = view === null ? { label: t.nextBuy, when: "" } : upNext(view, props);
  return (
    <div
      className="numbers plates"
      {...(view === null ? { "aria-busy": true, role: "group", "aria-label": t.loading } : {})}
    >
      <Plate icon={DESK_ICONS.coin} seed={11}>
        {view === null ? (
          wait
        ) : (
          <a
            className={value === null ? "big words" : "big"}
            href={`${EXPLORER}/contract/${view.camp}`}
            target="_blank"
            rel="noreferrer"
          >
            {value === null ? t.navUnavailable : `$${usd(value)}`}
          </a>
        )}{" "}
        <small>{t.inCamp}</small>
      </Plate>
      <Plate icon={DESK_ICONS.bond} seed={23}>
        {view === null ? wait : <b className="big">{usd(view.bonds)}</b>} <small>{t.bonds}</small>
      </Plate>
      <Plate icon={DESK_ICONS.calendar} seed={37}>
        <small>{label}</small>
        <span className="sr-only"> · </span>
        {view === null ? (
          wait
        ) : (
          <b className={when.length > 12 ? "big words" : "big date"}>{when}</b>
        )}
      </Plate>
    </div>
  );
}

// ---------- the desk: its head, the two sheets on it and the three actions ----------

export type DeskPart = "wood" | "pass" | "takeout" | "menu";

/** The beam over the desk: whose place this is, which money, and the menu. */
export function DeskHead(props: {
  t: T;
  menuOpen: boolean;
  disabled: boolean;
  onMenu: () => void;
}) {
  const { t } = props;
  return (
    <header className="beam">
      <SnowCap seed={53} />
      <h2>{t.myAccount}</h2>
      <NetworkBadge />
      <button
        type="button"
        className="menu-button"
        data-part="menu"
        aria-label={t.menu}
        aria-expanded={props.menuOpen}
        disabled={props.disabled}
        onClick={props.onMenu}
      >
        <Icon of={DESK_ICONS.menu} />
      </button>
    </header>
  );
}

/** The three things an owner does, on boards in line with the number plates. */
export function Actions(props: {
  t: T;
  open: DeskPart | null;
  /** Why one cannot be opened now: nothing is read yet, or an action runs. */
  disabled: Partial<Record<DeskPart, boolean>>;
  onOpen: (part: DeskPart) => void;
}) {
  const { t } = props;
  const actions: [DeskPart, string, Sprite][] = [
    ["wood", t.addWood, DESK_ICONS.logs],
    ["pass", t.pass, DESK_ICONS.plan],
    ["takeout", t.takeOut, DESK_ICONS.sledge],
  ];
  return (
    <nav className="actions" aria-label="Bondfire">
      {actions.map(([part, label, icon], i) => (
        <button
          key={part}
          type="button"
          data-part={part}
          aria-current={props.open === part ? "true" : undefined}
          disabled={props.disabled[part] === true}
          onClick={() => {
            props.onOpen(part);
          }}
        >
          <SnowCap seed={71 + i * 12} />
          <Icon of={icon} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

/** One line of a sheet: what it is on the left, the value on the right. */
const Row = (props: { label: ReactNode; id?: string; children: ReactNode }) => (
  <div id={props.id} tabIndex={props.id === undefined ? undefined : -1}>
    <dt>{props.label}</dt>
    <dd>{props.children}</dd>
  </div>
);

/** What failed or stopped, with the ways on from it. */
export function AlertLine(props: {
  t: T;
  text: string;
  onRetry: (() => void) | null;
  onReload: (() => void) | null;
  onClose: (() => void) | null;
}) {
  const { t } = props;
  const ways: [string, (() => void) | null][] = [
    [t.retry, props.onRetry],
    [t.reload, props.onReload],
    [t.close, props.onClose],
  ];
  return (
    <p className="error-line" role="alert">
      {props.text}
      {ways.map(
        ([label, go]) =>
          go !== null && (
            <span key={label}>
              {" "}
              <button type="button" className="link" onClick={go}>
                {label}
              </button>
            </span>
          ),
      )}
    </p>
  );
}

/** The figures on the page are from an earlier read. */
export const StaleLine = (props: { t: T; since: number; onRetry: () => void }) => (
  <button type="button" className="link stale" onClick={props.onRetry}>
    {props.t.updated(Math.floor((Date.now() - props.since) / 60_000))}
  </button>
);

/** The one thing that waits for the owner, if anything does. */
function waitsFor(
  view: CampView,
  t: T,
  moneyComing: boolean,
): { label: string; part: "wood" | "pass" } | null {
  const wood = moneyComing ? null : ({ label: t.addWood, part: "wood" } as const);
  if (!view.campExists) return wood;
  if (view.keeper === null) return { label: t.step2Title, part: "pass" };
  const renew = renewLine(view, t);
  if (renew !== null) return { label: renew, part: "pass" };
  return view.fuel < MIN_AMOUNT && !accountFull(view, CAMP_LIMIT) ? wood : null;
}

/** The newest buys the log shows. */
const LOG_LINES = 3;

export function Overview(
  props: BotRuns & {
    view: CampView | null;
    stale: number | null;
    /** Notices: the step that runs now, a receipt, or what failed. */
    notice: ReactNode;
    busy: boolean;
    onOpen: (part: "wood" | "pass" | "send") => void;
    onRetry: () => void;
  },
) {
  const { t, view } = props;
  if (view === null) {
    // Loading shows bars, never 0; a failed first read says so, with a retry.
    return (
      <section className="paper note" aria-label={t.myPlan}>
        <h3>{t.myPlan}</h3>
        {props.notice}
        {props.stale === null ? (
          <>
            <p className="muted">{t.readingCamp}</p>
            <span className="bar" />
            <span className="bar" />
          </>
        ) : (
          <p role="alert">
            {t.cantReach}{" "}
            <button type="button" className="link" onClick={props.onRetry}>
              {t.retry}
            </button>
          </p>
        )}
      </section>
    );
  }
  const date = (ledger: number) => ledgerDate(ledger, view.ledger, view.ledgerAt, view.pace);
  const pass = view.keeper;
  const lasts = woodLasts(view, t);
  const todo = waitsFor(view, t, props.moneyComing);
  const next = upNext(view, props);
  const waiting = takenOut(view);
  const ended = pass?.state === "ended";
  const buys = [...view.planBuys].sort((a, b) => b.ledger - a.ledger).slice(0, LOG_LINES);
  const { entry } = view;
  return (
    <>
      <section className="paper note" aria-labelledby="my-plan">
        <h3 id="my-plan">{t.myPlan}</h3>
        {props.notice}
        {props.stale !== null && <StaleLine t={t} since={props.stale} onRetry={props.onRetry} />}
        {waiting !== null && (
          <>
            <p className="strong">{t.inEntryNow(usd(waiting))}</p>
            <button
              type="button"
              className="wb primary"
              disabled={props.busy}
              onClick={() => {
                props.onOpen("send");
              }}
            >
              {t.sendToExchange}
            </button>
          </>
        )}
        {pass === null ? (
          <p>{t.noPlanYet}</p>
        ) : (
          <dl>
            {!ended && (
              <>
                <Row label={t.botBuys}>{planText(pass, t)}</Row>
                <Row label={t.highestPrice}>{t.perBond(priceCap(pass.maxPrice))}</Row>
                {/* A run of the bot is not a promised buy: the run may still skip the camp. */}
                <Row label={next.label === t.nextRun ? t.nextRunRow : t.nextBuyRow}>
                  {next.when}
                </Row>
              </>
            )}
            <Row label={ended ? t.endedRow : t.ends}>{fullDate(date(pass.validUntil))}</Row>
          </dl>
        )}
        {lasts !== null && <p className="muted">{lasts}</p>}
        {todo !== null && (
          <button
            type="button"
            className="wb primary"
            disabled={props.busy}
            onClick={() => {
              props.onOpen(todo.part);
            }}
          >
            {todo.label}
          </button>
        )}
      </section>
      <section className="paper note" aria-labelledby="camp-log">
        <h3 id="camp-log">{t.campLog}</h3>
        <dl>
          {buys.map((b) => (
            <Row
              key={b.ledger}
              label={
                <>
                  {t.botBought} ·{" "}
                  <a
                    href={`${EXPLORER}/ledger/${String(b.ledger)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {dayDate(date(b.ledger))}
                  </a>
                </>
              }
            >
              ${usdSpent(b.amount)}
            </Row>
          ))}
          {buys.length === 0 && view.lastBuyLedger > 0 && (
            <Row label={t.lastBuyLabel}>
              <a
                href={`${EXPLORER}/ledger/${String(view.lastBuyLedger)}`}
                target="_blank"
                rel="noreferrer"
              >
                {dayDate(date(view.lastBuyLedger))}
              </a>
            </Row>
          )}
          {buys.length === 0 && view.lastBuyLedger === 0 && (
            <Row label={t.lastBuyLabel}>{t.lastBuy(0)}</Row>
          )}
          <Row
            id="entry-wallet"
            label={
              <>
                {t.entryWallet} · {t.notPq}
                {/* Only the reserve and fee float left: no send is offered that cannot work. */}
                {entryHasSpare(entry, ENTRY_KEEPS) ? (
                  <button
                    type="button"
                    className="link"
                    disabled={props.busy}
                    onClick={() => {
                      props.onOpen("send");
                    }}
                  >
                    {(entry.ustry ?? 0n) > 0n ? t.sackActions : t.sendToExchange}
                  </button>
                ) : (
                  entry.xlm > 0n && <small>{t.nothingToSend}</small>
                )}
              </>
            }
          >
            {entry.read ? (
              <>
                <span>{usd(entry.xlm)} XLM</span>
                {(entry.usdc ?? 0n) > 0n && <span>${usd(entry.usdc ?? 0n)} USDC</span>}
                {(entry.ustry ?? 0n) > 0n && (
                  <span>{t.entryBonds(usd(entry.ustry ?? 0n), BOND_NAME)}</span>
                )}
              </>
            ) : (
              t.cantReach
            )}
          </Row>
        </dl>
      </section>
    </>
  );
}

// ---------- the first screen ----------

export function Welcome(props: {
  t: T;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onOpen: (file: File) => void;
}) {
  const { t } = props;
  return (
    <section className="welcome" aria-labelledby="pitch">
      <header className="pitch">
        <SnowCap seed={61} />
        <h2 id="pitch">{t.tagline}</h2>
      </header>
      <div className="paper">
        <ul className="story">
          <li>
            <Icon of={DESK_ICONS.bot} />
            {t.story1}
          </li>
          <li>
            <Icon of={DESK_ICONS.key} />
            {t.story2}
          </li>
        </ul>
        <button
          type="button"
          className="wb primary start"
          disabled={props.busy}
          onClick={props.onStart}
        >
          <Icon of={DESK_ICONS.fire} />
          <span>
            {PRACTICE ? t.practice : t.light}{" "}
            <small>{PRACTICE ? t.practiceHint : t.realMoney}</small>
          </span>
        </button>
        <label className="wb file">
          <Icon of={DESK_ICONS.key} />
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
        {props.error !== null && (
          <p className="warn" role="alert">
            {props.error}
          </p>
        )}
        <footer>
          <p className="strong">{t.risk3}</p>
          <a href={OTHER_SITE} aria-label={t.otherSiteHint}>
            {t.otherSite} <span aria-hidden="true">›</span>
          </a>
        </footer>
      </div>
    </section>
  );
}

/**
 * The three steps, then the terms; the words only restate what the app does.
 * On testnet the terms name the stand-in and, from /healthz, who decides on
 * the hosted bot's runs.
 */
export function HowItWorks(props: { t: T }) {
  const { t } = props;
  const [mode, setMode] = useState<KeeperMode | null>(null);
  useEffect(() => {
    void fetchHealth().then((h) => {
      setMode(readKeeperMode(h));
    });
  }, []);
  const cap = String(CARRY_MAX / UNIT);
  const steps: [string, string, string, Sprite][] = [
    [t.step1Title, t.step1Short, PRACTICE ? t.step1Test(cap) : t.step1(cap), DESK_ICONS.sack],
    [t.step2Title, t.step2Short, t.step2(BOND_NAME), DESK_ICONS.plan],
    [t.step3Title, t.step3Short(BOND_NAME), t.step3(BOND_NAME), DESK_ICONS.sledge],
  ];
  const terms: [Sprite, string][] = [
    [DESK_ICONS.seal, t.risk1],
    [DESK_ICONS.price, t.risk2],
    [DESK_ICONS.coin, t.earns],
    ...(PRACTICE ? ([[DESK_ICONS.bond, t.fineTestnet]] as [Sprite, string][]) : []),
    ...(mode === null ? [] : ([[DESK_ICONS.bot, t.keeperHere(mode)]] as [Sprite, string][])),
  ];
  return (
    <>
      <section className="steps" aria-labelledby="how-title">
        <h2 id="how-title" className="sr-only">
          {t.howTitle}
        </h2>
        <ol>
          {steps.map(([title, short, long, icon], i) => (
            <li key={title}>
              <span className="num" aria-hidden="true">
                {String(i + 1)}
              </span>
              <div className="paper">
                <h3>
                  <Icon of={icon} />
                  {title}
                </h3>
                <p>{short}</p>
                <details className="more-info">
                  <summary>
                    {t.more}
                    <span className="sr-only">: {title}</span>
                  </summary>
                  <p>{long}</p>
                </details>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <section className="terms paper" aria-labelledby="terms-title">
        <h2 id="terms-title" className="nameplate">
          <Icon of={DESK_ICONS.scroll} />
          {t.beforeStart}
        </h2>
        <ul>
          {terms.map(([icon, text]) => (
            <li key={text}>
              <Icon of={icon} />
              <p>{text}</p>
            </li>
          ))}
          <li>
            <Icon of={DESK_ICONS.key} />
            <p>
              {t.source}{" "}
              <a href={REPOSITORY} target="_blank" rel="noreferrer">
                {REPOSITORY.replace("https://", "")}
              </a>
            </p>
          </li>
        </ul>
      </section>
      <p className="tell-us">
        <a href={FEEDBACK} target="_blank" rel="noreferrer">
          {t.tellUs}
        </a>
      </p>
    </>
  );
}
