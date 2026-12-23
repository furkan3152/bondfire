/** When the camp and the desk stand one under the other; the same condition as in styles.css. */
import { useEffect, useState } from "react";

const ONE_COLUMN = "(max-width: 639px), (max-width: 899px) and (min-height: 741px)";

export const isOneColumn = (): boolean => window.matchMedia(ONE_COLUMN).matches;

export function useOneColumn(): boolean {
  const [one, setOne] = useState(isOneColumn);
  useEffect(() => {
    const query = window.matchMedia(ONE_COLUMN);
    const change = () => {
      setOne(query.matches);
    };
    query.addEventListener("change", change);
    return () => {
      query.removeEventListener("change", change);
    };
  }, []);
  return one;
}
