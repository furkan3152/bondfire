/**
 * The feedback page, `/feedback` on the practice site only. The real-money
 * site links here with `?from=mainnet`, so its own origin, which holds owner
 * keys, gets no form and no database. The page reads nothing from the camp.
 */
import { useMemo, useState } from "react";

import { REPOSITORY } from "../env.ts";
import type { SceneState } from "../scene/scene.ts";
import { Sheet, arrowChoose } from "../ui/common.tsx";
import { Stage } from "../ui/Stage.tsx";

/** The limits of packages/practice/src/feedback.ts. */
const TEXT_MAX = 2_000;
const NAME_MAX = 80;
const NO_ICONS: never[] = [];

const t = {
  title: "Your feedback",
  intro: "Bondfire is new. Say what you really think, in any language. Every question is optional.",
  understood: "Did the first screen tell you what it does?",
  stuck: "Where did you get stuck? What was unclear?",
  wouldUse: "Would you use it with your own money?",
  why: "Why, or why not?",
  name: "Name or @handle (optional)",
  quote: "You may quote my words in public",
  privacy:
    "We keep only what you write here, not your address or your camp. Never write your PIN, your 24 words or a key.",
  send: "Send",
  sending: "Sending…",
  thanks: "Thank you. It is saved, and we will read it.",
  empty: "Answer at least one question first.",
  failed: "It was not saved. Your words are still here: try again in a minute, or open an issue on",
  back: "Back to Bondfire",
} as const;

type State = "idle" | "sending" | "sent" | "empty" | "failed";

function Choice<V extends string>(p: {
  label: string;
  options: readonly (readonly [V, string])[];
  chosen: V | null;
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

export function Feedback() {
  const [understood, setUnderstood] = useState<"yes" | "partly" | "no" | null>(null);
  const [wouldUse, setWouldUse] = useState<"yes" | "maybe" | "no" | null>(null);
  const [stuck, setStuck] = useState("");
  const [why, setWhy] = useState("");
  const [name, setName] = useState("");
  const [mayQuote, setMayQuote] = useState(false);
  const [state, setState] = useState<State>("idle");
  const scene = useMemo<SceneState>(
    () => ({ tier: 2, logs: 3, wood: 2, sack: false, keeper: true, presents: 0, cracked: false }),
    [],
  );
  const site =
    new URLSearchParams(location.search).get("from") === "mainnet" ? "mainnet" : "practice";

  async function send() {
    if (understood === null && wouldUse === null && !stuck.trim() && !why.trim()) {
      setState("empty");
      return;
    }
    setState("sending");
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site, understood, stuck, wouldUse, why, name, mayQuote }),
        signal: AbortSignal.timeout(30_000),
      });
      const reply = (await res.json()) as { saved?: unknown };
      setState(res.ok && reply.saved === true ? "sent" : "failed");
    } catch {
      setState("failed");
    }
  }

  return (
    <main>
      <Stage mode="gift" state={scene} icons={NO_ICONS} sheetOpen>
        <h1 className="sr-only">Bondfire</h1>
      </Stage>
      <Sheet title={t.title} className="gift-panel" modal={false}>
        {state === "sent" ? (
          <p className="strong" role="status">
            {t.thanks}
          </p>
        ) : (
          <form
            className="form feedback"
            onSubmit={(e) => {
              e.preventDefault();
              if (state !== "sending") void send();
            }}
          >
            <p>{t.intro}</p>
            <Choice
              label={t.understood}
              options={[
                ["yes", "Yes"],
                ["partly", "Partly"],
                ["no", "No"],
              ]}
              chosen={understood}
              onChoose={setUnderstood}
            />
            <label>
              {t.stuck}
              <textarea
                rows={3}
                maxLength={TEXT_MAX}
                value={stuck}
                onChange={(e) => {
                  setStuck(e.target.value);
                }}
              />
            </label>
            <Choice
              label={t.wouldUse}
              options={[
                ["yes", "Yes"],
                ["maybe", "Maybe"],
                ["no", "No"],
              ]}
              chosen={wouldUse}
              onChoose={setWouldUse}
            />
            <label>
              {t.why}
              <textarea
                rows={3}
                maxLength={TEXT_MAX}
                value={why}
                onChange={(e) => {
                  setWhy(e.target.value);
                }}
              />
            </label>
            <label>
              {t.name}
              <input
                type="text"
                autoComplete="off"
                maxLength={NAME_MAX}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={mayQuote}
                onChange={(e) => {
                  setMayQuote(e.target.checked);
                }}
              />
              {t.quote}
            </label>
            <p className="muted">{t.privacy}</p>
            <button type="submit" className="wb primary" disabled={state === "sending"}>
              {state === "sending" ? t.sending : t.send}
            </button>
            {state === "empty" && (
              <p className="warn" role="alert">
                {t.empty}
              </p>
            )}
            {state === "failed" && (
              <p className="warn" role="alert">
                {t.failed}{" "}
                <a href={`${REPOSITORY}/issues`} target="_blank" rel="noreferrer">
                  GitHub
                </a>
                .
              </p>
            )}
          </form>
        )}
        {site === "practice" && <a href="/">{t.back}</a>}
      </Sheet>
    </main>
  );
}
