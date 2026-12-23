/**
 * The testnet service's HTTP shell: the per-IP limit on `/api/` routes and
 * the security headers on every response. Routes are added by `server.ts`.
 */
import Fastify, { type FastifyInstance } from "fastify";

/** Requests per minute per client address on `/api/` routes. */
export const API_LIMIT = 10;

/**
 * Proxy hops in front of the service whose `X-Forwarded-For` entries are
 * trusted, counted from the right. Render's proxy appends the address it
 * saw to any header the client sent, so the leftmost entry is the client's
 * own claim and must not choose the bucket; one hop takes the entry Render
 * appended. The real hop count on Render was not measured: set
 * TRUST_PROXY_HOPS if `req.ip` turns out to be a proxy address there.
 */
export const PROXY_HOPS = 1;

/**
 * The app loads its own scripts, styles, fonts and key worker only; the
 * wallet kit and the RPC need HTTPS connections and wallet frames, and the
 * kit's wallet list shows each wallet's icon from stellar.creit.tech.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://stellar.creit.tech",
  "font-src 'self'",
  "connect-src 'self' https: wss:",
  "worker-src 'self' blob:",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function createApp(opts: { logger?: boolean; proxyHops?: number } = {}): FastifyInstance {
  const app = Fastify({
    // Render's proxy forwards the client address in X-Forwarded-For; without
    // this every visitor shares the proxy's address and one bucket. Only the
    // trusted hops count (see PROXY_HOPS). A function, because this Fastify
    // version treats a numeric `trustProxy` as trusting nothing. Hop 0 is
    // the socket peer (Render's proxy; the service is not reachable directly).
    trustProxy: (_addr: string, hop: number) => hop < (opts.proxyHops ?? PROXY_HOPS),
    logger:
      opts.logger === false ? false : { level: "info", redact: ["req.headers.authorization"] },
  });

  const hits = new Map<string, number[]>();
  const limited = (ip: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    recent.push(now);
    hits.set(ip, recent);
    return recent.length > API_LIMIT;
  };
  // Forget idle clients so the map does not grow without bound.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(ip);
  }, 60_000);
  sweep.unref();
  app.addHook("onClose", () => {
    clearInterval(sweep);
  });

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/api/") && limited(req.ip)) {
      await reply.code(429).send({ error: "rate_limited" });
    }
  });

  app.addHook("onSend", (_req, reply, payload, done) => {
    void reply.header("Content-Security-Policy", CSP);
    void reply.header("X-Content-Type-Options", "nosniff");
    void reply.header("Referrer-Policy", "no-referrer");
    // This host only: the service also answers on onrender.com, which it does not control.
    void reply.header("Strict-Transport-Security", "max-age=31536000");
    done(null, payload);
  });

  return app;
}
