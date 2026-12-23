import type { ReactNode } from "react";

import { QueryProvider } from "@/app/providers";

/** Every AI practice screen loads and saves in the browser, so the area shares one provider. */
export default function AiPracticeLayout({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}
