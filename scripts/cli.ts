/**
 * Small helpers shared by the command-line scripts: explorer links, and one
 * readable line when the network cannot be reached at all.
 */

/** A stellar.expert link to a transaction. */
export function txLink(network: "testnet" | "mainnet", hash: string): string {
  return `https://stellar.expert/explorer/${network === "testnet" ? "testnet" : "public"}/tx/${hash}`;
}

const TRANSPORT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
]);

function code(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const c = (value as { code?: unknown }).code;
  return typeof c === "string" ? c : null;
}

/**
 * True when `error` means no answer came from the server at all (DNS,
 * refused or reset connection, timeout, TLS failure, or fetch's bare
 * "fetch failed"), as opposed to an answer that refused something. Covers
 * fetch errors (the code is on `cause`) and axios errors (`code` on the
 * error, no `response`).
 */
export function isTransportError(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e !== undefined && e !== null && depth < 5; depth++) {
    const c = code(e);
    if (c !== null && TRANSPORT_CODES.has(c)) return true;
    if (c === "ERR_NETWORK" || c === "ECONNABORTED") return true;
    if (e instanceof Error && e.message === "fetch failed") return true;
    if (e instanceof AggregateError && e.errors.some((x) => isTransportError(x))) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** The one line printed when `url` cannot be reached. */
export function unreachable(url: string, what = "nothing was checked"): string {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  return `could not reach ${host}: ${what}. Check your network or proxy and run it again.`;
}
