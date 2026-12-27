"use client";

import { Clock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select, Textarea } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { isWritingPictureLink } from "@/lib/security";

import { leaveIfDeviceError } from "../home/access";

import { SAVE_TEXT, useAutosave, useNow } from "./hooks";
import {
  ACTION_MAX,
  charLimit,
  clockOffset,
  countWords,
  formatClock,
  MAX_CHARACTERS,
  ppdtPhase,
  writingProblem,
  type AttemptDetail,
  type Character,
  type Clock as PpdtClock,
} from "./logic";

type Draft = { body: string; characters: Character[]; action: string };

const NEW_CHARACTER: Character = { sex: "unclear", age: 25, mood: "neutral" };
const SEXES: Character["sex"][] = ["male", "female", "unclear"];
const MOODS: Character["mood"][] = ["positive", "neutral", "negative"];

function asCharacters(seen: AttemptDetail["attempt"]["characters"]): Character[] {
  return seen.map((person) => ({
    sex: SEXES.includes(person.sex as Character["sex"])
      ? (person.sex as Character["sex"])
      : "unclear",
    age: person.age,
    mood: MOODS.includes(person.mood as Character["mood"])
      ? (person.mood as Character["mood"])
      : "neutral",
  }));
}

function Timer({ label, seconds }: { label: string; seconds: number }) {
  return (
    <p
      className="flex items-center gap-2 font-semibold tabular-nums"
      role="timer"
      aria-label={label}
    >
      <Clock className="size-5" aria-hidden="true" />
      {label}: {formatClock(seconds)}
    </p>
  );
}

/**
 * The picture perception and description test. The server keeps the clock and
 * shows the picture once; this screen follows the deadlines it was given and
 * saves as the student types. Whatever this screen does, the server takes the
 * last save once the time is over.
 */
export function PpdtFlow({ detail }: { detail: AttemptDetail }) {
  const router = useRouter();
  const { attempt } = detail;
  const limit = charLimit("ppdt");
  const [clock, setClock] = useState<PpdtClock | null>(attempt.clock);
  const [offset, setOffset] = useState(() => clockOffset(attempt.server_now, Date.now()));
  const [picture, setPicture] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({
    body: attempt.body,
    characters: asCharacters(attempt.characters),
    action: attempt.action,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(draft);
  const sent = useRef(false);

  const path = { params: { path: { attempt_id: attempt.id } } };
  const autosave = useAutosave((value: Draft) =>
    unwrap(api.PUT("/api/v1/writing/attempts/{attempt_id}/draft", { ...path, body: value })),
  );
  const now = useNow(250, clock !== null);
  const { phase, left } = clock
    ? ppdtPhase(clock, now + offset)
    : { phase: "waiting" as const, left: 0 };

  function change(next: Draft) {
    latest.current = next;
    setDraft(next);
    autosave.schedule(next);
  }

  async function open() {
    setBusy(true);
    setProblem(null);
    try {
      const released = await unwrap(
        api.POST("/api/v1/writing/attempts/{attempt_id}/picture", path),
      );
      setOffset(clockOffset(released.server_now, Date.now()));
      // Only a picture link on our own site ever becomes an image address.
      setPicture(isWritingPictureLink(released.url) ? released.url : null);
      setClock(released.clock);
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      setProblem(writingProblem(error));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (sent.current) return;
    sent.current = true;
    autosave.stop();
    setBusy(true);
    setProblem(null);
    try {
      await unwrap(
        api.POST("/api/v1/writing/attempts/{attempt_id}/submit", {
          ...path,
          body: latest.current,
        }),
      );
      router.refresh();
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      sent.current = false;
      setBusy(false);
      setProblem(
        "Your story could not be sent. Check your connection and press Submit: what was last saved will be used.",
      );
    }
  }

  const actions = useRef({ submit, flush: autosave.flush });
  useEffect(() => {
    actions.current = { submit, flush: autosave.flush };
  });
  useEffect(() => {
    if (!clock) return;
    const until = (iso: string) => Math.max(0, Date.parse(iso) - (Date.now() + offset));
    // The notes are frozen by the server at the end of their minute: send them as it ends.
    const notes = window.setTimeout(() => void actions.current.flush(), until(clock.notes_end_at));
    const story = window.setTimeout(
      () => void actions.current.submit(),
      until(clock.story_ends_at),
    );
    return () => {
      window.clearTimeout(notes);
      window.clearTimeout(story);
    };
  }, [clock, offset]);

  if (!clock) {
    return (
      <Card className="flex flex-col items-start gap-3 p-4">
        <h2 className="text-lg font-semibold">Before you start</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>You see the picture for 30 seconds. It is shown once.</li>
          <li>
            In 1 minute, note how many characters you saw, each one&apos;s sex, age and mood, and
            what is happening.
          </li>
          <li>In 4 minutes, write a story about the picture (up to 2,000 characters).</li>
        </ol>
        <p className="text-muted text-sm">
          The clock runs on the server and does not stop if you leave or refresh. When time is up,
          what you have written is submitted.
        </p>
        {problem ? <Alert tone="danger">{problem}</Alert> : null}
        <Button loading={busy} onClick={() => void open()}>
          Show the picture and start
        </Button>
      </Card>
    );
  }

  const words = countWords(draft.body);
  return (
    <div className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}

      {phase === "waiting" || phase === "viewing" ? (
        <Card className="flex flex-col gap-3 p-4">
          {phase === "waiting" ? (
            <Timer label="The picture appears in" seconds={left} />
          ) : (
            <Timer label="Look at the picture" seconds={left} />
          )}
          {picture ? (
            // A signed, short-lived address on our own site; next/image cannot fetch it.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={picture}
              alt="The picture for this test"
              className={
                phase === "viewing"
                  ? "border-border max-h-[70vh] w-full rounded-lg border object-contain"
                  : "invisible h-px w-px"
              }
              onError={() => setPicture(null)}
            />
          ) : (
            <Alert tone="warning">
              The picture is shown once and cannot be opened again on this screen. The next step
              starts when the time above ends.
            </Alert>
          )}
        </Card>
      ) : null}

      {phase === "notes" ? (
        <Card className="flex flex-col gap-4 p-4">
          <Timer label="Note what you saw" seconds={left} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ppdt-count" className="text-sm font-medium">
              How many characters did you see?
            </label>
            <Select
              id="ppdt-count"
              className="max-w-40"
              value={draft.characters.length}
              onChange={(event) => {
                const count = Math.min(MAX_CHARACTERS, Number(event.target.value) || 0);
                change({
                  ...draft,
                  characters: Array.from(
                    { length: count },
                    (_, index) => draft.characters[index] ?? NEW_CHARACTER,
                  ),
                });
              }}
            >
              {Array.from({ length: MAX_CHARACTERS + 1 }, (_, count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </Select>
          </div>
          {draft.characters.map((person, index) => {
            const set = (patch: Partial<Character>) =>
              change({
                ...draft,
                characters: draft.characters.map((other, at) =>
                  at === index ? { ...other, ...patch } : other,
                ),
              });
            return (
              <fieldset
                key={index}
                className="border-border grid grid-cols-3 gap-2 rounded-lg border p-3"
              >
                <legend className="px-1 text-sm font-semibold">Character {index + 1}</legend>
                <label className="flex flex-col gap-1 text-sm">
                  Sex
                  <Select
                    value={person.sex}
                    onChange={(event) => set({ sex: event.target.value as Character["sex"] })}
                  >
                    {SEXES.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  Age
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={100}
                    value={person.age}
                    onChange={(event) =>
                      set({ age: Math.min(100, Math.max(1, Number(event.target.value) || 1)) })
                    }
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  Mood
                  <Select
                    value={person.mood}
                    onChange={(event) => set({ mood: event.target.value as Character["mood"] })}
                  >
                    {MOODS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                </label>
              </fieldset>
            );
          })}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ppdt-action" className="text-sm font-medium">
              What is happening?
            </label>
            <Textarea
              id="ppdt-action"
              rows={2}
              maxLength={ACTION_MAX}
              value={draft.action}
              onChange={(event) =>
                change({ ...draft, action: event.target.value.slice(0, ACTION_MAX) })
              }
            />
          </div>
          <p className="text-muted text-sm" role="status">
            {SAVE_TEXT[autosave.state]}
          </p>
        </Card>
      ) : null}

      {phase === "story" || phase === "over" ? (
        <Card className="flex flex-col gap-3 p-4">
          {phase === "story" ? (
            <Timer label="Write your story" seconds={left} />
          ) : (
            <p className="font-semibold">Time is up. Submitting your story…</p>
          )}
          <label htmlFor="ppdt-story" className="text-sm font-medium">
            Your story
          </label>
          <Textarea
            id="ppdt-story"
            rows={12}
            maxLength={limit}
            value={draft.body}
            readOnly={phase === "over" || busy}
            aria-describedby="ppdt-story-count"
            onChange={(event) => change({ ...draft, body: event.target.value.slice(0, limit) })}
            onBlur={() => void autosave.flush()}
          />
          <p
            id="ppdt-story-count"
            className="text-muted flex flex-wrap justify-between gap-x-4 text-sm tabular-nums"
          >
            <span>
              {words} {words === 1 ? "word" : "words"} · {draft.body.length} / {limit} characters
            </span>
            <span role="status">{SAVE_TEXT[autosave.state]}</span>
          </p>
          <div>
            <Button loading={busy} onClick={() => void submit()}>
              Submit
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
