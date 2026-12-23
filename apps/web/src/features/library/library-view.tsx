import { BookOpen } from "lucide-react";

import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import type { components } from "@/lib/api/schema";

import { ExternalLink } from "../home/external-link";

type Library = components["schemas"]["Library"];
type Kind = components["schemas"]["LibrarySection"]["kind"];

export const LIBRARY_SECTIONS: readonly { kind: Kind; label: string; empty: string }[] = [
  { kind: "newsletter", label: "Newsletters", empty: "No newsletters have been added yet." },
  { kind: "article", label: "Articles", empty: "No articles have been added yet." },
  { kind: "youtube", label: "YouTube", empty: "No YouTube channels have been added yet." },
  { kind: "novel", label: "Novels", empty: "No novels have been added yet." },
];

export function isLibraryKind(value: string | undefined): value is Kind {
  return LIBRARY_SECTIONS.some((s) => s.kind === value);
}

/** The library: four sections as tabs, each a list of links that open in a new tab. */
export function LibraryView({ library, section }: { library: Library; section: Kind }) {
  const itemsOf = (kind: Kind) => library.sections.find((s) => s.kind === kind)?.items ?? [];
  const current = LIBRARY_SECTIONS.find((s) => s.kind === section) ?? LIBRARY_SECTIONS[0]!;
  const items = itemsOf(current.kind);
  return (
    <div className="flex flex-col gap-5">
      <LinkTabs
        label="Library sections"
        current={`/library?section=${current.kind}`}
        tabs={LIBRARY_SECTIONS.map((s) => ({
          href: `/library?section=${s.kind}`,
          label: s.label,
          count: itemsOf(s.kind).length,
        }))}
      />
      <section aria-label={current.label}>
        {items.length === 0 ? (
          <EmptyState
            icon={<BookOpen aria-hidden="true" />}
            title={current.empty}
            description="Check back soon. New reading and watching is added regularly."
          />
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {items.map((item) => (
              <li key={item.id} className="border-border bg-surface rounded-lg border p-4">
                <h2 className="font-semibold break-words">
                  <ExternalLink href={item.url} className="text-text">
                    {item.title}
                  </ExternalLink>
                </h2>
                {item.author ? (
                  <p className="text-muted text-sm break-words">{item.author}</p>
                ) : null}
                {item.description ? (
                  <p className="mt-1.5 text-sm break-words whitespace-pre-wrap">
                    {item.description}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
