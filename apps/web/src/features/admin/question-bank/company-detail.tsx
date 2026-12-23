"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { SourceLine } from "@/features/question-bank/source-line";
import { api, unwrap } from "@/lib/api/client";

import { plural } from "../format";

import { statusCounts } from "./companies-tab";
import {
  CompanyForm,
  RoundForm,
  updateCompanyBody,
  updateRoundBody,
  type CompanyValues,
  type RoundValues,
} from "./company-forms";
import {
  bankHref,
  staffBankKeys,
  type ReviewResult,
  type StaffCompanyDetail,
  type StaffRound,
} from "./data";
import { HiddenWarning, ReviewButtons } from "./review";
import { RoundContext } from "./round-context";
import { EditedMark, HiddenReason, ReviewHistory, StatusBadge } from "./status";

function RoundCard({
  round,
  adminActions,
  onEdit,
  onReviewed,
}: {
  round: StaffRound;
  adminActions?: ReactNode;
  onEdit: () => void;
  onReviewed: (result: ReviewResult) => void;
}) {
  const facts = [
    round.format,
    round.duration_minutes ? `${round.duration_minutes} min` : "",
    plural(round.question_count, "question"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="border-border bg-surface flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 font-semibold break-words">
          {round.position}. {round.name}
        </h3>
        <StatusBadge status={round.status} />
        <EditedMark edited={round.edited} />
        <HiddenReason reason={round.hidden_reason} />
      </div>
      <p className="text-muted text-sm break-words">{facts}</p>
      {round.description ? (
        <p className="text-sm break-words whitespace-pre-wrap">{round.description}</p>
      ) : null}
      {round.sections.length > 0 ? (
        <ul aria-label={`Sections of ${round.name}`} className="text-sm">
          {round.sections.map((section, index) => (
            <li key={index} className="break-words">
              {section.name}
              <span className="text-muted">
                {section.questions !== null && section.questions !== undefined
                  ? ` · ${plural(section.questions, "question")}`
                  : ""}
                {section.minutes !== null && section.minutes !== undefined
                  ? ` · ${section.minutes} min`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <SourceLine url={round.source_url} checkedOn={round.checked_on} />
      <div role="group" aria-label={`Actions for ${round.name}`} className="flex flex-wrap gap-2">
        <ReviewButtons
          kind="round"
          ids={[round.id]}
          current={round.status}
          size="sm"
          about={round.name}
          onDone={onReviewed}
        />
        <Button size="sm" variant="secondary" onClick={onEdit}>
          <Pencil aria-hidden="true" />
          Edit<span className="sr-only"> {round.name}</span>
        </Button>
        {adminActions ? (
          <RoundContext.Provider value={round}>{adminActions}</RoundContext.Provider>
        ) : null}
      </div>
    </li>
  );
}

/** One company for review: its guide, its rounds, and the buttons that decide what students see. */
export function CompanyDetailScreen({
  id,
  adminActions,
  roundAdminActions,
}: {
  id: string;
  /**
   * Controls for admins only, rendered by the server page when the person is
   * an admin: one for the company (delete), and one drawn in every round card
   * (delete round), which finds its round through `RoundContext`. This screen
   * never imports them.
   */
  adminActions?: ReactNode;
  roundAdminActions?: ReactNode;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<StaffRound | null>(null);
  const [last, setLast] = useState<ReviewResult | null>(null);
  const key = staffBankKeys.company(id);
  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/question-bank/companies/{company_id}", {
          params: { path: { company_id: id } },
        }),
      ),
  });

  async function saveCompany(original: StaffCompanyDetail, values: CompanyValues) {
    const body = updateCompanyBody(original, values);
    if (Object.keys(body).length === 0) {
      toast.success("Nothing was changed.");
      return;
    }
    const saved = await unwrap(
      api.PATCH("/api/v1/staff/question-bank/companies/{company_id}", {
        params: { path: { company_id: id } },
        body,
      }),
    );
    client.setQueryData(key, saved);
    void client.invalidateQueries({ queryKey: staffBankKeys.companies });
    toast.success("Saved. Imports will no longer change this company.");
  }

  async function saveRound(original: StaffRound, values: RoundValues) {
    const body = updateRoundBody(original, values);
    if (Object.keys(body).length === 0) {
      toast.success("Nothing was changed.");
      setEditing(null);
      return;
    }
    await unwrap(
      api.PATCH("/api/v1/staff/question-bank/rounds/{round_id}", {
        params: { path: { round_id: original.id } },
        body,
      }),
    );
    await client.invalidateQueries({ queryKey: key });
    void client.invalidateQueries({ queryKey: staffBankKeys.rounds });
    toast.success("Saved. Imports will no longer change this round.");
    setEditing(null);
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={query.data?.name ?? "Company"}
        back={{ href: bankHref("companies"), label: "Companies" }}
      />
      <QueryState query={query} what="company">
        {(company) => (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={company.status} />
              <EditedMark edited={company.edited} />
              <HiddenReason reason={company.hidden_reason} />
            </div>

            <div className="grid items-start gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Review</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                  <p className="text-sm">
                    Approving the company shows its guide to students, together with the rounds and
                    questions of this company that are approved.
                  </p>
                  <div
                    role="group"
                    aria-label="Review this company"
                    className="flex flex-wrap gap-2"
                  >
                    <ReviewButtons kind="company" ids={[company.id]} current={company.status} />
                    {adminActions}
                  </div>
                  <ReviewHistory row={company} />
                </CardBody>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Source and counts</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                  <SourceLine
                    url={company.source_url}
                    checkedOn={company.checked_on}
                    className="text-base"
                  />
                  <p className="text-muted text-sm break-all">{company.source_url}</p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                    <dt className="text-muted">Rounds</dt>
                    <dd>{statusCounts(company.rounds)}</dd>
                    <dt className="text-muted">Questions</dt>
                    <dd>{statusCounts(company.questions)}</dd>
                  </dl>
                  <Link
                    href={`/admin/question-bank?status=all&company=${company.id}`}
                    className="touch-target text-accent inline-flex items-center self-start text-sm font-semibold underline underline-offset-4"
                  >
                    See this company&apos;s questions
                  </Link>
                </CardBody>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Edit the guide</CardTitle>
              </CardHeader>
              <CardBody>
                <CompanyForm
                  key={company.id}
                  company={company}
                  onSubmit={(values) => saveCompany(company, values)}
                />
              </CardBody>
            </Card>

            <section id="rounds" aria-labelledby="rounds-heading" className="flex flex-col gap-3">
              <h2 id="rounds-heading" className="text-lg font-semibold">
                Rounds
              </h2>
              <HiddenWarning result={last} />
              {company.round_list.length === 0 ? (
                <p className="text-muted text-sm">This company has no rounds.</p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {company.round_list.map((round) => (
                    <RoundCard
                      key={round.id}
                      round={round}
                      adminActions={roundAdminActions}
                      onEdit={() => setEditing(round)}
                      onReviewed={setLast}
                    />
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}
      </QueryState>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      >
        {editing ? (
          <DialogContent title={`Edit ${editing.name}`} className="sm:max-w-xl">
            <RoundForm
              round={editing}
              onSubmit={(values) => saveRound(editing, values)}
              onCancel={() => setEditing(null)}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
