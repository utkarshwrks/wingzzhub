"use client";

import { CircleCheck, CircleX, Flame, Star, Trophy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import { leaveIfDeviceError } from "../home/access";

import {
  answersToSend,
  canPlay,
  GAMES,
  gameTitle,
  pointsLine,
  type FunFactHome,
  type Game,
  type Mode,
  type Round,
  type RoundResult,
} from "./games";

function problemText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code?.startsWith("fun_fact_")) return error.message;
    if (error.kind === "not_found") return "That round is over. Start a new one.";
    if (error.kind === "forbidden") return "Fun Fact is not open to you.";
    if (error.kind === "rate_limited") return "Slow down a little, then try again.";
  }
  return "That did not go through. Check your connection and try again.";
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <Card className="flex items-center gap-3 p-4">
      <span className="text-accent [&>svg]:size-6">{icon}</span>
      <span>
        <span className="block text-xl font-semibold tabular-nums">{value}</span>
        <span className="text-muted block text-sm">{label}</span>
      </span>
    </Card>
  );
}

function Menu({
  home,
  mode,
  onMode,
  onPlay,
  busy,
}: {
  home: FunFactHome;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onPlay: (game: Game) => void;
  busy: Game | null;
}) {
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Your Fun Fact numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          icon={<Flame aria-hidden="true" />}
          label={home.streak === 1 ? "day in a row" : "days in a row"}
          value={String(home.streak)}
        />
        <Stat
          icon={<Star aria-hidden="true" />}
          label="points this week"
          value={String(home.points_week)}
        />
        <Stat
          icon={<Star aria-hidden="true" />}
          label="points in all"
          value={String(home.points_total)}
        />
        <Stat
          icon={<Trophy aria-hidden="true" />}
          label="point rounds left today"
          value={String(home.point_rounds_left)}
        />
      </section>

      <section aria-labelledby="fun-fact-games" className="flex flex-col gap-3">
        <h2 id="fun-fact-games" className="text-lg font-semibold">
          Pick a game
        </h2>
        <div role="group" aria-label="Which words" className="flex flex-wrap gap-2">
          {(
            [
              ["all", "All words"],
              ["week", "This week's words"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              size="sm"
              variant={mode === value ? "primary" : "secondary"}
              aria-pressed={mode === value}
              disabled={value === "week" && !home.has_week_words}
              onClick={() => onMode(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        {home.has_week_words ? null : (
          <p className="text-muted text-sm">This week&apos;s words are not out yet.</p>
        )}
        {home.rounds_left <= 0 ? (
          <Alert tone="info">That is all of today&apos;s rounds. Come back tomorrow.</Alert>
        ) : null}
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {GAMES.map(({ game, title, how }) => {
            const playable = canPlay(home, game, mode);
            const best = home.best[game];
            return (
              <li key={game}>
                <Card className="flex h-full flex-col gap-2 p-4">
                  <h3 className="font-semibold">{title}</h3>
                  <p className="text-muted text-sm">{how}</p>
                  <p className="text-sm">
                    {best === undefined ? "Not played yet" : `Your best: ${best} right in a round`}
                  </p>
                  <div className="mt-auto pt-1">
                    <Button
                      block
                      disabled={!playable || busy !== null}
                      loading={busy === game}
                      aria-label={`Play ${title}`}
                      onClick={() => onPlay(game)}
                    >
                      Play
                    </Button>
                    {playable || home.rounds_left <= 0 ? null : (
                      <p className="text-muted mt-1.5 text-sm">
                        Not enough words for this game yet.
                      </p>
                    )}
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
        <p className="text-muted text-sm">
          1 point for each right answer. Your first 5 rounds of the day earn points; after that you
          can keep playing for practice ({home.rounds_left} of {home.rounds_limit} rounds left
          today).
        </p>
      </section>

      <section aria-labelledby="fun-fact-top">
        <h2 id="fun-fact-top" className="mb-2 text-lg font-semibold">
          This week&apos;s top 10
        </h2>
        {home.leaderboard.length === 0 ? (
          <p className="text-muted text-sm">Nobody has scored this week yet. Be the first.</p>
        ) : (
          <Card className="p-0">
            <ol className="divide-border divide-y">
              {home.leaderboard.map((row, index) => (
                <li
                  key={index}
                  className={cn(
                    "flex items-center justify-between gap-3 px-4 py-3",
                    row.is_me && "bg-accent-soft",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="text-muted w-7 shrink-0 text-sm font-semibold tabular-nums">
                      {row.rank}
                    </span>
                    <span className="min-w-0 truncate font-semibold">{row.display_name}</span>
                    {row.is_me ? <Badge tone="accent">You</Badge> : null}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">{row.points} pts</span>
                </li>
              ))}
            </ol>
          </Card>
        )}
      </section>
    </div>
  );
}

function Play({
  round,
  onSubmit,
  onQuit,
  busy,
  problem,
}: {
  round: Round;
  onSubmit: (answers: Record<number, number | string>) => void;
  onQuit: () => void;
  busy: boolean;
  problem: string | null;
}) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number | string>>({});
  const question = round.questions[index]!;
  const last = index === round.questions.length - 1;
  const answer = answers[question.position];
  const set = (value: number | string) =>
    setAnswers((current) => ({ ...current, [question.position]: value }));

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{gameTitle(round.game)}</h2>
        <p className="text-muted text-sm font-semibold tabular-nums" role="status">
          Question {index + 1} of {round.questions.length}
        </p>
      </div>

      {round.game === "scramble" ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (last) onSubmit(answers);
            else setIndex(index + 1);
          }}
        >
          <p className="text-muted text-sm font-semibold">Meaning</p>
          <p className="text-lg break-words">{question.prompt}</p>
          <p
            className="bg-surface-2 rounded-lg px-4 py-3 text-center text-2xl font-semibold tracking-[0.3em] break-all uppercase"
            aria-label={`Letters: ${(question.scrambled ?? "").split("").join(" ")}`}
          >
            {question.scrambled}
          </p>
          <label htmlFor="fun-fact-word" className="text-sm font-semibold">
            Type the word
          </label>
          <Input
            id="fun-fact-word"
            key={question.position}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={60}
            value={typeof answer === "string" ? answer : ""}
            onChange={(event) => set(event.target.value)}
          />
        </form>
      ) : (
        <fieldset>
          <legend className="text-lg font-semibold break-words">{question.prompt}</legend>
          <p className="text-muted mt-0.5 text-sm">
            {round.game === "meaning_match" ? "Pick the meaning." : "Pick the missing word."}
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {(question.options ?? []).map((option, optionIndex) => (
              <label
                key={optionIndex}
                className={cn(
                  "border-border flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5",
                  answer === optionIndex && "border-accent bg-accent-soft",
                )}
              >
                <input
                  type="radio"
                  name={`q${question.position}`}
                  className="accent-accent mt-1 size-4 shrink-0"
                  checked={answer === optionIndex}
                  onChange={() => set(optionIndex)}
                />
                <span className="min-w-0 break-words">{option}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onQuit} disabled={busy}>
          Back to games
        </Button>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={index === 0 || busy}
            onClick={() => setIndex(index - 1)}
          >
            Previous
          </Button>
          {last ? (
            <Button loading={busy} onClick={() => onSubmit(answers)}>
              Finish
            </Button>
          ) : (
            <Button onClick={() => setIndex(index + 1)}>Next</Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function Result({
  result,
  onAgain,
  onMenu,
  busy,
}: {
  result: RoundResult;
  onAgain: () => void;
  onMenu: () => void;
  busy: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4 text-center sm:p-6">
        <p className="text-muted text-sm font-semibold">{gameTitle(result.game)}</p>
        <p className="mt-1 text-4xl font-semibold tabular-nums">
          {result.score} / {result.total}
        </p>
        <p className="mt-1 text-sm font-semibold">{pointsLine(result)}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button loading={busy} onClick={onAgain}>
            Play again
          </Button>
          <Button variant="secondary" onClick={onMenu} disabled={busy}>
            Back to games
          </Button>
        </div>
      </Card>
      <ol className="flex flex-col gap-3">
        {result.items.map((item) => (
          <li key={item.position}>
            <Card className="p-4">
              <p className="flex items-start gap-2 font-semibold">
                {item.is_correct ? (
                  <CircleCheck className="text-success mt-0.5 size-5 shrink-0" aria-hidden="true" />
                ) : (
                  <CircleX className="text-danger mt-0.5 size-5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 break-words">
                  <span className="sr-only">{item.is_correct ? "Correct. " : "Not correct. "}</span>
                  {item.word}
                </span>
              </p>
              <p className="mt-1 text-sm break-words">{item.meaning}</p>
              <p className="text-muted mt-0.5 text-sm break-words italic">{item.example}</p>
              {item.is_correct ? null : (
                <p className="text-danger mt-1.5 text-sm break-words">
                  {item.given === null
                    ? "You did not answer."
                    : `Your answer: ${
                        item.options && /^[0-3]$/.test(item.given)
                          ? (item.options[Number(item.given)] ?? item.given)
                          : item.given
                      }`}
                </p>
              )}
            </Card>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Fun Fact: pick a game, answer up to ten questions, see the score. The
 * server picks the words, keeps the answers and scores; nothing here knows
 * which choice is right until the round has been submitted.
 */
export function FunFactGame({ home, initialMode }: { home: FunFactHome; initialMode: Mode }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(
    initialMode === "week" && home.has_week_words ? "week" : "all",
  );
  const [round, setRound] = useState<Round | null>(null);
  const [result, setResult] = useState<RoundResult | null>(null);
  const [starting, setStarting] = useState<Game | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const start = async (game: Game, wanted: Mode = mode) => {
    setStarting(game);
    setProblem(null);
    try {
      const started = await unwrap(
        api.POST("/api/v1/fun-fact/rounds", { body: { game, mode: wanted } }),
      );
      setResult(null);
      setRound(started);
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(problemText(error));
    } finally {
      setStarting(null);
    }
  };

  const submit = async (answers: Record<number, number | string>) => {
    if (!round) return;
    setBusy(true);
    setProblem(null);
    try {
      const scored = await unwrap(
        api.POST("/api/v1/fun-fact/rounds/{round_id}/submit", {
          params: { path: { round_id: round.round_id } },
          body: { answers: answersToSend(answers) },
        }),
      );
      setResult(scored);
      setRound(null);
      window.scrollTo({ top: 0 });
      router.refresh(); // the numbers on the menu come from the server
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const toMenu = () => {
    setRound(null);
    setResult(null);
    setProblem(null);
    router.refresh();
  };

  if (round) {
    return (
      <Play
        key={round.round_id}
        round={round}
        onSubmit={(answers) => void submit(answers)}
        onQuit={toMenu}
        busy={busy}
        problem={problem}
      />
    );
  }
  if (result) {
    return (
      <div className="flex flex-col gap-3">
        {problem ? <Alert tone="danger">{problem}</Alert> : null}
        <Result
          result={result}
          busy={starting !== null}
          onAgain={() => void start(result.game, result.mode)}
          onMenu={toMenu}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <Menu
        home={home}
        mode={mode}
        onMode={setMode}
        onPlay={(game) => void start(game)}
        busy={starting}
      />
    </div>
  );
}
