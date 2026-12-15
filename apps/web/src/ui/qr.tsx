/** QR of a bare address as an inline SVG (no image files). */
import qrcode from "qrcode-generator";

export function Qr(props: { text: string; label: string }) {
  const qr = qrcode(0, "M");
  qr.addData(props.text);
  qr.make();
  const n = qr.getModuleCount();
  const cells: string[] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) cells.push(`M${String(c)} ${String(r)}h1v1h-1z`);
  return (
    <svg
      className="qr"
      viewBox={`-2 -2 ${String(n + 4)} ${String(n + 4)}`}
      role="img"
      aria-label={props.label}
    >
      <rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" />
      <path d={cells.join("")} fill="#000" />
    </svg>
  );
}
