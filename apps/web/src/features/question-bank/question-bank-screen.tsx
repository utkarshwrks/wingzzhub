"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { FilterX, LoaderCircle, MessagesSquare } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, Select } from "@/components/ui/field";
import { EmptyState, LoadProblem, Skeleton } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { useSingleMutation } from "@/lib/use-single-mutation";
import { cn } from "@/lib/utils";

import { leaveIfDeviceError } from "../home/access";

import {
  bankQuery,
  hasBankFilters,
  NO_FILTERS,
  serializeBankFilters,
  type BankFilters,
} from "./filters";
import {
  DIFFICULTY_LABEL,
  KIND_LABEL,
  plural,
  type Difficulty,
  type QuestionBankSummary,
  type QuestionFilterOptions,
  type QuestionItem,
  type QuestionKind,
} from "./format";
import { QuestionCard, type ProgressPatch } from "./question-card";
import { QuestionLabel } from "./question-view";
import { useBankFilters } from "./use-url-filters";

type QuestionPage = components["schemas"]["QuestionPage"];
type Pages = InfiniteData<QuestionPage, string | null>;

export const bankKeys = {
  questions: ["question-bank", "questions"] as const,
  summary: ["question-bank", "summary"] as const,
};

/** The value of the "General" choice in the company list. Not a possible company slug. */
const GENERAL = "~general";

/** One mark on one question at a time; marks on other questions may be saved together. */
const progressFlight = ({ question, patch }: { question: QuestionItem; patch: ProgressPatch }) =>
  `${question.id}:${"known" in patch ? "known" : "bookmarked"}`;

/** Every loaded question once, in the order the pages came. */
export function uniqueQuestions(pages: readonly QuestionPage[]): QuestionItem[] {
  const seen = new Set<string>();
  const out: QuestionItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

function mapItems(data: Pages | undefined, change: (item: QuestionItem) => QuestionItem | null) {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((item) => {
        const next = change(item);
        return next ? [next] : [];
      }),
    })),
  };
}

/**
 * The student's question bank: filters kept in the address, the student's
 * own totals, and the questions a page at a time. Answers are never in the
 * list; each card asks for its own.
 */
export function QuestionBankScreen({
  options,
  initialSummary,
  initialList,
}: {
  /** What the list can be filtered by, loaded on the server with the page. */
  options: QuestionFilterOptions;
  initialSummary: QuestionBankSummary;
  /**
   * The first page of questions for the filters in the address the page was
   * opened with, when the server could get it. Used only while the filters
   * are still those; any other list is asked for in the browser.
   */
  initialList?: { filters: BankFilters; page: QuestionPage };
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [filters, setFilters] = useBankFilters();
  const [announcement, setAnnouncement] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const summary = useQuery({
    queryKey: bankKeys.summary,
    queryFn: () => unwrap(api.GET("/api/v1/question-bank/summary")),
    initialData: initialSummary,
  });

  // When this screen opened: what the server sent is that old, and no older.
  const [openedAt] = useState(() => Date.now());
  const seeded =
    initialList !== undefined &&
    serializeBankFilters(initialList.filters).toString() ===
      serializeBankFilters(filters).toString();
  const list = useInfiniteQuery({
    queryKey: [...bankKeys.questions, filters],
    initialData: seeded ? { pages: [initialList.page], pageParams: [null] } : undefined,
    initialDataUpdatedAt: openedAt,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/question-bank/questions", {
          params: { query: bankQuery(filters, pageParam) },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_after ?? undefined,
    placeholderData: keepPreviousData,
  });

  const items = useMemo(() => uniqueQuestions(list.data?.pages ?? []), [list.data]);
  const label = list.data?.pages[0]?.label ?? options.label;

  /** Changes one question in every cached list, or takes it out (null). */
  const change = useCallback(
    (id: string, to: (item: QuestionItem) => QuestionItem | null) => {
      client.setQueriesData<Pages>({ queryKey: bankKeys.questions }, (data) =>
        mapItems(data, (item) => (item.id === id ? to(item) : item)),
      );
    },
    [client],
  );

  const gone = useCallback(
    (question: QuestionItem) => {
      change(question.id, () => null);
      setNotice("That question is no longer available, so it was taken off the list.");
      void client.invalidateQueries({ queryKey: bankKeys.summary });
    },
    [change, client],
  );

  const progress = useSingleMutation(
    {
      mutationFn: ({ question, patch }: { question: QuestionItem; patch: ProgressPatch }) =>
        unwrap(
          api.PUT("/api/v1/question-bank/questions/{question_id}/progress", {
            params: { path: { question_id: question.id } },
            body: patch,
          }),
        ),
      onMutate: ({ question, patch }) => {
        // Show the change at once; remember only the mark that was changed.
        const before: ProgressPatch =
          "known" in patch ? { known: question.known } : { bookmarked: question.bookmarked };
        change(question.id, (item) => ({ ...item, ...patch }));
        return { before };
      },
      onError: (error, { question }, context) => {
        if (leaveIfDeviceError(error)) return;
        if (error instanceof ApiError && error.kind === "not_found") {
          gone(question);
          return;
        }
        if (context) change(question.id, (item) => ({ ...item, ...context.before }));
        toast.error("We could not save that. Your mark was put back. Please try again.");
      },
      onSuccess: (saved, { question }) => {
        change(question.id, (item) => ({
          ...item,
          known: saved.known,
          bookmarked: saved.bookmarked,
          revealed: saved.revealed,
        }));
      },
      onSettled: () => void client.invalidateQueries({ queryKey: bankKeys.summary }),
    },
    progressFlight,
  );

  const revealed = useCallback(
    (question: QuestionItem) => {
      change(question.id, (item) => ({ ...item, revealed: true }));
      void client.invalidateQueries({ queryKey: bankKeys.summary });
    },
    [change, client],
  );

  async function loadMore() {
    const before = items.length;
    const result = await list.fetchNextPage();
    if (result.isError) {
      setAnnouncement("More questions could not be loaded.");
      return;
    }
    const total = uniqueQuestions(result.data?.pages ?? []).length;
    setAnnouncement(`${plural(total - before, "more question")} loaded. ${total} shown.`);
  }

  const choose = (patch: Partial<BankFilters>) => {
    setNotice(null);
    setAnnouncement("");
    setFilters({ ...filters, ...patch });
  };
  const filtered = hasBankFilters(filters);
  // The filters changed and the new list is not in yet: the old one is still
  // on screen. It is dimmed and its buttons are off, so an answer cannot be
  // asked for on a card that is about to leave.
  const switching = list.isPlaceholderData;
  const company = options.companies.find((c) => c.slug === filters.company);
  const rounds = company?.rounds ?? [];
  const stats = summary.data;

  return (
    <div className="flex flex-col gap-5">
      <QuestionLabel label={label} className="px-3 py-2 text-sm" />

      <dl aria-label="Your progress" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ["Questions", stats.total],
            ["Answers seen", stats.revealed],
            ["I know", stats.known],
            ["Bookmarked", stats.bookmarked],
          ] as const
        ).map(([name, value]) => (
          <div key={name} className="border-border bg-surface rounded-lg border p-3">
            <dt className="text-muted text-sm">{name}</dt>
            <dd className="text-xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {options.total === 0 && !filtered ? null : (
        <section aria-label="Filters" className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <FilterSelect
              id="qb-company"
              label="Company"
              value={filters.company ?? (filters.general ? GENERAL : "")}
              onChange={(value) =>
                choose(
                  value === GENERAL
                    ? { company: null, general: true, round: null }
                    : { company: value || null, general: false, round: null },
                )
              }
            >
              <option value="">All companies</option>
              {options.general_count > 0 || filters.general ? (
                <option value={GENERAL}>General ({options.general_count})</option>
              ) : null}
              {filters.company && !company ? (
                <option value={filters.company}>{filters.company}</option>
              ) : null}
              {options.companies.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name} ({c.question_count})
                </option>
              ))}
            </FilterSelect>
            <FilterSelect
              id="qb-round"
              label="Round"
              value={filters.round ?? ""}
              disabled={!filters.company}
              onChange={(value) => choose({ round: value || null })}
            >
              <option value="">{filters.company ? "All rounds" : "Choose a company first"}</option>
              {filters.round && !rounds.some((r) => r.id === filters.round) ? (
                <option value={filters.round}>Selected round</option>
              ) : null}
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.question_count})
                </option>
              ))}
            </FilterSelect>
            <FilterSelect
              id="qb-topic"
              label="Topic"
              value={filters.topic ?? ""}
              onChange={(value) => choose({ topic: value || null })}
            >
              <option value="">All topics</option>
              {filters.topic && !options.topics.some((t) => t.topic === filters.topic) ? (
                <option value={filters.topic}>{filters.topic}</option>
              ) : null}
              {options.topics.map((t) => (
                <option key={t.topic} value={t.topic}>
                  {t.topic} ({t.question_count})
                </option>
              ))}
            </FilterSelect>
            <FilterSelect
              id="qb-kind"
              label="Type"
              value={filters.kind ?? ""}
              onChange={(value) => choose({ kind: (value || null) as QuestionKind | null })}
            >
              <option value="">All types</option>
              {filters.kind && !options.kinds.some((k) => k.kind === filters.kind) ? (
                <option value={filters.kind}>{KIND_LABEL[filters.kind]}</option>
              ) : null}
              {options.kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {KIND_LABEL[k.kind] ?? k.kind} ({k.question_count})
                </option>
              ))}
            </FilterSelect>
            <FilterSelect
              id="qb-difficulty"
              label="Difficulty"
              value={filters.difficulty ?? ""}
              onChange={(value) => choose({ difficulty: (value || null) as Difficulty | null })}
            >
              <option value="">Any difficulty</option>
              {filters.difficulty &&
              !options.difficulties.some((d) => d.difficulty === filters.difficulty) ? (
                <option value={filters.difficulty}>{DIFFICULTY_LABEL[filters.difficulty]}</option>
              ) : null}
              {options.difficulties.map((d) => (
                <option key={d.difficulty} value={d.difficulty}>
                  {DIFFICULTY_LABEL[d.difficulty] ?? d.difficulty} ({d.question_count})
                </option>
              ))}
            </FilterSelect>
          </div>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4">
            <Checkbox
              label="Bookmarked only"
              checked={filters.bookmarked}
              onChange={(event) => choose({ bookmarked: event.target.checked })}
            />
            {filtered ? (
              <Button variant="ghost" onClick={() => choose(NO_FILTERS)}>
                <FilterX aria-hidden="true" />
                Clear filters
              </Button>
            ) : null}
          </div>
        </section>
      )}

      {notice ? <Alert tone="warning">{notice}</Alert> : null}

      {list.isPending ? (
        <div role="status" aria-label="Loading questions" className="flex flex-col gap-3">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : list.isError && !list.data ? (
        <LoadProblem
          kind={list.error instanceof ApiError ? list.error.kind : "unavailable"}
          what="question list"
          action={
            <Button onClick={() => void list.refetch()} loading={list.isRefetching}>
              Try again
            </Button>
          }
        />
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={<FilterX aria-hidden="true" />}
            title="No questions match these filters"
            description="Try fewer filters, or clear them to see every question."
            action={<Button onClick={() => choose(NO_FILTERS)}>Clear filters</Button>}
          />
        ) : (
          <EmptyState
            icon={<MessagesSquare aria-hidden="true" />}
            title="No questions yet"
            description="Questions appear here after a trainer has approved them."
          />
        )
      ) : (
        <div className="flex flex-col gap-4" aria-busy={switching || undefined}>
          {switching ? (
            <p role="status" className="text-muted flex min-h-6 items-center gap-2 text-sm">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              Loading questions…
            </p>
          ) : null}
          <ul
            aria-label="Questions"
            className={cn("flex flex-col gap-4 transition-opacity", switching && "opacity-50")}
          >
            {items.map((question) => (
              <li key={question.id}>
                <QuestionCard
                  question={question}
                  label={label}
                  disabled={switching}
                  onProgress={(q, patch) => progress.mutate({ question: q, patch })}
                  onRevealed={revealed}
                  onGone={gone}
                />
              </li>
            ))}
          </ul>
          {list.isFetchNextPageError ? (
            <Alert tone="danger">More questions could not be loaded. Please try again.</Alert>
          ) : null}
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
            <p className="text-muted text-sm">
              {plural(items.length, "question")} shown
              {list.hasNextPage || switching ? "" : ". That is all of them."}
            </p>
            {list.hasNextPage ? (
              <Button
                variant="secondary"
                loading={list.isFetchingNextPage}
                disabled={switching}
                onClick={() => void loadMore()}
              >
                Load more
              </Button>
            ) : null}
          </div>
        </div>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

function FilterSelect({
  id,
  label,
  value,
  onChange,
  disabled,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </Select>
    </div>
  );
}
