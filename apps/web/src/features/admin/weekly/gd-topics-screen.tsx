"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageCircleMore, Plus } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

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
import type { components } from "@/lib/api/schema";

import { messageOf } from "../content/shared/api-errors";
import { TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { SearchBox } from "../search-box";

import { DeleteButton, EditButton, FormButtons, Row, saveForm } from "./shared";

type Topic = components["schemas"]["StaffGdTopic"];

const PAGE_SIZE = 25;
const notes = (label: string) =>
  z.string().trim().max(4000, `Keep the ${label} under 4,000 characters.`);

/** Shape and friendly messages only. The API validates everything again. */
export const gdTopicSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter the topic.")
    .max(200, "Keep the topic under 200 characters."),
  category: z
    .string()
    .trim()
    .min(1, "Enter a category, for example Economy.")
    .max(60, "Keep the category under 60 characters."),
  background: z.string().trim().max(1000, "Keep the background under 1,000 characters."),
  arguments_for: notes("arguments for"),
  arguments_against: notes("arguments against"),
  facts: notes("facts"),
});
export type GdTopicValues = z.infer<typeof gdTopicSchema>;

export function GdTopicsScreen({ canDelete }: { canDelete: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ topic: Topic | null } | null>(null);

  const key = ["staff", "gd-topics", search, page] as const;
  const query = useQuery({
    queryKey: key,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/gd-topics", {
          params: {
            query: { q: search || undefined, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
          },
        }),
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["staff", "gd-topics"] });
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
  const path = (topic: Topic) => ({ params: { path: { topic_id: topic.id } } });

  const save = async (values: GdTopicValues) => {
    const editing = form?.topic ?? null;
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/staff/gd-topics/{topic_id}", { ...path(editing), body: values }),
      );
    } else {
      await unwrap(
        api.POST("/api/v1/staff/gd-topics", { body: { ...values, is_published: false } }),
      );
    }
    await refresh();
    toast.success(editing ? "Saved." : "The topic was added as a draft.");
    setForm(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="GD topics"
        description="The bank of group discussion topics. Students see the title, category and background of topics on a published notice board. Your notes stay with staff."
        actions={
          <Button onClick={() => setForm({ topic: null })}>
            <Plus aria-hidden="true" />
            Add topic
          </Button>
        }
      />
      <SearchBox
        id="gd-search"
        label="Search topics"
        placeholder="Search by title"
        value={search}
        onSearch={(text) => {
          setSearch(text);
          setPage(1);
        }}
        className="max-w-md"
      />
      <QueryState
        query={query}
        what="GD topics"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<MessageCircleMore aria-hidden="true" />}
            title={search ? "No topics match your search" : "No GD topics yet"}
            description={
              search
                ? "Try a different word."
                : "Add a topic, then put it on a week's notice board."
            }
          />
        }
      >
        {(data) => (
          <>
            <ul className="flex flex-col gap-3">
              {data.items.map((topic) => (
                <li key={topic.id}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 font-semibold break-words">{topic.title}</p>
                      <PublishBadge published={topic.is_published} />
                      <Badge>{topic.category}</Badge>
                      {topic.board_count > 0 ? (
                        <Badge tone="info">
                          On {topic.board_count} board{topic.board_count === 1 ? "" : "s"}
                        </Badge>
                      ) : null}
                    </div>
                    {topic.background ? (
                      <p className="mt-1 line-clamp-2 text-sm break-words">{topic.background}</p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <EditButton name={topic.title} onClick={() => setForm({ topic })} />
                      <PublishButton
                        published={topic.is_published}
                        name={topic.title}
                        onToggle={(next) =>
                          void act(
                            () =>
                              unwrap(
                                api.PATCH("/api/v1/staff/gd-topics/{topic_id}", {
                                  ...path(topic),
                                  body: { is_published: next },
                                }),
                              ),
                            next ? "Published." : "Back to draft.",
                          ).catch(() => undefined)
                        }
                      />
                      <DeleteButton
                        canDelete={canDelete}
                        name={topic.title}
                        what="topic"
                        note="A topic that is on a notice board cannot be deleted."
                        onDelete={() =>
                          act(
                            () =>
                              unwrap(api.DELETE("/api/v1/staff/gd-topics/{topic_id}", path(topic))),
                            "The topic was deleted.",
                          )
                        }
                      />
                    </div>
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
          <DialogContent title={form.topic ? "Edit GD topic" : "Add GD topic"}>
            <GdTopicForm topic={form.topic ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function GdTopicForm({
  topic,
  onSubmit,
}: {
  topic?: Topic;
  onSubmit: (values: GdTopicValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<GdTopicValues>({
    resolver: zodResolver(gdTopicSchema),
    defaultValues: {
      title: topic?.title ?? "",
      category: topic?.category ?? "",
      background: topic?.background ?? "",
      arguments_for: topic?.arguments_for ?? "",
      arguments_against: topic?.arguments_against ?? "",
      facts: topic?.facts ?? "",
    },
  });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      title: "title",
      category: "category",
      background: "background",
      arguments_for: "arguments_for",
      arguments_against: "arguments_against",
      facts: "facts",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="gd-title"
        label="Topic"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id="gd-category"
        label="Category"
        autoComplete="off"
        error={errors.category?.message}
        {...register("category")}
      />
      <TextareaField
        id="gd-background"
        label="Background"
        optional
        hint="Shown to students."
        rows={4}
        error={errors.background?.message}
        {...register("background")}
      />
      <fieldset className="border-border flex flex-col gap-4 rounded-lg border p-3">
        <legend className="px-1 text-sm font-semibold">
          Trainer notes (never shown to students)
        </legend>
        <TextareaField
          id="gd-for"
          label="Arguments for"
          optional
          rows={3}
          error={errors.arguments_for?.message}
          {...register("arguments_for")}
        />
        <TextareaField
          id="gd-against"
          label="Arguments against"
          optional
          rows={3}
          error={errors.arguments_against?.message}
          {...register("arguments_against")}
        />
        <TextareaField
          id="gd-facts"
          label="Facts and figures"
          optional
          rows={3}
          error={errors.facts?.message}
          {...register("facts")}
        />
      </fieldset>
      <FormButtons saving={isSubmitting} label={topic ? "Save changes" : "Add topic"} />
    </form>
  );
}
