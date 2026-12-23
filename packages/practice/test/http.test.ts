/** The service's HTTP shell (SPEC 3.7 "per-IP limit", 6.4 `csp_headers_present`). */
import { afterEach, describe, expect, it } from "vitest";

import { API_LIMIT, CSP, createApp } from "../src/http.ts";

let app = createApp({ logger: false });
afterEach(async () => {
  await app.close();
  app = createApp({ logger: false });
});

const get = (url: string, ip: string) =>
  app.inject({ method: "GET", url, headers: { "x-forwarded-for": ip } });

describe("http shell", () => {
  it("per_ip_limit_uses_the_forwarded_client_address", async () => {
    app.get("/api/ping", () => ({ ok: true }));
    app.get("/healthz", () => ({ ok: true }));
    for (let i = 0; i < API_LIMIT; i++)
      expect((await get("/api/ping", "198.51.100.1")).statusCode).toBe(200);
    expect((await get("/api/ping", "198.51.100.1")).statusCode).toBe(429);
    // Another visitor behind the same proxy has its own bucket.
    expect((await get("/api/ping", "198.51.100.2")).statusCode).toBe(200);
    // Pages and /healthz are not limited.
    expect((await get("/healthz", "198.51.100.1")).statusCode).toBe(200);
  });

  it("a client-supplied leftmost X-Forwarded-For entry does not get a new bucket", async () => {
    app.get("/api/ping", () => ({ ok: true }));
    // The proxy appends the address it saw (198.51.100.4) to what the client sent.
    for (let i = 0; i < API_LIMIT; i++)
      expect((await get("/api/ping", `203.0.113.${String(i)}, 198.51.100.4`)).statusCode).toBe(200);
    expect((await get("/api/ping", "203.0.113.99, 198.51.100.4")).statusCode).toBe(429);
    expect((await get("/api/ping", "198.51.100.4")).statusCode).toBe(429);
  });

  it("csp_headers_present", async () => {
    app.get("/", (_req, reply) => reply.type("text/html").send("<!doctype html><p>camp</p>"));
    const res = await get("/", "198.51.100.3");
    expect(res.headers["content-security-policy"]).toBe(CSP);
    expect(CSP).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(CSP).toContain("frame-ancestors 'none'");
    // The gift page's wallet list loads each wallet's icon from the kit's host, and only there.
    expect(CSP).toContain("img-src 'self' data: blob: https://stellar.creit.tech;");
    expect(CSP).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000");
  });
});
