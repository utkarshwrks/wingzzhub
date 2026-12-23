"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { Skeleton } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { QuestionView } from "@/features/question-bank/question-view";
import { SourceLine } from "@/features/question-bank/source-line";
import { api, unwrap } from "@/lib/api/client";

import { bankHref, staffBankKeys, type ReviewResult, type StaffQuestion } from "./data";
import { DeleteQuestionButton } from "./delete-controls";
import {
  createQuestionBody,
  QuestionForm,
  updateQuestionBody,
  type QuestionValues,
} from "./question-form";
import { HiddenWarning, ReviewButtons } from "./review";
import { EditedMark, HiddenReason, ReviewHistory, StatusBadge } from "./status";

/**
 * The fixed wording shown with every question. It comes from the API with the
 * question list, so this screen shows the same words as the students' page.
 */
export function useBankLabel() {
  return useQuery({
    queryKey: [...staffBankKeys.questions, "label"],
    queryFn: async () => {
      const page = await unwrap(
        api.GET("/api/v1/staff/question-bank/questions", { params: { query: { limit: 1 } } }),
      );
      return page.label;
    },
    staleTime: Infinity,
  });
}

/** The question exactly as a student sees it once the answer is revealed. */
export function QuestionPreview({ question, label }: { question: StaffQuestion; label: string }) {
  return (
    <QuestionView
      label={label}
      question={question}
      answer={{
        correct_index: question.correct_index,
        model_answer: question.model_answer,
        working: question.working,
        verified: question.verified,
      }}
    />
  );
}

/** What a reviewer checks the question against: where it was read, and its history. */
export function SourcePanel({ question }: { question: StaffQuestion }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Check against the source</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        <p className="text-sm">
          Open the source and compare the question, its numbers and its options. Then read the
          working on this page before you approve.
        </p>
        <SourceLine url={question.source_url} name={question.source_name} className="text-base" />
        <p className="text-muted text-sm break-all">{question.source_url}</p>
        <p className="text-sm">
          {question.verified
            ? "The answer was checked by calculation."
            : "The answer was not checked by calculation. Read the working with care."}
        </p>
        <ReviewHistory row={question} />
      </CardBody>
    </Card>
  );
}

export function QuestionDetailScreen({ id, isAdmin }: { id: string; isAdmin: boolean }) {
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const [last, setLast] = useState<ReviewResult | null>(null);
  const label = useBankLabel();
  const query = useQuery({
    queryKey: staffBankKeys.question(id),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/question-bank/questions/{question_id}", {
          params: { path: { question_id: id } },
        }),
      ),
  });

  async function save(original: StaffQuestion, values: QuestionValues) {
    const body = updateQuestionBody(original, values);
    if (Object.keys(body).length === 0) {
      toast.success("Nothing was changed.");
      return;
    }
    const saved = await unwrap(
      api.PATCH("/api/v1/staff/question-bank/questions/{question_id}", {
        params: { path: { question_id: id } },
        body,
      }),
    );
    client.setQueryData(staffBankKeys.question(id), saved);
    void client.invalidateQueries({ queryKey: staffBankKeys.questions });
    toast.success("Saved. Imports will no longer change this question.");
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Question" back={{ href: bankHref("questions"), label: "Question bank" }} />
      <QueryState query={query} what="question">
        {(question) => (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={question.status} />
              <EditedMark edited={question.edited} />
              <HiddenReason reason={question.hidden_reason} />
            </div>

            <div className="grid items-start gap-5 lg:grid-cols-2">
              <section aria-labelledby="preview-heading" className="flex min-w-0 flex-col gap-2">
                <h2 id="preview-heading" className="text-lg font-semibold">
                  What students see after they reveal the answer
                </h2>
                {label.data ? (
                  <QuestionPreview question={question} label={label.data} />
                ) : label.isError ? (
                  <p className="text-muted text-sm">The preview could not be loaded.</p>
                ) : (
                  <Skeleton className="h-64 w-full" />
                )}
              </section>
              <div className="flex min-w-0 flex-col gap-4">
                <SourcePanel question={question} />
                <div
                  role="group"
                  aria-label="Review this question"
                  className="flex flex-wrap gap-2"
                >
                  <ReviewButtons
                    kind="question"
                    ids={[question.id]}
                    current={question.status}
                    onDone={setLast}
                  />
                  {isAdmin ? (
                    <DeleteQuestionButton
                      id={question.id}
                      onDeleted={() => router.push(bankHref("questions"))}
                    />
                  ) : null}
                </div>
                <HiddenWarning result={last} />
              </div>
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Edit</CardTitle>
              </CardHeader>
              <CardBody>
                <QuestionForm
                  key={question.id}
                  original={question}
                  submitLabel="Save changes"
                  onSubmit={(values) => save(question, values)}
                />
              </CardBody>
            </Card>
          </div>
        )}
      </QueryState>
    </div>
  );
}

/** Adding one question by hand. It is saved as a draft, whoever adds it. */
export function NewQuestionScreen() {
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();

  async function create(values: QuestionValues) {
    const saved = await unwrap(
      api.POST("/api/v1/staff/question-bank/questions", { body: createQuestionBody(values) }),
    );
    void client.invalidateQueries({ queryKey: staffBankKeys.all });
    toast.success("Added as a draft. Approve it to show it to students.");
    router.push(`/admin/question-bank/questions/${saved.id}`);
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Add a question"
        description="It is saved as a draft. Students see it only after it is approved."
        back={{ href: bankHref("questions"), label: "Question bank" }}
      />
      <Card>
        <CardBody>
          <QuestionForm submitLabel="Add as a draft" onSubmit={create} />
        </CardBody>
      </Card>
    </div>
  );
}
