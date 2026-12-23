/** The feedback form's route. */
import { afterEach, describe, expect, it } from "vitest";

import {
  FEEDBACK_PER_DAY,
  TEXT_MAX,
  feedbackRoute,
  readFeedback,
  type Feedback,
  type SaveFeedback,
} from "../src/feedback.ts";
import { createApp } from "../src/http.ts";

const answers = {
  site: "mainnet",
  understood: "partly",
  stuck: "  The PIN step.  ",
  wouldUse: "maybe",
  why: "",
  name: "@someone",
  mayQuote: true,
};

let app = createApp({ logger: false });
afterEach(async () => {
  await app.close();
  app = createApp({ logger: false });
});
let client = 0;
/** Each post from another address, so the per-address limit of http.ts is not what answers. */
const post = (body: unknown) =>
  app.inject({
    method: "POST",
    url: "/api/feedback",
    headers: { "x-forwarded-for": `198.51.100.${String(client++ % 250)}` },
    payload: body as object,
  });

describe("readFeedback", () => {
  it("trims the answers and keeps an empty one as null", () => {
    expect(readFeedback(answers)).toEqual({ ...answers, stuck: "The PIN step.", why: null });
  });

  it("does not take a consent to quote that was not given", () => {
    expect(readFeedback({ ...answers, mayQuote: "no" })).toMatchObject({ mayQuote: false });
    expect(readFeedback({ understood: "yes" })).toMatchObject({ mayQuote: false, name: null });
  });

  it("refuses a form without an answer, an unknown choice and a text that is too long", () => {
    expect(readFeedback({ site: "practice", stuck: " ", name: "@someone" })).toBe("empty");
    expect(readFeedback({ ...answers, understood: "maybe" })).toBe("invalid");
    expect(readFeedback({ ...answers, stuck: "x".repeat(TEXT_MAX + 1) })).toBe("invalid");
    expect(readFeedback({ ...answers, why: 7 })).toBe("invalid");
    expect(readFeedback("text")).toBe("invalid");
  });
});

describe("POST /api/feedback", () => {
  const failures: string[] = [];
  const route = (save: SaveFeedback | null, now?: () => number) => {
    failures.length = 0;
    feedbackRoute(app, save, (reason) => failures.push(reason), now);
  };

  it("saves the answers and nothing about who sent them", async () => {
    const saved: Feedback[] = [];
    route((f) => {
      saved.push(f);
      return Promise.resolve();
    });
    const res = await post({ ...answers, camp: "CABC", ip: "198.51.100.1" });
    expect([res.statusCode, res.json()]).toEqual([200, { saved: true }]);
    expect(saved).toEqual([{ ...answers, stuck: "The PIN step.", why: null }]);
  });

  it("never says that an answer was saved when it was not", async () => {
    route(() => Promise.reject(Object.assign(new Error("The PIN step."), { code: "57P01" })));
    const res = await post(answers);
    expect([res.statusCode, res.json()]).toEqual([503, { error: "not_saved" }]);
    // The database's own words can repeat the answer: only its code is reported.
    expect(failures).toEqual(["57P01"]);
  });

  it("says so when no database is set, and refuses an empty form", async () => {
    route(null);
    expect((await post(answers)).statusCode).toBe(503);
    expect((await post({})).json()).toEqual({ error: "empty" });
  });

  it("keeps a limited number a day, and starts again the next day", async () => {
    let time = Date.UTC(2026, 11, 24, 23, 59);
    let saved = 0;
    route(
      () => {
        saved++;
        return Promise.resolve();
      },
      () => time,
    );
    for (let i = 0; i < FEEDBACK_PER_DAY; i++) await post(answers);
    client = 0;
    expect((await post(answers)).statusCode).toBe(503);
    expect(saved).toBe(FEEDBACK_PER_DAY);
    time += 120_000;
    expect((await post(answers)).statusCode).toBe(200);
  });
});
