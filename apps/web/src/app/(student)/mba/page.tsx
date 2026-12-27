import { BriefcaseBusiness } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { CornerCourses } from "@/features/corners/course-list";
import { hrefWith, oneOf, pageParam } from "@/features/corners/filters";
import { MbaFileButton } from "@/features/corners/mba-file-button";
import { ExternalLink } from "@/features/home/external-link";
import { plural } from "@/features/home/format";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "MBA corner" };

const SECTIONS = ["case-studies", "presentation-topics", "presentations"] as const;
type Section = (typeof SECTIONS)[number];
const LABEL: Record<Section, string> = {
  "case-studies": "Case studies",
  "presentation-topics": "Presentation topics",
  presentations: "Effective presentations",
};
const PAGE_SIZE = 20;
const card = "border-border bg-surface rounded-lg border p-4";

function Nothing({ what }: { what: string }) {
  return (
    <EmptyState
      icon={<BriefcaseBusiness aria-hidden="true" />}
      title={`No ${what} yet`}
      description="Your trainers add new material here. Check back soon."
    />
  );
}

export default async function MbaCornerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "mba_corner");
  if (gate) return gate;

  const section: Section = oneOf(query.section, SECTIONS) ?? "case-studies";
  const page = pageParam(query.page);
  const api = await serverApi();
  // One request: the first page of each section, their totals and the MBA courses.
  // A later page of one section is asked for on its own.
  const loaded = await load(async () => {
    const corner = await call(() =>
      api.GET("/api/v1/mba", { params: { query: { limit: PAGE_SIZE } } }),
    );
    if (page === 1) return corner;
    const paging = { params: { query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } } };
    if (section === "case-studies") {
      const more = await call(() => api.GET("/api/v1/mba/case-studies", paging));
      return { ...corner, case_studies: more.items };
    }
    if (section === "presentation-topics") {
      const more = await call(() => api.GET("/api/v1/mba/presentation-topics", paging));
      return { ...corner, presentation_topics: more.items };
    }
    const more = await call(() => api.GET("/api/v1/mba/presentations", paging));
    return { ...corner, presentations: more.items };
  });
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="MBA corner"
        lockedTitle="The MBA corner is for MBA students"
        lockedDescription="Contact WINGZ Academy to join the MBA course."
      />
    );
  }
  const corner = loaded.data;
  const totals: Record<Section, number> = {
    "case-studies": corner.case_studies_total,
    "presentation-topics": corner.presentation_topics_total,
    presentations: corner.presentations_total,
  };
  const href = (s: Section) => (s === "case-studies" ? "/mba" : `/mba?section=${s}`);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="MBA corner"
        description="Case studies, presentation topics and presentations worth learning from."
      />
      <LinkTabs
        label="MBA corner sections"
        current={href(section)}
        tabs={SECTIONS.map((s) => ({ href: href(s), label: LABEL[s], count: totals[s] }))}
      />

      <section aria-label={LABEL[section]} className="flex flex-col gap-3">
        {section === "case-studies" ? (
          corner.case_studies.length === 0 ? (
            <Nothing what="case studies" />
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {corner.case_studies.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/mba/case-studies/${item.id}`}
                    className={`${card} hover:border-border-strong block`}
                  >
                    <span className="block font-semibold break-words">{item.title}</span>
                    <span className="text-muted mt-1 block text-sm break-words">
                      {item.summary}
                    </span>
                    <span className="mt-2 flex flex-wrap gap-2">
                      <Badge>{item.topic}</Badge>
                      {item.question_count > 0 ? (
                        <Badge tone="info">{plural(item.question_count, "question")}</Badge>
                      ) : null}
                      {item.has_pdf ? <Badge tone="accent">PDF</Badge> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : null}

        {section === "presentation-topics" ? (
          corner.presentation_topics.length === 0 ? (
            <Nothing what="presentation topics" />
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {corner.presentation_topics.map((item) => (
                <li key={item.id} className={card}>
                  <h2 className="font-semibold break-words">{item.title}</h2>
                  <p className="mt-1 flex flex-wrap gap-2">
                    <Badge>{item.category}</Badge>
                    {item.suggested_minutes ? (
                      <Badge tone="info">About {item.suggested_minutes} min</Badge>
                    ) : null}
                  </p>
                  <p className="mt-2 text-sm break-words whitespace-pre-wrap">{item.brief}</p>
                  {item.points.length > 0 ? (
                    <>
                      <h3 className="text-muted mt-3 text-sm font-semibold">Points to cover</h3>
                      <ul className="mt-1 list-disc pl-5 text-sm">
                        {item.points.map((point, index) => (
                          <li key={index} className="break-words">
                            {point}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : null}

        {section === "presentations" ? (
          corner.presentations.length === 0 ? (
            <Nothing what="presentations" />
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {corner.presentations.map((item) => (
                <li key={item.id} className={card}>
                  <h2 className="font-semibold break-words">{item.title}</h2>
                  <h3 className="text-muted mt-2 text-sm font-semibold">What makes it effective</h3>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">{item.what_works}</p>
                  {item.tips.length > 0 ? (
                    <>
                      <h3 className="text-muted mt-3 text-sm font-semibold">Tips</h3>
                      <ul className="mt-1 list-disc pl-5 text-sm">
                        {item.tips.map((tip, index) => (
                          <li key={index} className="break-words">
                            {tip}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    {item.has_pdf ? (
                      <MbaFileButton
                        kind="presentations"
                        id={item.id}
                        title={item.title}
                        label="Open slides (PDF)"
                      />
                    ) : null}
                    {item.slides_url ? (
                      <ExternalLink
                        href={item.slides_url}
                        className="text-accent flex min-h-11 items-center text-sm font-semibold"
                      >
                        View the slides
                      </ExternalLink>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}

        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={totals[section]}
          href={(p) =>
            hrefWith("/mba", {
              section: section === "case-studies" ? undefined : section,
              page: p > 1 ? p : undefined,
            })
          }
        />
      </section>

      <CornerCourses courses={corner.courses} heading="MBA courses" />
    </div>
  );
}
