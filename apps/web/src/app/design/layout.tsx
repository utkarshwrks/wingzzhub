import { notFound } from "next/navigation";
import type { ReactNode } from "react";

/**
 * Design preview pages with made-up data, for reviewing screens without an
 * account. They exist only when DESIGN_PREVIEW=1 is set on the server, which
 * is never the case on the live site.
 */
export default function DesignLayout({ children }: { children: ReactNode }) {
  if (process.env.DESIGN_PREVIEW !== "1") notFound();
  return children;
}
