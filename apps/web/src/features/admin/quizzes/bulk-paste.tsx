"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { codeOf, messageOf } from "../content/shared/api-errors";
import { plural } from "../content/shared/format";
import { letter, quizKeys, type PasteResult, type Quiz } from "./data";

export const PASTE_EXAMPLE = `Q: Pick the correct sentence.
A) She go to school.
B) She goes to school.
C) She going to school.
D) She gone to school.
Answer: B
Explanation: With he, she or it the verb takes -s.

Q: Which word is a noun?
A) Quickly
B) Happy
C) Teacher
Answer: C`;

export const PASTE_LIMIT = 200_000;

interface Problem {
  line: number | null;
  question: number | null;
  message: string;
}

/** The problems of a refused save, from the API's `details` (`field`: "questions.3", `message`: "Line 12: ..."). */
export function problemsFromError(error: unknown): Problem[] {
  if (!(error instanceof ApiError)) return [];
  return error.details.map((detail) => {
    const question = /^questions\.(\d+)$/.exec(detail.field ?? "");
    const line = /^Line (\d+):\s*(.*)$/s.exec(detail.message);
    return {
      question: question ? Number(question[1]) : null,
      line: line ? Number(line[1]) : null,
      message: line ? (line[2] ?? detail.message) : detail.message,
    };
  });
}

function ProblemList({ problems }: { problems: Problem[] }) {
  return (
    <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
      {problems.map((problem, index) => (
        <li key={index}>
          <span className="font-semibold">
            {problem.line != null ? `Line ${problem.line}` : "Text"}
            {problem.question != null ? `, question ${problem.question}` : ""}:
          </span>{" "}
          {problem.message}
        </li>
      ))}
    </ul>
  );
}

/** What a check found: the problems first (with line numbers), then every question that was read. */
export function PastePreview({ result }: { result: PasteResult }) {
  return (
    <div className="flex flex-col gap-3">
      {result.errors.length > 0 ? (
        <Alert
          tone="danger"
          title={`${plural(result.errors.length, "problem")} to fix before saving`}
        >
          <ProblemList problems={result.errors} />
        </Alert>
      ) : (
        <Alert
          tone="success"
          title={`${plural(result.questions.length, "question")} ready to save`}
        >
          Check the questions and the marked answers below, then save.
        </Alert>
      )}
      {result.questions.length > 0 ? (
        <section aria-labelledby="paste-preview-heading" className="flex flex-col gap-2">
          <h3 id="paste-preview-heading" className="font-semibold">
            Preview: {plural(result.questions.length, "question")} read
          </h3>
          <ol className="flex flex-col gap-2">
            {result.questions.map((question) => (
              <li key={question.number} className="border-border bg-surface rounded-lg border p-3">
                <p className="font-medium break-words whitespace-pre-wrap">
                  <span className="text-muted tabular-nums">{question.number}. </span>
                  {question.prompt}
                </p>
                <ol className="mt-1.5 flex flex-col gap-0.5 text-sm">
                  {question.options.map((option, index) => (
                    <li
                      key={index}
                      className={
                        index === question.correct_index
                          ? "bg-success-soft rounded-md px-2 py-0.5 font-medium break-words"
                          : "px-2 py-0.5 break-words"
                      }
                    >
                      {letter(index)}) {option}
                      {index === question.correct_index ? (
                        <span className="text-success"> (correct)</span>
                      ) : null}
                    </li>
                  ))}
                </ol>
                {question.explanation ? (
                  <p className="text-muted mt-1.5 text-sm break-words whitespace-pre-wrap">
                    Explanation: {question.explanation}
                  </p>
                ) : null}
                <p className="text-muted mt-1 text-xs">Starts at line {question.line}</p>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

interface BulkPasteProps {
  /** Questions the quiz has now, to say what "replace" removes. */
  existingCount: number;
  /** Runs a dry run: parses the text and saves nothing. */
  check: (text: string) => Promise<PasteResult>;
  /** Saves every question of the text, or nothing. */
  save: (text: string, replace: boolean) => Promise<PasteResult>;
  onSaved?: (result: PasteResult, replace: boolean) => void;
  /** Shown when a replace is refused because the quiz has been started. */
  startedHelp?: string;
}

/**
 * Paste many questions as text. "Check" shows what the server reads and every
 * problem with its line number; "Save all" is only possible for text that was
 * checked, is unchanged since, and has no problems.
 */
export function BulkPaste({ existingCount, check, save, onSaved, startedHelp }: BulkPasteProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [replace, setReplace] = useState(false);
  const [checked, setChecked] = useState<{ text: string; result: PasteResult } | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [failure, setFailure] = useState<{ message: string; problems: Problem[] } | null>(null);
  const [saved, setSaved] = useState<{ count: number; replaced: boolean } | null>(null);

  const current = checked && checked.text === text ? checked.result : null;
  const canSave = current !== null && current.valid && current.questions.length > 0;
  const tooLong = text.length > PASTE_LIMIT;

  const runCheck = async () => {
    setBusy("check");
    setFailure(null);
    setSaved(null);
    try {
      setChecked({ text, result: await check(text) });
    } catch (error) {
      setChecked(null);
      setFailure({ message: messageOf(error), problems: problemsFromError(error) });
    } finally {
      setBusy(null);
    }
  };

  const runSave = async () => {
    if (!canSave) return;
    setBusy("save");
    setFailure(null);
    try {
      const result = await save(text, replace);
      setSaved({ count: result.saved, replaced: replace });
      setText("");
      setChecked(null);
      onSaved?.(result, replace);
    } catch (error) {
      const code = codeOf(error);
      setFailure({
        message:
          code === "quiz_paste_invalid"
            ? "The text has problems, so nothing was saved."
            : code === "quiz_has_attempts"
              ? `This quiz has been started, so its questions cannot be replaced. Nothing was saved. ${startedHelp ?? ""}`.trim()
              : messageOf(error),
        problems: problemsFromError(error),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-text`} className="text-sm font-medium">
            Questions as text
          </label>
          <Textarea
            id={`${id}-text`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={16}
            spellCheck={false}
            className="min-h-72 font-mono text-sm"
            aria-describedby={`${id}-format`}
            aria-invalid={tooLong || undefined}
          />
          {tooLong ? (
            <p className="text-danger text-sm font-medium">
              This is too long to save at once ({text.length.toLocaleString("en-IN")} of{" "}
              {PASTE_LIMIT.toLocaleString("en-IN")} characters). Paste it in two parts.
            </p>
          ) : null}
        </div>
        <div id={`${id}-format`} className="text-sm">
          <p className="font-medium">Format</p>
          <p className="text-muted mt-1">
            Each question starts with <code>Q:</code>, then 2 to 6 options lettered from{" "}
            <code>A)</code>, then <code>Answer:</code> with the letter. <code>Explanation:</code> is
            optional. Leave one blank line between questions.
          </p>
          <pre className="border-border bg-surface-2 mt-2 overflow-x-auto rounded-md border p-3 text-xs leading-relaxed whitespace-pre-wrap">
            {PASTE_EXAMPLE}
          </pre>
        </div>
      </div>

      <fieldset className="flex flex-col">
        <legend className="text-sm font-medium">When saving</legend>
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="radio"
            name={`${id}-mode`}
            className="size-5 accent-(--accent)"
            checked={!replace}
            onChange={() => setReplace(false)}
          />
          <span>Add after the {plural(existingCount, "question")} already in the quiz</span>
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="radio"
            name={`${id}-mode`}
            className="size-5 accent-(--accent)"
            checked={replace}
            onChange={() => setReplace(true)}
          />
          <span>
            Replace: delete the {plural(existingCount, "question")} already in the quiz and keep
            only these
          </span>
        </label>
      </fieldset>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={busy === "check"}
          disabled={text.trim() === "" || tooLong || busy === "save"}
          onClick={() => void runCheck()}
        >
          Check
        </Button>
        <Button
          loading={busy === "save"}
          disabled={!canSave || busy === "check"}
          onClick={() => void runSave()}
        >
          {replace ? "Replace with these" : "Save all"}
        </Button>
        {!canSave ? (
          <p className="text-muted text-sm">
            {checked && !current
              ? "The text changed since the last check. Check it again to save."
              : current && !current.valid
                ? "Fix the problems, then check again."
                : "Check the text first. Saving is possible once it has no problems."}
          </p>
        ) : null}
      </div>

      {failure ? (
        <Alert tone="danger" title={failure.message}>
          {failure.problems.length > 0 ? <ProblemList problems={failure.problems} /> : null}
        </Alert>
      ) : null}
      {saved ? (
        <Alert tone="success" title={`${plural(saved.count, "question")} saved`}>
          {saved.replaced
            ? "They replaced the questions that were in the quiz."
            : "They were added to the quiz."}
        </Alert>
      ) : null}
      {current ? <PastePreview result={current} /> : null}
    </div>
  );
}

/** The paste screen of one quiz, wired to the API. */
export function BulkPasteTab({ quiz }: { quiz: Quiz }) {
  const client = useQueryClient();
  const send = (text: string, dryRun: boolean, replace: boolean) =>
    unwrap(
      api.POST("/api/v1/staff/quizzes/{quiz_id}/questions/bulk", {
        params: { path: { quiz_id: quiz.id } },
        body: { text, dry_run: dryRun, replace },
      }),
    );

  return (
    <section aria-labelledby="paste-heading" className="flex flex-col gap-4">
      <h2 id="paste-heading" className="text-xl font-semibold">
        Paste questions
      </h2>
      {quiz.submitted_count > 0 ? (
        <Alert tone="info" live={false}>
          {plural(quiz.submitted_count, "attempt")} already submitted. After adding questions, press
          Rescore on the{" "}
          <Link href={`/admin/quizzes/${quiz.id}`} className="underline">
            Questions
          </Link>{" "}
          tab so totals include them.
        </Alert>
      ) : null}
      <BulkPaste
        existingCount={quiz.question_count}
        check={(text) => send(text, true, false)}
        save={(text, replace) => send(text, false, replace)}
        startedHelp={
          quiz.attempt_count === 0 && quiz.preview_count > 0
            ? "Only staff previews have started it: clear them on the Results tab, then replace."
            : "Choose “Add after” instead, or correct single questions on the Questions tab."
        }
        onSaved={() => {
          void client.invalidateQueries({ queryKey: quizKeys.quiz(quiz.id) });
        }}
      />
    </section>
  );
}
