"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import { GD_AI_NOTE, gdProblem, type Session } from "./logic";
import { PointBox } from "./point-box";
import { GdReviewView } from "./review";

/** One brainstorming session: each turn, the bot's review of it, and room for the next. */
export function GdSessionView({ session }: { session: Session }) {
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);
  const used = session.turns.length;

  async function send(point: string, key: string) {
    setProblem(null);
    try {
      await unwrap(
        api.POST("/api/v1/gd/sessions/{session_id}/turns", {
          params: { path: { session_id: session.id }, header: { "Idempotency-Key": key } },
          body: { point },
        }),
      );
      router.refresh();
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(gdProblem(error));
      throw error;
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="text-muted text-sm">{GD_AI_NOTE}</p>
      <ol className="flex flex-col gap-6">
        {session.turns.map((turn) => (
          <li key={turn.turn_no} className="flex flex-col gap-4">
            <Card className="p-4">
              <h2 className="text-muted text-sm font-semibold">
                {turn.turn_no === 1 ? "Your point of view" : `Your turn ${turn.turn_no}`}
              </h2>
              <p className="mt-1 break-words whitespace-pre-wrap">{turn.point}</p>
            </Card>
            {turn.review ? <GdReviewView review={turn.review} turn={turn.turn_no} /> : null}
          </li>
        ))}
      </ol>
      {session.can_continue ? (
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="font-semibold">
            Answer the bot or revise your view ({session.max_turns - used} of{" "}
            {session.max_turns - 1} turns left)
          </h2>
          {/* A new box after each turn, so the last text does not stay behind. */}
          <PointBox
            key={used}
            id="gd-next"
            label="Your answer or revised point of view"
            sendLabel="Send to the bot"
            problem={problem}
            onSend={send}
          />
        </Card>
      ) : (
        <Alert tone="info">
          {session.topic_id === null
            ? "This topic has been removed, so the session is closed. Your notes stay here."
            : "This session is complete. It is saved in My GD notes."}
        </Alert>
      )}
    </div>
  );
}
