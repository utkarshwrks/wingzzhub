import { ExternalLink } from "lucide-react";

import { safeHttpsUrl } from "./filters";

/**
 * The LinkedIn address a student sent. It becomes a link only when it is a
 * valid https address; otherwise it is plain text, so a crafted value can
 * never run script or send a reviewer somewhere unexpected without them
 * seeing the address first.
 */
export function SubmissionLink({ url }: { url: string | null }) {
  const safe = safeHttpsUrl(url);
  if (!url) return <p className="text-muted">No address was sent.</p>;
  if (!safe) {
    return (
      <div className="flex flex-col gap-1">
        <p className="font-mono text-sm break-all">{url}</p>
        <p className="text-muted text-sm">
          This is not a secure web address, so it is shown as text and cannot be opened from here.
        </p>
      </div>
    );
  }
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent inline-flex min-h-11 items-center gap-1.5 font-medium break-all underline underline-offset-4"
    >
      {url}
      <ExternalLink className="size-4 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
