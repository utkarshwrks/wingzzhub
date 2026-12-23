import { Check, X } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardBody } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { formatDuration, plural } from "../home/format";

import type { ExtemporeFeedback, InterviewFeedback, Scored } from "./api";
import { PlainText } from "./parts";

/**
 * Everything in these views that came from the model (comments, strengths,
 * corrections, sample answers, summaries) is untrusted text. It is rendered
 * only as text nodes: no HTML, no markdown, no links.
 */

const SCORE_LABEL: Record<number, string> = {
  1: "Needs a lot of work",
  2: "Needs work",
  3: "Fair",
  4: "Good",
  5: "Excellent",
};

export function scoreLabel(score: number): string {
  return SCORE_LABEL[Math.min(5, Math.max(1, Math.round(score)))] ?? "";
}

function ScoreCard({
  title,
  scored,
  children,
}: {
  title: string;
  scored: Scored;
  children?: ReactNode;
}) {
  const score = Math.min(5, Math.max(1, Math.round(scored.score)));
  return (
    <Card>
      <CardBody className="flex flex-col gap-2">
        <h3 className="font-semibold">{title}</h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-2xl font-bold tabular-nums">
            {score}
            <span className="text-muted text-base font-medium"> out of 5</span>
          </span>
          <span className="font-medium">{scoreLabel(score)}</span>
        </p>
        <div aria-hidden="true" className="flex gap-1">
          {[1, 2, 3, 4, 5].map((step) => (
            <span
              key={step}
              className={cn(
                "border-border-strong h-2 flex-1 rounded-full border",
                step <= score ? "bg-accent border-accent" : "bg-surface-2",
              )}
            />
          ))}
        </div>
        {children}
        <PlainText className="text-sm">{scored.comment}</PlainText>
      </CardBody>
    </Card>
  );
}

function TextList({ id, title, items }: { id: string; title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="font-semibold">
        {title}
      </h3>
      <ul className="flex list-disc flex-col gap-1.5 pl-5">
        {items.map((item, index) => (
          <li key={index} className="break-words whitespace-pre-wrap">
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Summary({ text }: { text: string }) {
  if (!text) return null;
  return (
    <section aria-labelledby="ai-summary" className="flex flex-col gap-2">
      <h3 id="ai-summary" className="font-semibold">
        Summary
      </h3>
      <PlainText>{text}</PlainText>
    </section>
  );
}

export function InterviewFeedbackView({
  feedback,
  questions = [],
}: {
  feedback: InterviewFeedback;
  /** The interviewer's questions in order, to show which one the sample answers. */
  questions?: string[];
}) {
  const number = feedback.better_answer.question_number;
  const question = number !== null ? questions[number - 1] : undefined;
  return (
    <section aria-labelledby="ai-feedback" className="flex flex-col gap-5">
      <h2 id="ai-feedback" className="text-xl font-semibold">
        Your feedback
      </h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <ScoreCard title="Content" scored={feedback.content} />
        <ScoreCard title="Structure" scored={feedback.structure} />
        <ScoreCard title="Clarity" scored={feedback.clarity} />
      </div>
      <TextList id="ai-strengths" title="What went well" items={feedback.strengths} />
      <TextList id="ai-improvements" title="What to improve" items={feedback.improvements} />
      {feedback.better_answer.sample_answer ? (
        <section aria-labelledby="ai-better" className="flex flex-col gap-2">
          <h3 id="ai-better" className="font-semibold">
            A stronger answer
            {number !== null ? ` to question ${number}` : ""}
          </h3>
          {question ? (
            <p className="text-muted text-sm break-words whitespace-pre-wrap">
              <span className="font-semibold">Question {number}: </span>
              {question}
            </p>
          ) : null}
          <div className="border-border bg-surface-2 rounded-md border p-3">
            <PlainText>{feedback.better_answer.sample_answer}</PlainText>
          </div>
        </section>
      ) : null}
      <Summary text={feedback.summary} />
    </section>
  );
}

const PACE_LABEL = { slow: "Slow pace", good: "Good pace", fast: "Fast pace" } as const;

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-border bg-surface rounded-md border p-3">
      <dt className="text-muted text-sm">{label}</dt>
      <dd className="mt-0.5 font-semibold break-words">{children}</dd>
    </div>
  );
}

function Tick({ present, label }: { present: boolean; label: string }) {
  const Icon = present ? Check : X;
  return (
    <li className="flex items-center gap-1.5 text-sm">
      <Icon className={cn("size-4", present ? "text-success" : "text-danger")} aria-hidden="true" />
      <span>
        {label}: <span className="font-medium">{present ? "yes" : "missing"}</span>
      </span>
    </li>
  );
}

export function ExtemporeFeedbackView({ feedback }: { feedback: ExtemporeFeedback }) {
  const { metrics } = feedback;
  const spoken = !metrics.typed;
  return (
    <section aria-labelledby="ai-feedback" className="flex flex-col gap-5">
      <h2 id="ai-feedback" className="text-xl font-semibold">
        Your feedback
      </h2>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Metric label="Words">{metrics.word_count}</Metric>
        {spoken && metrics.duration_seconds !== null ? (
          <Metric label="Speaking time">{formatDuration(metrics.duration_seconds)}</Metric>
        ) : null}
        {spoken && metrics.words_per_minute !== null ? (
          <Metric label="Pace">
            {metrics.words_per_minute} words per minute
            {metrics.pace ? ` · ${PACE_LABEL[metrics.pace]}` : ""}
          </Metric>
        ) : null}
        <Metric label="Filler words">
          {metrics.filler_total} ({metrics.fillers_per_100_words} per 100 words)
        </Metric>
      </dl>
      {metrics.typed ? (
        <p className="text-muted text-sm">Pace is not measured for a typed speech.</p>
      ) : null}
      {metrics.too_short ? (
        <p className="text-muted text-sm">
          This speech was short, so the figures above are only a rough guide.
        </p>
      ) : null}
      {metrics.fillers.length > 0 ? (
        <section aria-labelledby="ai-fillers" className="flex flex-col gap-2">
          <h3 id="ai-fillers" className="font-semibold">
            Filler words you used
          </h3>
          <ul className="flex flex-wrap gap-2">
            {metrics.fillers.map((filler, index) => (
              <li key={index} className="bg-surface-2 rounded-full px-3 py-1 text-sm break-all">
                {filler.word}: {plural(filler.count, "time")}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {metrics.repeated_words.length > 0 ? (
        <section aria-labelledby="ai-repeated" className="flex flex-col gap-2">
          <h3 id="ai-repeated" className="font-semibold">
            Words you repeated often
          </h3>
          <ul className="flex flex-wrap gap-2">
            {metrics.repeated_words.map((repeated, index) => (
              <li key={index} className="bg-surface-2 rounded-full px-3 py-1 text-sm break-all">
                {repeated.word}: {plural(repeated.times, "time")}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <ScoreCard title="Content" scored={feedback.content} />
        <ScoreCard title="Structure" scored={feedback.structure}>
          <ul className="flex flex-col gap-1">
            <Tick present={feedback.structure.has_opening} label="Opening" />
            <Tick present={feedback.structure.has_points} label="Main points" />
            <Tick present={feedback.structure.has_closing} label="Closing" />
          </ul>
        </ScoreCard>
        <ScoreCard title="Clarity" scored={feedback.clarity} />
      </div>
      {feedback.corrections.length > 0 ? (
        <section aria-labelledby="ai-corrections" className="flex flex-col gap-2">
          <h3 id="ai-corrections" className="font-semibold">
            Corrections
          </h3>
          <ul className="flex flex-col gap-2">
            {feedback.corrections.map((correction, index) => (
              <li key={index} className="border-border bg-surface rounded-md border p-3">
                <dl className="flex flex-col gap-2">
                  <div>
                    <dt className="text-muted text-sm font-semibold">You said</dt>
                    <dd className="break-words whitespace-pre-wrap">{correction.original}</dd>
                  </div>
                  <div>
                    <dt className="text-muted text-sm font-semibold">Better</dt>
                    <dd className="break-words whitespace-pre-wrap">{correction.corrected}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <TextList id="ai-strengths" title="What went well" items={feedback.strengths} />
      <TextList id="ai-improvements" title="What to improve" items={feedback.improvements} />
      <Summary text={feedback.summary} />
    </section>
  );
}
