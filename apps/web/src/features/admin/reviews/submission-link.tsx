import { ExternalLink } from "lucide-react";

import { isLinkedInUrl } from "@/lib/linkedin-url";

/**
 * The LinkedIn address a student sent. It becomes a link only when it passes
 * the strict LinkedIn check (https, linkedin.com or a subdomain, no user name
 * part, no port); otherwise it is plain text. So a crafted value such as
 * "https://www.linkedin.com@evil.example/" can never run script or send a
 * reviewer to another site.
 */
export function SubmissionLink({ url }: { url: string | null }) {
  const safe = isLinkedInUrl(url) ? url : null;
  if (!url) return <p className="text-muted">No address was sent.</p>;
  if (!safe) {
    return (
      <div className="flex flex-col gap-1">
        <p className="font-mono text-sm break-all">{url}</p>
        <p className="text-muted text-sm">
          This is not a LinkedIn profile address, so it is shown as text and cannot be opened from
          here.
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
