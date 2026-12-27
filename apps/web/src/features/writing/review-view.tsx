import { Bot } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

import { AI_REVIEW_NOTE, SCORE_LABEL, SCORE_ORDER, type Review } from "./logic";

type Score = { score: number; comment: string };

/** An AI review, always labelled as one. Everything is shown as plain text. */
export function ReviewView({ review }: { review: Review }) {
  const scores = review.scores as Record<string, Score>;
  const names = [
    ...SCORE_ORDER.filter((name) => scores[name]),
    ...Object.keys(scores).filter((name) => !SCORE_ORDER.includes(name)),
  ];
  return (
    <section aria-labelledby="ai-review-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h2
          id="ai-review-title"
          className="flex flex-wrap items-center gap-2 text-xl font-semibold"
        >
          AI review
          <Badge tone="info">
            <Bot aria-hidden="true" />
            Written by AI
          </Badge>
        </h2>
        <p className="text-muted text-sm">{AI_REVIEW_NOTE}</p>
      </div>

      <Card className="p-4">
        <p className="break-words">{review.summary}</p>
      </Card>

      <div>
        <h3 className="mb-2 font-semibold">Scores</h3>
        <ul className="grid gap-3 sm:grid-cols-2">
          {names.map((name) => (
            <li key={name}>
              <Card className="h-full p-4">
                <p className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{SCORE_LABEL[name] ?? name}</span>
                  <span className="font-semibold tabular-nums">
                    {scores[name]!.score}
                    <span className="text-muted font-normal"> / 5</span>
                  </span>
                </p>
                {scores[name]!.comment ? (
                  <p className="text-muted mt-1 text-sm break-words">{scores[name]!.comment}</p>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      </div>

      {review.strengths.length > 0 ? (
        <div>
          <h3 className="mb-2 font-semibold">What you did well</h3>
          <ul className="list-disc space-y-1 pl-5">
            {review.strengths.map((line, index) => (
              <li key={index} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {review.improvements.length > 0 ? (
        <div>
          <h3 className="mb-2 font-semibold">What to improve</h3>
          <ul className="flex flex-col gap-3">
            {review.improvements.map((item, index) => (
              <li key={index}>
                <Card className="p-4">
                  <p className="text-muted text-sm">You wrote</p>
                  <blockquote className="border-border-strong border-l-2 pl-3 break-words">
                    {item.quote}
                  </blockquote>
                  <p className="mt-2 text-sm break-words">{item.problem}</p>
                  <p className="text-muted mt-2 text-sm">A better version</p>
                  <p className="font-medium break-words">{item.better}</p>
                </Card>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {review.vocabulary.length > 0 ? (
        <div>
          <h3 className="mb-2 font-semibold">Words to try, from the academy word bank</h3>
          <ul className="flex flex-col gap-2">
            {review.vocabulary.map((item) => (
              <li key={item.word}>
                <Card className="p-4">
                  <p>
                    <span className="font-semibold">{item.word}</span>{" "}
                    <span className="text-muted text-sm">{item.part_of_speech}</span>
                  </p>
                  <p className="text-sm break-words">{item.meaning}</p>
                  {item.why ? (
                    <p className="text-muted mt-1 text-sm break-words">{item.why}</p>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
