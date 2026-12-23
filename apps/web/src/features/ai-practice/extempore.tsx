"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Mic, Play, Square, Timer } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/state";
import { cn } from "@/lib/utils";

import { formatClock, formatDuration } from "../home/format";

import {
  abandonSession,
  aiKeys,
  startExtempore,
  submitSpeech,
  type AiStatus,
  type Difficulty,
  type ExtemporeResult,
  type ExtemporeStarted,
} from "./api";
import { appendSpeech, VOICE_UNSUPPORTED } from "./answer-box";
import { DAILY_LIMIT_MID_SESSION, errorCode, MESSAGES } from "./errors";
import { ExtemporeFeedbackView } from "./feedback";
import { AiGate } from "./gate";
import { PlainText, PrivacyNotice, ProblemAlert, usageFor, usageText, usedText } from "./parts";
import {
  RECOGNITION_MESSAGES,
  useSpeechRecognition,
  type RecognitionErrorCode,
} from "./speech/recognition";
import { countdownAnnouncement, elapsedSeconds, monotonicNow, useCountdown } from "./timing";
import { useGuardedAction } from "./use-guarded-action";
import { useLeaveGuard } from "./use-leave-guard";

/** How long the microphone may take to start before typing is offered instead. */
export const MIC_HINT_MS = 8000;
export const TOO_SHORT_TYPED =
  "That was very short. Please write a little more so there is something to review.";

type Phase = "setup" | "prep" | "speaking" | "review" | "feedback" | "ended";
type Mode = "voice" | "typed";

const DIFFICULTIES: { value: Difficulty | ""; label: string }[] = [
  { value: "", label: "Any" },
  { value: "easy", label: "Easy" },
  { value: "medium", label: "Medium" },
  { value: "hard", label: "Hard" },
];

const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

function Clock({ label, seconds, urgent }: { label: string; seconds: number; urgent?: boolean }) {
  return (
    <p
      role="timer"
      aria-label={`${label}: ${formatClock(seconds)}`}
      className={cn(
        "flex items-center gap-2 text-3xl font-bold tabular-nums",
        urgent && "text-danger",
      )}
    >
      <Timer className="size-6" aria-hidden="true" />
      {formatClock(seconds)}
    </p>
  );
}

function RadioRow<T extends string>({
  legend,
  name,
  options,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  options: { value: T; label: string; description?: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="border-border-strong has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-accent flex min-h-12 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
          >
            <input
              type="radio"
              name={name}
              className="size-5 shrink-0 accent-(--accent)"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span>
              <span className="block font-medium">{option.label}</span>
              {option.description ? (
                <span className="text-muted block text-sm">{option.description}</span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Extempore({ status }: { status: AiStatus }) {
  const queryClient = useQueryClient();
  const action = useGuardedAction();
  const maxChars = status.limits.answer_max_chars;
  const minSeconds = status.limits.speech_min_seconds;
  const maxSeconds = status.limits.speech_max_seconds;

  const [phase, setPhase] = useState<Phase>("setup");
  const [difficulty, setDifficulty] = useState<Difficulty | "">("");
  const [chosenMode, setChosenMode] = useState<Mode>("voice");
  // Set when the microphone could not be used, so the round carried on typed.
  const [fallback, setFallback] = useState<RecognitionErrorCode | null>(null);
  const [round, setRound] = useState<ExtemporeStarted | null>(null);
  const [text, setText] = useState("");
  const [duration, setDuration] = useState(0);
  const [result, setResult] = useState<ExtemporeResult | null>(null);
  const [tooShort, setTooShort] = useState(false);
  // The microphone has not started for a while: typing is offered instead.
  const [micSlow, setMicSlow] = useState(false);

  // Read by event handlers only, never while rendering.
  const live = useRef<{ phase: Phase; startedAt: number | null; stopping: boolean }>({
    phase: "setup",
    startedAt: null,
    stopping: false,
  });
  const go = (next: Phase) => {
    live.current.phase = next;
    setPhase(next);
  };

  // The clocks call whatever these are at the moment the time runs out.
  const timeUp = useRef({ prep: () => {}, speak: () => {} });
  const prepClock = useCountdown(() => timeUp.current.prep());
  const speakClock = useCountdown(() => timeUp.current.speak());

  const speakSeconds = round?.speak_seconds ?? status.limits.extempore_speak_seconds;

  /** The speaking clock starts when the student can actually begin. */
  const startSpeakingClock = () => {
    if (live.current.startedAt !== null) return;
    live.current.startedAt = monotonicNow();
    speakClock.start(speakSeconds);
  };

  const voice = useSpeechRecognition({
    onFinal: (spoken) => setText((current) => appendSpeech(current, spoken, maxChars)),
    onListening: () => {
      if (live.current.phase === "speaking") startSpeakingClock();
    },
    onError: (problem) => {
      if (!problem.fatal || live.current.phase !== "speaking" || live.current.stopping) return;
      // The microphone cannot be used: carry on by typing, with the timer running.
      setFallback(problem.code);
      startSpeakingClock();
    },
  });
  const mode: Mode =
    chosenMode === "voice" && voice.supported && fallback === null ? "voice" : "typed";

  const finishSpeaking = async () => {
    if (live.current.phase !== "speaking" || live.current.stopping) return;
    live.current.stopping = true;
    // Measured on the monotonic clock: the time from the first word allowed to this moment.
    const startedAt = live.current.startedAt;
    setDuration(startedAt === null ? 0 : elapsedSeconds(startedAt, monotonicNow()));
    speakClock.stop();
    await voice.stop();
    live.current.stopping = false;
    go("review");
  };

  const beginSpeaking = () => {
    if (live.current.phase !== "prep") return;
    prepClock.stop();
    live.current.startedAt = null;
    setMicSlow(false);
    go("speaking");
    if (mode === "voice") voice.start();
    else startSpeakingClock();
  };

  useEffect(() => {
    timeUp.current = { prep: beginSpeaking, speak: () => void finishSpeaking() };
  });

  // Some browsers never start the microphone and never say why (no prompt, no
  // error). After a few seconds of waiting the student is told they can type.
  const waitingForMicrophone =
    phase === "speaking" && mode === "voice" && speakClock.secondsLeft === null;
  useEffect(() => {
    if (!waitingForMicrophone) return;
    const timer = setTimeout(() => setMicSlow(true), MIC_HINT_MS);
    return () => clearTimeout(timer);
  }, [waitingForMicrophone]);

  /** Gives up on the microphone for this round: the speech is typed, with the timer running. */
  const typeInstead = () => {
    if (live.current.phase !== "speaking" || live.current.stopping) return;
    setChosenMode("typed");
    setMicSlow(false);
    void voice.stop();
    startSpeakingClock();
  };

  useLeaveGuard(
    phase === "prep" || phase === "speaking" || phase === "review",
    "Your extempore round is not finished. If you leave, it will be lost. Leave this page?",
  );

  const refreshUsage = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: aiKeys.status });
    void queryClient.invalidateQueries({ queryKey: ["ai", "sessions"] });
  }, [queryClient]);

  const reset = () => {
    live.current = { phase: "setup", startedAt: null, stopping: false };
    setPhase("setup");
    setRound(null);
    setText("");
    setDuration(0);
    setResult(null);
    setTooShort(false);
    setFallback(null);
    setMicSlow(false);
    action.clearProblem();
  };

  const start = () =>
    action.run("start", async () => {
      const started = await startExtempore(difficulty === "" ? null : difficulty);
      setRound(started);
      setText("");
      setTooShort(false);
      setFallback(null);
      refreshUsage();
      go("prep");
      prepClock.start(started.prep_seconds);
    });

  const typed = mode === "typed";
  const transcript = text.trim();
  const shortLocally = phase === "review" && (transcript.length === 0 || duration < minSeconds);

  const getFeedback = () => {
    if (!round || shortLocally) return;
    action.run(
      "submit",
      async () => {
        try {
          const feedback = await submitSpeech(round.session_id, {
            transcript: transcript.slice(0, maxChars),
            duration_seconds: Math.min(Math.max(duration, minSeconds), maxSeconds),
            typed,
          });
          setResult(feedback);
          refreshUsage();
          go("feedback");
        } catch (error) {
          const code = errorCode(error);
          if (code === "session_not_active") {
            refreshUsage();
            go("ended");
            return;
          }
          if (code === "speech_too_short") setTooShort(true);
          throw error;
        }
      },
      { autoRetry: true },
    );
  };

  const discard = () => {
    if (!round) return reset();
    action.run(
      "discard",
      async () => {
        try {
          await abandonSession(round.session_id);
        } catch (error) {
          // Already closed or gone: there is nothing left to discard.
          const code = errorCode(error);
          if (code !== "session_not_active" && code !== "not_found") throw error;
        }
        refreshUsage();
        reset();
      },
      { autoRetry: true },
    );
  };

  const usage = usageFor(status, "extempore");
  const noneLeft = usage !== null && usage.remaining !== null && usage.remaining <= 0;
  const problem = action.problem;
  const problemAlert = problem ? (
    <ProblemAlert
      problem={problem}
      waitSeconds={action.waitSeconds}
      onRetry={action.retry}
      retrying={action.pending !== null}
      message={
        problem.kind === "daily_limit" && phase !== "setup"
          ? DAILY_LIMIT_MID_SESSION
          : problem.kind === "too_short" && typed
            ? TOO_SHORT_TYPED
            : undefined
      }
    >
      {problem.kind === "daily_limit" && phase === "setup" ? <p>{usedText(usage)}</p> : null}
      {(problem.kind === "busy" || problem.kind === "service_busy") && phase === "review" ? (
        <p>Your speech is kept on this page. You can ask for feedback again in a moment.</p>
      ) : null}
    </ProblemAlert>
  ) : null;

  const topic = round ? (
    <Card>
      <CardBody className="flex flex-col gap-1">
        <p className="text-muted text-sm font-semibold">
          Your topic · {DIFFICULTY_LABEL[round.difficulty]}
        </p>
        <p className="text-xl font-semibold break-words whitespace-pre-wrap">{round.topic}</p>
      </CardBody>
    </Card>
  ) : null;

  if (phase === "setup") {
    return (
      <div className="flex flex-col gap-5">
        <PrivacyNotice />
        <Card>
          <CardBody className="flex flex-col gap-5">
            <p className="text-muted text-sm">
              You get a topic, {formatDuration(status.limits.extempore_prep_seconds)} to prepare and{" "}
              {formatDuration(status.limits.extempore_speak_seconds)} to speak. The timers cannot be
              paused.
            </p>
            <RadioRow
              legend="Difficulty (optional)"
              name="ai-difficulty"
              options={DIFFICULTIES}
              value={difficulty}
              onChange={setDifficulty}
            />
            {voice.supported ? (
              <RadioRow<Mode>
                legend="How will you give your speech?"
                name="ai-mode"
                options={[
                  {
                    value: "voice",
                    label: "Speak",
                    description: "Uses your microphone; pace is measured",
                  },
                  {
                    value: "typed",
                    label: "Type",
                    description: "No microphone; pace is not measured",
                  },
                ]}
                value={chosenMode}
                onChange={setChosenMode}
              />
            ) : (
              <Alert tone="info" live={false}>
                {VOICE_UNSUPPORTED} You will type your speech; the timer still runs.
              </Alert>
            )}
          </CardBody>
        </Card>
        {noneLeft && !problem ? (
          <Alert tone="warning">
            {MESSAGES.daily_limit} {usedText(usage)}
          </Alert>
        ) : null}
        {problemAlert}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="lg"
            onClick={start}
            loading={action.pending === "start"}
            disabled={noneLeft || action.locked}
          >
            <Play aria-hidden="true" />
            Get my topic
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link href="/ai-practice">Not now</Link>
          </Button>
          <p className="text-muted text-sm">{usageText(usage)}</p>
        </div>
      </div>
    );
  }

  if (phase === "ended") {
    return (
      <EmptyState
        title="This practice session has ended"
        description="It was closed or ran out of time. Start a new one to keep practising."
        action={
          <Button size="lg" onClick={reset}>
            Start a new session
          </Button>
        }
      />
    );
  }

  if (phase === "feedback" && result) {
    return (
      <div className="flex flex-col gap-6">
        <Card>
          <CardBody className="flex flex-col gap-1">
            <p className="text-muted text-sm font-semibold">Your topic</p>
            <p className="text-lg font-semibold break-words whitespace-pre-wrap">{result.topic}</p>
          </CardBody>
        </Card>
        <ExtemporeFeedbackView feedback={result.feedback} />
        <div className="flex flex-wrap gap-2">
          <Button size="lg" onClick={reset}>
            Practise again
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link href="/ai-practice">Back to AI practice</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (phase === "prep") {
    const left = prepClock.secondsLeft ?? 0;
    return (
      <div className="flex flex-col gap-4">
        <div aria-live="polite">{topic}</div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-muted text-sm font-semibold">Time to prepare</p>
            <Clock label="Preparation time left" seconds={left} urgent={left <= 10} />
          </div>
          <Button size="lg" onClick={beginSpeaking}>
            {typed ? <Play aria-hidden="true" /> : <Mic aria-hidden="true" />}
            {typed ? "Start typing now" : "Start speaking now"}
          </Button>
        </div>
        <p className="sr-only" role="status">
          {countdownAnnouncement(prepClock.secondsLeft, "preparation time")}
        </p>
        <p className="text-muted text-sm">
          {typed
            ? "When the time ends, the typing time starts by itself."
            : "When the time ends, your microphone turns on and the speaking time starts by itself."}
        </p>
      </div>
    );
  }

  if (phase === "speaking") {
    const left = speakClock.secondsLeft;
    const waitingForMic = !typed && left === null;
    return (
      <div className="flex flex-col gap-4">
        {topic}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-muted text-sm font-semibold">
              {typed ? "Time to type" : "Time to speak"}
            </p>
            <Clock
              label={typed ? "Typing time left" : "Speaking time left"}
              seconds={left ?? speakSeconds}
              urgent={left !== null && left <= 10}
            />
          </div>
          <Button size="lg" variant="danger" onClick={() => void finishSpeaking()}>
            <Square aria-hidden="true" />
            {typed ? "Stop and review" : "Stop speaking"}
          </Button>
        </div>
        <p className="sr-only" role="status">
          {waitingForMic
            ? "Waiting for your microphone."
            : left === speakSeconds
              ? typed
                ? "Typing time has started."
                : "Listening. Start speaking."
              : countdownAnnouncement(left, typed ? "typing time" : "speaking time")}
        </p>
        {fallback ? (
          <Alert tone="warning">
            {RECOGNITION_MESSAGES[fallback]} The timer is still running: type your speech below.
          </Alert>
        ) : null}
        {waitingForMic && micSlow ? (
          <Alert tone="info">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p>No microphone yet? You can type instead.</p>
              <Button variant="secondary" onClick={typeInstead}>
                Type instead
              </Button>
            </div>
          </Alert>
        ) : null}
        {typed ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="ai-speech" className="text-sm font-medium">
              Your speech
            </label>
            <Textarea
              id="ai-speech"
              value={text}
              onChange={(event) => setText(event.target.value.slice(0, maxChars))}
              maxLength={maxChars}
              className="h-56 resize-none overflow-y-auto"
              aria-describedby="ai-speech-count"
            />
            <p id="ai-speech-count" className="text-muted text-right text-sm tabular-nums">
              {text.length} / {maxChars} characters
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                className={cn(
                  "size-3 rounded-full",
                  waitingForMic ? "bg-surface-2" : "bg-danger motion-safe:animate-pulse",
                )}
              />
              {waitingForMic
                ? "Waiting for your microphone. Allow it if your browser asks."
                : "Listening. What you say appears here."}
            </p>
            {/* A fixed height that scrolls inside: the page does not move as the text grows. */}
            <div
              tabIndex={0}
              role="group"
              aria-label="What you have said so far"
              className="border-border-strong bg-surface h-56 overflow-y-auto rounded-md border p-3 leading-relaxed break-words whitespace-pre-wrap"
            >
              {text}
              {voice.interim ? <span className="text-muted"> {voice.interim}</span> : null}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Review: the speech is fixed. Editing it would falsify the pace and filler-word counts.
  return (
    <div className="flex flex-col gap-4">
      {topic}
      <section aria-labelledby="ai-said" className="flex flex-col gap-2">
        <h2 id="ai-said" className="text-lg font-semibold">
          {typed ? "What you typed" : "What you said"}
        </h2>
        <div
          tabIndex={0}
          role="group"
          aria-labelledby="ai-said"
          className="border-border bg-surface-2 max-h-72 min-h-24 overflow-y-auto rounded-md border p-3"
        >
          {transcript ? (
            <PlainText>{transcript}</PlainText>
          ) : (
            <p className="text-muted">Nothing was heard.</p>
          )}
        </div>
        <p className="text-muted text-sm">
          {typed ? "Time taken" : "Speaking time"}: {formatDuration(duration)}. The text cannot be
          changed now, so that your pace and filler-word counts stay true.
        </p>
      </section>
      {shortLocally && !problem ? (
        <Alert tone="warning">{typed ? TOO_SHORT_TYPED : MESSAGES.too_short}</Alert>
      ) : null}
      {problemAlert}
      <p role="status" className="text-muted min-h-6 text-sm">
        {action.pending === "submit" ? "Preparing your feedback…" : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="lg"
          onClick={getFeedback}
          loading={action.pending === "submit"}
          disabled={action.locked || shortLocally || tooShort}
        >
          Get feedback
        </Button>
        <Button
          size="lg"
          variant="secondary"
          onClick={discard}
          loading={action.pending === "discard"}
          disabled={action.pending !== null}
        >
          Discard and try again
        </Button>
      </div>
    </div>
  );
}

export function ExtemporeScreen() {
  return <AiGate>{(status) => <Extempore status={status} />}</AiGate>;
}
