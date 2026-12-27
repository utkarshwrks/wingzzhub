"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, Plus, Star, StarOff } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { DIFFICULTIES, DIFFICULTY_LABEL } from "@/features/movies/difficulty";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { messageOf } from "../content/shared/api-errors";
import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { ReorderList } from "../content/shared/reorder-list";

import {
  commaList,
  DeleteButton,
  EditButton,
  FormButtons,
  isOptionalHttps,
  linesOf,
  listProblem,
  Row,
  saveForm,
} from "./shared";

type Movie = components["schemas"]["AdminMovie"];

const moviesKey = ["admin", "movies"] as const;
const thisYear = new Date().getFullYear();

/** Shape and friendly messages only. The API validates everything again. */
export const movieSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Enter the title.")
      .max(200, "Keep the title under 200 characters."),
    year: z.coerce
      .number({ message: "Enter the year." })
      .int("Enter the year as a whole number.")
      .min(1900, "Enter a year from 1900 on.")
      .max(2100, "Enter a year up to 2100."),
    genres: z.string().trim(),
    difficulty: z.enum(DIFFICULTIES),
    why_watch: z
      .string()
      .trim()
      .min(1, "Say why it is worth watching.")
      .max(500, "Keep this under 500 characters."),
    phrases: z.string(),
    task: z.string().trim().max(500, "Keep the task under 500 characters."),
    watch_url: z
      .string()
      .trim()
      .max(500, "This link is too long.")
      .refine(isOptionalHttps, "Enter a full link that starts with https://"),
    is_featured: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const genres = listProblem(commaList(values.genres), {
      min: 1,
      max: 5,
      maxLength: 30,
      one: "genre",
    });
    if (genres) ctx.addIssue({ code: "custom", path: ["genres"], message: genres });
    const phrases = listProblem(linesOf(values.phrases), {
      min: 5,
      max: 10,
      maxLength: 120,
      one: "phrase",
    });
    if (phrases) ctx.addIssue({ code: "custom", path: ["phrases"], message: phrases });
  });

export type MovieValues = z.infer<typeof movieSchema>;
type MovieInput = z.input<typeof movieSchema>;

/** What the API is sent for a film; empty optional fields are sent as null. */
export function movieBody(values: MovieValues) {
  return {
    title: values.title,
    year: values.year,
    genres: commaList(values.genres),
    difficulty: values.difficulty,
    why_watch: values.why_watch,
    phrases: linesOf(values.phrases),
    task: values.task || null,
    watch_url: values.watch_url || null,
    is_featured: values.is_featured,
  };
}

export function MoviesScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<{ movie: Movie | null } | null>(null);

  const query = useQuery({
    queryKey: moviesKey,
    queryFn: () => unwrap(api.GET("/api/v1/admin/movies", { params: { query: { limit: 100 } } })),
  });
  const refresh = () => client.invalidateQueries({ queryKey: moviesKey });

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
  const patch = (movie: Movie, body: components["schemas"]["UpdateMovie"]) =>
    unwrap(
      api.PATCH("/api/v1/admin/movies/{movie_id}", {
        params: { path: { movie_id: movie.id } },
        body,
      }),
    );

  const save = async (values: MovieValues) => {
    const editing = form?.movie ?? null;
    if (editing) await patch(editing, movieBody(values));
    else {
      await unwrap(
        api.POST("/api/v1/admin/movies", { body: { ...movieBody(values), is_published: false } }),
      );
    }
    await refresh();
    toast.success(editing ? "Saved." : `${values.title} was added as a draft.`);
    setForm(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Movies"
        description="Films recommended for English practice. Students see published films, featured ones first."
        actions={
          <Button onClick={() => setForm({ movie: null })}>
            <Plus aria-hidden="true" />
            Add film
          </Button>
        }
      />
      <QueryState
        query={query}
        what="movies"
        isEmpty={(page) => page.items.length === 0}
        empty={
          <EmptyState
            icon={<Clapperboard aria-hidden="true" />}
            title="No films yet"
            description="Add a film with why to watch it and the phrases to notice. It starts as a draft."
            action={<Button onClick={() => setForm({ movie: null })}>Add film</Button>}
          />
        }
      >
        {(page) => (
          <ReorderList
            label="Films"
            items={page.items}
            getId={(movie) => movie.id}
            getName={(movie) => movie.title}
            onReorder={(ids) =>
              void act(
                () => unwrap(api.PUT("/api/v1/admin/movies/order", { body: { ids } })),
                "Order saved.",
              ).catch(() => undefined)
            }
            className="gap-3"
          >
            {(movie) => (
              <Row>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 font-semibold break-words">
                    {movie.title} <span className="text-muted font-normal">({movie.year})</span>
                  </p>
                  <PublishBadge published={movie.is_published} />
                  {movie.is_featured ? <Badge tone="accent">Featured</Badge> : null}
                </div>
                <p className="text-muted mt-0.5 text-sm break-words">
                  {movie.genres.join(" · ")} · {DIFFICULTY_LABEL[movie.difficulty]} English
                </p>
                <p className="mt-1 line-clamp-2 text-sm break-words">{movie.why_watch}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <EditButton name={movie.title} onClick={() => setForm({ movie })} />
                  <PublishButton
                    published={movie.is_published}
                    name={movie.title}
                    onToggle={(next) =>
                      void act(
                        () => patch(movie, { is_published: next }),
                        next ? `${movie.title} is published.` : `${movie.title} is a draft again.`,
                      ).catch(() => undefined)
                    }
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`${movie.is_featured ? "Stop featuring" : "Feature"} ${movie.title}`}
                    onClick={() =>
                      void act(
                        () => patch(movie, { is_featured: !movie.is_featured }),
                        movie.is_featured
                          ? `${movie.title} is no longer featured.`
                          : `${movie.title} is featured.`,
                      ).catch(() => undefined)
                    }
                  >
                    {movie.is_featured ? (
                      <StarOff aria-hidden="true" />
                    ) : (
                      <Star aria-hidden="true" />
                    )}
                    {movie.is_featured ? "Stop featuring" : "Feature"}
                  </Button>
                  <DeleteButton
                    canDelete
                    name={movie.title}
                    what="film"
                    onDelete={() =>
                      act(
                        () =>
                          unwrap(
                            api.DELETE("/api/v1/admin/movies/{movie_id}", {
                              params: { path: { movie_id: movie.id } },
                            }),
                          ),
                        `${movie.title} was deleted.`,
                      )
                    }
                  />
                </div>
              </Row>
            )}
          </ReorderList>
        )}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={form.movie ? "Edit film" : "Add film"}>
            <MovieForm movie={form.movie ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function MovieForm({
  movie,
  onSubmit,
}: {
  movie?: Movie;
  onSubmit: (values: MovieValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<MovieInput, unknown, MovieValues>({
    resolver: zodResolver(movieSchema),
    defaultValues: {
      title: movie?.title ?? "",
      year: movie?.year ?? thisYear,
      genres: movie?.genres.join(", ") ?? "",
      difficulty: movie?.difficulty ?? "medium",
      why_watch: movie?.why_watch ?? "",
      phrases: movie?.phrases.join("\n") ?? "",
      task: movie?.task ?? "",
      watch_url: movie?.watch_url ?? "",
      is_featured: movie?.is_featured ?? false,
    },
  });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      title: "title",
      year: "year",
      genres: "genres",
      difficulty: "difficulty",
      why_watch: "why_watch",
      phrases: "phrases",
      task: "task",
      watch_url: "watch_url",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="movie-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          id="movie-year"
          label="Year"
          inputMode="numeric"
          autoComplete="off"
          error={errors.year?.message}
          {...register("year")}
        />
        <SelectField
          id="movie-difficulty"
          label="English difficulty"
          error={errors.difficulty?.message}
          {...register("difficulty")}
        >
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {DIFFICULTY_LABEL[d]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        id="movie-genres"
        label="Genres"
        hint="One to five, separated by commas: Drama, Comedy"
        autoComplete="off"
        error={errors.genres?.message}
        {...register("genres")}
      />
      <TextareaField
        id="movie-why"
        label="Why watch it"
        rows={3}
        error={errors.why_watch?.message}
        {...register("why_watch")}
      />
      <TextareaField
        id="movie-phrases"
        label="Words and phrases to notice"
        hint="Five to ten, one on each line."
        rows={6}
        error={errors.phrases?.message}
        {...register("phrases")}
      />
      <TextareaField
        id="movie-task"
        label="Task for the student"
        optional
        rows={2}
        error={errors.task?.message}
        {...register("task")}
      />
      <TextField
        id="movie-url"
        label="Where to watch"
        optional
        type="url"
        inputMode="url"
        placeholder="https://"
        hint="Only an https link. It opens in a new tab. No posters or players are shown."
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.watch_url?.message}
        {...register("watch_url")}
      />
      <Checkbox
        label="Featured"
        description="Featured films are listed first."
        {...register("is_featured")}
      />
      <FormButtons saving={isSubmitting} label={movie ? "Save changes" : "Add film"} />
    </form>
  );
}
