"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Send, Volume2, VolumeX } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { EmptyState, LoadProblem, Skeleton } from "@/components/ui/state";
import { ApiError } from "@/lib/api/errors";

import {
  aiKeys,
  aiRetry,
  finishInterview,
  getSession,
  sendAnswer,
  type InterviewFeedback,
  type SessionDetail,
} from "./api";
import { AnswerBox, appendSpeech } from "./answer-box";
import { DAILY_LIMIT_MID_SESSION, errorCode } from "./errors";
import { InterviewFeedbackView } from "./feedback";
import { AiGate, useAiProblems } from "./gate";
import { ProblemAlert } from "./parts";
import { questionsOf } from "./session-detail";
import { useSpeechRecognition } from "./speech/recognition";
import { useSpeaker } from "./speech/synthesis";
import { useGuardedAction } from "./use-guarded-action";
import { useLeaveGuard } from "./use-leave-guard";

const practiseAgain = (
  <Button asChild size="lg">
    <Link href="/ai-practice/interview">Practise again</Link>
  </Button>
);
const backToPractice = (
  <Button asChild variant="secondary" size="lg">
    <Link href="/ai-practice">Back to AI practice</Link>
  </Button>
);

const ANSWER_ID = "ai-answer";

interface Step {
  /** The number of the question waiting for an answer; null when none is. */
  turn: number | null;
  question: string | null;
  /** How many answers the server has stored. */
  answered: number;
  maxTurns: number;
  /** The last stored answer, kept to ask again for a question the coach could not give. */
  savedAnswer: string | null;
}

/** Where a loaded session stands: taken from the server, never from the browser. */
export function stepFrom(session: SessionDetail): Step {
  const questions = session.turns.filter((turn) => turn.speaker === "interviewer");
  const answers = session.turns.filter((turn) => turn.speaker === "student");
  const waiting = session.next_turn !== null && session.next_turn !== undefined;
  return {
    turn: waiting ? (session.next_turn ?? null) : null,
    question: waiting ? (questions.at(-1)?.content ?? null) : null,
    answered: session.student_turns,
    maxTurns: session.max_turns,
    savedAnswer: answers.at(-1)?.content ?? null,
  };
}

function Conversation({
  session,
  maxChars,
  draft,
  setDraft,
  onReload,
  onEnded,
  onFinished,
}: {
  session: SessionDetail;
  maxChars: number;
  draft: string;
  setDraft: (update: (current: string) => string) => void;
  /** Loads the session again and starts over from what the server says. */
  onReload: () => Promise<void>;
  onEnded: () => void;
  onFinished: (feedback: InterviewFeedback) => void;
}) {
  const sessionId = session.id;
  // Sending an answer disables the box, which drops the keyboard focus to the
  // top of the page. When the next question arrives, focus goes back to the
  // box so the student can go straight on typing.
  const focusAnswerNext = useRef(false);
  const [step, setStep] = useState<Step>(() => stepFrom(session));
  const [muted, setMuted] = useState(false);
  // The answer reached the server although the next question did not come back.
  const [answerSaved, setAnswerSaved] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const action = useGuardedAction();
  const speaker = useSpeaker();
  const voice = useSpeechRecognition({
    onFinal: (text) => setDraft((current) => appendSpeech(current, text, maxChars)),
  });

  useLeaveGuard(
    true,
    "Your mock interview is still running. You can come back to it from your practice history. Leave this page?",
  );

  // Read each new question aloud unless the student muted the interviewer.
  const mutedNow = useRef(muted);
  useEffect(() => {
    mutedNow.current = muted;
  }, [muted]);
  const { speak, cancel } = speaker;
  const question = step.question;
  useEffect(() => {
    if (question && !mutedNow.current) speak(question);
  }, [question, speak]);

  const finishNow = useCallback(async () => {
    try {
      const result = await finishInterview(sessionId);
      onFinished(result.feedback);
    } catch (error) {
      if (errorCode(error) === "session_not_active") {
        onEnded();
        return;
      }
      throw error;
    }
  }, [sessionId, onEnded, onFinished]);

  /** Sends answer `turn`; the API stores a given turn only once, so repeating is safe. */
  const sendTurn = (turn: number, answer: string, finish: boolean, seconds: number) =>
    action.run(
      "send",
      async () => {
        let out;
        try {
          out = await sendAnswer(sessionId, {
            turn,
            answer,
            duration_seconds: seconds > 0 ? seconds : null,
            finish,
          });
        } catch (error) {
          const code = errorCode(error);
          if (code === "session_not_active") return onEnded();
          if (code === "turn_out_of_order") return onReload();
          if (code === "turn_limit") {
            setStep((current) => ({ ...current, turn: null, question: null }));
            return finishNow();
          }
          if (code === "ai_busy") setAnswerSaved(true);
          throw error;
        }
        setAnswerSaved(false);
        setDraft(() => "");
        voice.resetListened();
        if (out.done || !out.question || out.next_turn === null || out.next_turn === undefined) {
          setStep((current) => ({
            ...current,
            turn: null,
            question: null,
            answered: Math.max(current.answered, out.turn),
            savedAnswer: answer,
          }));
          if (finish || out.turn >= out.max_turns) await finishNow();
          return;
        }
        // A spoken answer: leave focus alone, so a phone does not open its keyboard.
        focusAnswerNext.current = seconds === 0;
        setStep({
          turn: out.next_turn,
          question: out.question,
          answered: out.turn,
          maxTurns: out.max_turns,
          savedAnswer: answer,
        });
      },
      { autoRetry: true },
    );

  const send = (finish: boolean) => {
    if (step.turn === null) return;
    const answer = draft.trim();
    if (!answer) {
      setFieldError("Type or speak your answer first.");
      return;
    }
    setFieldError(null);
    sendTurn(step.turn, answer, finish, voice.listenedSeconds());
  };

  const finish = () => {
    if (step.turn !== null && draft.trim()) send(true);
    else {
      setFieldError(null);
      action.run("finish", finishNow, { autoRetry: true });
    }
  };

  /** The answer is stored but the next question never arrived: ask for it again. */
  const askAgain = () => {
    if (step.savedAnswer && step.answered > 0) sendTurn(step.answered, step.savedAnswer, false, 0);
  };

  // Runs once the request is over and the box is enabled again.
  const turnNow = step.turn;
  const sending = action.pending !== null;
  useEffect(() => {
    if (!focusAnswerNext.current || sending || turnNow === null) return;
    focusAnswerNext.current = false;
    document.getElementById(ANSWER_ID)?.focus();
  }, [turnNow, sending]);

  const problem = action.problem;
  const apiFieldError = problem?.kind === "invalid" ? (problem.fields.answer ?? null) : null;
  const showProblem = problem && !apiFieldError;
  const speaking = voice.status !== "idle";
  const locked = action.locked;
  const canFinish = step.answered >= 1;
  const allAnswered = step.turn === null && step.answered >= step.maxTurns;
  const working =
    action.pending === "finish" || (action.pending === "send" && step.turn === null)
      ? "Preparing your feedback…"
      : action.pending === "send"
        ? "Sending your answer…"
        : "";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {step.turn !== null
              ? `Question ${step.turn} of ${step.maxTurns}`
              : `${step.answered} of ${step.maxTurns} questions answered`}
          </p>
          <Progress
            className="mt-1.5"
            label="Interview progress"
            value={(step.answered / Math.max(1, step.maxTurns)) * 100}
          />
        </div>
        {speaker.supported ? (
          <Button
            variant="secondary"
            aria-pressed={muted}
            onClick={() => {
              if (!muted) cancel();
              setMuted(!muted);
            }}
          >
            {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
            {muted ? "Interviewer voice is off" : "Mute interviewer voice"}
          </Button>
        ) : null}
      </div>

      {/* New questions are announced; the text is the model's, shown as plain text. */}
      <div aria-live="polite" aria-atomic="true">
        {step.question ? (
          <Card>
            <CardBody className="flex flex-col gap-2">
              <p className="text-muted text-sm font-semibold">Interviewer</p>
              <p className="text-lg font-medium break-words whitespace-pre-wrap">{step.question}</p>
              {speaker.supported ? (
                <div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-11"
                    onClick={() => speak(step.question ?? "")}
                  >
                    <Volume2 aria-hidden="true" />
                    Hear the question
                  </Button>
                </div>
              ) : null}
            </CardBody>
          </Card>
        ) : null}
      </div>

      {step.turn !== null ? (
        <>
          <AnswerBox
            id={ANSWER_ID}
            label="Your answer"
            value={draft}
            onChange={(value) => {
              setFieldError(null);
              setDraft(() => value);
            }}
            maxChars={maxChars}
            voice={voice}
            disabled={action.pending !== null}
            readOnly={answerSaved}
            error={fieldError ?? apiFieldError}
            onStartSpeaking={cancel}
          />
          {answerSaved ? (
            <p className="text-muted text-sm">
              Your answer is saved. It will not be lost; only the next question is still to come.
            </p>
          ) : null}
        </>
      ) : allAnswered ? (
        <Alert tone="success" live={false}>
          You have answered every question. Get your feedback when you are ready.
        </Alert>
      ) : step.answered > 0 ? (
        <Alert tone="info" live={false}>
          Your last answer is saved. Ask for the next question, or finish here and get feedback.
        </Alert>
      ) : null}

      {showProblem ? (
        <ProblemAlert
          problem={problem}
          waitSeconds={action.waitSeconds}
          onRetry={action.retry}
          retrying={action.pending !== null}
          message={problem.kind === "daily_limit" ? DAILY_LIMIT_MID_SESSION : undefined}
        />
      ) : null}
      <p role="status" className="text-muted min-h-6 text-sm">
        {working}
      </p>

      <div className="flex flex-wrap gap-2">
        {step.turn !== null ? (
          <Button
            size="lg"
            onClick={() => send(false)}
            loading={action.pending === "send"}
            disabled={locked || speaking}
          >
            <Send aria-hidden="true" />
            Send answer
          </Button>
        ) : !allAnswered && step.answered > 0 ? (
          <Button
            size="lg"
            onClick={askAgain}
            loading={action.pending === "send"}
            disabled={locked}
          >
            Get the next question
          </Button>
        ) : null}
        {canFinish ? (
          <Button
            size="lg"
            variant={step.turn === null ? "primary" : "secondary"}
            onClick={finish}
            loading={action.pending === "finish"}
            disabled={locked || speaking}
          >
            Finish and get feedback
          </Button>
        ) : null}
      </div>
      {speaking ? (
        <p className="text-muted text-sm">Stop speaking to check your answer and send it.</p>
      ) : null}
    </div>
  );
}

function Ended() {
  return (
    <EmptyState
      title="This practice session has ended"
      description="It was closed or ran out of time. Start a new one to keep practising."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild size="lg">
            <Link href="/ai-practice/interview">Start a new session</Link>
          </Button>
          {backToPractice}
        </div>
      }
    />
  );
}

function Session({ sessionId, maxChars }: { sessionId: string; maxChars: number }) {
  const queryClient = useQueryClient();
  const toProblem = useAiProblems();
  const query = useQuery({
    queryKey: aiKeys.session(sessionId),
    queryFn: () => getSession(sessionId),
    // The server is the only record of where the interview stands.
    staleTime: 0,
    gcTime: 0,
    retry: aiRetry,
  });
  const [draft, setDraftState] = useState("");
  const [version, setVersion] = useState(0);
  const [ended, setEnded] = useState(false);
  const [feedback, setFeedback] = useState<InterviewFeedback | null>(null);

  const error = query.error;
  useEffect(() => {
    if (error) toProblem(error);
  }, [error, toProblem]);

  const setDraft = useCallback((update: (current: string) => string) => setDraftState(update), []);
  const { refetch } = query;
  const reload = useCallback(async () => {
    await refetch();
    setVersion((current) => current + 1);
  }, [refetch]);
  const finished = useCallback(
    (result: InterviewFeedback) => {
      setFeedback(result);
      void refetch();
      void queryClient.invalidateQueries({ queryKey: aiKeys.status });
      void queryClient.invalidateQueries({ queryKey: ["ai", "sessions"] });
    },
    [refetch, queryClient],
  );
  const end = useCallback(() => setEnded(true), []);

  if (query.isPending) {
    return (
      <div role="status" aria-label="Loading your interview" className="flex flex-col gap-4">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }
  const session = query.data;
  if (session === undefined) {
    const kind = query.error instanceof ApiError ? query.error.kind : "unavailable";
    const gone = kind === "not_found" || kind === "forbidden" || kind === "invalid";
    return (
      <LoadProblem
        kind={gone ? "not_found" : "unavailable"}
        what="interview"
        action={
          gone ? (
            backToPractice
          ) : (
            <Button onClick={() => void refetch()} loading={query.isRefetching}>
              Try again
            </Button>
          )
        }
      />
    );
  }
  if (session.kind !== "mock_interview") {
    return <LoadProblem kind="not_found" what="interview" action={backToPractice} />;
  }

  const result = feedback ?? session.interview_feedback ?? null;
  if (result) {
    return (
      <div className="flex flex-col gap-6">
        <InterviewFeedbackView feedback={result} questions={questionsOf(session.turns)} />
        <div className="flex flex-wrap gap-2">
          {practiseAgain}
          {backToPractice}
        </div>
      </div>
    );
  }
  if (ended || session.status !== "active") return <Ended />;

  return (
    <Conversation
      key={version}
      session={session}
      maxChars={maxChars}
      draft={draft}
      setDraft={setDraft}
      onReload={reload}
      onEnded={end}
      onFinished={finished}
    />
  );
}

export function InterviewSessionScreen({ sessionId }: { sessionId: string }) {
  return (
    <AiGate>
      {(status) => <Session sessionId={sessionId} maxChars={status.limits.answer_max_chars} />}
    </AiGate>
  );
}
