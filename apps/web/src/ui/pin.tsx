/** The PIN form of the lock screen and of the menu; not in common.tsx, which the gift page loads too. */
import { useEffect, useState } from "react";

import { isPin, pinDigits } from "../store/secure.ts";
import type { T } from "./strings.ts";

/** The PIN field with `Show` and its button; a new `error` empties it for the next try. */
export function PinForm(props: {
  t: T;
  label: string;
  action: string;
  error: string | null;
  onPin: (pin: string) => void;
}) {
  const [pin, setPin] = useState("");
  const [shown, setShown] = useState(false);
  const { t } = props;
  // A wrong PIN clears the field, so the next try starts empty.
  useEffect(() => {
    if (props.error !== null) setPin("");
  }, [props.error]);
  return (
    <form
      className="pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (isPin(pin)) props.onPin(pin);
      }}
    >
      <input
        className="pin"
        type={shown ? "text" : "password"}
        inputMode="numeric"
        autoComplete="off"
        aria-label={props.label}
        value={pin}
        onChange={(e) => {
          setPin(pinDigits(e.target.value));
        }}
      />
      <button
        type="button"
        className="wb"
        aria-pressed={shown}
        onClick={() => {
          setShown(!shown);
        }}
      >
        {shown ? t.hidePin : t.showPin}
      </button>
      <button type="submit" className="wb primary" disabled={!isPin(pin)}>
        {props.action}
      </button>
    </form>
  );
}
