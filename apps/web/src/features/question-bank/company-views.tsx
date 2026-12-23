import { Building2 } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/state";

import { plural, type CompanyDetail, type CompanyRound, type CompanySummary } from "./format";
import { SourceLine } from "./source-line";

export const CHANGE_NOTE =
  "Hiring processes change. Check the company's careers page before you apply.";

/** Every approved company as a card that opens its guide. */
export function CompanyList({ companies }: { companies: CompanySummary[] }) {
  if (companies.length === 0) {
    return (
      <EmptyState
        icon={<Building2 aria-hidden="true" />}
        title="No company guides yet"
        description="Guides appear here after a trainer has approved them."
      />
    );
  }
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {companies.map((company) => (
        <li
          key={company.slug}
          className="border-border bg-surface shadow-card flex flex-col gap-2 rounded-lg border p-4"
        >
          <h2 className="font-semibold break-words">
            <Link
              href={`/companies/${company.slug}`}
              className="underline-offset-4 hover:underline"
            >
              {company.name}
            </Link>
          </h2>
          {company.about ? <p className="text-sm break-words">{company.about}</p> : null}
          <p className="text-muted mt-auto pt-1 text-sm">
            {plural(company.round_count, "round")}
            {company.question_count !== null
              ? ` · ${plural(company.question_count, "question")}`
              : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}

function RoundCard({ round, number }: { round: CompanyRound; number: number }) {
  const facts = [round.format, round.duration_minutes ? `${round.duration_minutes} min` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="border-border bg-surface flex flex-col gap-3 rounded-lg border p-4">
      <div>
        <h3 className="font-semibold break-words">
          Round {number}: {round.name}
        </h3>
        {facts ? <p className="text-muted text-sm break-words">{facts}</p> : null}
      </div>
      {round.description ? (
        <p className="break-words whitespace-pre-wrap">{round.description}</p>
      ) : null}
      {round.sections.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Sections of {round.name}</caption>
            <thead>
              <tr className="border-border text-muted border-b text-left">
                <th scope="col" className="py-2 pr-4 font-medium">
                  Section
                </th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">
                  Questions
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Minutes
                </th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {round.sections.map((section, index) => (
                <tr key={index}>
                  <th scope="row" className="py-2 pr-4 text-left font-normal break-words">
                    {section.name}
                  </th>
                  <td className="py-2 pr-4 text-right tabular-nums">{section.questions ?? "—"}</td>
                  <td className="py-2 text-right tabular-nums">{section.minutes ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <SourceLine url={round.source_url} checkedOn={round.checked_on} />
    </li>
  );
}

/** One company's guide: what it is, how it hires, each round in order, and tips. */
export function CompanyGuide({ company }: { company: CompanyDetail }) {
  return (
    <div className="flex flex-col gap-6">
      <p className="border-border bg-surface-2 rounded-md border p-3 text-sm">{CHANGE_NOTE}</p>

      {company.question_count !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild>
            <Link href={`/question-bank?company=${encodeURIComponent(company.slug)}`}>
              Practise {company.name} questions
            </Link>
          </Button>
          <p className="text-muted text-sm">{plural(company.question_count, "question")}</p>
        </div>
      ) : null}

      {company.about ? (
        <section aria-labelledby="company-about" className="flex flex-col gap-2">
          <h2 id="company-about" className="text-lg font-semibold">
            About
          </h2>
          <p className="break-words whitespace-pre-wrap">{company.about}</p>
        </section>
      ) : null}

      {company.hiring_process ? (
        <section aria-labelledby="company-hiring" className="flex flex-col gap-2">
          <h2 id="company-hiring" className="text-lg font-semibold">
            Hiring process
          </h2>
          <p className="break-words whitespace-pre-wrap">{company.hiring_process}</p>
        </section>
      ) : null}

      <section aria-labelledby="company-rounds" className="flex flex-col gap-3">
        <h2 id="company-rounds" className="text-lg font-semibold">
          Rounds
        </h2>
        {company.rounds.length === 0 ? (
          <p className="text-muted text-sm">The rounds have not been added yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {company.rounds.map((round, index) => (
              <RoundCard key={round.id} round={round} number={index + 1} />
            ))}
          </ol>
        )}
      </section>

      {company.tips.length > 0 ? (
        <section aria-labelledby="company-tips" className="flex flex-col gap-2">
          <h2 id="company-tips" className="text-lg font-semibold">
            Tips
          </h2>
          <ul className="list-disc space-y-1.5 pl-5">
            {company.tips.map((tip, index) => (
              <li key={index} className="break-words">
                {tip}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <SourceLine url={company.source_url} checkedOn={company.checked_on} />
    </div>
  );
}
