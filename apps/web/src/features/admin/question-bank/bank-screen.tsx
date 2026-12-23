"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Upload } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { api, unwrap } from "@/lib/api/client";

import { CompaniesTab } from "./companies-tab";
import { bankHref, staffBankKeys, STATUSES, STATUS_LABEL, type BankTab, type Counts } from "./data";
import { QuestionsTab } from "./questions-tab";
import { RoundsTab } from "./rounds-tab";

/** "3 approved questions are hidden because their company is not approved yet." */
export function hiddenCountMessage(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 approved question is hidden because its company is not approved yet."
    : `${count} approved questions are hidden because their company is not approved yet.`;
}

const GROUPS: { key: "questions" | "companies" | "rounds"; label: string }[] = [
  { key: "questions", label: "Questions" },
  { key: "companies", label: "Companies" },
  { key: "rounds", label: "Rounds" },
];

/** How many rows are in each state. The boxes keep their size while the numbers load. */
export function CountsHeader({ counts }: { counts: Counts | undefined }) {
  const hidden = counts ? hiddenCountMessage(counts.questions_hidden_by_company) : null;
  return (
    <section aria-label="Counts" className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {GROUPS.map((group) => (
          <div key={group.key} className="border-border bg-surface rounded-lg border p-3">
            <h2 className="text-muted text-sm font-medium">{group.label}</h2>
            <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {STATUSES.map((status) => (
                <div key={status} className="flex items-baseline gap-1.5">
                  <dd className="text-lg font-bold tabular-nums">
                    {counts ? counts[group.key][status] : "–"}
                  </dd>
                  <dt className="text-muted">{STATUS_LABEL[status].toLowerCase()}</dt>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      {hidden ? (
        <Alert tone="warning" live={false}>
          {hidden}{" "}
          <Link href={bankHref("companies")} className="font-semibold underline underline-offset-4">
            Go to Companies
          </Link>
        </Alert>
      ) : null}
    </section>
  );
}

/**
 * The review side of the question bank, for trainers and admins. Everything
 * that was researched arrives as a draft; students see a row only after it is
 * approved here.
 */
export function BankScreen({ tab, isAdmin }: { tab: BankTab; isAdmin: boolean }) {
  const counts = useQuery({
    queryKey: staffBankKeys.counts,
    queryFn: () => unwrap(api.GET("/api/v1/staff/question-bank/counts")),
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Question bank"
        description="Review what was researched. Students see a company, a round or a question only after it is approved."
        actions={
          <>
            <Button asChild variant="secondary">
              <Link href="/admin/question-bank/questions/new">
                <Plus aria-hidden="true" />
                Add question
              </Link>
            </Button>
            {isAdmin ? (
              <Button asChild variant="secondary">
                <Link href="/admin/question-bank/import">
                  <Upload aria-hidden="true" />
                  Import
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      {counts.isError && !counts.data ? (
        <Alert tone="warning">The counts could not be loaded. The lists below still work.</Alert>
      ) : (
        <CountsHeader counts={counts.data} />
      )}

      <LinkTabs
        label="Question bank sections"
        current={bankHref(tab)}
        tabs={[
          { href: bankHref("questions"), label: "Questions" },
          { href: bankHref("companies"), label: "Companies" },
          { href: bankHref("rounds"), label: "Rounds" },
        ]}
      />

      {tab === "questions" ? (
        // The question filters live in the address bar, which is read in the browser.
        <Suspense fallback={<Skeleton className="h-64 w-full" />}>
          <QuestionsTab />
        </Suspense>
      ) : tab === "companies" ? (
        <CompaniesTab />
      ) : (
        <RoundsTab />
      )}
    </div>
  );
}
