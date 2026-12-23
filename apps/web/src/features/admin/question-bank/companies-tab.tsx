"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";

import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { formatDay } from "@/features/question-bank/format";
import { api, unwrap } from "@/lib/api/client";

import { FilterSelect } from "../filter-select";
import { SearchBox } from "../search-box";
import { cleanSearch } from "../url-params";

import {
  staffBankKeys,
  STATUSES,
  STATUS_LABEL,
  type ReviewStatus,
  type StaffCompany,
} from "./data";
import { ReviewButtons } from "./review";
import { EditedMark, HiddenReason, StatusBadge } from "./status";

const PAGE_SIZE = 25;

/** "2 draft · 3 approved", leaving out the states with none. */
export function statusCounts(counts: StaffCompany["rounds"]): string {
  const parts = STATUSES.filter((s) => counts[s] > 0).map(
    (s) => `${counts[s]} ${STATUS_LABEL[s].toLowerCase()}`,
  );
  return parts.length > 0 ? parts.join(" · ") : "None";
}

export const COMPANY_COLUMNS: Column<StaffCompany>[] = [
  {
    id: "name",
    header: "Company",
    primary: true,
    cell: (c) => (
      <Link
        href={`/admin/question-bank/companies/${c.id}`}
        className="underline-offset-4 hover:underline"
      >
        {c.name}
      </Link>
    ),
  },
  {
    id: "status",
    header: "Status",
    cell: (c) => (
      <span className="inline-flex flex-col items-end gap-1 md:items-start">
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <StatusBadge status={c.status} />
          <EditedMark edited={c.edited} />
        </span>
        <HiddenReason reason={c.hidden_reason} />
      </span>
    ),
  },
  { id: "rounds", header: "Rounds", cell: (c) => statusCounts(c.rounds) },
  { id: "questions", header: "Questions", cell: (c) => statusCounts(c.questions) },
  { id: "checked", header: "Checked on", cell: (c) => formatDay(c.checked_on) },
];

export function CompaniesTab() {
  const [status, setStatus] = useState<ReviewStatus | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const query = useQuery({
    queryKey: [...staffBankKeys.companies, { status, search, page }],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/question-bank/companies", {
          params: {
            query: {
              status: status ?? undefined,
              q: search || undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const onSearch = useCallback((text: string) => {
    setSearch(cleanSearch(text));
    setPage(1);
  }, []);
  const filtered = Boolean(status || search);

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Filters" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-2xl">
        <div className="flex flex-col justify-end">
          <SearchBox
            id="sc-search"
            label="Search companies"
            placeholder="Search by name"
            value={search}
            onSearch={onSearch}
          />
        </div>
        <FilterSelect
          id="sc-status"
          label="Status"
          value={status ?? ""}
          onChange={(v) => {
            setStatus((v || null) as ReviewStatus | null);
            setPage(1);
          }}
        >
          <option value="">Any status</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </FilterSelect>
      </section>

      <QueryState
        query={query}
        what="company list"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Building2 aria-hidden="true" />}
            title={filtered ? "Nothing matches these filters" : "No companies yet"}
            description={
              filtered
                ? "Try a different status or name."
                : "Companies arrive here as drafts when an admin imports the researched files."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={query.isPlaceholderData || undefined}>
            <p className="text-muted text-sm">
              Approving a company shows its guide to students, and with it the approved rounds and
              questions of that company.
            </p>
            <DataTable
              caption="Companies"
              columns={COMPANY_COLUMNS}
              rows={data.items}
              rowKey={(c) => c.id}
              actions={(c) => (
                <>
                  <ReviewButtons
                    kind="company"
                    ids={[c.id]}
                    current={c.status}
                    size="sm"
                    about={c.name}
                  />
                  <Button asChild size="sm" variant="secondary">
                    <Link href={`/admin/question-bank/companies/${c.id}`}>
                      Open<span className="sr-only"> {c.name}</span>
                    </Link>
                  </Button>
                </>
              )}
            />
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.page.total} onPage={setPage} />
          </div>
        )}
      </QueryState>
    </div>
  );
}
