import { ExternalLink as ExternalIcon } from "lucide-react";

import { cn } from "@/lib/utils";

import { httpsUrl } from "../home/access";

import { formatDay } from "./format";

/** "example.com" from a link, for a short link text. */
export function hostOf(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

/**
 * Where something was read, and when. Only an https address becomes a link
 * (new tab, no reference to our page handed over); anything else is shown as
 * plain text, never as a link.
 */
export function SourceLine({
  url,
  name,
  checkedOn,
  className,
}: {
  url: string | null | undefined;
  /** What to call the source. Defaults to the site's name. */
  name?: string | null;
  /** The date the source was read, "2026-12-23". */
  checkedOn?: string | null;
  className?: string;
}) {
  const safe = httpsUrl(url);
  const text = (name ?? "").trim();
  return (
    <p className={cn("text-muted text-sm break-words", className)}>
      Source:{" "}
      {safe ? (
        <a
          href={safe}
          target="_blank"
          rel="noopener noreferrer"
          className="text-text underline underline-offset-4 hover:no-underline"
        >
          {text || hostOf(safe)}
          <ExternalIcon className="ml-1 inline size-3.5 align-[-0.1em]" aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <span className="text-text">{text || url || "not given"}</span>
      )}
      {checkedOn ? <span>, checked on {formatDay(checkedOn)}</span> : null}
    </p>
  );
}
