import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { isUuid } from "@/features/home/access";
import { featureGate } from "@/features/home/locked";
import { PracticePlayer } from "@/features/practice/practice-player";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Practice" };

/** Where a practice set was opened from decides which section it belongs to. */
const SOURCES = {
  "notice-board": { feature: "notice_board", href: "/notice-board" },
  cat: { feature: "cat_corner", href: "/cat" },
} as const;

export default async function PracticePage({
  params,
  searchParams,
}: {
  params: Promise<{ setId: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const [me, { setId }, { from }] = await Promise.all([requireMe(), params, searchParams]);
  if (!isUuid(setId)) notFound();
  const source = from === "notice-board" ? SOURCES["notice-board"] : SOURCES.cat;
  // Presentation only: the API decides again whether this set opens for this person.
  const gate = featureGate(me.features, source.feature);
  if (gate) return gate;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Practice" description="Scored on the server. Retakes are allowed." />
      <PracticePlayer setId={setId} backHref={source.href} />
    </div>
  );
}
