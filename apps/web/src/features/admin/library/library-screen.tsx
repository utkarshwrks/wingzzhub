"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Library, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { applyFieldErrors, messageOf } from "../content/shared/api-errors";
import { TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { sortByIds } from "../content/shared/reorder";
import { ReorderList } from "../content/shared/reorder-list";
import { hostOf, isHttpsUrl, safeExternalHref } from "../content/shared/url";
import { useOptimistic } from "../content/shared/use-optimistic";

export type LibraryItem = components["schemas"]["AdminLibraryItem"];
export type LibraryKind = LibraryItem["kind"];

export const LIBRARY_KINDS: { value: LibraryKind; label: string; one: string }[] = [
  { value: "newsletter", label: "Newsletters", one: "newsletter" },
  { value: "article", label: "Articles", one: "article" },
  { value: "youtube", label: "YouTube", one: "YouTube channel" },
  { value: "novel", label: "Novels", one: "novel" },
];

export function isLibraryKind(value: string | undefined): value is LibraryKind {
  return LIBRARY_KINDS.some((kind) => kind.value === value);
}

export const libraryHref = (kind: LibraryKind) =>
  kind === "newsletter" ? "/admin/library" : `/admin/library?kind=${kind}`;

const libraryKey = ["admin", "library"] as const;

/** Shape and friendly messages only. The API validates everything again. */
export const libraryItemSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter a title.")
    .max(200, "Keep the title under 200 characters."),
  url: z
    .string()
    .trim()
    .max(2000, "This link is too long.")
    .refine(isHttpsUrl, "Enter a full link that starts with https://"),
  author: z.string().trim().max(120, "Keep the author under 120 characters."),
  description: z.string().trim().max(1000, "Keep the description under 1,000 characters."),
});

export type LibraryItemValues = z.infer<typeof libraryItemSchema>;

/** Items of one section in their saved order. */
export function itemsOfKind(items: readonly LibraryItem[], kind: LibraryKind): LibraryItem[] {
  return items.filter((item) => item.kind === kind).sort((a, b) => a.sort_order - b.sort_order);
}

/** The whole library after one section was put in a new order. */
export function withSectionOrder(
  items: readonly LibraryItem[],
  kind: LibraryKind,
  ids: readonly string[],
): LibraryItem[] {
  const ordered = sortByIds(itemsOfKind(items, kind), ids, (item) => item.id).map(
    (item, index) => ({ ...item, sort_order: index + 1 }),
  );
  return [...items.filter((item) => item.kind !== kind), ...ordered];
}

export function LibraryScreen({ kind }: { kind: LibraryKind }) {
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<{ item: LibraryItem | null } | null>(null);
  const meta = LIBRARY_KINDS.find((k) => k.value === kind) ?? LIBRARY_KINDS[0]!;

  // One request for every section, so the tabs can show their counts.
  const query = useQuery({
    queryKey: libraryKey,
    queryFn: () => unwrap(api.GET("/api/v1/admin/library")),
  });

  const visibility = useOptimistic<LibraryItem[], { item: LibraryItem; next: boolean }>({
    queryKey: libraryKey,
    mutationFn: ({ item, next }) =>
      unwrap(
        api.PATCH("/api/v1/admin/library/{item_id}", {
          params: { path: { item_id: item.id } },
          body: { is_published: next },
        }),
      ),
    apply: (items, { item, next }) =>
      items.map((i) => (i.id === item.id ? { ...i, is_published: next } : i)),
    done: ({ item, next }) =>
      next ? `${item.title} is shown in the library.` : `${item.title} is hidden from the library.`,
  });

  const reorder = useOptimistic<LibraryItem[], string[]>({
    queryKey: libraryKey,
    mutationFn: (ids) => unwrap(api.PUT("/api/v1/admin/library/order", { body: { kind, ids } })),
    apply: (items, ids) => withSectionOrder(items, kind, ids),
    failed: () => "The new order could not be saved. The old order is back.",
  });

  const save = async (values: LibraryItemValues) => {
    const editing = form?.item ?? null;
    const body = {
      title: values.title,
      url: values.url,
      author: values.author || null,
      description: values.description || null,
    };
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/admin/library/{item_id}", {
          params: { path: { item_id: editing.id } },
          body,
        }),
      );
    } else {
      await unwrap(
        api.POST("/api/v1/admin/library", { body: { ...body, kind, is_published: true } }),
      );
    }
    await client.invalidateQueries({ queryKey: libraryKey });
    toast.success(editing ? "Saved." : `${values.title} was added and is shown in the library.`);
    setForm(null);
  };

  const remove = async (item: LibraryItem) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/admin/library/{item_id}", { params: { path: { item_id: item.id } } }),
      );
      await client.invalidateQueries({ queryKey: libraryKey });
      toast.success(`${item.title} was deleted.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  const all = query.data ?? [];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Library"
        description="Links everyone signed in can open. Hidden items are visible only here."
        actions={
          <Button onClick={() => setForm({ item: null })}>
            <Plus aria-hidden="true" />
            Add {meta.one}
          </Button>
        }
      />

      <LinkTabs
        label="Library sections"
        current={libraryHref(kind)}
        tabs={LIBRARY_KINDS.map((k) => ({
          href: libraryHref(k.value),
          label: k.label,
          count: query.data ? itemsOfKind(all, k.value).length : undefined,
        }))}
      />

      <QueryState
        query={query}
        what="library"
        isEmpty={(items) => itemsOfKind(items, kind).length === 0}
        empty={
          <EmptyState
            icon={<Library aria-hidden="true" />}
            title={`No ${meta.label.toLowerCase()} yet`}
            description="Add a title and an https link. It appears in the students' library at once."
            action={<Button onClick={() => setForm({ item: null })}>Add {meta.one}</Button>}
          />
        }
      >
        {(items) => {
          const section = itemsOfKind(items, kind);
          return (
            <section aria-labelledby="library-section-heading" className="flex flex-col gap-2">
              <h2 id="library-section-heading" className="sr-only">
                {meta.label}
              </h2>
              {section.length > 1 ? (
                <p className="text-muted text-sm">
                  Shown to students in this order. Use the arrows to change it.
                </p>
              ) : null}
              <ReorderList
                label={meta.label}
                items={section}
                getId={(item) => item.id}
                getName={(item) => item.title}
                onReorder={(ids) => reorder.mutate(ids)}
                className="gap-3"
              >
                {(item) => (
                  <LibraryRow
                    item={item}
                    onToggle={(next) => visibility.mutate({ item, next })}
                    onEdit={() => setForm({ item })}
                    onDelete={() => remove(item)}
                  />
                )}
              </ReorderList>
            </section>
          );
        }}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={form.item ? `Edit ${meta.one}` : `Add ${meta.one}`}>
            <LibraryItemForm item={form.item ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function LibraryRow({
  item,
  onToggle,
  onEdit,
  onDelete,
}: {
  item: LibraryItem;
  onToggle: (next: boolean) => void;
  onEdit: () => void;
  onDelete: () => Promise<unknown>;
}) {
  const href = safeExternalHref(item.url);
  return (
    <div className="border-border bg-surface rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 font-semibold break-words">{item.title}</p>
        <PublishBadge published={item.is_published} labels={["Shown", "Hidden"]} />
      </div>
      <p className="text-muted mt-0.5 text-sm break-all">
        {[item.author, hostOf(item.url)].filter(Boolean).join(" · ")}
      </p>
      {item.description ? (
        <p className="mt-1 text-sm break-words whitespace-pre-wrap">{item.description}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {href ? (
          <Button asChild size="sm" variant="secondary">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${item.title} in a new tab`}
            >
              <ExternalLink aria-hidden="true" />
              Open
            </a>
          </Button>
        ) : null}
        <PublishButton
          published={item.is_published}
          name={item.title}
          labels={["Show", "Hide"]}
          onToggle={onToggle}
        />
        <Button size="sm" variant="secondary" aria-label={`Edit ${item.title}`} onClick={onEdit}>
          <Pencil aria-hidden="true" />
          Edit
        </Button>
        <ConfirmButton
          size="sm"
          variant="secondary"
          aria-label={`Delete ${item.title}`}
          title={`Delete ${item.title}?`}
          description="This removes the link from the library for everyone. To take it away for now and keep it, hide it instead. Deleting cannot be undone."
          confirmLabel="Delete"
          onConfirm={onDelete}
        >
          <Trash2 aria-hidden="true" />
          Delete
        </ConfirmButton>
      </div>
    </div>
  );
}

function LibraryItemForm({
  item,
  onSubmit,
}: {
  item?: LibraryItem;
  onSubmit: (values: LibraryItemValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LibraryItemValues>({
    resolver: zodResolver(libraryItemSchema),
    defaultValues: {
      title: item?.title ?? "",
      url: item?.url ?? "",
      author: item?.author ?? "",
      description: item?.description ?? "",
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await onSubmit(values);
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        title: "title",
        url: "url",
        author: "author",
        description: "description",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="library-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id="library-url"
        label="Link"
        type="url"
        inputMode="url"
        placeholder="https://"
        hint="Only https links. It opens in a new tab."
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.url?.message}
        {...register("url")}
      />
      <TextField
        id="library-author"
        label="Author or source"
        optional
        autoComplete="off"
        error={errors.author?.message}
        {...register("author")}
      />
      <TextareaField
        id="library-description"
        label="Description"
        optional
        rows={3}
        error={errors.description?.message}
        {...register("description")}
      />
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          {item ? "Save changes" : "Add to library"}
        </Button>
      </div>
    </form>
  );
}
