"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpenCheck, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { LEVEL_LABEL, LEVELS } from "@/features/home/format";
import { api, unwrap } from "@/lib/api/client";

import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge } from "../content/shared/publish";
import { FilterSelect } from "../filter-select";

import {
  KIND_LABEL,
  statsLine,
  TRACK_LABEL,
  type PracticeKind,
  type PracticeTrack,
} from "./practice-format";
import { FormButtons, saveForm } from "./shared";

const PAGE_SIZE = 25;
const KINDS = ["rc", "parajumble"] as const;
const TRACKS = ["general", "cat"] as const;

/** Shape and friendly messages only. The API validates everything again. */
export const practiceSetSchema = z
  .object({
    kind: z.enum(KINDS),
    track: z.enum(TRACKS),
    title: z
      .string()
      .trim()
      .min(1, "Enter a title.")
      .max(200, "Keep the title under 200 characters."),
    level: z.enum(LEVELS),
    passage: z.string().trim().max(8000, "Keep the passage under 8,000 characters."),
    source_credit: z.string().trim().max(200, "Keep the source under 200 characters."),
    time_limit_minutes: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || (/^\d{1,3}$/.test(value) && +value >= 1 && +value <= 180),
        "Enter 1 to 180 minutes, or leave it empty for no limit.",
      ),
  })
  .superRefine((values, ctx) => {
    if (values.kind === "rc" && values.passage === "") {
      ctx.addIssue({ code: "custom", path: ["passage"], message: "Paste the passage." });
    }
  });
export type PracticeSetValues = z.infer<typeof practiceSetSchema>;

/** The details of a set as the API takes them. A parajumble set has no passage. */
export function practiceSetBody(values: PracticeSetValues) {
  const rc = values.kind === "rc";
  return {
    track: values.track,
    title: values.title,
    level: values.level,
    passage: rc ? values.passage : null,
    source_credit: rc && values.source_credit ? values.source_credit : null,
    time_limit_minutes: values.time_limit_minutes ? Number(values.time_limit_minutes) : null,
  };
}

export function PracticeScreen() {
  const router = useRouter();
  const [kind, setKind] = useState<PracticeKind | "">("");
  const [track, setTrack] = useState<PracticeTrack | "">("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  const query = useQuery({
    queryKey: ["staff", "practice-sets", kind, track, page] as const,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/practice-sets", {
          params: {
            query: {
              kind: kind || undefined,
              track: track || undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
  });

  const create = async (values: PracticeSetValues) => {
    const made = await unwrap(
      api.POST("/api/v1/staff/practice-sets", {
        body: { kind: values.kind, ...practiceSetBody(values) },
      }),
    );
    router.push(`/admin/practice/${made.id}`);
  };

  const filtered = Boolean(kind || track);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Practice sets"
        description="Reading comprehension and parajumble sets. General sets reach students through the weekly notice board; CAT sets appear in the CAT corner."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            New set
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <FilterSelect
          id="set-kind"
          label="Kind"
          value={kind}
          onChange={(value) => {
            setKind(value as PracticeKind | "");
            setPage(1);
          }}
        >
          <option value="">Any kind</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="set-track"
          label="Used in"
          value={track}
          onChange={(value) => {
            setTrack(value as PracticeTrack | "");
            setPage(1);
          }}
        >
          <option value="">Anywhere</option>
          {TRACKS.map((t) => (
            <option key={t} value={t}>
              {TRACK_LABEL[t]}
            </option>
          ))}
        </FilterSelect>
      </div>
      <QueryState
        query={query}
        what="practice sets"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<BookOpenCheck aria-hidden="true" />}
            title={filtered ? "No sets match these filters" : "No practice sets yet"}
            description={
              filtered
                ? "Try another kind or place."
                : "Create a set, paste its questions, then publish it."
            }
          />
        }
      >
        {(data) => (
          <>
            <ul className="flex flex-col gap-3">
              {data.items.map((set) => (
                <li key={set.id}>
                  <Link
                    href={`/admin/practice/${set.id}`}
                    className="border-border bg-surface hover:border-border-strong block rounded-lg border p-4"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 font-semibold break-words">{set.title}</span>
                      <PublishBadge published={set.is_published} />
                      {set.track === "cat" ? <Badge tone="accent">CAT</Badge> : null}
                      {set.board_count > 0 ? <Badge tone="info">On a board</Badge> : null}
                    </span>
                    <span className="text-muted mt-0.5 block text-sm">
                      {KIND_LABEL[set.kind]} · {LEVEL_LABEL[set.level]} · {set.question_count}{" "}
                      {set.question_count === 1 ? "question" : "questions"}
                      {set.time_limit_minutes ? ` · ${set.time_limit_minutes} min` : ""}
                    </span>
                    <span className="mt-1 block text-sm">{statsLine(set)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.page.total} onPage={setPage} />
          </>
        )}
      </QueryState>

      <Dialog open={creating} onOpenChange={setCreating}>
        {creating ? (
          <DialogContent
            title="New practice set"
            description="A new set is a draft. Add its questions on the next screen, then publish it."
          >
            <PracticeSetForm onSubmit={create} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

export function PracticeSetForm({
  initial,
  onSubmit,
}: {
  /** Present when editing: the kind of a set cannot change. */
  initial?: PracticeSetValues;
  onSubmit: (values: PracticeSetValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<PracticeSetValues>({
    resolver: zodResolver(practiceSetSchema),
    defaultValues: initial ?? {
      kind: "rc",
      track: "general",
      title: "",
      level: "basic",
      passage: "",
      source_credit: "",
      time_limit_minutes: "",
    },
  });
  const kind = useWatch({ control, name: "kind" });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      title: "title",
      level: "level",
      track: "track",
      passage: "passage",
      source_credit: "source_credit",
      time_limit_minutes: "time_limit_minutes",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          id="set-form-kind"
          label="Kind"
          disabled={Boolean(initial)}
          hint={initial ? "The kind of a set cannot be changed." : undefined}
          {...register("kind")}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
        <SelectField id="set-form-track" label="Used in" {...register("track")}>
          {TRACKS.map((t) => (
            <option key={t} value={t}>
              {TRACK_LABEL[t]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        id="set-form-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField id="set-form-level" label="Level" {...register("level")}>
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}
            </option>
          ))}
        </SelectField>
        <TextField
          id="set-form-time"
          label="Time limit (minutes)"
          optional
          inputMode="numeric"
          autoComplete="off"
          error={errors.time_limit_minutes?.message}
          {...register("time_limit_minutes")}
        />
      </div>
      {kind === "rc" ? (
        <>
          <TextareaField
            id="set-form-passage"
            label="Passage"
            rows={8}
            error={errors.passage?.message}
            {...register("passage")}
          />
          <TextField
            id="set-form-source"
            label="Source credit"
            optional
            autoComplete="off"
            error={errors.source_credit?.message}
            {...register("source_credit")}
          />
        </>
      ) : null}
      <FormButtons saving={isSubmitting} label={initial ? "Save changes" : "Create set"} />
    </form>
  );
}
