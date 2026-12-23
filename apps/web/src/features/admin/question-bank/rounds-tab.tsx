"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ListOrdered } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";

import { FilterSelect } from "../filter-select";

import {
  staffBankKeys,
  STATUSES,
  STATUS_LABEL,
  type ReviewResult,
  type ReviewStatus,
  type StaffRound,
} from "./data";
import { useCompanyOptions } from "./questions-tab";
import { HiddenWarning, ReviewButtons } from "./review";
import { EditedMark, HiddenReason, StatusBadge } from "./status";

const PAGE_SIZE = 25;

export const ROUND_COLUMNS: Column<StaffRound>[] = [
  {
    id: "name",
    header: "Round",
    primary: true,
    cell: (r) => (
      <Link
        href={`/admin/question-bank/companies/${r.company_id}#rounds`}
        className="underline-offset-4 hover:underline"
      >
        {r.position}. {r.name}
      </Link>
    ),
  },
  { id: "company", header: "Company", cell: (r) => r.company_name },
  {
    id: "format",
    header: "Format",
    className: "max-w-56 break-words",
    cell: (r) =>
      [r.format, r.duration_minutes ? `${r.duration_minutes} min` : ""]
        .filter(Boolean)
        .join(" · ") || "—",
  },
  { id: "questions", header: "Questions", align: "right", cell: (r) => r.question_count },
  {
    id: "status",
    header: "Status",
    cell: (r) => (
      <span className="inline-flex flex-col items-end gap-1 md:items-start">
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <StatusBadge status={r.status} />
          <EditedMark edited={r.edited} />
        </span>
        <HiddenReason reason={r.hidden_reason} />
      </span>
    ),
  },
];

export function RoundsTab() {
  const [status, setStatus] = useState<ReviewStatus | null>(null);
  const [company, setCompany] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [last, setLast] = useState<ReviewResult | null>(null);
  const companies = useCompanyOptions();

  const query = useQuery({
    queryKey: [...staffBankKeys.rounds, { status, company, page }],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/question-bank/rounds", {
          params: {
            query: {
              status: status ?? undefined,
              company_id: company ?? undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const filtered = Boolean(status || company);

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Filters" className="grid grid-cols-2 gap-3 lg:max-w-2xl">
        <FilterSelect
          id="sr-status"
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
        <FilterSelect
          id="sr-company"
          label="Company"
          value={company ?? ""}
          onChange={(v) => {
            setCompany(v || null);
            setPage(1);
          }}
        >
          <option value="">Any company</option>
          {(companies.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </FilterSelect>
      </section>

      <HiddenWarning result={last} />

      <QueryState
        query={query}
        what="round list"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<ListOrdered aria-hidden="true" />}
            title={filtered ? "Nothing matches these filters" : "No rounds yet"}
            description={
              filtered
                ? "Try a different status or company."
                : "Rounds arrive here as drafts with their company."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={query.isPlaceholderData || undefined}>
            <DataTable
              caption="Rounds"
              columns={ROUND_COLUMNS}
              rows={data.items}
              rowKey={(r) => r.id}
              actions={(r) => (
                <>
                  <ReviewButtons
                    kind="round"
                    ids={[r.id]}
                    current={r.status}
                    size="sm"
                    about={`${r.name} of ${r.company_name}`}
                    onDone={setLast}
                  />
                  <Button asChild size="sm" variant="secondary">
                    <Link href={`/admin/question-bank/companies/${r.company_id}#rounds`}>
                      Edit
                      <span className="sr-only">
                        {" "}
                        {r.name} of {r.company_name}
                      </span>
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
