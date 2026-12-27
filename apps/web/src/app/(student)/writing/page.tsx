import { PenLine } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { pageParam } from "@/features/corners/filters";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { KIND_LABEL, tabOf, type Tab } from "@/features/writing/logic";
import { PromptList } from "@/features/writing/prompt-list";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";
import { formatDate } from "@/lib/utils";

export const metadata: Metadata = { title: "Writing" };

const PAGE_SIZE = 20;
const DESCRIPTION = "Essays, stories and PPDT practice, with an AI review of what you write.";

const TABS: { tab: Tab; label: string }[] = [
  { tab: "essay", label: "Essay" },
  { tab: "story", label: "Story" },
  { tab: "ppdt", label: "PPDT" },
  { tab: "mine", label: "My writing" },
];
const hrefOf = (tab: Tab, page = 1) => `/writing?tab=${tab}${page > 1 ? `&page=${page}` : ""}`;

export default async function WritingPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; page?: string | string[] }>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "writing");
  if (gate) return gate;

  const tab = tabOf(query.tab);
  const page = pageParam(query.page);
  const range = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
  const header = (
    <>
      <PageHeader title="Writing" description={DESCRIPTION} />
      <LinkTabs
        label="Writing sections"
        tabs={TABS.map((item) => ({ href: hrefOf(item.tab), label: item.label }))}
        current={hrefOf(tab)}
      />
    </>
  );
  const problem = (kind: "locked" | "forbidden" | "not_found") => (
    <div className="flex flex-col gap-5">
      {header}
      <PageProblem problem={kind} what="Writing" lockedTitle="Writing is for enrolled students" />
    </div>
  );
  const api = await serverApi();

  if (tab === "mine") {
    const loaded = await load(() =>
      call(() => api.GET("/api/v1/writing/attempts", { params: { query: range } })),
    );
    if (!loaded.ok) return problem(loaded.problem);
    const mine = loaded.data;
    return (
      <div className="flex flex-col gap-5">
        {header}
        {mine.items.length === 0 ? (
          <EmptyState
            icon={<PenLine aria-hidden="true" />}
            title="Nothing written yet"
            description="Your attempts, their AI reviews and your revisions appear here."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {mine.items.map((item) => (
              <li key={item.id}>
                <Card className="p-4">
                  <Link
                    href={`/writing/${item.id}`}
                    className="hover:text-accent font-semibold break-words underline-offset-4 hover:underline"
                  >
                    {item.title}
                  </Link>
                  <p className="text-muted mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <Badge>{KIND_LABEL[item.kind]}</Badge>
                    {item.is_revision ? <Badge tone="info">Revision</Badge> : null}
                    {item.status === "draft" ? (
                      <Badge tone="warning">In progress</Badge>
                    ) : (
                      <span>Submitted {formatDate(item.submitted_at ?? item.started_at)}</span>
                    )}
                    {item.word_count !== null ? <span>{item.word_count} words</span> : null}
                    {item.has_review ? (
                      <Badge tone="success">
                        AI review
                        {item.average_score !== null ? `: ${item.average_score} / 5` : ""}
                      </Badge>
                    ) : null}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        )}
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={mine.page.total}
          href={(p) => hrefOf("mine", p)}
        />
      </div>
    );
  }

  if (tab === "ppdt") {
    const ppdtGate = featureGate(me.features, "ppdt");
    if (ppdtGate) {
      return (
        <div className="flex flex-col gap-5">
          {header}
          {ppdtGate}
        </div>
      );
    }
  }
  const loaded = await load(() =>
    call(() => api.GET("/api/v1/writing/prompts", { params: { query: { kind: tab, ...range } } })),
  );
  if (!loaded.ok) return problem(loaded.problem);
  return (
    <div className="flex flex-col gap-5">
      {header}
      <PromptList kind={tab} prompts={loaded.data.items} />
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={loaded.data.page.total}
        href={(p) => hrefOf(tab, p)}
      />
    </div>
  );
}
