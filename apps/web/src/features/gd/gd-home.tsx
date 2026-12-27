"use client";

import { MessageCircleMore } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import { GD_AI_NOTE, gdProblem, sessionsLeft, type TopicPage } from "./logic";
import { PointBox } from "./point-box";

/** Published GD topics, this week's first. One is opened at a time to brainstorm on. */
export function GdHome({ page, initialTopic }: { page: TopicPage; initialTopic: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(
    page.items.some((topic) => topic.id === initialTopic) ? initialTopic : null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const left = sessionsLeft(page);

  async function start(topicId: string, point: string, key: string) {
    setProblem(null);
    try {
      const session = await unwrap(
        api.POST("/api/v1/gd/sessions", {
          params: { header: { "Idempotency-Key": key } },
          body: { topic_id: topicId, point },
        }),
      );
      router.push(`/gd/${session.id}`);
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(gdProblem(error));
      throw error;
    }
  }

  if (page.items.length === 0) {
    return (
      <EmptyState
        icon={<MessageCircleMore aria-hidden="true" />}
        title="No GD topics yet"
        description="Your trainers have not published any. Check again soon."
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {!page.bot_available ? (
        <Alert tone="info" title="The bot is coming soon">
          You can read the topics now. Brainstorming with the bot will open here when it is ready.
        </Alert>
      ) : left === 0 ? (
        <Alert tone="info">
          You have used this week&apos;s {page.weekly_limit} brainstorming sessions. A new week
          starts on Monday.
        </Alert>
      ) : (
        <p className="text-muted text-sm">
          {left} of {page.weekly_limit} brainstorming sessions left this week. {GD_AI_NOTE}
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {page.items.map((topic) => (
          <li key={topic.id}>
            <Card className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 font-semibold break-words">{topic.title}</h2>
                {topic.this_week ? <Badge tone="accent">This week</Badge> : null}
                <Badge>{topic.category}</Badge>
              </div>
              {topic.background ? (
                <p className="text-sm break-words whitespace-pre-line">{topic.background}</p>
              ) : null}
              {open === topic.id ? (
                <PointBox
                  id={`point-${topic.id}`}
                  label="Your point of view"
                  sendLabel="Send to the bot"
                  problem={problem}
                  onSend={(point, key) => start(topic.id, point, key)}
                />
              ) : (
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!page.bot_available || left === 0}
                    aria-label={`Brainstorm with the bot: ${topic.title}`}
                    onClick={() => {
                      setProblem(null);
                      setOpen(topic.id);
                    }}
                  >
                    Brainstorm with the bot
                  </Button>
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
