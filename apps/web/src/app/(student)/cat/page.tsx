import { Target } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { CornerCourses } from "@/features/corners/course-list";
import { FilterLinks, hrefWith, oneOf, pageParam } from "@/features/corners/filters";
import { LEVEL_LABEL, LEVELS, plural } from "@/features/home/format";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import type { components } from "@/lib/api/schema";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "CAT corner" };

type Progress = components["schemas"]["KindProgress"];

const KINDS = ["rc", "parajumble"] as const;
const KIND_LABEL = { rc: "Reading comprehension", parajumble: "Parajumbles" } as const;
const PAGE_SIZE = 20;

function ProgressCard({ title, progress }: { title: string; progress: Progress }) {
  return (
    <Card className="p-4 sm:p-6">
      <h3 className="text-muted text-sm font-semibold">{title}</h3>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {progress.sets_attempted} / {progress.sets_total}
        <span className="text-muted text-sm font-normal"> sets attempted</span>
      </p>
      <p className="text-muted mt-0.5 text-sm">
        {progress.average_percent === null
          ? "No score yet"
          : `Average score ${progress.average_percent}%`}
      </p>
    </Card>
  );
}

export default async function CatCornerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "cat_corner");
  if (gate) return gate;

  const kind = oneOf(query.kind, KINDS);
  const level = oneOf(query.level, LEVELS);
  const page = pageParam(query.page);
  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/cat", {
        params: { query: { kind, level, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="CAT corner"
        lockedTitle="The CAT corner is for enrolled students"
      />
    );
  }
  const corner = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="CAT corner"
        description="Verbal ability and reading comprehension practice for CAT."
      />

      <section aria-labelledby="cat-progress">
        <h2 id="cat-progress" className="mb-2 text-lg font-semibold">
          Your progress
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ProgressCard title={KIND_LABEL.rc} progress={corner.progress.rc} />
          <ProgressCard title={KIND_LABEL.parajumble} progress={corner.progress.parajumble} />
        </div>
      </section>

      <section aria-labelledby="cat-sets" className="flex flex-col gap-3">
        <h2 id="cat-sets" className="text-lg font-semibold">
          Practice sets
        </h2>
        <FilterLinks
          label="Kind of set"
          options={[
            { label: "All", href: hrefWith("/cat", { level }), active: !kind },
            ...KINDS.map((k) => ({
              label: KIND_LABEL[k],
              href: hrefWith("/cat", { kind: k, level }),
              active: kind === k,
            })),
          ]}
        />
        <FilterLinks
          label="Level"
          options={[
            { label: "Any level", href: hrefWith("/cat", { kind }), active: !level },
            ...LEVELS.map((l) => ({
              label: LEVEL_LABEL[l],
              href: hrefWith("/cat", { kind, level: l }),
              active: level === l,
            })),
          ]}
        />
        {corner.sets.length === 0 ? (
          <EmptyState
            icon={<Target aria-hidden="true" />}
            title={kind || level ? "No sets match these filters" : "No practice sets yet"}
            description={
              kind || level
                ? "Try another kind or level."
                : "Your trainers are preparing CAT sets. They will appear here."
            }
          />
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {corner.sets.map((set) => (
              <li key={set.id}>
                <Link
                  href={`/practice/${set.id}?from=cat`}
                  className="border-border bg-surface hover:border-border-strong block rounded-lg border p-4"
                >
                  <span className="block font-semibold break-words">{set.title}</span>
                  <span className="text-muted mt-0.5 block text-sm">
                    {KIND_LABEL[set.kind]} · {LEVEL_LABEL[set.level]} ·{" "}
                    {plural(set.question_count, "question")}
                    {set.time_limit_minutes ? ` · ${set.time_limit_minutes} min` : ""}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-2">
                    {set.best_percent === null ? (
                      <Badge tone="accent">Not attempted</Badge>
                    ) : (
                      <>
                        <Badge tone="success">Best {set.best_percent}%</Badge>
                        <Badge>{plural(set.attempts, "attempt")}</Badge>
                      </>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={corner.page.total}
          href={(p) => hrefWith("/cat", { kind, level, page: p > 1 ? p : undefined })}
        />
      </section>

      <CornerCourses courses={corner.courses} heading="CAT courses" />
    </div>
  );
}
