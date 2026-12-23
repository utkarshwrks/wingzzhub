"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  File,
  FileText,
  Film,
  Headphones,
  Link2,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { AssetPreviewDialog } from "./asset-preview";
import { contentKeys, type Asset, type AssetKind, type LessonDetail } from "./data";
import { applyFieldErrors, messageOf } from "./shared/api-errors";
import { TextField } from "./shared/fields";
import { durationToInput, formatBytes, formatDuration, parseDurationInput } from "./shared/format";
import { sortByIds } from "./shared/reorder";
import { ReorderList } from "./shared/reorder-list";
import { hostOf, isHttpsUrl, safeExternalHref } from "./shared/url";
import { useOptimistic } from "./shared/use-optimistic";

const KIND: Record<AssetKind, { label: string; icon: typeof File }> = {
  video: { label: "Video", icon: Film },
  audio: { label: "Audio", icon: Headphones },
  pdf: { label: "PDF", icon: FileText },
  file: { label: "File", icon: File },
  link: { label: "Link", icon: Link2 },
};

/** "video", "link", but "PDF": the kind as it reads inside a sentence. */
export function kindInSentence(kind: AssetKind): string {
  return kind === "pdf" ? "PDF" : KIND[kind].label.toLowerCase();
}

const title = z
  .string()
  .trim()
  .min(1, "Enter a title.")
  .max(200, "Keep the title under 200 characters.");
const httpsUrl = z
  .string()
  .trim()
  .refine(isHttpsUrl, "Enter a full link that starts with https://");
const duration = z
  .string()
  .refine(
    (value) => parseDurationInput(value) !== undefined,
    "Enter minutes, or minutes:seconds, for example 12 or 12:30.",
  );

export const linkSchema = z.object({ title, url: httpsUrl });
type LinkValues = z.infer<typeof linkSchema>;

const editSchema = z.object({ title, url: z.string().trim(), duration });
type EditValues = z.infer<typeof editSchema>;

/** A lesson's files and links: order, rename, preview, delete, and add a link. */
export function LessonAssets({ lesson }: { lesson: LessonDetail }) {
  const client = useQueryClient();
  const toast = useToast();
  const key = contentKeys.lesson(lesson.id);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [previewing, setPreviewing] = useState<Asset | null>(null);
  const [addingLink, setAddingLink] = useState(false);

  const setAssets = (change: (assets: Asset[]) => Asset[]) => {
    client.setQueryData<LessonDetail>(key, (current) =>
      current ? { ...current, assets: change(current.assets) } : current,
    );
    void client.invalidateQueries({ queryKey: contentKeys.course(lesson.course_id) });
  };

  const reorder = useOptimistic<LessonDetail, string[]>({
    queryKey: key,
    mutationFn: (ids) =>
      unwrap(
        api.POST("/api/v1/admin/lessons/{lesson_id}/assets/reorder", {
          params: { path: { lesson_id: lesson.id } },
          body: { ids },
        }),
      ),
    apply: (current, ids) => ({ ...current, assets: sortByIds(current.assets, ids, (a) => a.id) }),
    failed: () => "The new order could not be saved. The old order is back.",
  });

  const remove = async (asset: Asset) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/admin/lesson-assets/{asset_id}", {
          params: { path: { asset_id: asset.id } },
        }),
      );
      setAssets((assets) => assets.filter((a) => a.id !== asset.id));
      toast.success(`${asset.title} was removed from the lesson.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {lesson.assets.length === 0 ? (
        <p className="text-muted text-sm">
          This lesson has no files or links yet. Upload a file or add a link below.
        </p>
      ) : (
        <>
          {lesson.assets.length > 1 ? (
            <p className="text-muted text-sm">Students see them in this order.</p>
          ) : null}
          <ReorderList
            label="Files and links"
            items={lesson.assets}
            getId={(asset) => asset.id}
            getName={(asset) => asset.title}
            onReorder={(ids) => reorder.mutate(ids)}
            className="divide-border divide-y"
            itemClassName="py-3"
          >
            {(asset) => (
              <AssetRow
                asset={asset}
                onPreview={() => setPreviewing(asset)}
                onEdit={() => setEditing(asset)}
                onDelete={() => remove(asset)}
              />
            )}
          </ReorderList>
        </>
      )}

      <div>
        <Button variant="secondary" onClick={() => setAddingLink(true)}>
          <Link2 aria-hidden="true" />
          Add link
        </Button>
      </div>

      <Dialog open={addingLink} onOpenChange={setAddingLink}>
        <DialogContent
          title="Add link"
          description="Students open it in a new tab. Only https links are accepted."
        >
          <LinkForm
            lessonId={lesson.id}
            onAdded={(asset) => {
              setAssets((assets) => [...assets, asset]);
              toast.success(`${asset.title} was added.`);
              setAddingLink(false);
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      >
        {editing ? (
          <DialogContent title={`Edit ${kindInSentence(editing.kind)}`}>
            <EditAssetForm
              asset={editing}
              onSaved={(saved) => {
                setAssets((assets) => assets.map((a) => (a.id === saved.id ? saved : a)));
                toast.success("Saved.");
                setEditing(null);
              }}
            />
          </DialogContent>
        ) : null}
      </Dialog>

      <AssetPreviewDialog asset={previewing} onClose={() => setPreviewing(null)} />
    </div>
  );
}

function AssetRow({
  asset,
  onPreview,
  onEdit,
  onDelete,
}: {
  asset: Asset;
  onPreview: () => void;
  onEdit: () => void;
  onDelete: () => Promise<unknown>;
}) {
  const { label, icon: Icon } = KIND[asset.kind];
  const href = asset.kind === "link" ? safeExternalHref(asset.external_url) : null;
  const meta =
    asset.kind === "link"
      ? [label, asset.external_url ? hostOf(asset.external_url) : null]
      : [
          label,
          asset.size_bytes != null ? formatBytes(asset.size_bytes) : null,
          asset.duration_seconds != null ? formatDuration(asset.duration_seconds) : null,
          asset.filename,
        ];

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <Icon className="text-muted mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium break-words">{asset.title}</p>
          <p className="text-muted text-sm break-all">{meta.filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {asset.kind === "link" ? (
          href ? (
            <Button asChild size="sm" variant="secondary">
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${asset.title} in a new tab`}
              >
                <ExternalLink aria-hidden="true" />
                Open
              </a>
            </Button>
          ) : null
        ) : (
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Preview ${asset.title}`}
            onClick={onPreview}
          >
            <Play aria-hidden="true" />
            Preview
          </Button>
        )}
        <Button size="sm" variant="secondary" aria-label={`Edit ${asset.title}`} onClick={onEdit}>
          <Pencil aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Edit</span>
        </Button>
        <ConfirmButton
          size="sm"
          variant="secondary"
          aria-label={`Delete ${asset.title}`}
          title={`Delete ${asset.title}?`}
          description={
            asset.kind === "link"
              ? "This removes the link from the lesson. This cannot be undone."
              : `This removes the ${kindInSentence(asset.kind)} from the lesson and deletes the file${asset.filename ? ` “${asset.filename}”` : ""} from storage. This cannot be undone.`
          }
          confirmLabel={asset.kind === "link" ? "Delete link" : "Delete file"}
          onConfirm={onDelete}
        >
          <Trash2 aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Delete</span>
        </ConfirmButton>
      </div>
    </div>
  );
}

function LinkForm({ lessonId, onAdded }: { lessonId: string; onAdded: (asset: Asset) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LinkValues>({
    resolver: zodResolver(linkSchema),
    defaultValues: { title: "", url: "" },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      onAdded(
        await unwrap(
          api.POST("/api/v1/admin/lessons/{lesson_id}/assets/link", {
            params: { path: { lesson_id: lessonId } },
            body: values,
          }),
        ),
      );
    } catch (error) {
      if (!applyFieldErrors(error, setError, { title: "title", url: "url" })) {
        setProblem(messageOf(error));
      }
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="link-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id="link-url"
        label="Link"
        type="url"
        inputMode="url"
        placeholder="https://"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.url?.message}
        {...register("url")}
      />
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          Add link
        </Button>
      </div>
    </form>
  );
}

function EditAssetForm({ asset, onSaved }: { asset: Asset; onSaved: (asset: Asset) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const isLink = asset.kind === "link";
  const timed = asset.kind === "video" || asset.kind === "audio";
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      title: asset.title,
      url: asset.external_url ?? "",
      duration: durationToInput(asset.duration_seconds),
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    if (isLink && !isHttpsUrl(values.url)) {
      setError("url", { message: "Enter a full link that starts with https://" });
      return;
    }
    try {
      onSaved(
        await unwrap(
          api.PATCH("/api/v1/admin/lesson-assets/{asset_id}", {
            params: { path: { asset_id: asset.id } },
            body: {
              title: values.title,
              ...(isLink ? { url: values.url } : {}),
              ...(timed ? { duration_seconds: parseDurationInput(values.duration) ?? null } : {}),
            },
          }),
        ),
      );
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        title: "title",
        url: "url",
        duration_seconds: "duration",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="asset-title"
        label="Title"
        hint={isLink ? undefined : "The name students see. The file itself is not renamed."}
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      {isLink ? (
        <TextField
          id="asset-url"
          label="Link"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          error={errors.url?.message}
          {...register("url")}
        />
      ) : null}
      {timed ? (
        <TextField
          id="asset-duration"
          label="Length"
          optional
          hint="Minutes, or minutes:seconds. For example 12 or 12:30."
          inputMode="numeric"
          autoComplete="off"
          fieldClassName="max-w-56"
          error={errors.duration?.message}
          {...register("duration")}
        />
      ) : null}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          Save changes
        </Button>
      </div>
    </form>
  );
}
