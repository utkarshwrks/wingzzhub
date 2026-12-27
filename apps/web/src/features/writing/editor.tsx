"use client";

import { Clock, Image as ImageIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { isWritingPictureLink } from "@/lib/security";

import { leaveIfDeviceError } from "../home/access";

import { SAVE_TEXT, useAutosave, useNow } from "./hooks";
import {
  charLimit,
  clockOffset,
  countWords,
  formatClock,
  KIND_LABEL,
  writingProblem,
  type AttemptDetail,
} from "./logic";

/** A picture that goes with an essay or story prompt, fetched when asked for. */
function PromptPicture({ promptId, title }: { promptId: string; title: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function show() {
    setBusy(true);
    setProblem(null);
    try {
      const link = await unwrap(
        api.POST("/api/v1/writing/prompts/{prompt_id}/picture-link", {
          params: { path: { prompt_id: promptId } },
        }),
      );
      // Only a picture link on our own site ever becomes an image address.
      if (!isWritingPictureLink(link.url)) throw new Error("bad link");
      setUrl(link.url);
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      setProblem("The picture could not be opened. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (url) {
    return (
      // A short-lived, signed address on our own site; next/image cannot fetch it.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={`Picture for: ${title}`}
        className="border-border max-h-96 w-full rounded-lg border object-contain"
        onError={() => {
          setUrl(null);
          setProblem("The picture could not be opened. Try again.");
        }}
      />
    );
  }
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button variant="secondary" size="sm" loading={busy} onClick={() => void show()}>
        <ImageIcon aria-hidden="true" />
        Show the picture
      </Button>
      {problem ? (
        <p role="alert" className="text-danger text-sm">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** Where an essay, a story or a revision is written. Saves as the student types. */
export function Editor({ detail }: { detail: AttemptDetail }) {
  const router = useRouter();
  const { attempt, prompt } = detail;
  const limit = charLimit(attempt.kind);
  const [text, setText] = useState(attempt.body);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [offset] = useState(() => clockOffset(attempt.server_now, Date.now()));
  const sent = useRef(false);
  const latest = useRef(text);

  const path = { params: { path: { attempt_id: attempt.id } } };
  const autosave = useAutosave((body: string) =>
    unwrap(api.PUT("/api/v1/writing/attempts/{attempt_id}/draft", { ...path, body: { body } })),
  );

  const deadline = attempt.closes_at ? Date.parse(attempt.closes_at) : null;
  const now = useNow(1000, deadline !== null);
  const left = deadline === null ? null : (deadline - (now + offset)) / 1000;
  const timeUp = left !== null && left <= 0;

  async function submit(auto: boolean) {
    if (sent.current) return;
    sent.current = true;
    autosave.stop();
    setBusy(true);
    setProblem(null);
    try {
      await unwrap(
        api.POST("/api/v1/writing/attempts/{attempt_id}/submit", {
          ...path,
          body: { body: latest.current },
        }),
      );
      router.refresh();
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      sent.current = false;
      setBusy(false);
      setProblem(
        auto
          ? "Time is up, but your writing could not be sent. Check your connection and press Submit: what was last saved will be used."
          : writingProblem(error),
      );
      if (!auto) throw error;
    }
  }

  const submitLatest = useRef(submit);
  useEffect(() => {
    submitLatest.current = submit;
  });
  useEffect(() => {
    if (deadline === null) return;
    // The server closes the attempt at the deadline; this sends what is on screen in time.
    const id = window.setTimeout(
      () => void submitLatest.current(true).catch(() => undefined),
      Math.max(0, deadline - (Date.now() + offset)),
    );
    return () => window.clearTimeout(id);
  }, [deadline, offset]);

  const words = countWords(text);
  const closed = autosave.state === "closed";
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-2 p-4">
        <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Badge>{KIND_LABEL[attempt.kind]}</Badge>
          {attempt.revision_of ? <Badge tone="info">Revision</Badge> : null}
          <span>
            {prompt.min_words} to {prompt.max_words} words
          </span>
        </p>
        {prompt.instructions ? (
          <p className="break-words whitespace-pre-line">{prompt.instructions}</p>
        ) : null}
        {prompt.has_picture && attempt.kind !== "ppdt" ? (
          <PromptPicture promptId={prompt.id} title={prompt.title} />
        ) : null}
      </Card>

      {left !== null ? (
        <p
          className="flex items-center gap-2 font-semibold tabular-nums"
          role="timer"
          aria-label="Time left"
        >
          <Clock className="size-5" aria-hidden="true" />
          {formatClock(left)} left
        </p>
      ) : null}
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {closed ? (
        <Alert tone="warning">This attempt is closed. Press Submit to see what was saved.</Alert>
      ) : null}

      <div className="flex flex-col gap-2">
        <label htmlFor="writing-text" className="text-sm font-medium">
          Your {attempt.kind === "essay" ? "essay" : "story"}
        </label>
        <Textarea
          id="writing-text"
          value={text}
          rows={14}
          maxLength={limit}
          readOnly={busy || timeUp || closed}
          aria-describedby="writing-count"
          onChange={(event) => {
            const next = event.target.value.slice(0, limit);
            latest.current = next;
            setText(next);
            autosave.schedule(next);
          }}
          onBlur={() => void autosave.flush()}
        />
        <p
          id="writing-count"
          className="text-muted flex flex-wrap justify-between gap-x-4 text-sm tabular-nums"
        >
          <span>
            {words} {words === 1 ? "word" : "words"} · {text.length} / {limit} characters
          </span>
          <span role="status">{SAVE_TEXT[autosave.state]}</span>
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {confirming ? (
          <div
            role="group"
            aria-label="Submit your writing?"
            className="flex flex-wrap items-center gap-2"
          >
            <p className="basis-full text-sm font-medium">
              Submit your writing? After you submit, the text is locked and cannot be changed.
            </p>
            <Button loading={busy} onClick={() => void submit(false).catch(() => undefined)}>
              Yes, submit
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Keep writing
            </Button>
          </div>
        ) : (
          <Button
            disabled={text.trim().length === 0 && !closed && !timeUp}
            onClick={() => setConfirming(true)}
          >
            Submit
          </Button>
        )}
        <p className="text-muted text-sm">Your writing is saved as you type.</p>
      </div>
    </div>
  );
}
