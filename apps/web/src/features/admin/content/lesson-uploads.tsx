"use client";

import { CircleCheck, RotateCcw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { api, unwrap } from "@/lib/api/client";
import { discardUpload, uploadFile } from "@/lib/uploads/upload";

import type { Asset, FileKind } from "./data";
import { readMediaDuration } from "./media-duration";
import { formatBytes } from "./shared/format";
import { UPLOAD_HINTS, UploadQueue, type UploadItem, type UploadQueueDeps } from "./upload-queue";

const liveDeps: UploadQueueDeps = {
  upload: uploadFile,
  attach: (lessonId, body) =>
    unwrap(
      api.POST("/api/v1/admin/lessons/{lesson_id}/assets/upload", {
        params: { path: { lesson_id: lessonId } },
        body,
      }),
    ),
  discard: discardUpload,
  readDuration: (file, kind) =>
    kind === "video" || kind === "audio" ? readMediaDuration(file, kind) : Promise.resolve(null),
};

const KINDS: FileKind[] = ["video", "audio", "pdf", "file"];

const STATUS_TEXT: Record<UploadItem["status"], string> = {
  queued: "Waiting for its turn",
  uploading: "Uploading",
  attaching: "Adding to the lesson",
  done: "Added to the lesson",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * Uploads files straight to storage and adds each one to the lesson when it
 * has arrived. Several files queue up and go one after another.
 */
export function LessonUploads({
  lessonId,
  onAttached,
  onBusyChange,
  deps = liveDeps,
}: {
  lessonId: string;
  onAttached: (asset: Asset) => void;
  /** Told when uploads start and finish, so the page can warn before it is left. */
  onBusyChange?: (busy: boolean) => void;
  deps?: UploadQueueDeps;
}) {
  const [queue] = useState(() => new UploadQueue(lessonId, deps));
  useEffect(() => {
    queue.listen(onAttached);
  }, [queue, onAttached]);
  const items = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const input = useRef<HTMLInputElement>(null);

  const busy = items.some((item) => ["queued", "uploading", "attaching"].includes(item.status));
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    queue.activate();
    return () => queue.dispose();
  }, [queue]);

  const storageMissing = items.some((item) => item.problem?.code === "storage_not_configured");
  const finished = items.filter((item) => item.status === "done").length;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="font-semibold">Upload files</h3>
        <ul className="text-muted mt-1 text-sm">
          {KINDS.map((kind) => (
            <li key={kind}>
              {UPLOAD_HINTS[kind].label}: {UPLOAD_HINTS[kind].types}, up to{" "}
              {UPLOAD_HINTS[kind].limit}
            </li>
          ))}
        </ul>
        <p className="text-muted mt-1 text-sm">
          Files go straight to storage in parts and the server checks each one. If the connection
          drops or the page is refreshed, choose the same file again to continue from where it
          stopped.
        </p>
      </div>

      {storageMissing ? (
        <Alert tone="warning" title="File storage is not connected yet">
          Uploads will work as soon as storage is connected. Notes and links can be saved now.
          Nothing was lost: retry the files below afterwards.
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          multiple
          tabIndex={-1}
          className="sr-only"
          aria-label="Choose files to upload"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length > 0) queue.add(files);
          }}
        />
        <Button variant="secondary" onClick={() => input.current?.click()}>
          <Upload aria-hidden="true" />
          Choose files
        </Button>
        {finished > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => queue.clearFinished()}>
            Clear finished
          </Button>
        ) : null}
      </div>

      {items.length > 0 ? (
        <ul aria-label="Uploads" className="flex flex-col gap-2">
          {items.map((item) => (
            <UploadRow key={item.id} item={item} queue={queue} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function UploadRow({ item, queue }: { item: UploadItem; queue: UploadQueue }) {
  const active = item.status === "uploading" || item.status === "attaching";
  return (
    <li className="border-border rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium break-all">{item.file.name}</p>
          <p className="text-muted text-sm">
            {UPLOAD_HINTS[item.kind].label} · {formatBytes(item.totalBytes)}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {item.status === "queued" || item.status === "uploading" ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Cancel upload of ${item.file.name}`}
              onClick={() => queue.cancel(item.id)}
            >
              <X aria-hidden="true" />
              Cancel
            </Button>
          ) : null}
          {(item.status === "failed" && item.problem?.canRetry) || item.status === "cancelled" ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Retry upload of ${item.file.name}`}
              onClick={() => queue.retry(item.id)}
            >
              <RotateCcw aria-hidden="true" />
              {item.status === "cancelled" ? "Continue" : "Retry"}
            </Button>
          ) : null}
          {item.status === "failed" || item.status === "cancelled" || item.status === "done" ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove ${item.file.name} from this list`}
              onClick={() => queue.remove(item.id)}
            >
              <X aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Remove</span>
            </Button>
          ) : null}
        </div>
      </div>

      {active ? (
        <div className="mt-2 flex flex-col gap-1">
          <Progress value={item.percent} label={`Upload of ${item.file.name}`} />
          <p className="text-muted text-sm tabular-nums">
            {item.status === "attaching"
              ? "Uploaded. Adding to the lesson…"
              : `${item.percent}% · ${formatBytes(item.sentBytes)} of ${formatBytes(item.totalBytes)}`}
          </p>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" role="status">
          {item.status === "done" ? (
            <Badge tone="success">
              <CircleCheck aria-hidden="true" />
              {STATUS_TEXT.done}
            </Badge>
          ) : (
            <Badge tone={item.status === "failed" ? "danger" : "neutral"}>
              {STATUS_TEXT[item.status]}
            </Badge>
          )}
          {item.status === "failed" && item.problem ? <span>{item.problem.message}</span> : null}
          {item.status === "cancelled" ? (
            <span className="text-muted">
              Press Continue, or choose the same file again later, to carry on from where it
              stopped.
            </span>
          ) : null}
        </div>
      )}
    </li>
  );
}
