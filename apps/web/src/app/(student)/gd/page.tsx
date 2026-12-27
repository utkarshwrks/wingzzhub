import { NotebookPen } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { pageParam } from "@/features/corners/filters";
import { GdHome } from "@/features/gd/gd-home";
import { isUuid } from "@/features/home/access";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";
import { formatDate } from "@/lib/utils";

export const metadata: Metadata = { title: "GD brainstorming" };

const PAGE_SIZE = 20;
const DESCRIPTION =
  "Write or speak your point of view on a GD topic and get an AI review of how valid and how effective it is.";
const hrefOf = (tab: "topics" | "notes", page = 1) =>
  `/gd${tab === "notes" ? "?tab=notes" : ""}${page > 1 ? `${tab === "notes" ? "&" : "?"}page=${page}` : ""}`;

export default async function GdPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string | string[];
    page?: string | string[];
    topic?: string | string[];
  }>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "gd_brainstorm");
  if (gate) return gate;

  const tab = query.tab === "notes" ? "notes" : "topics";
  const page = pageParam(query.page);
  const range = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
  const header = (
    <>
      <PageHeader title="GD brainstorming" description={DESCRIPTION} />
      <LinkTabs
        label="GD brainstorming sections"
        tabs={[
          { href: hrefOf("topics"), label: "Topics" },
          { href: hrefOf("notes"), label: "My GD notes" },
        ]}
        current={hrefOf(tab)}
      />
    </>
  );
  const problem = (kind: "locked" | "forbidden" | "not_found") => (
    <div className="flex flex-col gap-5">
      {header}
      <PageProblem
        problem={kind}
        what="GD brainstorming"
        lockedTitle="GD brainstorming is for enrolled students"
      />
    </div>
  );
  const api = await serverApi();

  if (tab === "notes") {
    const loaded = await load(() =>
      call(() => api.GET("/api/v1/gd/sessions", { params: { query: range } })),
    );
    if (!loaded.ok) return problem(loaded.problem);
    const notes = loaded.data;
    return (
      <div className="flex flex-col gap-5">
        {header}
        {notes.items.length === 0 ? (
          <EmptyState
            icon={<NotebookPen aria-hidden="true" />}
            title="No GD notes yet"
            description="Each brainstorming session with the bot is saved here."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {notes.items.map((item) => (
              <li key={item.id}>
                <Card className="p-4">
                  <Link
                    href={`/gd/${item.id}`}
                    className="hover:text-accent font-semibold break-words underline-offset-4 hover:underline"
                  >
                    {item.topic_title}
                  </Link>
                  <p className="text-muted mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span>{formatDate(item.created_at)}</span>
                    <span>
                      {item.turns} {item.turns === 1 ? "turn" : "turns"}
                    </span>
                    {item.validity !== null ? <Badge>Validity {item.validity} / 5</Badge> : null}
                    {item.effectiveness !== null ? (
                      <Badge>Effectiveness {item.effectiveness} / 5</Badge>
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
          total={notes.page.total}
          href={(p) => hrefOf("notes", p)}
        />
      </div>
    );
  }

  const loaded = await load(() =>
    call(() => api.GET("/api/v1/gd/topics", { params: { query: range } })),
  );
  if (!loaded.ok) return problem(loaded.problem);
  const asked = typeof query.topic === "string" && isUuid(query.topic) ? query.topic : null;
  return (
    <div className="flex flex-col gap-5">
      {header}
      <GdHome key={asked ?? "none"} page={loaded.data} initialTopic={asked} />
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={loaded.data.page.total}
        href={(p) => hrefOf("topics", p)}
      />
    </div>
  );
}
