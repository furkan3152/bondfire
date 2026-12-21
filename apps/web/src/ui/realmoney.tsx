/**
 * The real-money terms, and the sheet that asks for one confirmation before a
 * camp key is made. Part of the first load, not of the lazy sheets: the
 * confirmation is never on screen without its warnings.
 */
import { CAMP_LIMIT, CARRY_MAX, ENTRY_KEEPS, FUNDING_MIN, whole } from "../chain/constants.ts";
import { Sheet, usd } from "./common.tsx";
import { woodLines } from "./home.ts";
import type { T } from "./strings.ts";

export function RealMoney(props: { t: T }) {
  const { t } = props;
  return (
    <>
      <ul className="card risk">
        <li>{t.realMoneyRisks}</li>
        <li>{t.realMoneyCap(whole(CAMP_LIMIT))}</li>
        <li>{t.realMoneyWho}</li>
        <li>{t.realMoneyIssuer}</li>
        <li>{t.risk2}</li>
        <li>{t.entryNotPq}</li>
      </ul>
      {woodLines(t, {
        testnet: false,
        campExists: false,
        minimum: whole(FUNDING_MIN),
        keeps: usd(ENTRY_KEEPS),
        carry: whole(CARRY_MAX),
      }).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </>
  );
}

/** While the key is being made (`busy`) the sheet can be neither confirmed again nor closed. */
export function RealMoneySheet(props: {
  t: T;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = props;
  return (
    <Sheet title={t.realMoney} closeLabel={t.close} busy={props.busy} onClose={props.onClose}>
      <RealMoney t={t} />
      {props.error !== null && (
        <p className="warn" role="alert">
          {props.error}{" "}
          {props.error === t.cantLoad && (
            <button
              type="button"
              className="link"
              onClick={() => {
                location.reload();
              }}
            >
              {t.reload}
            </button>
          )}
        </p>
      )}
      <button type="button" className="wb primary" disabled={props.busy} onClick={props.onConfirm}>
        {t.understand}
      </button>
    </Sheet>
  );
}
