"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image as ImageIcon, PenLine, Plus, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { isWritingPictureLink } from "@/lib/security";
import { uploadFile } from "@/lib/uploads/upload";

import { messageOf } from "../content/shared/api-errors";
import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { FilterSelect } from "../filter-select";
import { SearchBox } from "../search-box";

import { DeleteButton, EditButton, FormButtons, Row, saveForm } from "./shared";
import {
  KIND_LABEL,
  LEVEL_LABEL,
  LEVELS,
  PICTURE_RIGHTS,
  pictureProblem,
  promptBody,
  promptDefaults,
  promptSchema,
  type Kind,
  type PromptValues,
  type StaffPrompt,
} from "./writing-forms";

const PAGE_SIZE = 25;
const KIND_OPTIONS = [
  { value: "", label: "All kinds" },
  { value: "essay", label: "Essay" },
  { value: "story", label: "Story" },
  { value: "ppdt", label: "PPDT" },
];

/** Attach, replace, preview or remove a prompt's picture. */
function PictureControl({
  prompt,
  onChanged,
}: {
  prompt: StaffPrompt;
  onChanged: () => Promise<unknown>;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const path = { params: { path: { prompt_id: prompt.id } } };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    const refused = pictureProblem(file);
    if (refused) {
      setProblem(refused);
      return;
    }
    setProblem(null);
    setBusy(true);
    setPercent(0);
    try {
      const uploaded = await uploadFile(
        file,
        { purpose: "prompt_image", promptId: prompt.id },
        { onProgress: (progress) => setPercent(progress.percent) },
      );
      await unwrap(
        api.PUT("/api/v1/staff/writing/prompts/{prompt_id}/picture", {
          ...path,
          body: { upload_id: uploaded.uploadId },
        }),
      );
      setPreview(null);
      await onChanged();
      toast.success("The picture was attached.");
    } catch (error) {
      setProblem(messageOf(error, "The picture could not be uploaded. Check your connection."));
    } finally {
      setBusy(false);
      setPercent(null);
      if (input.current) input.current.value = "";
    }
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    run(async () => {
      await unwrap(api.DELETE("/api/v1/staff/writing/prompts/{prompt_id}/picture", path));
      setPreview(null);
      await onChanged();
      toast.success("The picture was removed.");
    });
  const show = () =>
    run(async () => {
      const link = await unwrap(
        api.POST("/api/v1/staff/writing/prompts/{prompt_id}/picture-link", path),
      );
      // Only a picture link on our own site ever becomes an image address.
      if (!isWritingPictureLink(link.url)) throw new Error("bad link");
      setPreview(link.url);
    });

  return (
    <div className="border-border mt-3 border-t pt-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <ImageIcon className="text-muted size-4" aria-hidden="true" />
        {prompt.has_picture ? (
          <span className="min-w-0 break-all">{prompt.picture_name ?? "Picture attached"}</span>
        ) : (
          <span className="text-muted">
            {prompt.kind === "ppdt" ? "No picture yet. A PPDT needs one." : "No picture attached"}
          </span>
        )}
      </p>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-label={`Picture for ${prompt.title}`}
        onChange={(event) => void choose(event.target.files?.[0])}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          loading={busy && percent !== null}
          disabled={busy}
          aria-label={`${prompt.has_picture ? "Replace the picture of" : "Attach a picture to"} ${prompt.title}`}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" />
          {prompt.has_picture ? "Replace picture" : "Attach picture"}
        </Button>
        {prompt.has_picture ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`Show the picture of ${prompt.title}`}
              onClick={() => void show()}
            >
              Show picture
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`Remove the picture of ${prompt.title}`}
              onClick={() => void remove()}
            >
              Remove picture
            </Button>
          </>
        ) : null}
        {percent === null ? null : (
          <span role="status" className="text-muted text-sm tabular-nums">
            Uploading… {percent}%
          </span>
        )}
      </div>
      <p className="text-muted mt-2 text-sm">{PICTURE_RIGHTS} JPEG, PNG or WebP, up to 1 MB.</p>
      {problem ? (
        <p role="alert" className="text-danger mt-1 text-sm">
          {problem}
        </p>
      ) : null}
      {preview ? (
        // A signed, short-lived address on our own site; next/image cannot fetch it.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={preview}
          alt={`Picture of ${prompt.title}`}
          className="border-border mt-3 max-h-80 rounded-lg border object-contain"
          onError={() => setPreview(null)}
        />
      ) : null}
    </div>
  );
}

export function WritingScreen({ canDelete }: { canDelete: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ prompt: StaffPrompt | null } | null>(null);

  const query = useQuery({
    queryKey: ["staff", "writing-prompts", search, kind, page] as const,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/writing/prompts", {
          params: {
            query: {
              q: search || undefined,
              kind: (kind || undefined) as Kind | undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["staff", "writing-prompts"] });
  const act = async (run: () => Promise<unknown>, done: string) => {
    try {
      await run();
      await refresh();
      toast.success(done);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };
  const path = (prompt: StaffPrompt) => ({ params: { path: { prompt_id: prompt.id } } });

  const save = async (values: PromptValues) => {
    const editing = form?.prompt ?? null;
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/staff/writing/prompts/{prompt_id}", {
          ...path(editing),
          body: promptBody(values),
        }),
      );
    } else {
      await unwrap(api.POST("/api/v1/staff/writing/prompts", { body: promptBody(values) }));
    }
    await refresh();
    toast.success(editing ? "Saved." : "The prompt was added as a draft.");
    setForm(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Writing prompts"
        description="Essay, story and PPDT prompts for the Writing section. Students see published prompts. Your reviewer notes go to the AI reviewer only and are never shown to students. You see how many students wrote and their average score, not what they wrote."
        actions={
          <Button onClick={() => setForm({ prompt: null })}>
            <Plus aria-hidden="true" />
            Add prompt
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <SearchBox
          id="writing-search"
          label="Search prompts"
          placeholder="Search by title"
          value={search}
          onSearch={(text) => {
            setSearch(text);
            setPage(1);
          }}
          className="max-w-md min-w-0 flex-1"
        />
        <FilterSelect
          id="writing-kind"
          label="Kind"
          value={kind}
          onChange={(value) => {
            setKind(value);
            setPage(1);
          }}
        >
          {KIND_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </FilterSelect>
      </div>
      <QueryState
        query={query}
        what="writing prompts"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<PenLine aria-hidden="true" />}
            title={search || kind ? "No prompts match" : "No writing prompts yet"}
            description={
              search || kind
                ? "Try a different word or kind."
                : "Add a prompt, write the reviewer notes, then publish it."
            }
          />
        }
      >
        {(data) => (
          <>
            <ul className="flex flex-col gap-3">
              {data.items.map((prompt) => (
                <li key={prompt.id}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 font-semibold break-words">{prompt.title}</p>
                      <PublishBadge published={prompt.is_published} />
                      <Badge>{KIND_LABEL[prompt.kind]}</Badge>
                      <Badge>{LEVEL_LABEL[prompt.level]}</Badge>
                      {!prompt.reviewer_notes ? (
                        <Badge tone="warning">No reviewer notes</Badge>
                      ) : null}
                    </div>
                    <p className="text-muted mt-1 text-sm">
                      {prompt.min_words} to {prompt.max_words} words
                      {prompt.kind === "ppdt"
                        ? " · timed by the server (30 s, 1 min, 4 min)"
                        : prompt.time_limit_minutes
                          ? ` · ${prompt.time_limit_minutes} minutes`
                          : " · no time limit"}
                    </p>
                    <p className="mt-1 line-clamp-2 text-sm break-words">{prompt.instructions}</p>
                    <p className="text-muted mt-2 text-sm tabular-nums">
                      {prompt.attempts} started · {prompt.submitted} submitted · {prompt.reviews} AI
                      reviews
                      {prompt.average_score !== null
                        ? ` · average score ${prompt.average_score} / 5`
                        : ""}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <EditButton name={prompt.title} onClick={() => setForm({ prompt })} />
                      <PublishButton
                        published={prompt.is_published}
                        name={prompt.title}
                        onToggle={(next) =>
                          void act(
                            () =>
                              unwrap(
                                api.PATCH("/api/v1/staff/writing/prompts/{prompt_id}", {
                                  ...path(prompt),
                                  body: { is_published: next },
                                }),
                              ),
                            next ? "Published." : "Back to draft.",
                          ).catch(() => undefined)
                        }
                      />
                      <DeleteButton
                        canDelete={canDelete}
                        name={prompt.title}
                        what="prompt"
                        note="A prompt students have written for cannot be deleted; unpublish it instead."
                        onDelete={() =>
                          act(
                            () =>
                              unwrap(
                                api.DELETE(
                                  "/api/v1/staff/writing/prompts/{prompt_id}",
                                  path(prompt),
                                ),
                              ),
                            "The prompt was deleted.",
                          )
                        }
                      />
                    </div>
                    <PictureControl prompt={prompt} onChanged={refresh} />
                  </Row>
                </li>
              ))}
            </ul>
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.page.total} onPage={setPage} />
          </>
        )}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={form.prompt ? "Edit writing prompt" : "Add writing prompt"}>
            <PromptForm prompt={form.prompt ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function PromptForm({
  prompt,
  onSubmit,
}: {
  prompt?: StaffPrompt;
  onSubmit: (values: PromptValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<PromptValues>({
    resolver: zodResolver(promptSchema),
    defaultValues: promptDefaults(prompt),
  });
  const kind = useWatch({ control, name: "kind" });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      kind: "kind",
      title: "title",
      instructions: "instructions",
      min_words: "min_words",
      max_words: "max_words",
      time_limit_minutes: "time_limit",
      level: "level",
      reviewer_notes: "reviewer_notes",
      model_answer: "model_answer",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <SelectField
        id="wp-kind"
        label="Kind"
        hint={
          kind === "ppdt"
            ? "A PPDT needs a picture before it can be published. Attach it from the list after saving."
            : undefined
        }
        error={errors.kind?.message}
        {...register("kind")}
      >
        <option value="essay">Essay</option>
        <option value="story">Story</option>
        <option value="ppdt">PPDT (picture test)</option>
      </SelectField>
      <TextField
        id="wp-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextareaField
        id="wp-instructions"
        label="Instructions"
        hint={
          kind === "ppdt"
            ? "Shown to the student only after they start. Do not describe the picture here."
            : "Shown to students."
        }
        rows={4}
        error={errors.instructions?.message}
        {...register("instructions")}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          id="wp-min"
          label="Fewest words"
          inputMode="numeric"
          autoComplete="off"
          error={errors.min_words?.message}
          {...register("min_words")}
        />
        <TextField
          id="wp-max"
          label="Most words"
          inputMode="numeric"
          autoComplete="off"
          error={errors.max_words?.message}
          {...register("max_words")}
        />
      </div>
      {kind === "ppdt" ? (
        <p className="text-muted text-sm">
          A PPDT is timed by the server: 30 seconds to look, 1 minute for notes, 4 minutes for the
          story.
        </p>
      ) : (
        <TextField
          id="wp-time"
          label="Time limit in minutes"
          optional
          inputMode="numeric"
          autoComplete="off"
          hint="Leave empty for no limit."
          error={errors.time_limit?.message}
          {...register("time_limit")}
        />
      )}
      <SelectField id="wp-level" label="Level" error={errors.level?.message} {...register("level")}>
        {LEVELS.map((level) => (
          <option key={level} value={level}>
            {LEVEL_LABEL[level]}
          </option>
        ))}
      </SelectField>
      <fieldset className="border-border flex flex-col gap-4 rounded-lg border p-3">
        <legend className="px-1 text-sm font-semibold">
          For staff and the AI reviewer (never shown to students)
        </legend>
        <TextareaField
          id="wp-notes"
          label="Reviewer notes"
          optional={kind !== "ppdt"}
          hint={
            kind === "ppdt"
              ? "Describe the picture in words: who is in it, where, and what is happening. The AI never sees the picture."
              : "What a good answer covers, and what to look for."
          }
          rows={5}
          error={errors.reviewer_notes?.message}
          {...register("reviewer_notes")}
        />
      </fieldset>
      <TextareaField
        id="wp-model"
        label="Model answer"
        optional
        hint="Shown to a student after they submit."
        rows={5}
        error={errors.model_answer?.message}
        {...register("model_answer")}
      />
      <FormButtons saving={isSubmitting} label={prompt ? "Save changes" : "Add prompt"} />
    </form>
  );
}
