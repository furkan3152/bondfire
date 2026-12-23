/**
 * The question before a high network fee (core `FEE_LIMIT`): the exact fee,
 * and a hold to pay it. Part of the first load, because an automatic step
 * can ask before any sheet's code is there.
 */
import { toDecimal } from "../chain/constants.ts";
import { HoldButton, Sheet } from "./common.tsx";
import type { T } from "./strings.ts";

export function FeeSheet(props: { t: T; fee: bigint; onAnswer: (pay: boolean) => void }) {
  const { t, onAnswer } = props;
  const xlm = toDecimal(props.fee);
  const no = () => {
    onAnswer(false);
  };
  return (
    // It covers the sheet whose action asks, as the sign sheet does.
    <Sheet title={t.feeHighTitle} className="signsheet" closeLabel={t.close} onClose={no}>
      <p className="strong">{t.feeHigh(xlm)}</p>
      <p>{t.feeHighWhy}</p>
      <HoldButton
        label={t.feeHighPay(xlm)}
        hint={t.keepHolding}
        onHold={() => {
          onAnswer(true);
        }}
      />
      <button type="button" className="wb" onClick={no}>
        {t.notNow}
      </button>
    </Sheet>
  );
}
