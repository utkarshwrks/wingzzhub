/** Stands in for `next/font/local`, which only exists inside a Next.js build. */
export default function localFont(options: { variable?: string }) {
  return { className: "font-stub", variable: options.variable ?? "", style: {} };
}
