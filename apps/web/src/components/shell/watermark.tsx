/**
 * Faint repeating watermark with the student's name and phone, laid over
 * course pages. It does not stop a screenshot; it makes a leaked screenshot
 * traceable to the account it came from, which is what deters sharing.
 *
 * It is drawn as an SVG background so it cannot be selected or clicked, and
 * is hidden from screen readers.
 */
export function Watermark({ name, phone }: { name: string; phone: string | null }) {
  const text = [name, phone].filter(Boolean).join(" · ").slice(0, 60);
  const safe = text.replace(/[<>&"']/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="220"><text x="20" y="120" transform="rotate(-24 170 110)" font-family="system-ui,sans-serif" font-size="15" font-weight="600" fill="#808080" fill-opacity="0.13">${safe}</text></svg>`;
  return (
    <div
      aria-hidden="true"
      data-watermark=""
      className="pointer-events-none fixed inset-0 z-40 select-none print:block"
      style={{ backgroundImage: `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")` }}
    />
  );
}
