import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { isLibraryKind, LIBRARY_SECTIONS, LibraryView } from "@/features/library/library-view";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Library" };

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const [me, { section: asked }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "library");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/library")));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="library"
        lockedTitle="The library is for enrolled students"
      />
    );
  }

  const library = loaded.data;
  const wanted = typeof asked === "string" ? asked : undefined;
  // Open on the section asked for, else the first one that has something in it.
  const section = isLibraryKind(wanted)
    ? wanted
    : (LIBRARY_SECTIONS.find((s) =>
        library.sections.some((have) => have.kind === s.kind && have.items.length > 0),
      )?.kind ?? "newsletter");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Library"
        description="Reading and watching picked by WINGZ Academy. Links open in a new tab."
      />
      <LibraryView library={library} section={section} />
    </div>
  );
}
