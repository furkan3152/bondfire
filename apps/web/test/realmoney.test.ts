/** The real-money sheet: warnings and confirmation together, one key per confirmation. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RealMoneySheet } from "../src/ui/realmoney.tsx";
import { STRINGS } from "../src/ui/strings.ts";

const t = STRINGS;
const none = () => undefined;
const html = (busy: boolean, error: string | null = null) =>
  renderToStaticMarkup(
    createElement(RealMoneySheet, { t, busy, error, onConfirm: none, onClose: none }),
  );
const text = (s: string) => renderToStaticMarkup(createElement("i", null, s)).slice(3, -4);
const disabled = (markup: string) => markup.match(/<button[^>]* disabled=""/g)?.length ?? 0;

describe("the real-money sheet", () => {
  it("shows every warning in its first render, before the confirmation", () => {
    const page = html(false);
    const confirm = page.indexOf(text(t.understand));
    expect(confirm).toBeGreaterThan(0);
    for (const line of [t.realMoneyRisks, t.realMoneyWho, t.realMoneyIssuer, t.entryNotPq]) {
      const at = page.indexOf(text(line));
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(confirm);
    }
  });

  it("cannot be confirmed twice or closed while the key is being made", () => {
    expect(disabled(html(false))).toBe(0);
    expect(disabled(html(true))).toBe(2);
  });

  it("says when the key could not be made", () => {
    expect(html(false, t.cantLoad)).toContain(text(t.cantLoad));
    expect(html(false, t.cantLoad)).toContain(text(t.reload));
  });
});
