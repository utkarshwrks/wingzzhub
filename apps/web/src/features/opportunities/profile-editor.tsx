"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox, Field, fieldDescribedBy, Input, Select, Textarea } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import {
  bodyFrom,
  fileProblem,
  formFrom,
  LEVEL_LABEL,
  LEVELS,
  opportunityProblem,
  profileProblems,
  readingProblem,
  RESUME_TEXT_MAX,
  RESUME_TEXT_MIN,
  WANTS_LABEL,
  type ProfileForm,
  type ProfileState,
  type ResumeReading,
  type SaveProfile,
} from "./logic";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const WAITING = ["pending", "running"];

/**
 * The career profile: started from a resume file, pasted text or the form,
 * checked and edited by the student, and used only once they tick the box.
 */
export function ProfileEditor({
  initial,
  pollMs = 2000,
}: {
  initial: ProfileState;
  /** How often to ask whether the file has been read. */
  pollMs?: number;
}) {
  const [profile, setProfile] = useState(initial.profile);
  const [form, setForm] = useState<ProfileForm>(() => formFrom(initial.profile));
  const [source, setSource] = useState<SaveProfile["source"]>(initial.profile?.source ?? "form");
  const [pending, setPending] = useState<ResumeReading | null>(
    initial.reading && initial.reading.status !== "done" && initial.reading.status !== "failed"
      ? initial.reading
      : null,
  );
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const [drafted, setDrafted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [deleteProblem, setDeleteProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [shown, setShown] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const problems = shown ? profileProblems(form) : {};
  const set = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => {
    setSaved(false);
    setForm((now) => ({ ...now, [key]: value }));
  };

  /** Waits for the background reader, then asks for the draft and fills the form with it. */
  async function finish(reading: ResumeReading) {
    let now = reading;
    for (let tries = 0; WAITING.includes(now.status) && tries < 45; tries += 1) {
      setBusy("Reading your file…");
      await wait(pollMs);
      const state = await unwrap(api.GET("/api/v1/opportunities/profile"));
      if (!state.reading || state.reading.id !== reading.id) return;
      now = state.reading;
    }
    if (now.status === "failed") {
      setPending(null);
      setReadProblem(readingProblem(now.error));
      return;
    }
    if (now.status !== "text_ready") {
      setPending(now);
      setReadProblem("Your file is still being read. Try again in a minute.");
      return;
    }
    setBusy("Making a draft of your profile…");
    const done = await unwrap(
      api.POST("/api/v1/opportunities/profile/readings/{reading_id}/draft", {
        params: { path: { reading_id: now.id } },
      }),
    );
    setPending(null);
    if (done.draft) {
      setForm({ ...formFrom(done.draft), use_for_matching: false });
      setSource(done.source);
      setDrafted(true);
      setSaved(false);
      setText("");
    }
  }

  async function read(start: () => Promise<ResumeReading>) {
    setReadProblem(null);
    setBusy("Starting…");
    try {
      const reading = await start();
      setPending(reading);
      await finish(reading);
    } catch (error) {
      if (!leaveIfDeviceError(error)) setReadProblem(opportunityProblem(error));
    } finally {
      setBusy(null);
    }
  }

  function chosen(picked: File | undefined) {
    if (!picked) return;
    const wrong = fileProblem(picked);
    if (wrong) {
      setReadProblem(wrong);
      return;
    }
    void read(async () => {
      setBusy("Uploading…");
      // Loaded when a file is chosen, so the page itself stays small.
      const { uploadFile } = await import("@/lib/uploads/upload");
      const uploaded = await uploadFile(picked, { purpose: "resume" });
      return unwrap(
        api.POST("/api/v1/opportunities/profile/readings", {
          body: { upload_id: uploaded.uploadId },
        }),
      );
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    setSaveProblem(null);
    if (Object.keys(profileProblems(form)).length > 0) {
      setSaveProblem("Check the marked fields.");
      return;
    }
    setSaving(true);
    try {
      const state = await unwrap(
        api.PUT("/api/v1/opportunities/profile", { body: bodyFrom(form, source) }),
      );
      setProfile(state.profile);
      setDrafted(false);
      setSaved(true);
    } catch (error) {
      if (!leaveIfDeviceError(error)) setSaveProblem(opportunityProblem(error));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setDeleteProblem(null);
    setDeleting(true);
    try {
      await unwrap(api.DELETE("/api/v1/opportunities/profile"));
    } catch (error) {
      if (!leaveIfDeviceError(error)) setDeleteProblem(opportunityProblem(error));
      return;
    } finally {
      setDeleting(false);
    }
    setConfirming(false);
    setProfile(null);
    setPending(null);
    setForm(formFrom(null));
    setSource("form");
    setDrafted(false);
    setSaved(false);
    setShown(false);
  }

  const textLength = text.trim().length;
  const text_field = (
    key: "skills" | "target_roles" | "past_roles" | "locations",
    label: string,
    hint: string,
    optional = true,
  ) => (
    <Field id={`p-${key}`} label={label} hint={hint} error={problems[key]} optional={optional}>
      <Textarea
        id={`p-${key}`}
        rows={2}
        className="min-h-20"
        value={form[key]}
        onChange={(event) => set(key, event.target.value)}
        aria-invalid={problems[key] ? true : undefined}
        aria-describedby={fieldDescribedBy(`p-${key}`, hint, problems[key])}
      />
    </Field>
  );

  return (
    <div className="flex flex-col gap-5">
      <Card className="flex flex-col gap-4 p-4">
        <h2 className="font-semibold">
          {profile ? "Read my resume again" : "Start from my resume"}
        </h2>
        <p className="text-muted text-sm">
          An AI reads the text and suggests the profile below. Your name, email addresses, phone
          numbers and links are removed before anything is sent; a street address or another
          person&rsquo;s name is not, so leave those out. The file is never opened as a document or
          shown to anyone.
        </p>
        {readProblem ? <Alert tone="danger">{readProblem}</Alert> : null}
        {busy ? (
          <p role="status" className="text-sm font-medium">
            {busy}
          </p>
        ) : null}
        {!initial.ai_available ? (
          <Alert tone="info" title="Reading a resume is coming soon">
            Fill in the form below. Matching works the same way.
          </Alert>
        ) : (
          <>
            {pending && !busy ? (
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void read(async () => pending)}
                >
                  Continue with the resume I sent
                </Button>
              </div>
            ) : null}
            {initial.upload_available ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="p-file" className="text-sm font-semibold">
                  Upload a PDF or Word file (up to 5 MB, first 10 pages)
                </label>
                <input
                  id="p-file"
                  ref={file}
                  type="file"
                  accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  disabled={busy !== null}
                  className="file:border-border-strong file:bg-surface min-h-11 text-sm file:mr-3 file:h-11 file:rounded-full file:border file:px-4 file:font-semibold"
                  onChange={(event) => {
                    chosen(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </div>
            ) : null}
            <Field
              id="p-text"
              label={
                initial.upload_available
                  ? "Or paste the text of your resume"
                  : "Paste the text of your resume"
              }
              hint={`${RESUME_TEXT_MIN} to ${RESUME_TEXT_MAX.toLocaleString("en-IN")} characters.`}
            >
              <Textarea
                id="p-text"
                rows={5}
                value={text}
                maxLength={RESUME_TEXT_MAX}
                disabled={busy !== null}
                onChange={(event) => setText(event.target.value)}
                aria-describedby="p-text-hint"
              />
            </Field>
            <div>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy !== null || textLength < RESUME_TEXT_MIN}
                onClick={() =>
                  void read(() =>
                    unwrap(api.POST("/api/v1/opportunities/profile/readings", { body: { text } })),
                  )
                }
              >
                Read this text
              </Button>
            </div>
          </>
        )}
      </Card>

      <form onSubmit={(event) => void save(event)} noValidate>
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="font-semibold">
            {drafted ? "Check this draft" : profile ? "My profile" : "Or fill in the form"}
          </h2>
          {drafted ? (
            <Alert tone="info">
              This was suggested from your resume. Correct anything that is wrong. Nothing is saved
              or used until you press Save.
            </Alert>
          ) : null}
          {text_field(
            "target_roles",
            "Roles I am looking for",
            "Up to 5, separated by commas. For example: Data analyst intern, Business analyst.",
            false,
          )}
          {text_field("skills", "Skills", "Up to 40, separated by commas.")}
          {text_field(
            "past_roles",
            "Roles I have held",
            "Up to 10, separated by commas. Internships and projects count.",
          )}
          {text_field(
            "locations",
            "Places I would work in",
            "Up to 5 cities or countries, separated by commas.",
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="p-degree" label="Degree" optional error={problems.degree}>
              <Input
                id="p-degree"
                value={form.degree}
                maxLength={80}
                autoComplete="off"
                onChange={(event) => set("degree", event.target.value)}
                aria-invalid={problems.degree ? true : undefined}
                aria-describedby={fieldDescribedBy("p-degree", undefined, problems.degree)}
              />
            </Field>
            <Field id="p-field" label="Subject" optional error={problems.field}>
              <Input
                id="p-field"
                value={form.field}
                maxLength={80}
                autoComplete="off"
                onChange={(event) => set("field", event.target.value)}
                aria-invalid={problems.field ? true : undefined}
                aria-describedby={fieldDescribedBy("p-field", undefined, problems.field)}
              />
            </Field>
            <Field id="p-year" label="Year of passing" optional error={problems.year}>
              <Input
                id="p-year"
                value={form.year}
                inputMode="numeric"
                maxLength={4}
                autoComplete="off"
                onChange={(event) => set("year", event.target.value)}
                aria-invalid={problems.year ? true : undefined}
                aria-describedby={fieldDescribedBy("p-year", undefined, problems.year)}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="p-level" label="Experience">
              <Select
                id="p-level"
                value={form.experience_level}
                onChange={(event) =>
                  set("experience_level", event.target.value as ProfileForm["experience_level"])
                }
              >
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {LEVEL_LABEL[level]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="p-wants" label="I am looking for">
              <Select
                id="p-wants"
                value={form.wants}
                onChange={(event) => set("wants", event.target.value as ProfileForm["wants"])}
              >
                {(["internships", "jobs", "both"] as const).map((wants) => (
                  <option key={wants} value={wants}>
                    {WANTS_LABEL[wants]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Checkbox
            label="Remote work suits me"
            checked={form.remote_ok}
            onChange={(event) => set("remote_ok", event.target.checked)}
          />
          <Checkbox
            label="Also show mid-level and senior roles"
            description="Left unticked, you see internships, entry-level and junior roles."
            checked={form.wider}
            onChange={(event) => set("wider", event.target.checked)}
          />
          <Checkbox
            label="Use my resume to suggest opportunities"
            description="Openings are matched to this profile only while this is ticked. Untick it and the matches are removed at once."
            checked={form.use_for_matching}
            onChange={(event) => set("use_for_matching", event.target.checked)}
          />
          {saveProblem ? <Alert tone="danger">{saveProblem}</Alert> : null}
          {saved ? (
            <Alert tone="success">
              Saved.{" "}
              {form.use_for_matching
                ? "Your matches are being worked out."
                : "It is not being used for matching until you tick the box."}{" "}
              <Link href="/opportunities" className="font-semibold underline underline-offset-4">
                See internships and jobs
              </Link>
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={saving}>
              {profile ? "Save changes" : "Save my profile"}
            </Button>
          </div>
        </Card>
      </form>

      {profile || pending ? (
        <Card className="flex flex-col gap-3 p-4">
          <h2 className="font-semibold">Delete my career profile</h2>
          <p className="text-muted text-sm">
            This removes the profile, everything worked out from it and any resume text waiting to
            be read. It cannot be undone, and you can start again at any time.
          </p>
          {deleteProblem ? <Alert tone="danger">{deleteProblem}</Alert> : null}
          {confirming ? (
            <div role="group" aria-label="Confirm deleting" className="flex flex-col gap-2">
              <p className="text-sm font-semibold">
                Delete your career profile? Your profile, your matches and the explanations made for
                you are removed now.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" size="sm" loading={deleting} onClick={() => void remove()}>
                  Delete it
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={deleting}
                  onClick={() => setConfirming(false)}
                >
                  Keep it
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setDeleteProblem(null);
                  setConfirming(true);
                }}
              >
                Delete my career profile
              </Button>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
