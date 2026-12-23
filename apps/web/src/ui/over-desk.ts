/** Where the signing sheet and the fee question stand: exactly over the desk (styles: `dialog.signsheet`). */
import { useLayoutEffect, type RefObject } from "react";

import { isOneColumn } from "./columns.ts";

/** Keeps an open dialog over the desk, which scrolls with the page; in one column the styles place it. */
export function useOverDesk(dialog: RefObject<HTMLDialogElement | null>, on = true): void {
  useLayoutEffect(() => {
    const d = dialog.current;
    const desk = document.querySelector(".desk");
    if (!on || d === null || desk === null) return;
    const place = () => {
      if (isOneColumn()) return;
      const r = desk.getBoundingClientRect();
      d.style.setProperty("--dx", `${String(r.left)}px`);
      d.style.setProperty("--dy", `${String(r.top)}px`);
      d.style.setProperty("--dw", `${String(r.width)}px`);
      d.style.setProperty("--dh", `${String(r.height)}px`);
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(desk);
    window.addEventListener("scroll", place, { passive: true });
    window.addEventListener("resize", place);
    return () => {
      watch.disconnect();
      window.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [dialog, on]);
}
