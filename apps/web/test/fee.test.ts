/** The question before a high network fee: the exact fee, a hold to pay it, and a way out. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { FeeSheet } from "../src/ui/fee.tsx";
import { STRINGS as t } from "../src/ui/strings.ts";

it("shows the exact fee on the sheet and on the hold button, and offers not to pay", () => {
  const page = renderToStaticMarkup(
    createElement(FeeSheet, { t, fee: 410_000_123n, onAnswer: () => undefined }),
  );
  expect(page.split("41.0000123 XLM")).toHaveLength(3);
  expect(page).toContain('class="hold"');
  expect(page).toContain(t.notNow);
});
