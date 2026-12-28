"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { LEVEL_LABEL } from "@/features/home/format";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { messageOf } from "../content/shared/api-errors";
import { PublishBadge, PublishButton } from "../content/shared/publish";

import {
  KIND_LABEL,
  PASTE_HELP,
  QUESTION_RANGE,
  questionsAsText,
  statsLine,
  TRACK_LABEL,
} from "./practice-format";
import { practiceSetBody, PracticeSetForm, type PracticeSetValues } from "./practice-screen";
import { DeleteButton, PasteProblems, pasteProblems } from "./shared";

type Detail = components["schemas"]["StaffPracticeSetDetail"];

const setKey = (id: string) => ["staff", "practice-set", id] as const;

export function PracticeSetScreen({ setId, canDelete }: { setId: string; canDelete: boolean }) {
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const path = { params: { path: { set_id: setId } } };

  const query = useQuery({
    queryKey: setKey(setId),
    queryFn: () => unwrap(api.GET("/api/v1/staff/practice-sets/{set_id}", path)),
  });
  const put = (set: Detail) => {
    client.setQueryData(setKey(setId), set);
    void client.invalidateQueries({ queryKey: ["staff", "practice-sets"] });
  };

  const saveDetails = async (values: PracticeSetValues) => {
    put(
      await unwrap(
        api.PATCH("/api/v1/staff/practice-sets/{set_id}", {
          ...path,
          body: practiceSetBody(values),
        }),
      ),
    );
    toast.success("Saved.");
    setEditing(false);
  };

  const publish = async (next: boolean) => {
    try {
      put(
        await unwrap(
          api.PUT("/api/v1/staff/practice-sets/{set_id}/published", {
            ...path,
            body: { is_published: next },
          }),
        ),
      );
      toast.success(next ? "The set is published." : "The set is a draft again.");
    } catch (error) {
      toast.error(messageOf(error));
    }
  };

  const remove = async () => {
    try {
      await unwrap(api.DELETE("/api/v1/staff/practice-sets/{set_id}", path));
      await client.invalidateQueries({ queryKey: ["staff", "practice-sets"] });
      toast.success("The set was deleted.");
      router.replace("/admin/practice");
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Button asChild variant="ghost" size="sm">
          <Link href="/admin/practice">
            <ArrowLeft aria-hidden="true" />
            All practice sets
          </Link>
        </Button>
      </div>
      <QueryState query={query} what="practice set">
        {(set) => {
          const [min, max] = QUESTION_RANGE[set.kind];
          return (
            <>
              <PageHeader
                title={set.title}
                description={`${KIND_LABEL[set.kind]} · ${LEVEL_LABEL[set.level]} · ${TRACK_LABEL[set.track]}${
                  set.time_limit_minutes ? ` · ${set.time_limit_minutes} min` : " · no time limit"
                }`}
                actions={
                  <>
                    <Button variant="secondary" onClick={() => setEditing(true)}>
                      <Pencil aria-hidden="true" />
                      Edit details
                    </Button>
                    <PublishButton
                      published={set.is_published}
                      name={set.title}
                      onToggle={(next) => void publish(next)}
                    />
                  </>
                }
              />
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <PublishBadge published={set.is_published} />
                {set.board_count > 0 ? <Badge tone="info">On a notice board</Badge> : null}
                <span>{statsLine(set)}</span>
              </p>
              {set.is_published ? null : (
                <Alert tone="info">
                  A {KIND_LABEL[set.kind].toLowerCase()} set needs {min} to {max} questions before
                  it can be published. Students never see a draft.
                </Alert>
              )}

              {set.passage ? (
                <Card className="p-4 sm:p-6">
                  <h2 className="text-lg font-semibold">Passage</h2>
                  <p className="mt-2 leading-relaxed break-words whitespace-pre-wrap">
                    {set.passage}
                  </p>
                  {set.source_credit ? (
                    <p className="text-muted mt-2 text-sm break-words">
                      Source: {set.source_credit}
                    </p>
                  ) : null}
                </Card>
              ) : null}

              <QuestionsEditor key={set.updated_at} set={set} onSaved={put} />

              <div>
                <DeleteButton
                  canDelete={canDelete}
                  name={set.title}
                  what="practice set"
                  note="Every attempt at it is deleted too. A set on a notice board cannot be deleted."
                  onDelete={remove}
                />
              </div>

              <Dialog open={editing} onOpenChange={setEditing}>
                {editing ? (
                  <DialogContent title="Edit details">
                    <PracticeSetForm
                      initial={{
                        kind: set.kind,
                        track: set.track,
                        title: set.title,
                        level: set.level,
                        passage: set.passage ?? "",
                        source_credit: set.source_credit ?? "",
                        time_limit_minutes: set.time_limit_minutes
                          ? String(set.time_limit_minutes)
                          : "",
                      }}
                      onSubmit={saveDetails}
                    />
                  </DialogContent>
                ) : null}
              </Dialog>
            </>
          );
        }}
      </QueryState>
    </div>
  );
}

function QuestionsEditor({ set, onSaved }: { set: Detail; onSaved: (set: Detail) => void }) {
  const toast = useToast();
  const [text, setText] = useState(() => questionsAsText(set.kind, set.questions));
  const [checked, setChecked] = useState<number | null>(null);
  const [problem, setProblem] = useState<ReturnType<typeof pasteProblems> | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = text !== questionsAsText(set.kind, set.questions);

  const send = async (dryRun: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await unwrap(
        api.POST("/api/v1/staff/practice-sets/{set_id}/questions/paste", {
          params: { path: { set_id: set.id } },
          body: { text, replace: true, dry_run: dryRun },
        }),
      );
      if (dryRun) setChecked(result.parsed);
      else {
        toast.success(`${result.parsed} ${result.parsed === 1 ? "question" : "questions"} saved.`);
        onSaved(result.set);
      }
    } catch (error) {
      setChecked(null);
      setProblem(pasteProblems(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 sm:p-6">
      <h2 className="text-lg font-semibold">
        Questions <span className="text-muted text-base font-normal">({set.question_count})</span>
      </h2>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send(false);
        }}
      >
        <Field
          id="set-questions"
          label="All questions, as text"
          hint="Leave a blank line between questions. Saving replaces every question of this set. Students never see the answers or explanations before they submit."
        >
          <Textarea
            id="set-questions"
            rows={14}
            spellCheck={false}
            className="font-mono text-sm"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setChecked(null);
            }}
          />
        </Field>
        <details className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
            How to write a question
          </summary>
          <pre className="bg-surface-2 mt-1 overflow-x-auto rounded-lg p-3 text-sm whitespace-pre-wrap">
            {PASTE_HELP[set.kind]}
          </pre>
        </details>
        {problem ? <PasteProblems problem={problem} /> : null}
        {checked === null ? null : (
          <Alert tone="success">
            {checked} {checked === 1 ? "question reads" : "questions read"} correctly. Nothing has
            been saved yet.
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            loading={busy}
            disabled={text.trim() === ""}
            onClick={() => void send(true)}
          >
            Check
          </Button>
          <Button type="submit" loading={busy} disabled={text.trim() === "" || !changed}>
            Save questions
          </Button>
        </div>
      </form>
    </Card>
  );
}
