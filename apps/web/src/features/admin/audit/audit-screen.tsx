"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState, LoadProblem, Skeleton } from "@/components/ui/state";
import { DataTable, focusTableRow, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { FilterSelect } from "../filter-select";
import { errorMessage, formatDateTime, plural, todayInIndia } from "../format";
import { adminKeys, type Schemas } from "../queries";
import { useUrlFilters } from "../url-state";

import {
  AUDIT_AREAS,
  AUDIT_ENTITIES,
  auditQuery,
  hasAuditFilters,
  parseAuditFilters,
  serializeAuditFilters,
} from "./filters";
import { actionLabel, entityName } from "./labels";

type Entry = Schemas["AuditEntry"];

/**
 * The extra facts of a log entry, shown as text. The value is turned into
 * JSON text and placed in the page as a text node, so nothing in it can be
 * read by the browser as markup.
 */
export function AuditDetails({ entry }: { entry: Entry }) {
  const empty = Object.keys(entry.details ?? {}).length === 0;
  if (empty && !entry.ip && !entry.entity_id) return <span className="text-muted">None</span>;
  return (
    <details className="text-left">
      <summary className="text-accent cursor-pointer font-medium underline underline-offset-4">
        Show details
      </summary>
      <p className="text-muted mt-2 text-xs break-all">
        Action code <span className="font-mono">{entry.action}</span>
      </p>
      {entry.entity_id ? (
        <p className="text-muted mt-1 text-xs break-all">
          Id <span className="font-mono">{entry.entity_id}</span>
        </p>
      ) : null}
      {entry.ip ? <p className="text-muted mt-1 text-xs">From address {entry.ip}</p> : null}
      {empty ? null : (
        <pre className="bg-surface-2 mt-2 max-w-full overflow-x-auto rounded-md p-2 text-xs whitespace-pre-wrap">
          {JSON.stringify(entry.details, null, 2)}
        </pre>
      )}
    </details>
  );
}

const ENTITY_LABEL: Record<string, string> = Object.fromEntries(
  AUDIT_ENTITIES.map((e) => [e.value, e.label]),
);

export const AUDIT_COLUMNS: Column<Entry>[] = [
  {
    id: "action",
    header: "Action",
    primary: true,
    // Plain words for known actions; an unknown code is shown as it is.
    cell: (e) => {
      const label = actionLabel(e.action);
      return label === e.action ? (
        <span className="font-mono text-sm break-all">{e.action}</span>
      ) : (
        <span title={e.action}>{label}</span>
      );
    },
  },
  {
    id: "when",
    header: "When",
    cell: (e) => <span className="whitespace-nowrap">{formatDateTime(e.at)}</span>,
  },
  {
    id: "who",
    header: "Who",
    cell: (e) => (
      <span>
        {e.actor_name ?? (e.actor_id ? "Removed account" : "System")}
        {e.actor_role ? <span className="text-muted block capitalize">{e.actor_role}</span> : null}
      </span>
    ),
  },
  {
    id: "entity",
    header: "On",
    cell: (e) =>
      e.entity_type ? (
        <span>
          {ENTITY_LABEL[e.entity_type] ?? e.entity_type}
          {/* The full id is under "Show details"; a name is shown when the entry has one. */}
          {entityName(e.details) ? (
            <span className="text-muted block text-sm break-words">{entityName(e.details)}</span>
          ) : null}
        </span>
      ) : (
        "—"
      ),
  },
  {
    id: "request",
    header: "Request id",
    cell: (e) => <span className="font-mono text-xs break-all">{e.request_id ?? "—"}</span>,
  },
  { id: "details", header: "Details", cell: (e) => <AuditDetails entry={e} /> },
];

/** Who did what, newest first. Entries cannot be changed or removed from here. */
export function AuditScreen() {
  const [filters, setFilters] = useUrlFilters(parseAuditFilters, serializeAuditFilters);
  const today = todayInIndia();

  const team = useQuery({
    queryKey: adminKeys.team,
    queryFn: () => unwrap(api.GET("/api/v1/admin/team")),
  });
  const log = useInfiniteQuery({
    queryKey: [...adminKeys.audit, filters],
    queryFn: ({ pageParam }) =>
      unwrap(api.GET("/api/v1/admin/audit", { params: { query: auditQuery(filters, pageParam) } })),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });

  const entries = log.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = hasAuditFilters(filters);
  const knownActor = (team.data ?? []).some((m) => m.id === filters.actor);
  const knownArea = AUDIT_AREAS.some((a) => a.value === filters.action);
  const knownEntity = AUDIT_ENTITIES.some((e) => e.value === filters.entity);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Audit log"
        description="Every change made by an admin or a trainer, newest first. The log cannot be edited."
      />
      <section aria-label="Filters" className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <FilterSelect
            id="audit-actor"
            label="Who"
            value={filters.actor ?? ""}
            onChange={(v) => setFilters({ actor: v || null })}
          >
            <option value="">Anyone</option>
            {filters.actor && !knownActor ? (
              <option value={filters.actor}>Selected person</option>
            ) : null}
            {(team.data ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name || m.email}
                {m.is_you ? " (you)" : ""}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="audit-action"
            label="Area"
            value={filters.action}
            onChange={(v) => setFilters({ action: v })}
          >
            <option value="">Everything</option>
            {filters.action && !knownArea ? (
              <option value={filters.action}>{filters.action}</option>
            ) : null}
            {AUDIT_AREAS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="audit-entity"
            label="Changed thing"
            value={filters.entity}
            onChange={(v) => setFilters({ entity: v })}
          >
            <option value="">Anything</option>
            {filters.entity && !knownEntity ? (
              <option value={filters.entity}>{filters.entity}</option>
            ) : null}
            {AUDIT_ENTITIES.map((e) => (
              <option key={e.value} value={e.value}>
                {e.label}
              </option>
            ))}
          </FilterSelect>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="audit-from" className="text-muted text-xs font-medium">
              From day
            </label>
            <Input
              id="audit-from"
              type="date"
              max={filters.to || today}
              value={filters.from}
              onChange={(e) => setFilters({ from: e.target.value }, { replace: true })}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="audit-to" className="text-muted text-xs font-medium">
              Up to day
            </label>
            <Input
              id="audit-to"
              type="date"
              min={filters.from || undefined}
              max={today}
              value={filters.to}
              onChange={(e) => setFilters({ to: e.target.value }, { replace: true })}
            />
          </div>
        </div>
        {filtered ? (
          <Button
            variant="link"
            className="h-auto self-start px-0 py-1"
            onClick={() => setFilters({ actor: null, action: "", entity: "", from: "", to: "" })}
          >
            Clear filters
          </Button>
        ) : null}
      </section>

      {log.isPending ? (
        <div role="status" aria-label="Loading audit log" className="flex flex-col gap-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : log.isError && entries.length === 0 ? (
        <LoadProblem
          kind={log.error instanceof ApiError ? log.error.kind : "unavailable"}
          what="audit log"
          action={
            <Button loading={log.isRefetching} onClick={() => void log.refetch()}>
              Try again
            </Button>
          }
        />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<ScrollText aria-hidden="true" />}
          title={filtered ? "Nothing matches these filters" : "Nothing has been logged yet"}
          description={
            filtered
              ? "Try a wider range of days or fewer filters."
              : "Changes appear here as they happen."
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          <DataTable
            caption="Audit log"
            columns={AUDIT_COLUMNS}
            rows={entries}
            rowKey={(e) => e.id}
          />
          <div className="flex flex-col items-center gap-2">
            <p className="text-muted text-sm" role="status">
              Showing {plural(entries.length, "entry", "entries")}
              {log.hasNextPage ? "" : " · end of the log"}
            </p>
            {log.isFetchNextPageError ? (
              <p role="alert" className="text-danger text-sm font-medium">
                {errorMessage(log.error)}
              </p>
            ) : null}
            {log.hasNextPage ? (
              <Button
                variant="secondary"
                loading={log.isFetchingNextPage}
                onClick={() => {
                  const before = entries.length;
                  void log.fetchNextPage().then((result) => {
                    // Focus the first entry that was added, so reading goes on
                    // from there instead of from the top of the page.
                    const first = result.data?.pages.flatMap((page) => page.items)[before];
                    if (first) window.requestAnimationFrame(() => focusTableRow(first.id));
                  });
                }}
              >
                Load more
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
