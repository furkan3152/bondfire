/**
 * The proof board's receipts: every linked line (a transaction this device
 * sent), newest first, the last 12 per camp, kept in this browser's
 * storage so they survive a reload. Text and link only; storage may be
 * unavailable, and then the list lasts for the visit.
 */
import { parseExchangeMemo } from "@bondfire/core/entry";

import type { Toast } from "./common.tsx";
import type { T } from "./strings.ts";

export const RECEIPTS_KEPT = 12;

const key = (camp: string) => `bondfire:receipts:${camp}`;

/** Adds a linked line in front; a line already listed (same link and text) is not repeated. */
export function addReceipt(list: readonly Toast[], next: Toast): Toast[] {
  if (next.link === undefined) return [...list];
  const rest = list.filter((r) => !(r.link === next.link && r.text === next.text));
  return [{ text: next.text, link: next.link }, ...rest].slice(0, RECEIPTS_KEPT);
}

/**
 * The list to show once `camp` is known: its stored receipts, plus the lines
 * this visit added while no camp was known yet (`current` while `currentFor`
 * is null, e.g. the deploy of this camp). Lines of another camp are dropped.
 */
export function receiptsForCamp(
  current: readonly Toast[],
  currentFor: string | null,
  camp: string,
  stored: readonly Toast[],
): Toast[] {
  if (currentFor !== null && currentFor !== camp) return stored.slice(0, RECEIPTS_KEPT);
  return mergeReceipts(current, stored);
}

/** Lines of `extra` not yet in `list`, merged newest first. */
export function mergeReceipts(list: readonly Toast[], extra: readonly Toast[]): Toast[] {
  let out = [...extra];
  for (const r of [...list].reverse()) out = addReceipt(out, r);
  return out.slice(0, RECEIPTS_KEPT);
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/** The receipts stored for `camp`; an empty list when there are none or storage fails. */
export function loadReceipts(storage: Storage | null, camp: string): Toast[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(key(camp)) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (r: unknown): r is { text: string; link: string } =>
          typeof r === "object" &&
          r !== null &&
          "text" in r &&
          typeof r.text === "string" &&
          "link" in r &&
          typeof r.link === "string" &&
          r.link.startsWith("https://"),
      )
      .map((r) => ({ text: r.text, link: r.link }))
      .slice(0, RECEIPTS_KEPT);
  } catch {
    return [];
  }
}

export function saveReceipts(storage: Storage | null, camp: string, list: readonly Toast[]): void {
  try {
    storage?.setItem(key(camp), JSON.stringify(list.slice(0, RECEIPTS_KEPT)));
  } catch {
    // Private window or blocked storage: the list lasts for this visit.
  }
}

/** This browser's storage, or null when it is blocked. */
export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The memo as the receipt names it: an ID memo as typed, a text memo with
 * "(text)" (a leading zero is kept by sending text), the field as typed
 * when it would be refused (the send then says why).
 */
export function memoLabel(memo: string, t: Pick<T, "memoText">): string {
  try {
    const m = parseExchangeMemo(memo, false, false);
    return m.type === "text" ? t.memoText(m.value) : m.type === "id" ? m.value : memo.trim();
  } catch {
    return memo.trim();
  }
}
