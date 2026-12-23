"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Inbox, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import {
  DIFFICULTIES,
  DIFFICULTY_LABEL,
  KIND_LABEL,
  QUESTION_KINDS,
  type Difficulty,
  type QuestionKind,
} from "@/features/question-bank/format";
import { QuestionLabel } from "@/features/question-bank/question-view";
import { api, unwrap } from "@/lib/api/client";
import { cn } from "@/lib/utils";

import { FilterSelect } from "../filter-select";
import { SearchBox } from "../search-box";
import { useUrlFilters } from "../url-state";

import {
  countOf,
  excerpt,
  MAX_REVIEW_IDS,
  staffBankKeys,
  STATUSES,
  STATUS_LABEL,
  type ReviewResult,
  type StaffQuestion,
} from "./data";
import {
  GENERAL,
  PAGE_SIZES,
  parseQuestionFilters,
  questionQuery,
  questionsFiltered,
  serializeQuestionFilters,
  type PageSize,
  type StaffQuestionFilters,
} from "./filters";
import { HiddenWarning, ReviewButtons } from "./review";
import { EditedMark, HiddenReason, StatusBadge, VerifiedBadge } from "./status";

/** Company names for filters and forms. Open to trainers as well as admins. */
export function useCompanyOptions() {
  return useQuery({
    queryKey: staffBankKeys.companyOptions,
    queryFn: async () => {
      const page = await unwrap(
        api.GET("/api/v1/staff/question-bank/companies", { params: { query: { limit: 100 } } }),
      );
      return page.items.map((c) => ({ id: c.id, name: c.name, status: c.status }));
    },
    staleTime: 60_000,
  });
}

/** The selection after the "select this page" box is ticked or cleared. */
export function togglePage(
  selected: ReadonlySet<string>,
  pageIds: readonly string[],
  on: boolean,
): Set<string> {
  const next = new Set(selected);
  for (const id of pageIds) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

function SelectPage({
  pageIds,
  selected,
  disabled,
  onChange,
}: {
  pageIds: string[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  onChange: (next: Set<string>) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const chosen = pageIds.filter((id) => selected.has(id)).length;
  const all = pageIds.length > 0 && chosen === pageIds.length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = chosen > 0 && !all;
  }, [chosen, all]);
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 font-medium">
      <input
        ref={ref}
        type="checkbox"
        className="size-5 shrink-0 accent-(--accent)"
        checked={all}
        disabled={disabled}
        onChange={(event) => onChange(togglePage(selected, pageIds, event.target.checked))}
      />
      Select all {pageIds.length} on this page
    </label>
  );
}

/** The review queue: drafts first, with multi-select for approving many at once. */
export function QuestionsTab() {
  const [filters, setFilters] = useUrlFilters(parseQuestionFilters, serializeQuestionFilters);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<ReviewResult | null>(null);
  const companies = useCompanyOptions();
  // After a bulk review the reviewed rows leave the list and the buttons that
  // were pressed switch off, which would drop the keyboard focus to the top of
  // the page. Once the list has reloaded, focus is put on the list itself.
  const listRegion = useRef<HTMLElement>(null);
  const focusListNext = useRef(false);

  const query = useQuery({
    queryKey: [...staffBankKeys.questions, filters],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/question-bank/questions", {
          params: { query: questionQuery(filters) },
        }),
      ),
    placeholderData: keepPreviousData,
  });

  // `dataUpdatedAt` moves on every answer, also one that arrives so fast (or
  // is so alike) that neither the data nor "is fetching" is seen to change.
  const { dataUpdatedAt, errorUpdatedAt, isFetching: loading } = query;
  useEffect(() => {
    if (!focusListNext.current || loading) return;
    focusListNext.current = false;
    listRegion.current?.focus();
  }, [dataUpdatedAt, errorUpdatedAt, loading]);

  // A selection belongs to one view of the list. Paging keeps it; a new filter drops it.
  const choose = (patch: Partial<StaffQuestionFilters>, options?: { replace?: boolean }) => {
    setSelected(new Set());
    setLast(null);
    setFilters({ ...patch, page: 1 }, options);
  };
  // The rows on screen are the previous list while another one loads: they
  // are shown subdued and cannot be picked or reviewed until it arrives.
  const switching = query.isPlaceholderData;
  const toggle = (id: string, on: boolean) => setSelected((now) => togglePage(now, [id], on));
  const filtered = questionsFiltered(filters);
  const ids = [...selected];
  const tooMany = ids.length > MAX_REVIEW_IDS;

  const columns: Column<StaffQuestion>[] = [
    {
      id: "question",
      header: "Question",
      primary: true,
      className: "max-w-md",
      cell: (q) => (
        <span className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 size-5 shrink-0 accent-(--accent)"
            aria-label={`Select question: ${excerpt(q.prompt, 60)}`}
            checked={selected.has(q.id)}
            disabled={switching}
            onChange={(event) => toggle(q.id, event.target.checked)}
          />
          <Link
            href={`/admin/question-bank/questions/${q.id}`}
            className="min-w-0 break-words underline-offset-4 hover:underline"
          >
            {excerpt(q.prompt)}
          </Link>
        </span>
      ),
    },
    { id: "company", header: "Company", cell: (q) => q.company_name ?? "General" },
    { id: "kind", header: "Type", cell: (q) => KIND_LABEL[q.kind] ?? q.kind },
    {
      id: "source",
      header: "Source",
      className: "max-w-48 break-words",
      cell: (q) => q.source_name || "—",
    },
    { id: "verified", header: "Answer", cell: (q) => <VerifiedBadge verified={q.verified} /> },
    {
      id: "status",
      header: "Status",
      cell: (q) => (
        <span className="inline-flex flex-col items-end gap-1 md:items-start">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StatusBadge status={q.status} />
            <EditedMark edited={q.edited} />
          </span>
          <HiddenReason reason={q.hidden_reason} />
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Filters" className="flex flex-col gap-3">
        <SearchBox
          id="sq-search"
          label="Search questions"
          placeholder="Search the question, topic or source"
          value={filters.q}
          onSearch={(q) => choose({ q }, { replace: true })}
          className="lg:max-w-md"
        />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          <FilterSelect
            id="sq-status"
            label="Status"
            value={filters.status}
            onChange={(v) => choose({ status: v as StaffQuestionFilters["status"] })}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
            <option value="all">Any status</option>
          </FilterSelect>
          <FilterSelect
            id="sq-company"
            label="Company"
            value={filters.company ?? ""}
            onChange={(v) => choose({ company: v || null })}
          >
            <option value="">Any company</option>
            <option value={GENERAL}>General (no company)</option>
            {filters.company &&
            filters.company !== GENERAL &&
            !(companies.data ?? []).some((c) => c.id === filters.company) ? (
              <option value={filters.company}>Selected company</option>
            ) : null}
            {(companies.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="sq-kind"
            label="Type"
            value={filters.kind ?? ""}
            onChange={(v) => choose({ kind: (v || null) as QuestionKind | null })}
          >
            <option value="">Any type</option>
            {QUESTION_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="sq-difficulty"
            label="Difficulty"
            value={filters.difficulty ?? ""}
            onChange={(v) => choose({ difficulty: (v || null) as Difficulty | null })}
          >
            <option value="">Any difficulty</option>
            {DIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {DIFFICULTY_LABEL[d]}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="sq-verified"
            label="Answer"
            value={filters.verified ?? ""}
            onChange={(v) => choose({ verified: (v || null) as StaffQuestionFilters["verified"] })}
          >
            <option value="">Any</option>
            <option value="yes">Checked by calculation</option>
            <option value="no">Not checked</option>
          </FilterSelect>
          <FilterSelect
            id="sq-size"
            label="Rows per page"
            value={String(filters.size)}
            onChange={(v) => choose({ size: Number(v) as PageSize })}
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </FilterSelect>
        </div>
      </section>

      <HiddenWarning result={last} />

      <section
        ref={listRegion}
        tabIndex={-1}
        aria-label="Questions to review"
        className="flex flex-col gap-4"
      >
        <QueryState
          query={query}
          what="question list"
          isEmpty={(data) => data.items.length === 0 && selected.size === 0}
          empty={
            <EmptyState
              icon={<Inbox aria-hidden="true" />}
              title={
                filtered ? "Nothing matches these filters" : "No drafts are waiting for review"
              }
              description={
                filtered
                  ? "Try a different status, company or search."
                  : "New questions arrive here as drafts when an admin imports them or someone adds one by hand."
              }
              action={
                filters.page > 1 ? (
                  <Button variant="secondary" onClick={() => setFilters({ page: 1 })}>
                    Back to the first page
                  </Button>
                ) : undefined
              }
            />
          }
        >
          {(data) => (
            <div
              className={cn("flex flex-col gap-4 transition-opacity", switching && "opacity-50")}
              aria-busy={switching || undefined}
            >
              {switching ? (
                <p role="status" className="text-muted flex items-center gap-2 text-sm">
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  Loading questions…
                </p>
              ) : null}
              <QuestionLabel label={data.label} />
              <div
                role="group"
                aria-label="Review the selected questions"
                className="border-border bg-surface flex flex-col gap-2 rounded-lg border p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-x-4">
                  <SelectPage
                    pageIds={data.items.map((q) => q.id)}
                    selected={selected}
                    disabled={switching}
                    onChange={setSelected}
                  />
                  <p role="status" className="text-sm">
                    {selected.size === 0
                      ? `${countOf("question", data.page.total)} in this list`
                      : `${selected.size} selected`}
                    {selected.size > 0 ? (
                      <>
                        {" "}
                        <Button
                          variant="link"
                          className="h-auto p-0"
                          onClick={() => setSelected(new Set())}
                        >
                          Clear selection
                        </Button>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <ReviewButtons
                    kind="question"
                    ids={switching ? [] : ids}
                    about="the selected questions"
                    returnFocusTo={() => listRegion.current}
                    onDone={(result) => {
                      focusListNext.current = true;
                      setSelected(new Set());
                      setLast(result);
                      if (filters.page > 1) setFilters({ page: 1 }, { replace: true });
                    }}
                  />
                </div>
                {tooMany ? (
                  <Alert tone="warning">
                    You can review up to {MAX_REVIEW_IDS} questions at a time. {selected.size} are
                    selected: clear some first.
                  </Alert>
                ) : null}
              </div>
              <DataTable
                caption="Questions"
                columns={columns}
                rows={data.items}
                rowKey={(q) => q.id}
                actions={(q) => (
                  <Button asChild size="sm" variant="secondary">
                    <Link href={`/admin/question-bank/questions/${q.id}`}>
                      Open<span className="sr-only"> question: {excerpt(q.prompt, 60)}</span>
                    </Link>
                  </Button>
                )}
              />
              <Pagination
                page={filters.page}
                pageSize={filters.size}
                total={data.page.total}
                onPage={(page) => setFilters({ page })}
              />
            </div>
          )}
        </QueryState>
      </section>
    </div>
  );
}
