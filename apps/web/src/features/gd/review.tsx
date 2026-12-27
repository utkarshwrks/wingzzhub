import { Bot } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

import { SIDE_LABEL, type GdReview } from "./logic";

function Lines({ title, lines }: { title: string; lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div>
      <h4 className="font-semibold">{title}</h4>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {lines.map((line, index) => (
          <li key={index} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ScoreCard({ title, value }: { title: string; value: GdReview["validity"] }) {
  return (
    <Card className="h-full p-4">
      <p className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{title}</span>
        <span className="font-semibold tabular-nums">
          {value.score}
          <span className="text-muted font-normal"> / 5</span>
        </span>
      </p>
      <ul className="text-muted mt-1 list-disc space-y-1 pl-5 text-sm">
        {value.reasons.map((reason, index) => (
          <li key={index} className="break-words">
            {reason}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The bot's review of one turn, always labelled as written by AI. Plain text only. */
export function GdReviewView({ review, turn }: { review: GdReview; turn: number }) {
  return (
    <section aria-label={`AI review of turn ${turn}`} className="flex flex-col gap-4">
      <h3 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        AI review
        <Badge tone="info">
          <Bot aria-hidden="true" />
          Written by AI
        </Badge>
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <ScoreCard title="Validity" value={review.validity} />
        <ScoreCard title="Effectiveness" value={review.effectiveness} />
      </div>
      {review.check_these.length > 0 ? (
        <Card className="border-warning p-4">
          <h4 className="font-semibold">Check this</h4>
          <p className="text-muted text-sm">
            Your trainers&apos; notes do not back these up. Look them up before you use them.
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {review.check_these.map((quote, index) => (
              <li key={index}>
                <blockquote className="border-border-strong border-l-2 pl-3 break-words">
                  {quote}
                </blockquote>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Lines title="What you did well" lines={review.strengths ?? []} />
      {(review.missed_angles ?? []).length > 0 ? (
        <div>
          <h4 className="font-semibold">Angles you missed</h4>
          <ul className="mt-1 flex flex-col gap-1.5">
            {(review.missed_angles ?? []).map((angle, index) => (
              <li key={index} className="flex flex-wrap items-baseline gap-2">
                <Badge>{SIDE_LABEL[angle.side]}</Badge>
                <span className="min-w-0 break-words">{angle.point}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Lines title="What someone may say against you" lines={review.counter_arguments ?? []} />
      <Lines title="Better than before" lines={review.improved ?? []} />
      <Lines title="Still missing" lines={review.still_missing ?? []} />
      {review.opening_line ? (
        <div>
          <h4 className="font-semibold">A stronger opening line</h4>
          <p className="mt-1 break-words">{review.opening_line}</p>
        </div>
      ) : null}
      {review.follow_up_question ? (
        <Card className="bg-accent-soft text-on-accent-soft p-4">
          <h4 className="font-semibold">Think about this next</h4>
          <p className="mt-1 break-words">{review.follow_up_question}</p>
        </Card>
      ) : null}
      {review.next_step ? (
        <div>
          <h4 className="font-semibold">Next step</h4>
          <p className="mt-1 break-words">{review.next_step}</p>
        </div>
      ) : null}
    </section>
  );
}
