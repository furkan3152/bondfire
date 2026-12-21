/**
 * The service's answer to an unknown path: a page in words for a browser,
 * a JSON code for the API.
 */
import { describe, expect, it } from "vitest";

import { notFoundPage } from "../src/notfound.ts";

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

describe("notFoundPage", () => {
  it("gives a browser a page with a link home", () => {
    const page = notFoundPage("GET", "/nope", BROWSER);
    expect(page.type).toMatch(/^text\/html/);
    expect(page.body).toContain('<a href="/">Back to Bondfire</a>');
    expect(page.body).not.toContain("statusCode");
  });

  it("keeps JSON for the API, for other methods and for clients that do not ask for HTML", () => {
    for (const [method, url, accept] of [
      ["GET", "/api/practice/nope", BROWSER],
      ["POST", "/nope", BROWSER],
      ["GET", "/nope", "application/json"],
      ["GET", "/nope", undefined],
    ] as const) {
      const page = notFoundPage(method, url, accept);
      expect(page.type).toMatch(/^application\/json/);
      expect(JSON.parse(page.body)).toEqual({ error: "not_found" });
    }
  });
});
