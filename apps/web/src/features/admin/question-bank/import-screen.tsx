"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { messageOf } from "../content/shared/api-errors";
import { plural } from "../format";

import { bankHref, staffBankKeys, type ImportResult } from "./data";
import {
  bodyBytes,
  formatSize,
  importBody,
  MAX_IMPORT_BYTES,
  readImportFiles,
  readyToSend,
  type FileLike,
  type ReadFile,
  type ReadFiles,
} from "./import-files";

export const IMPORT_NOTE =
  "Everything is imported as a draft. Students see nothing until a trainer approves it. A deleted row comes back as a new draft on the next import; to keep something out for good, reject it.";

const NOTHING: ReadFiles = { files: [], problem: null };

type FileSummary = ImportResult["files"][number];
type Refused = ImportResult["refused"][number];
type Problem = ImportResult["problems"][number];
type CountRow = { what: string; round_not_found: number | null } & ImportResult["companies"];

const FILE_COLUMNS: Column<FileSummary>[] = [
  { id: "name", header: "File", primary: true, cell: (f) => f.name },
  { id: "companies", header: "Companies", align: "right", cell: (f) => f.companies },
  { id: "rounds", header: "Rounds", align: "right", cell: (f) => f.rounds },
  { id: "questions", header: "Questions", align: "right", cell: (f) => f.questions },
];

const COUNT_COLUMNS: Column<CountRow>[] = [
  { id: "what", header: "Rows", primary: true, cell: (r) => r.what },
  { id: "inserted", header: "New", align: "right", cell: (r) => r.inserted },
  { id: "updated", header: "Updated", align: "right", cell: (r) => r.updated },
  { id: "unchanged", header: "Unchanged", align: "right", cell: (r) => r.unchanged },
  { id: "protected", header: "Left alone", align: "right", cell: (r) => r.protected },
  { id: "skipped", header: "Skipped", align: "right", cell: (r) => r.skipped },
  {
    id: "round_not_found",
    header: "Round not found",
    align: "right",
    cell: (r) => r.round_not_found ?? "—",
  },
];

const REFUSED_COLUMNS: Column<Refused>[] = [
  { id: "file", header: "File", primary: true, cell: (r) => r.file },
  { id: "type", header: "What", cell: (r) => r.type },
  { id: "index", header: "Row", align: "right", cell: (r) => r.index ?? "—" },
  { id: "reason", header: "Why", className: "break-words", cell: (r) => r.reason },
];

const PROBLEM_COLUMNS: Column<Problem>[] = [
  { id: "ref", header: "Row", primary: true, className: "break-words", cell: (p) => p.ref },
  { id: "type", header: "What", cell: (p) => p.type },
  { id: "reason", header: "Why", className: "break-words", cell: (p) => p.reason },
];

/** What a failed import call should say. */
export function importFailedMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 413) {
    return "These files are too large to send together. An import takes at most 1 MB at a time. Choose fewer files.";
  }
  if (error instanceof ApiError && error.details.length > 0) {
    return `${error.message} ${error.details.map((d) => d.message).join(" ")}`;
  }
  return messageOf(error);
}

/** The report of a check or of an import: what was found, what would change, what was left out. */
export function ImportReport({ result }: { result: ImportResult }) {
  const counts: CountRow[] = [
    { what: "Companies", ...result.companies, round_not_found: null },
    { what: "Rounds", ...result.rounds, round_not_found: null },
    { what: "Questions", ...result.questions },
  ];
  const added = result.companies.inserted + result.rounds.inserted + result.questions.inserted;
  return (
    <section aria-labelledby="import-report" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="import-report" className="text-lg font-semibold">
          {result.dry_run ? "Check result" : "Import result"}
        </h2>
        <Badge tone={result.clean ? "success" : "warning"}>
          {result.clean ? "Every row accepted" : "Some rows left out"}
        </Badge>
      </div>
      <p className="text-sm">
        {result.dry_run
          ? `Nothing was written. An import would add ${plural(added, "new draft")}.`
          : `${plural(added, "new draft")} added.`}{" "}
        Rows that were approved, rejected or edited by a reviewer are left alone.
      </p>
      <div>
        <h3 className="mb-2 font-semibold">Found in each file</h3>
        <DataTable
          caption="Rows found in each file"
          columns={FILE_COLUMNS}
          rows={result.files}
          rowKey={(f) => f.name}
        />
      </div>
      <div>
        <h3 className="mb-2 font-semibold">
          {result.dry_run ? "What an import would do" : "What the import did"}
        </h3>
        <DataTable
          caption="Import counts"
          columns={COUNT_COLUMNS}
          rows={counts}
          rowKey={(r) => r.what}
        />
      </div>
      {result.refused.length > 0 ? (
        <div>
          <h3 className="mb-2 font-semibold">Refused before importing ({result.refused.length})</h3>
          <DataTable
            caption="Rows refused by the checks"
            columns={REFUSED_COLUMNS}
            rows={result.refused}
            rowKey={(r) => `${r.file}/${r.type}/${r.index ?? "file"}/${r.reason}`}
          />
        </div>
      ) : null}
      {result.problems.length > 0 ? (
        <div>
          <h3 className="mb-2 font-semibold">Skipped by the database ({result.problems.length})</h3>
          <DataTable
            caption="Rows the database skipped"
            columns={PROBLEM_COLUMNS}
            rows={result.problems}
            rowKey={(p) => `${p.type}/${p.ref}/${p.reason}`}
          />
        </div>
      ) : null}
    </section>
  );
}

function FileRow({ file }: { file: ReadFile }) {
  return (
    <li className="border-border flex flex-col gap-1 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-medium break-all">{file.name}</span>
        <span className="text-muted text-sm">{formatSize(file.size)}</span>
      </div>
      {file.error ? (
        <p role="alert" className="text-danger text-sm font-medium">
          {file.error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Admins only. Reads researched .json files in the browser, asks the API to
 * check them without writing anything, and only then offers the import.
 */
export function ImportScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [read, setRead] = useState<ReadFiles>(NOTHING);
  const [reading, setReading] = useState(false);
  const [sizeProblem, setSizeProblem] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const run = useSingleMutation({
    mutationFn: (dryRun: boolean) =>
      unwrap(api.POST("/api/v1/admin/question-bank/import", { body: importBody(read, dryRun) })),
    onSuccess: (report) => {
      setResult(report);
      if (!report.dry_run) {
        toast.success("Imported as drafts.");
        void client.invalidateQueries({ queryKey: staffBankKeys.all });
      }
    },
  });

  async function choose(files: readonly FileLike[]) {
    setResult(null);
    setSizeProblem(null);
    run.reset();
    setReading(true);
    try {
      setRead(await readImportFiles(files));
    } finally {
      setReading(false);
    }
  }

  function send(dryRun: boolean) {
    // The request wraps the files, so measure what will really be sent.
    if (bodyBytes(importBody(read, dryRun)) > MAX_IMPORT_BYTES) {
      setSizeProblem(
        "These files are too large to send together. An import takes at most 1 MB at a time. Choose fewer files.",
      );
      return;
    }
    run.mutate(dryRun);
  }

  const ready = readyToSend(read);
  const checked = result !== null && result.dry_run;
  const imported = result !== null && !result.dry_run;
  const broken = read.files.filter((f) => f.error).length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Import the question bank"
        description="Load researched companies and questions from .json files."
        back={{ href: bankHref("questions"), label: "Question bank" }}
      />
      <Alert tone="info" live={false}>
        {IMPORT_NOTE}
      </Alert>

      <Card>
        <CardBody className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="import-files" className="text-sm font-medium">
              Files to import
            </label>
            <input
              ref={input}
              id="import-files"
              type="file"
              accept=".json,application/json"
              multiple
              aria-describedby="import-files-hint"
              className="border-border-strong bg-surface file:bg-surface-2 w-full rounded-md border p-2 text-sm file:mr-3 file:h-9 file:rounded-md file:border-0 file:px-3 file:font-medium"
              onChange={(event) => void choose(Array.from(event.target.files ?? []))}
            />
            <p id="import-files-hint" className="text-muted text-sm">
              One or more .json files, up to 1 MB in all. They are read on this device and sent only
              when you press a button below.
            </p>
          </div>

          {reading ? (
            <p role="status" className="text-muted text-sm">
              Reading the files…
            </p>
          ) : null}
          {read.problem ? <Alert tone="danger">{read.problem}</Alert> : null}
          {read.files.length > 0 ? (
            <ul aria-label="Chosen files" className="flex flex-col gap-2">
              {read.files.map((file, index) => (
                <FileRow key={`${file.name}-${index}`} file={file} />
              ))}
            </ul>
          ) : null}
          {broken > 0 ? (
            <Alert tone="danger">
              {plural(broken, "file")} cannot be imported. Fix {broken === 1 ? "it" : "them"} or
              choose the files again without {broken === 1 ? "it" : "them"}.
            </Alert>
          ) : null}
          {sizeProblem ? <Alert tone="danger">{sizeProblem}</Alert> : null}
          {run.isError ? <Alert tone="danger">{importFailedMessage(run.error)}</Alert> : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant={checked ? "secondary" : "primary"}
              disabled={!ready || run.isPending}
              loading={run.isPending && run.variables === true}
              onClick={() => send(true)}
            >
              Check only
            </Button>
            <Button
              variant={checked ? "primary" : "secondary"}
              disabled={!ready || !checked || run.isPending}
              loading={run.isPending && run.variables === false}
              onClick={() => send(false)}
            >
              Import as drafts
            </Button>
            {ready && !checked && !imported ? (
              <p className="text-muted text-sm">Check the files first, then import.</p>
            ) : null}
          </div>
        </CardBody>
      </Card>

      <div aria-live="polite">{result ? <ImportReport result={result} /> : null}</div>
      {imported ? (
        <Button asChild className="self-start">
          <Link href={bankHref("questions")}>Go to the review queue</Link>
        </Button>
      ) : null}
    </div>
  );
}
