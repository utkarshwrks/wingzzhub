import { ExternalLink as ExternalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { httpsUrl } from "./access";

/**
 * A link to another site, opened in a new tab without handing that site a
 * reference to ours. Anything that is not an https address is shown as plain
 * text, never as a link.
 */
export function ExternalLink({
  href,
  children,
  className,
}: {
  href: string | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const safe = httpsUrl(href);
  if (!safe) return <span className={className}>{children}</span>;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("underline-offset-4 hover:underline", className)}
    >
      {children}
      <ExternalIcon className="ml-1 inline size-3.5 align-[-0.1em]" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
