/**
 * Which submission failures prove that nothing landed. A keeper buy is
 * retried, or paid by another fee payer, only after such a failure; any
 * other failure is an {@link OutcomeUnknownError}, which is never retried,
 * because the first transaction may still be applied.
 */
import { PluginExecutionError } from "@openzeppelin/relayer-plugin-channels";

/** The transaction may have been submitted; do not sign another buy for this camp in this run. */
export class OutcomeUnknownError extends Error {
  constructor(
    message: string,
    /** The submitted transaction's hash, when the service or RPC named one. */
    readonly hash: string | null = null,
  ) {
    super(`buy outcome unknown: ${message}`);
    this.name = "OutcomeUnknownError";
  }
}

/**
 * Channels error codes raised before the service submits anything
 * (`@openzeppelin/relayer-plugin-channels` 0.21.1, `dist/plugin/*.js`).
 * `WAIT_TIMEOUT` and `ONCHAIN_FAILED` are after submission and absent here.
 */
const PRE_SUBMISSION = new Set([
  "INVALID_PARAMS",
  "INVALID_PAYLOAD",
  "INVALID_UNSIGNED_XDR",
  "INVALID_ENVELOPE_TYPE",
  "INVALID_SIGNATURE",
  "INVALID_ACTION",
  "SIMULATION_FAILED",
  "SIMULATION_INVALID_RESPONSE",
  "SIMULATION_RPC_FAILURE",
  "SIMULATION_NETWORK_ERROR",
  "SIMULATION_SIGNED_AUTH_VALIDATION_FAILED",
  "ASSEMBLY_FAILED",
  "AUTH_EXPIRY_TOO_SHORT",
  "TIMEBOUNDS_TOO_FAR",
  "TIMEBOUNDS_EXPIRED",
  "POOL_CAPACITY",
  "NO_CHANNELS_CONFIGURED",
  "FEE_LIMIT_EXCEEDED",
  "FEE_MISMATCH",
  "UNAUTHORIZED",
  "API_KEY_REQUIRED",
  "UNSUPPORTED_NETWORK",
]);

type Details = { code?: unknown; id?: unknown; hash?: unknown; details?: Details } | undefined;

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** The code and any submission id or hash of a Channels execution error. */
export function channelsErrorInfo(error: PluginExecutionError): {
  code: string | null;
  submitted: string | null;
} {
  const d = error.errorDetails as Details;
  const code = str(d?.code) ?? str(d?.details?.code);
  const submitted =
    str(d?.hash) ?? str(d?.details?.hash) ?? str(d?.id) ?? str(d?.details?.id) ?? null;
  return { code, submitted };
}

/** Channels refused the request before submitting it: another payer may pay for it. */
export function channelsRefused(error: unknown): boolean {
  if (!(error instanceof PluginExecutionError)) return false;
  const { code, submitted } = channelsErrorInfo(error);
  return code !== null && PRE_SUBMISSION.has(code) && submitted === null;
}
