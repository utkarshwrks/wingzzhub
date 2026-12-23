"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { MailCheck, Send } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { FilterSelect } from "../filter-select";
import { errorMessage, formatDateTime } from "../format";
import type { Schemas } from "../queries";

import {
  OUTBOX_STATUS,
  OUTBOX_STATUSES,
  outboxKindLabel,
  sendResultMessage,
  type OutboxStatus,
} from "./validation";

type OutboxMail = Schemas["OutboxMail"];

export const outboxKey = ["admin", "outbox"] as const;
const PAGE_SIZE = 25;
/** The most the API sends in one request. */
const SEND_LIMIT = 20;

export const OUTBOX_COLUMNS: Column<OutboxMail>[] = [
  { id: "kind", header: "Email", primary: true, cell: (m) => outboxKindLabel(m.kind) },
  { id: "to", header: "To", cell: (m) => m.to_name },
  {
    id: "status",
    header: "Status",
    cell: (m) => <Badge tone={OUTBOX_STATUS[m.status].tone}>{OUTBOX_STATUS[m.status].label}</Badge>,
  },
  { id: "attempts", header: "Tries", align: "right", cell: (m) => m.attempts },
  {
    id: "error",
    header: "Last error",
    className: "max-w-xs",
    cell: (m) =>
      m.last_error ? <span className="break-words whitespace-pre-wrap">{m.last_error}</span> : "—",
  },
  { id: "created", header: "Created", cell: (m) => formatDateTime(m.created_at) },
  {
    id: "next",
    header: "Sent / next try",
    cell: (m) =>
      m.status === "sent"
        ? `Sent ${formatDateTime(m.sent_at)}`
        : m.status === "failed"
          ? "Will not be tried again"
          : `Next try ${formatDateTime(m.next_attempt_at)}`,
  },
];

/** Booking emails: whether sending is set up, what is waiting, and a "send now" button. */
export function OutboxSection() {
  const client = useQueryClient();
  const [status, setStatus] = useState<OutboxStatus | null>(null);
  const [page, setPage] = useState(1);

  const outbox = useQuery({
    queryKey: [...outboxKey, status, page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/outbox", {
          params: {
            query: {
              status: status ?? undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });

  const send = useSingleMutation({
    mutationFn: () =>
      unwrap(api.POST("/api/v1/admin/outbox/send", { body: { limit: SEND_LIMIT } })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: outboxKey });
    },
  });
  const result = send.data ? sendResultMessage(send.data) : null;

  return (
    <section aria-labelledby="settings-email" className="flex flex-col gap-4">
      <h2 id="settings-email" className="text-lg font-semibold">
        Email
      </h2>
      <p className="text-muted text-sm">
        Booking emails to students and trainers. Only who they are for and whether they went is
        shown here, never what they say. Times are in India time (IST).
      </p>
      <QueryState query={outbox} what="list of emails">
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={outbox.isPlaceholderData || undefined}>
            {data.sender_configured ? null : (
              <Alert tone="warning" live={false}>
                Email is not set up yet. Messages are waiting and will be sent once it is.
              </Alert>
            )}

            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {OUTBOX_STATUSES.map((key) => (
                <div key={key} className="border-border bg-surface rounded-lg border p-3">
                  <dt className="text-muted text-sm">{OUTBOX_STATUS[key].label}</dt>
                  <dd className="text-2xl font-bold tabular-nums">{data.counts[key]}</dd>
                </div>
              ))}
            </dl>

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => send.mutate()} loading={send.isPending}>
                <Send aria-hidden="true" />
                Send waiting emails now
              </Button>
              <p className="text-muted text-sm">Sends up to {SEND_LIMIT} at a time.</p>
            </div>
            {send.isError ? <Alert tone="danger">{errorMessage(send.error)}</Alert> : null}
            {result && !send.isPending ? <Alert tone={result.tone}>{result.text}</Alert> : null}

            <div className="max-w-xs">
              <FilterSelect
                id="outbox-status"
                label="Show"
                value={status ?? ""}
                onChange={(value) => {
                  setStatus((value || null) as OutboxStatus | null);
                  setPage(1);
                }}
              >
                <option value="">All emails</option>
                {OUTBOX_STATUSES.map((key) => (
                  <option key={key} value={key}>
                    {OUTBOX_STATUS[key].label}
                  </option>
                ))}
              </FilterSelect>
            </div>

            {data.items.length === 0 ? (
              <EmptyState
                icon={<MailCheck aria-hidden="true" />}
                title={status ? "No emails with this status" : "No emails yet"}
                description={
                  status
                    ? "Choose another status to see other emails."
                    : "When a session is booked, moved or cancelled, its emails appear here."
                }
              />
            ) : (
              <>
                <DataTable
                  caption="Recent emails"
                  columns={OUTBOX_COLUMNS}
                  rows={data.items}
                  rowKey={(m) => m.id}
                />
                <Pagination
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={data.page.total}
                  onPage={setPage}
                />
              </>
            )}
          </div>
        )}
      </QueryState>
    </section>
  );
}
