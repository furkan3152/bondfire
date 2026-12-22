/**
 * The model decider (SPEC 3.7, step 5): one Claude conversation with four
 * read-only tools and a structured final answer. Every input the model sees
 * is a number, an enum or a ledger integer produced by our code; there is
 * no buy tool. The answer is validated by `validateAnswer` before anything
 * acts on it, and the contracts bound whatever gets through.
 */
import Anthropic from "@anthropic-ai/sdk";

import {
  MAX_TOOL_CALLS_PER_ROUND,
  MAX_TOOL_ROUNDS,
  MIN_BUY,
  MODEL_TIMEOUT_MS,
} from "./constants.ts";
import type { BuyKind } from "./due.ts";
import type { ModelResponseInfo } from "./record.ts";
import { ANSWER_SCHEMA } from "./validate.ts";

/** Numbers only; amounts in USDC or USTRY base units (7 decimals). */
export interface CampView {
  fuel: number;
  remaining: number;
  /** The plan: the most one buy may spend, buys per period (2 with dip buying), days of a period. */
  amount: number;
  buys: number;
  period_days: number;
  /** Which of the plan's buys this decision is about; our code decides it, not the model. */
  buy_kind: BuyKind;
  max_price: number;
  window_ledgers_left: number;
  hours_fuel_waiting: number | null;
}

export interface QuoteView {
  out: number;
  /** USDC per USTRY, 7 decimals. */
  price: number;
  guard_floor: number;
}

export interface NavView {
  nav: number | null;
  age_seconds: number | null;
  reference_price: number;
  reference_source: "redstone_nav" | "testnet_rebalancer_target";
}

export interface PricePoint {
  ledger: number;
  pool_price: number;
  nav: number | null;
}

export type AnomalyFlag = "premium_above_threshold" | "reserves_moved" | "off_target";

/** The data behind the tools, for one camp. */
export interface DeciderData {
  campAlias: string;
  cap: bigint;
  camp: CampView;
  quote(amount: bigint): Promise<QuoteView>;
  nav: NavView;
  recentPrices: PricePoint[];
  flags: AnomalyFlag[];
}

export type DeciderResult =
  | { kind: "answer"; raw: unknown; response: ModelResponseInfo }
  | {
      kind: "failure";
      cause: "model_timeout" | "model_invalid";
      detail: string;
      response: ModelResponseInfo | null;
    };

const SYSTEM = `You are the keeper of a savings camp on Stellar. The camp holds USDC ("fuel") and buys USTRY, a tokenised US Treasury fund, from an on-chain pool.
The owner has already set hard limits on chain: the most one buy may spend, the most all buys of a period may spend, and a price ceiling (max_price). Any buy you choose must stay inside them; the contracts reject anything else.
The plan spends up to its amount per period in regular buys and, with dip buying on, up to the amount once more in the same period while the pool sells the bond for at least 0.25% less than its value. Our code has already found which of the two is due (buy_kind) and you decide about that one only. What a regular buy leaves unspent stays due in the period; a dip buy is made once.
You decide two things only: whether to buy now or wait, and how much (an integer amount of USDC base units, 7 decimals, between ${MIN_BUY.toString()} and the camp's cap).
Waiting is useful only when the pool price is unusually high against the reference price or the data looks wrong; a regular buy that waits too long is made by a fixed rule anyway.
Amounts and prices are integers with 7 decimals (10000000 = 1.0). Use the tools to read the camp, a quote and the reference price, then give the final answer.
The note is one plain sentence of at most 160 characters for the owner: no links, no addresses, no advice.`;

const TOOLS: Anthropic.Tool[] = [
  {
    name: "get_camp_state",
    description:
      "Fuel (USDC in the camp), what the plan still allows in this period, the plan (amount per buy, buys per period, days per period), which buy is due, price ceiling, ledgers left in the spending window and hours the buy has been waiting.",
    input_schema: {
      type: "object",
      properties: { camp_alias: { type: "string" } },
      required: ["camp_alias"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_quote",
    description:
      "Pool quote for buying USTRY with `amount` USDC base units: USTRY out, the implied price and the smallest out the price ceiling allows.",
    input_schema: {
      type: "object",
      properties: { amount: { type: "integer" } },
      required: ["amount"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_nav",
    description:
      "Reference price: on mainnet the RedStone USTRY NAV and its age; on testnet the practice pool's rebalancer target (nav is null there).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "get_recent_prices",
    description: "Recent pool prices (and NAV where known) by ledger, oldest first.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
];

/**
 * What a failed tool call tells the model: one of these codes and nothing
 * else. RPC error text, exception messages and inputs never reach the
 * prompt (SPEC 3.7, prompt-injection surface).
 */
export const TOOL_ERRORS = [
  "invalid_amount",
  "unknown_tool",
  "read_failed",
  "too_many_calls",
] as const;
export type ToolErrorCode = (typeof TOOL_ERRORS)[number];

class ToolError extends Error {
  constructor(readonly code: ToolErrorCode) {
    super(code);
  }
}

/** The tool_result content for a failed call: a fixed JSON object. */
export function toolErrorContent(error: unknown): string {
  return JSON.stringify({ error: error instanceof ToolError ? error.code : "read_failed" });
}

async function runTool(data: DeciderData, block: Anthropic.ToolUseBlock): Promise<string> {
  const input = block.input as Record<string, unknown>;
  switch (block.name) {
    case "get_camp_state":
      return JSON.stringify({ ...data.camp, cap: Number(data.cap), anomaly_flags: data.flags });
    case "get_quote": {
      const amount = input.amount;
      if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
        throw new ToolError("invalid_amount");
      }
      const units = BigInt(amount);
      if (units < MIN_BUY || units > data.cap) throw new ToolError("invalid_amount");
      return JSON.stringify(await data.quote(units));
    }
    case "get_nav":
      return JSON.stringify(data.nav);
    case "get_recent_prices":
      return JSON.stringify(data.recentPrices);
    default:
      throw new ToolError("unknown_tool");
  }
}

function info(
  response: Anthropic.Message,
  usage: { input_tokens: number; output_tokens: number },
): ModelResponseInfo {
  return { id: response.id, model: response.model, stop_reason: response.stop_reason, usage };
}

/** `model` comes from the network config (`KeeperConfig.model`). */
export async function decide(
  client: Anthropic,
  data: DeciderData,
  model: string,
): Promise<DeciderResult> {
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: `Camp ${data.campAlias}: decide whether to buy now and how much.`,
    },
  ];
  const usage = { input_tokens: 0, output_tokens: 0 };
  let last: Anthropic.Message | null = null;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let response: Anthropic.Message;
    try {
      response = await client.messages.create(
        {
          model,
          max_tokens: 4096,
          system: SYSTEM,
          tools: TOOLS,
          tool_choice: { type: "auto" },
          output_config: {
            effort: "low",
            format: { type: "json_schema", schema: ANSWER_SCHEMA },
          },
          messages,
        },
        { timeout: MODEL_TIMEOUT_MS, maxRetries: 1 },
      );
    } catch (error) {
      const detail =
        error instanceof Anthropic.APIError
          ? `api_${String(error.status ?? "connection")}`
          : "error";
      return {
        kind: "failure",
        cause: "model_timeout",
        detail,
        response: last && info(last, usage),
      };
    }
    last = response;
    usage.input_tokens += response.usage.input_tokens;
    usage.output_tokens += response.usage.output_tokens;

    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
      return {
        kind: "failure",
        cause: "model_invalid",
        detail: response.stop_reason,
        response: info(response, usage),
      };
    }
    if (response.stop_reason === "tool_use") {
      if (round === MAX_TOOL_ROUNDS) break;
      messages.push({ role: "assistant", content: response.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      let calls = 0;
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        try {
          // A flood of calls in one turn is answered, not executed.
          if (++calls > MAX_TOOL_CALLS_PER_ROUND) throw new ToolError("too_many_calls");
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: await runTool(data, block),
          });
        } catch (error) {
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: toolErrorContent(error),
            is_error: true,
          });
        }
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    const text = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    if (!text) {
      return {
        kind: "failure",
        cause: "model_invalid",
        detail: "no_text",
        response: info(response, usage),
      };
    }
    try {
      return {
        kind: "answer",
        raw: JSON.parse(text.text) as unknown,
        response: info(response, usage),
      };
    } catch {
      return {
        kind: "failure",
        cause: "model_invalid",
        detail: "not_json",
        response: info(response, usage),
      };
    }
  }
  return {
    kind: "failure",
    cause: "model_invalid",
    detail: "too_many_tool_rounds",
    response: last && info(last, usage),
  };
}
