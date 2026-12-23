import { Calculator, EyeOff, PencilLine } from "lucide-react";

import { Badge } from "@/components/ui/badge";

import { formatDateTime } from "../format";

import { STATUS_LABEL, STATUS_TONE, type ReviewStatus } from "./data";

export function StatusBadge({ status }: { status: ReviewStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

export function VerifiedBadge({ verified }: { verified: boolean }) {
  return verified ? (
    <Badge tone="success">
      <Calculator aria-hidden="true" />
      Checked by calculation
    </Badge>
  ) : (
    <span className="text-muted">Not checked</span>
  );
}

/** The API's own sentence for why students cannot see a row, or nothing. */
export function HiddenReason({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <span className="text-muted inline-flex items-center gap-1 text-xs">
      <EyeOff className="size-3.5 shrink-0" aria-hidden="true" />
      {reason}
    </span>
  );
}

/** Marks a row a reviewer changed: imports leave it alone from then on. */
export function EditedMark({ edited }: { edited: boolean }) {
  return edited ? (
    <Badge tone="info">
      <PencilLine aria-hidden="true" />
      Edited
    </Badge>
  ) : null;
}

interface History {
  status: ReviewStatus;
  visible_to_students: boolean;
  hidden_reason: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  edited: boolean;
  edited_by_name: string | null;
  edited_at: string | null;
  created_at: string;
}

/** Who reviewed and edited a row, when, and whether students can see it. */
export function ReviewHistory({ row }: { row: History }) {
  const facts: [string, string][] = [
    ["Students", row.visible_to_students ? "Can see it" : (row.hidden_reason ?? "Cannot see it")],
    ["Added", formatDateTime(row.created_at)],
  ];
  if (row.reviewed_at) {
    facts.push([
      "Reviewed",
      `${formatDateTime(row.reviewed_at)}${row.reviewed_by_name ? ` by ${row.reviewed_by_name}` : ""}`,
    ]);
  }
  if (row.review_note) facts.push(["Review note", row.review_note]);
  if (row.edited) {
    facts.push([
      "Edited",
      `${formatDateTime(row.edited_at)}${row.edited_by_name ? ` by ${row.edited_by_name}` : ""}. Imports no longer change it.`,
    ]);
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {facts.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted">{name}</dt>
          <dd className="min-w-0 break-words whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
